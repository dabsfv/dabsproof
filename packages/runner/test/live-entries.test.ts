// The shared entry builder. Every run function is a stand-in that records its input and sends nothing;
// journals are stand-ins too, and no folder, wallet or seller is touched.
import { LiveCheckResultSchema } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import {
  buildLiveEntries,
  LIVE_ENTRY_CHECKS,
  LIVE_PAYMENT_NAMES,
  type LiveEntriesInput,
  leftOutResults,
} from '../src/live-entries.js';
import {
  fromBalanceRaceRun,
  fromCacheRun,
  fromCrossRouteRun,
  fromQueryRun,
  fromReplayRun,
} from '../src/live-report.js';
import { runLiveChecks } from '../src/live-run-all.js';

const LABEL = 'local-facilitator';
const PAYEE = `0x${'a1'.repeat(20)}`;
const RELAYER = `0x${'b2'.repeat(20)}`;
const BUYER_A = { home: '/nowhere/home-a', payer: `0x${'c3'.repeat(20)}` };
const BUYER_B = { home: '/nowhere/home-b', payer: `0x${'d4'.repeat(20)}` };
const RUNNER_NAMES = [
  'runBurst',
  'runLateReplay',
  'runBalanceRace',
  'runQueryCheck',
  'runCrossRouteCheck',
  'runCacheCheck',
] as const;
type RunnerName = (typeof RUNNER_NAMES)[number];
type Policy = { payees: string[]; excluded: string[]; perSignatureCap: string; perRunCap: string; spentSoFar: string };
/** One payment's input, as far as these tests read it. */
type Payment = {
  target: unknown;
  route: string;
  path: string;
  payer: string;
  home: string;
  att: number;
  journal: unknown;
  budget: unknown;
  paidBudget: RequestBudget;
  ctx: unknown;
  policy: Policy;
  settlementPath: string;
  checkVersion?: number;
};
const PARTS = ['first', 'second', 'baseline', 'control', 'variant', 'cross'] as const;
type Part = (typeof PARTS)[number];
/** What a run function was given: one payment, or several by part, plus the run's own fields. */
type Given = Payment &
  Partial<Record<Part, Payment>> & {
    variantPath?: string;
    crossRoute?: string;
    crossPath?: string;
    price?: string;
    readBalance?: unknown;
    sleep?: unknown;
  };
type Recorded = { name: RunnerName; input: Given };

/** Stand-in run functions: each records its input and gives back a run with the spent value asked for. */
function stand(spends: Partial<Record<RunnerName, string | null>> = {}) {
  const calls: Recorded[] = [];
  const runners = Object.fromEntries(
    RUNNER_NAMES.map((name) => [
      name,
      async (input: unknown) => {
        calls.push({ name, input: input as Given });
        return {
          result: { stand: name },
          spent: name in spends ? spends[name] : '1000',
          journaled: true,
          reason: null,
        };
      },
    ]),
  );
  return { calls, runners };
}

const journal = () => ({ append: () => ({ ok: true }), unfinished: () => [], close: () => undefined });
const JOURNALS = Object.fromEntries(LIVE_PAYMENT_NAMES.map((n) => [n, journal()]));
const readBalance = async () => 0n;
const sleep = async () => undefined;

const input = (runners: unknown, o: Partial<Record<keyof LiveEntriesInput, unknown>> = {}) => ({
  target: { origin: 'http://127.0.0.1:4319' },
  route: '/api/paid',
  crossRoute: '/api/beta',
  payee: PAYEE,
  excluded: [RELAYER],
  buyer: BUYER_A,
  raceBuyer: BUYER_B,
  readBalance,
  sleep,
  price: '1000',
  perSignatureCap: '100000',
  perRunCap: '1000000',
  label: LABEL,
  journals: JOURNALS,
  clock: () => 1,
  random: (n: number) => new Uint8Array(n),
  runners,
  ...o,
});

const budget = () => new RequestBudget({ requestsPerRoute: 20, burst: 10 });
const versionOf = (id: string) => {
  const e = getCheck(id);
  return e && 'version' in e ? e.version : null;
};

