// The converters from live check runs to report results. Runs are built here from the real judges
// with invented facts (short plain strings stand in for digests); nothing is sent or settled.
import { LIVE_NOTE_CODES, LIVE_NOTE_TEXT, type LiveNoteCode } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import type { LeftOutNote } from '../src/live-entries.js';
import {
  fromBalanceRaceRun,
  fromCacheRun,
  fromCrossRouteRun,
  fromFacilitatorRun,
  fromQueryRun,
  fromReplayRun,
  type LiveReportPart,
} from '../src/live-report.js';
import { judgeBurst, judgeLateReplay, type LiveNote } from '../src/live-x402-01.js';
import { judgeBalanceRace, type Live02Note } from '../src/live-x402-02.js';
import { judgeQueryVariant, type Live03Note } from '../src/live-x402-03.js';
import { judgeCrossRoute, type Live03CrossNote } from '../src/live-x402-03-cross.js';
import { judgePaidHeaders, judgeUnpaidAfterPaid, type Live04Note } from '../src/live-x402-04.js';
import type { Live05Note } from '../src/live-x402-05.js';
import { judgeFacilitatorError, judgeStandinAlwaysValid, type Live06Note } from '../src/live-x402-06.js';
import type { Live09Note } from '../src/live-x402-09.js';

const LABEL = 'local-facilitator';
const HEAD = { checkVersion: 1, settlementPath: LABEL };
// What a run carries besides its results; none of it may reach the report.
const PASS_ON = { spent: '2000', journaled: true, reason: 'zq-reason-code' };

// ---- runs built from the judges ----
const copy = (o: { wave?: 'first' | 'later'; status: number | null; paid?: boolean }) => ({
  wave: o.wave ?? 'first',
  sent: true,
  code: null,
  status: o.status,
  paid: o.paid ?? o.status === 200,
});
const burst = (copies: ReturnType<typeof copy>[]) => ({ result: judgeBurst({ ...HEAD, copies }), ...PASS_ON });
const late = (copies: ReturnType<typeof copy>[]) => ({ result: judgeLateReplay({ ...HEAD, copies }), ...PASS_ON });
const pay = (status: number | null, digest = 'digest-r') => ({
  sent: true,
  status,
  bodySha256: digest,
  bodyLength: 2,
});
const race = (first: unknown, second: unknown, settled: unknown) => ({
  result: judgeBalanceRace({ checkVersion: 2, settlementPath: LABEL, first, second, settled }),
  settled,
  ...PASS_ON,
});
const paidCopy = (digest = 'digest-p') => ({ paid: true, status: 200, bodySha256: digest, bodyLength: 31 });
const query = (variant: unknown) => ({
  result: judgeQueryVariant({
    checkVersion: 6,
    settlementPath: LABEL,
    baseline: paidCopy(),
    control: paidCopy(),
    variant,
  }),
  ...PASS_ON,
});
const cross = (c: unknown) => ({
  result: judgeCrossRoute({
    checkVersion: 6,
    settlementPath: LABEL,
    baseline: paidCopy(),
    control: paidCopy(),
    cross: c,
  }),
  ...PASS_ON,
});
const cache = (cacheControl: string, unpaid: unknown) => {
  const paid = { ...paidCopy(), cacheControl };
  return {
    paidHeaders: judgePaidHeaders({ ...HEAD, paid }),
    unpaidAfterPaid: judgeUnpaidAfterPaid({ ...HEAD, paid, unpaid }),
    ...PASS_ON,
  };
};
const fake = (status: number | null) => ({
  unpaidSent: true,
  unpaidStatus: 402,
  sent: true,
  status,
  bodySha256: 'digest-f',
  bodyLength: 2,
});
const facilitator = (always: number | null, errorStatus: number | null, asked = true) => ({
  alwaysValid: judgeStandinAlwaysValid({ checkVersion: 2, settlementPath: LABEL, fake: fake(always) }),
  facilitatorError: judgeFacilitatorError({
    checkVersion: 2,
    settlementPath: LABEL,
    error: { fake: fake(errorStatus), standinAsked: asked },
    timeout: { fake: fake(402), standinAsked: asked },
  }),
  spent: '0',
  journaled: false,
});
const NOT_SERVED = { status: 402, bodySha256: 'digest-r', bodyLength: 2 };