/** Builds and starts every entry in order, as runLiveChecks would, and gives back what each start gave. */
async function startAll(o: Partial<Record<keyof LiveEntriesInput, unknown>> = {}, spends = {}) {
  const s = stand(spends);
  const built = buildLiveEntries(input(s.runners, o));
  if (!built.ok) throw new Error(built.code);
  const given: unknown[] = [];
  for (const e of built.entries) given.push(await e.start({ checkId: e.checkId, budget: budget() }));
  return { calls: s.calls, given, entries: built.entries };
}
/** The payment of a call, or one of its parts. */
const paymentOf = (c: Recorded | undefined, part?: Part): Payment | undefined =>
  part === undefined ? c?.input : c?.input[part];
const spentOf = (c: Recorded | undefined, part?: Part) => paymentOf(c, part)?.policy.spentSoFar;
const pairsOf = (g: unknown) =>
  (Array.isArray(g) ? g : [g]) as { run: unknown; convert: (r: unknown, d: unknown) => unknown }[];

describe('buildLiveEntries: entries', () => {
  it('names the eleven payments in run order', () => {
    expect(LIVE_PAYMENT_NAMES).toEqual([
      'x402-01-burst',
      'x402-01-late',
      'x402-02-first',
      'x402-02-second',
      'x402-03-baseline',
      'x402-03-control',
      'x402-03-variant',
      'x402-03-cross-baseline',
      'x402-03-cross-control',
      'x402-03-cross-cross',
      'x402-04-cache',
    ]);
  });

  it('gives X402-01 to X402-04 in order, each with the declared label, and no X402-06', () => {
    const built = buildLiveEntries(input(stand().runners));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.entries.map((e) => [e.checkId, e.declaredLabel])).toEqual(LIVE_ENTRY_CHECKS.map((c) => [c, LABEL]));
    expect(Object.isFrozen(built.entries)).toBe(true);
  });

  it('starts the runs in the report fork test order, each paired with its own converter', async () => {
    const { calls, given } = await startAll();
    expect(calls.map((c) => c.name)).toEqual([...RUNNER_NAMES]);
    const converters = given.map((g) => pairsOf(g).map((p) => p.convert));
    expect(converters).toEqual([
      [fromReplayRun, fromReplayRun],
      [fromBalanceRaceRun],
      [fromQueryRun, fromCrossRouteRun],
      [fromCacheRun],
    ]);
  });

  it('X402-01: wallet A, its own journals and contexts, the entry budget, and the registry version', async () => {
    const s = stand();
    const built = buildLiveEntries(input(s.runners));
    if (!built.ok) throw new Error(built.code);
    const b = budget();
    await built.entries[0]?.start({ checkId: 'X402-01', budget: b });
    const [burst, late] = s.calls;
    for (const [c, name] of [
      [burst, 'x402-01-burst'],
      [late, 'x402-01-late'],
    ] as const) {
      expect([c?.input.route, c?.input.path, c?.input.payer, c?.input.home, c?.input.att]).toEqual([
        '/api/paid',
        '/api/paid',
        BUYER_A.payer,
        BUYER_A.home,
        0,
      ]);
      expect(c?.input.journal).toBe(JOURNALS[name]);
      expect(c?.input.budget).toBe(b);
      expect(c?.input.checkVersion).toBe(versionOf('X402-01'));
      expect([c?.input.settlementPath, c?.input.target]).toEqual([LABEL, { origin: 'http://127.0.0.1:4319' }]);
    }
    expect(burst?.input.ctx).not.toBe(late?.input.ctx);
    expect(burst?.input.paidBudget).not.toBe(late?.input.paidBudget);
  });

  it('X402-02: wallet B for both payments, one shared context, the price, reader and wait', async () => {
    const { calls } = await startAll();
    const race = calls.find((c) => c.name === 'runBalanceRace')?.input;
    expect([race?.first?.payer, race?.second?.payer, race?.first?.home]).toEqual([
      BUYER_B.payer,
      BUYER_B.payer,
      BUYER_B.home,
    ]);
    expect(race?.first?.ctx).toBe(race?.second?.ctx);
    expect([race?.first?.journal, race?.second?.journal]).toEqual([
      JOURNALS['x402-02-first'],
      JOURNALS['x402-02-second'],
    ]);
    expect([race?.price, race?.readBalance, race?.sleep, race?.settlementPath]).toEqual([
      '1000',
      readBalance,
      sleep,
      LABEL,
    ]);
    expect(race?.checkVersion).toBe(versionOf('X402-02'));
  });

  it('X402-03: the query paths and the cross route, each run with one context of its own', async () => {
    const { calls } = await startAll();
    const q = calls.find((c) => c.name === 'runQueryCheck')?.input;
    const x = calls.find((c) => c.name === 'runCrossRouteCheck')?.input;
    expect([q?.baseline?.path, q?.control?.path, q?.variant?.path, q?.variantPath]).toEqual([
      '/api/paid?a=1',
      '/api/paid?a=1',
      '/api/paid?a=1',
      '/api/paid?a=2',
    ]);
    expect([q?.baseline?.route, x?.cross?.route, x?.crossRoute, x?.crossPath]).toEqual([
      '/api/paid',
      '/api/paid',
      '/api/beta',
      '/api/beta',
    ]);
    expect(q?.baseline?.ctx === q?.control?.ctx && q?.control?.ctx === q?.variant?.ctx).toBe(true);
    expect(x?.baseline?.ctx === x?.control?.ctx && x?.control?.ctx === x?.cross?.ctx).toBe(true);
    expect(q?.baseline?.ctx).not.toBe(x?.baseline?.ctx);
    expect([q?.checkVersion, x?.checkVersion, x?.settlementPath]).toEqual([
      versionOf('X402-03'),
      versionOf('X402-03'),
      LABEL,
    ]);
  });

  it('every payment: one paid budget of its own (one request), attempt 0 and its own journal', async () => {
    const { calls } = await startAll();
    const payments = calls.flatMap((c) => {
      const parts = PARTS.filter((k) => c.input[k] !== undefined);
      return parts.length === 0 ? [c.input] : parts.map((k) => c.input[k] as Payment);
    });
    expect(payments.length).toBe(11);
    expect(new Set(payments.map((p) => p.paidBudget)).size).toBe(11);
    expect(new Set(payments.map((p) => p.journal)).size).toBe(11);
    for (const p of payments) {
      expect(p.paidBudget).toBeInstanceOf(RequestBudget);
      expect([p.att, p.paidBudget.sent()]).toEqual([0, 0]);
    }
  });

  it('caps: the per-signature and per-run caps and the payee lists reach every payment unchanged', async () => {
    const { calls } = await startAll({ perSignatureCap: '5000', perRunCap: '60000' });
    const payments = [
      paymentOf(calls[0]),
      paymentOf(calls[1]),
      paymentOf(calls[2], 'first'),
      paymentOf(calls[3], 'variant'),
      paymentOf(calls[4], 'cross'),
      paymentOf(calls[5]),
    ];
    for (const p of payments) {
      const policy = p?.policy;
      expect([policy?.perSignatureCap, policy?.perRunCap, policy?.payees, policy?.excluded]).toEqual([
        '5000',
        '60000',
        [PAYEE],
        [RELAYER],
      ]);
    }
  });
});