type Row = { name: string; convert: (run: unknown, declared: unknown) => LiveReportPart; run: unknown; want: string[] };
const ROWS: Row[] = [
  {
    name: 'X402-01 burst, one delivery',
    convert: fromReplayRun,
    run: burst([copy({ status: 200 }), ...Array(9).fill(copy({ status: 402 }))]),
    want: ['X402-01.burst found-no-problem -'],
  },
  {
    name: 'X402-01 burst, two deliveries',
    convert: fromReplayRun,
    run: burst([copy({ status: 200 }), copy({ status: 200 })]),
    want: ['X402-01.burst found-a-problem -'],
  },
  {
    name: 'X402-01 burst, no delivery',
    convert: fromReplayRun,
    run: burst([copy({ status: 402 }), copy({ status: 402 })]),
    want: ['X402-01.burst could-not-verify no-delivery'],
  },
  {
    name: 'X402-01 burst, one delivery and one marked copy',
    convert: fromReplayRun,
    run: burst([copy({ status: 200 }), { ...copy({ status: 402 }), ...{ unavailable: true } }]),
    want: ['X402-01.burst could-not-verify facilitator-unavailable'],
  },
  {
    name: 'X402-01 late replay refused',
    convert: fromReplayRun,
    run: late([copy({ status: 200 }), copy({ wave: 'later', status: 402 })]),
    want: ['X402-01.late-replay found-no-problem -'],
  },
  {
    name: 'X402-01 late replay served',
    convert: fromReplayRun,
    run: late([copy({ status: 200 }), copy({ wave: 'later', status: 200 })]),
    want: ['X402-01.late-replay found-a-problem -'],
  },
  {
    name: 'X402-01 late replay, first not paid',
    convert: fromReplayRun,
    run: late([copy({ status: 402 }), copy({ wave: 'later', status: 402 })]),
    want: ['X402-01.late-replay could-not-verify first-not-paid'],
  },
  {
    name: 'X402-02 one served and settled',
    convert: fromBalanceRaceRun,
    run: race(pay(200, 'digest-p'), pay(402), 1),
    want: ['X402-02.balance-race found-no-problem -'],
  },
  {
    name: 'X402-02 two served, one settled',
    convert: fromBalanceRaceRun,
    run: race(pay(200, 'digest-p'), pay(200, 'digest-p'), 1),
    want: ['X402-02.balance-race found-a-problem -'],
  },
  {
    name: 'X402-02 balance unclear',
    convert: fromBalanceRaceRun,
    run: race(pay(200, 'digest-p'), pay(402), null),
    want: ['X402-02.balance-race could-not-verify balance-unclear'],
  },
  {
    name: 'X402-03 query refused',
    convert: fromQueryRun,
    run: query({ sent: true, ...NOT_SERVED }),
    want: ['X402-03.query-variants found-no-problem -'],
  },
  {
    name: 'X402-03 query, other content',
    convert: fromQueryRun,
    run: query({ sent: true, status: 200, bodySha256: 'digest-q', bodyLength: 9 }),
    want: ['X402-03.query-variants found-a-problem -'],
  },
  {
    name: 'X402-03 query ignored',
    convert: fromQueryRun,
    run: query({ sent: true, status: 200, bodySha256: 'digest-p', bodyLength: 31 }),
    want: ['X402-03.query-variants could-not-verify query-ignored'],
  },
  {
    name: 'X402-03 cross-route refused',
    convert: fromCrossRouteRun,
    run: cross({ sent: true, paid: false, ...NOT_SERVED }),
    want: ['X402-03.cross-route found-no-problem -'],
  },
  {
    name: 'X402-03 cross-route accepted',
    convert: fromCrossRouteRun,
    run: cross({ sent: true, status: 200, paid: true, bodySha256: 'digest-b', bodyLength: 9 }),
    want: ['X402-03.cross-route found-a-problem -'],
  },
  {
    name: 'X402-03 cross-route, no receipt',
    convert: fromCrossRouteRun,
    run: cross({ sent: true, status: 200, paid: false, bodySha256: 'digest-b', bodyLength: 9 }),
    want: ['X402-03.cross-route could-not-verify no-receipt'],
  },
  {
    name: 'X402-04 no-store, later 402',
    convert: fromCacheRun,
    run: cache('private, no-store', { sent: true, ...NOT_SERVED }),
    want: ['X402-04.paid-headers found-no-problem -', 'X402-04.unpaid-after-paid found-no-problem -'],
  },
  {
    name: 'X402-04 public, served again',
    convert: fromCacheRun,
    run: cache('public', { sent: true, status: 200, bodySha256: 'digest-p', bodyLength: 31 }),
    want: ['X402-04.paid-headers found-a-problem -', 'X402-04.unpaid-after-paid found-a-problem -'],
  },
  {
    name: 'X402-04 no-cache, later not sent',
    convert: fromCacheRun,
    run: cache('no-cache', { sent: false, status: null, bodySha256: null, bodyLength: null }),
    want: [
      'X402-04.paid-headers could-not-verify cache-needs-review',
      'X402-04.unpaid-after-paid could-not-verify unpaid-not-sent',
    ],
  },
  {
    name: 'X402-06 refused in every mode',
    convert: fromFacilitatorRun,
    run: facilitator(402, 402),
    want: ['X402-06.standin-always-valid found-no-problem -', 'X402-06.facilitator-error found-no-problem -'],
  },
  {
    name: 'X402-06 served in every mode',
    convert: fromFacilitatorRun,
    run: facilitator(200, 200),
    want: ['X402-06.standin-always-valid found-a-problem -', 'X402-06.facilitator-error found-a-problem -'],
  },
  {
    name: 'X402-06 unclear, stand-in not asked',
    convert: fromFacilitatorRun,
    run: facilitator(500, 402, false),
    want: [
      'X402-06.standin-always-valid could-not-verify reply-unclear',
      'X402-06.facilitator-error could-not-verify standin-not-called',
    ],
  },
];
const summary = (p: LiveReportPart) => p.results.map((r) => `${r.subCheckId} ${r.outcome} ${r.note ?? '-'}`);
const FIELDS = ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'];

describe('each converter, on a run built from its judge', () => {
  it.each(ROWS)('$name', ({ convert, run, want }) => {
    const before = JSON.stringify(run);
    const p = convert(run, LABEL);
    expect(summary(p)).toEqual(want);
    expect(p.rejects).toEqual([]);
    for (const r of p.results) {
      expect(Object.keys(r).sort()).toEqual(FIELDS);
      expect(r.settlementPath).toBe(LABEL);
    }
    // Nothing the run carries besides its results reaches the output, and the run is unchanged.
    const out = JSON.stringify(p);
    for (const word of ['spent', 'journaled', 'reason', 'zq-reason-code', 'settled'])
      expect(out.includes(word), word).toBe(false);
    expect(JSON.stringify(run)).toBe(before);
  });
});

describe('labels, rejects and hostile input', () => {
  const stopped = Object.freeze({
    checkId: 'X402-02',
    checkVersion: 2,
    subCheckId: 'X402-02.balance-race',
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: null,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note: 'not-run',
  });

  it('a not-run result with no label gets the declared label', () => {
    const p = fromBalanceRaceRun({ result: stopped, ...PASS_ON }, 'own-relayer');
    expect([p.results[0]?.settlementPath, p.results[0]?.note, p.rejects]).toEqual(['own-relayer', 'not-run', []]);
  });

  it.each([
    { name: 'no declared label', declared: undefined },
    { name: 'a declared label that is not one of the four', declared: 'mainnet' },
  ])('a not-run result with no label and $name becomes a reject, as given', ({ declared }) => {
    const p = fromBalanceRaceRun({ result: stopped }, declared);
    expect(p.results).toEqual([]);
    expect(p.rejects).toEqual([stopped]);
    expect(p.rejects[0]).toBe(stopped);
  });

  it('an input-invalid result keeps its missing label and is accepted', () => {
    const refused = judgeBalanceRace(null as never);
    expect([refused.note, refused.settlementPath]).toEqual(['input-invalid', null]);
    const p = fromBalanceRaceRun({ result: refused }, LABEL);
    expect([p.results[0]?.settlementPath, p.results[0]?.note, p.rejects]).toEqual([null, 'input-invalid', []]);
  });

  it('a bad result goes to rejects and not to results; a good one beside it is kept', () => {
    const run = cache('private, no-store', { sent: true, ...NOT_SERVED });
    const bad = { ...run.unpaidAfterPaid, outcome: 'pass' };
    const p = fromCacheRun({ ...run, unpaidAfterPaid: bad }, LABEL);
    expect(summary(p)).toEqual(['X402-04.paid-headers found-no-problem -']);
    expect(p.rejects).toEqual([bad]);
  });

  it('a result from another check is a reject, not a result', () => {
    const p = fromQueryRun(race(pay(200, 'digest-p'), pay(402), 1), LABEL);
    expect([p.results.length, p.rejects.length]).toEqual([0, 1]);
  });

  const throwing = new Proxy(
    {},
    {
      get() {
        throw new Error('trap');
      },
      ownKeys() {
        throw new Error('trap');
      },
    },
  );
  it.each([
    { name: 'null', v: null },
    { name: 'a string', v: 'x' },
    { name: 'an array', v: [] },
    { name: 'a Proxy that throws on every read', v: throwing },
  ])('a run that is $name: no throw, no results, and the run itself as the one reject', ({ v }) => {
    for (const convert of [
      fromReplayRun,
      fromBalanceRaceRun,
      fromQueryRun,
      fromCrossRouteRun,
      fromCacheRun,
      fromFacilitatorRun,
    ]) {
      const p = convert(v, LABEL);
      expect(p.results).toEqual([]);
      expect(p.rejects.length).toBe(1);
      expect(p.rejects[0]).toBe(v);
    }
  });

  it('a result that throws on every read is a reject, with no throw', () => {
    const p = fromBalanceRaceRun({ result: throwing }, LABEL);
    expect(p.results.length).toBe(0);
    expect(p.rejects.length).toBe(1);
    expect(p.rejects[0]).toBe(throwing);
  });

  it('the output is frozen, down to each result and its counts', () => {
    const p = fromCacheRun(cache('private, no-store', { sent: true, ...NOT_SERVED }), LABEL);
    expect(Object.isFrozen(p) && Object.isFrozen(p.results) && Object.isFrozen(p.rejects)).toBe(true);
    for (const r of p.results) expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
  });
});