describe('buildLiveEntries: the running total spent', () => {
  it('is carried across checks and given to every payment as spentSoFar', async () => {
    const spends = { runBurst: '1000', runLateReplay: '1000', runBalanceRace: '2000', runQueryCheck: '3000' };
    const { calls } = await startAll({}, { ...spends, runCrossRouteCheck: '3000', runCacheCheck: '1000' });
    expect([
      spentOf(calls[0]),
      spentOf(calls[1]),
      spentOf(calls[2], 'first'),
      spentOf(calls[2], 'second'),
      spentOf(calls[3], 'baseline'),
      spentOf(calls[3], 'control'),
      spentOf(calls[3], 'variant'),
      spentOf(calls[4], 'baseline'),
      spentOf(calls[4], 'control'),
      spentOf(calls[4], 'cross'),
      spentOf(calls[5]),
    ]).toEqual(['0', '1000', '2000', '2000', '4000', '5000', '6000', '7000', '8000', '9000', '10000']);
  });

  it('adds the per-run cap up across checks, not per check: X402-04 alone would start at 0', async () => {
    const caps = { perSignatureCap: '1000', perRunCap: '5500' };
    // Five earlier runs spend 1,000 each, so the cache payment's 1,000 would take the run past its cap.
    const whole = await startAll(caps);
    const cache = spentOf(whole.calls.find((c) => c.name === 'runCacheCheck'));
    expect(cache).toBe('5000');
    expect(BigInt(cache ?? '0') + 1000n > BigInt(caps.perRunCap)).toBe(true);
    // Counted per check, the same payment would have started at 0 and stayed within the cap.
    const alone = await startAll({ ...caps, leaveOut: ['X402-01', 'X402-02', 'X402-03'] });
    expect(alone.calls.map((c) => c.name)).toEqual(['runCacheCheck']);
    expect(spentOf(alone.calls[0])).toBe('0');
  });

  it('an unknown spent value gives every later payment the per-run cap as spentSoFar', async () => {
    const { calls } = await startAll({}, { runBurst: null });
    expect(spentOf(calls[0])).toBe('0');
    expect([spentOf(calls[1]), spentOf(calls[2], 'first'), spentOf(calls[4], 'cross'), spentOf(calls[5])]).toEqual([
      '1000000',
      '1000000',
      '1000000',
      '1000000',
    ]);
  });
});