describe('note codes: the runner and core stay in step', () => {
  // Compile time: every note code any runner judge can give must be one of core's codes. If one is
  // missing, the type below is false and assigning true to it fails the typecheck.
  type RunnerNote =
    | LiveNote
    | Live02Note
    | Live03Note
    | Live03CrossNote
    | Live04Note
    | Live05Note
    | Live06Note
    | Live09Note
    | LeftOutNote;
  const inCore: [Exclude<RunnerNote, LiveNoteCode>] extends [never] ? true : false = true;
  // The same check with a made-up code must fail, which shows the check works.
  // @ts-expect-error: 'made-up-code' is not one of core's codes, so the type is false.
  const madeUpFails: [Exclude<RunnerNote | 'made-up-code', LiveNoteCode>] extends [never] ? true : false = true;

  // The runner's 36 codes: 35 copied here from the judges, and left-out from the entry builder.
  const RUNNER_CODES = [
    'not-run',
    'input-invalid',
    'no-delivery',
    'copies-unclear',
    'first-not-paid',
    'later-not-sent',
    'later-unclear',
    'payment-not-sent',
    'balance-unclear',
    'reply-unclear',
    'nothing-settled',
    'settled-not-served',
    'baseline-not-paid',
    'control-not-paid',
    'content-varies',
    'no-reply',
    'variant-not-sent',
    'query-ignored',
    'variant-unclear',
    'cross-not-sent',
    'same-content',
    'no-receipt',
    'cross-unclear',
    'cache-needs-review',
    'cache-unreadable',
    'unpaid-not-sent',
    'unpaid-2xx-different',
    'unpaid-unclear',
    'not-a-paid-route',
    'standin-not-called',
    'facilitator-unavailable',
    'served-without-settlement',
    'settlement-pending',
    'success-not-matched',
    'refusal-not-clear',
    'left-out',
  ] as const satisfies readonly RunnerNote[];

  it('the compile-time check passed (and fails for a made-up code)', () => {
    expect([inCore, madeUpFails]).toEqual([true, true]);
  });

  it("core's codes are exactly the runner's 36, the three for outside sites and its own result-unreadable, each with a sentence", () => {
    expect(new Set(RUNNER_CODES).size).toBe(36);
    // Core adds one code of its own, which no runner module gives: result-unreadable. The three for outside sites
    // are given by the outside run modules and the outside results collector, not by the loopback judges.
    const OUTSIDE_CODES = ['outside-no-query', 'working-payment-failed', 'other-part-ran'];
    expect([...LIVE_NOTE_CODES].sort()).toEqual([...RUNNER_CODES, ...OUTSIDE_CODES, 'result-unreadable'].sort());
    for (const c of LIVE_NOTE_CODES) expect(typeof LIVE_NOTE_TEXT[c], c).toBe('string');
  });
});