describe('buildLiveEntries: leaving checks out', () => {
  const SUBS: Record<string, string[]> = {
    'X402-01': ['X402-01.burst', 'X402-01.late-replay'],
    'X402-02': ['X402-02.balance-race'],
    'X402-03': ['X402-03.cross-route', 'X402-03.query-variants'],
    'X402-04': ['X402-04.paid-headers', 'X402-04.unpaid-after-paid'],
  };
  const RUNS_OF: Record<string, RunnerName[]> = {
    'X402-01': ['runBurst', 'runLateReplay'],
    'X402-02': ['runBalanceRace'],
    'X402-03': ['runQueryCheck', 'runCrossRouteCheck'],
    'X402-04': ['runCacheCheck'],
  };

  it.each(LIVE_ENTRY_CHECKS)(
    '%s left out: no run of its own, its left-out rows, and the others still run',
    async (c) => {
      const { calls, given } = await startAll({ leaveOut: [c] });
      expect(calls.map((x) => x.name)).toEqual(RUNNER_NAMES.filter((n) => !RUNS_OF[c]?.includes(n)));
      const [pair] = pairsOf(given[LIVE_ENTRY_CHECKS.indexOf(c)]);
      const converted = pair?.convert(pair.run, LABEL) as { results: { subCheckId: string; note: string }[] };
      expect(converted.results.map((r) => [r.subCheckId, r.note])).toEqual((SUBS[c] ?? []).map((s) => [s, 'left-out']));
    },
  );

  it('X402-02 left out needs no race wallet, reader or X402-02 journals', () => {
    const { 'x402-02-first': _a, 'x402-02-second': _b, ...rest } = JOURNALS;
    const built = buildLiveEntries(
      input(stand().runners, { leaveOut: ['X402-02'], raceBuyer: null, readBalance: null, journals: rest }),
    );
    expect(built.ok).toBe(true);
  });

  it('every check left out: runLiveChecks counts no request and gives the seven left-out rows', async () => {
    const s = stand();
    const built = buildLiveEntries(input(s.runners, { leaveOut: [...LIVE_ENTRY_CHECKS], journals: {} }));
    if (!built.ok) throw new Error(built.code);
    const out = await runLiveChecks(built.entries);
    expect(s.calls).toEqual([]);
    expect(out.requests).toEqual({
      perCheck: LIVE_ENTRY_CHECKS.map((checkId) => ({ checkId, counted: 0 })),
      counted: 0,
    });
    expect(out.rejects).toEqual([]);
    expect(out.results.map((r) => r.subCheckId)).toEqual(Object.values(SUBS).flat());
  });
});

describe('leftOutResults', () => {
  it.each(['X402-01', 'X402-02', 'X402-03', 'X402-04', 'X402-06'])(
    '%s: one row per live sub-check, version from the registry, all counts 0',
    (id) => {
      const entry = getCheck(id);
      const live =
        entry && 'subChecks' in entry ? entry.subChecks.filter((s) => s.kind !== 'static').map((s) => s.id) : [];
      const out = leftOutResults(id, LABEL);
      expect(out.rejects).toEqual([]);
      expect(out.results.map((r) => r.subCheckId)).toEqual(live);
      for (const r of out.results) {
        expect(r).toEqual({
          checkId: id,
          checkVersion: versionOf(id),
          subCheckId: r.subCheckId,
          outcome: 'could-not-verify',
          verifiedBy: 'run',
          settlementPath: LABEL,
          counts: { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 },
          note: 'left-out',
        });
        expect(LiveCheckResultSchema.safeParse(r).success).toBe(true);
        expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
      }
    },
  );

  it('X402-06 gives its two live sub-checks, for the script to use later', () => {
    expect(leftOutResults('X402-06', 'own-relayer').results.map((r) => [r.subCheckId, r.settlementPath])).toEqual([
      ['X402-06.standin-always-valid', 'own-relayer'],
      ['X402-06.facilitator-error', 'own-relayer'],
    ]);
  });

  it('a label that is not one of the four: no result, each row kept as a reject, nothing thrown', () => {
    for (const label of ['mainnet', null, undefined, 7]) {
      const out = leftOutResults('X402-01', label);
      expect([out.results.length, out.rejects.length]).toEqual([0, 2]);
    }
  });

  it('an unknown, retired or non-text check: one reject, nothing thrown', () => {
    for (const id of ['X402-99', 'X402-08', null, {}, ['X402-01']]) {
      expect(leftOutResults(id, LABEL)).toEqual({ results: [], rejects: [{ checkId: null, stage: 'left-out' }] });
    }
  });
});

describe('buildLiveEntries: refusals', () => {
  const s = stand();
  const { 'x402-04-cache': _c, ...missingOne } = JOURNALS;
  it.each([
    { name: 'no object', v: null, code: 'input-invalid' },
    { name: 'an array', v: [], code: 'input-invalid' },
    { name: 'an unknown label', v: input(s.runners, { label: 'mainnet' }), code: 'label-invalid' },
    {
      name: 'X402-06 in the leave-out list',
      v: input(s.runners, { leaveOut: ['X402-06'] }),
      code: 'leave-out-invalid',
    },
    { name: 'a leave-out list that is text', v: input(s.runners, { leaveOut: 'X402-01' }), code: 'leave-out-invalid' },
    { name: 'a route with no slash', v: input(s.runners, { route: 'api/paid' }), code: 'route-invalid' },
    { name: 'a route with a query', v: input(s.runners, { route: '/api/paid?a=1' }), code: 'route-invalid' },
    { name: 'the same route twice', v: input(s.runners, { crossRoute: '/api/paid' }), code: 'route-invalid' },
    { name: 'no payee', v: input(s.runners, { payee: '' }), code: 'payee-invalid' },
    { name: 'an excluded entry not text', v: input(s.runners, { excluded: [1] }), code: 'payee-invalid' },
    { name: 'a buyer with no folder', v: input(s.runners, { buyer: { payer: PAYEE } }), code: 'buyer-invalid' },
    { name: 'a price of 0', v: input(s.runners, { price: '0' }), code: 'price-invalid' },
    { name: 'a price with a fraction', v: input(s.runners, { price: '1.5' }), code: 'price-invalid' },
    { name: 'a cap that is a number', v: input(s.runners, { perRunCap: 1000000 }), code: 'caps-invalid' },
    { name: 'a price over the signature cap', v: input(s.runners, { perSignatureCap: '999' }), code: 'caps-invalid' },
    { name: 'a signature cap over the run cap', v: input(s.runners, { perRunCap: '99999' }), code: 'caps-invalid' },
    { name: 'no race wallet', v: input(s.runners, { raceBuyer: null }), code: 'race-inputs-missing' },
    { name: 'no balance reader', v: input(s.runners, { readBalance: null }), code: 'race-inputs-missing' },
    { name: 'a journal missing', v: input(s.runners, { journals: missingOne }), code: 'journals-missing' },
    { name: 'no clock', v: input(s.runners, { clock: 1 }), code: 'input-invalid' },
    { name: 'a run function that is not one', v: input({ runBurst: 'x' }), code: 'input-invalid' },
    { name: 'an unknown run function', v: input({ runOther: () => undefined }), code: 'input-invalid' },
  ])('refuses $name with $code', ({ v, code }) => {
    expect(buildLiveEntries(v)).toEqual({ ok: false, code });
    expect(s.calls).toEqual([]);
  });

  it('never throws on hostile input', () => {
    const throwing = Object.defineProperty({}, 'label', {
      get() {
        throw new Error('x');
      },
    });
    const proxy = new Proxy(
      {},
      {
        get() {
          throw new Error('x');
        },
        has() {
          throw new Error('x');
        },
      },
    );
    for (const v of [throwing, proxy, input(s.runners, { journals: proxy })]) {
      expect(() => buildLiveEntries(v)).not.toThrow();
      expect(buildLiveEntries(v).ok).toBe(false);
    }
  });

  it('accepts each of the four labels', () => {
    for (const label of ['public-facilitator', 'local-facilitator', 'own-relayer', 'seller-facilitator']) {
      expect(buildLiveEntries(input(s.runners, { label })).ok).toBe(true);
    }
  });
});
