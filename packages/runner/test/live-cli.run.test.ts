// The live script's run: runLiveCli, the internal runPreparedEntries and liveRunEntries, and the race
// reader. Every entry run here is a stand-in that sends nothing, or a left-out entry, which sends nothing;
// the race reader is given a stand-in sender. No real check entry is ever started. The one test that goes
// through runLiveCli is refused after its journals open, with fetch replaced and sockets watched.
// Addresses are made up here; no key, signature or nonce is used.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '@dabsproof/brand';
import { buildLiveReportDocument, LIVE_NOTE_TEXT, ReportJsonSchema, renderHtml } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RequestBudget } from '../src/budget.js';
import { FUND_SELECTORS, FUND_USDC_ADDRESS } from '../src/fund.js';
import {
  type LiveArgs,
  type LivePrepared,
  type LiveRunDeps,
  liveRunEntries,
  parseLiveArgs,
  type RaceReader,
  raceReader,
  refusal,
  runLiveCli,
  runPreparedEntries,
} from '../src/live-cli.js';
import { LIVE_PAYMENT_NAMES, leftOutResults } from '../src/live-entries.js';
import type { LiveRunEntry } from '../src/live-run-all.js';

// Every journal the journal step opens, so a test can see that each was closed.
const opened = vi.hoisted(() => [] as { append: (e: unknown) => { ok: boolean; reason?: string } }[]);
vi.mock('../src/journal.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/journal.js')>();
  return {
    ...real,
    openJournal: (input: Parameters<typeof real.openJournal>[0]) => {
      const r = real.openJournal(input);
      if (r.ok) opened.push(r.journal as never);
      return r;
    },
  };
});

const LABEL = 'local-facilitator';
const PAYER = `0x${'c3'.repeat(20)}`;
const PAYEE = `0x${'a1'.repeat(20)}`;
const RACE_PAYER = `0x${'d4'.repeat(20)}`;
const VALID = [
  '--local',
  '--target',
  'http://127.0.0.1:4319',
  '--settlement',
  LABEL,
  '--format',
  'json',
  '--home',
  '/nowhere/home',
  '--payer',
  PAYER,
  '--payee',
  PAYEE,
  '--route',
  '/api/paid',
  '--cross-route',
  '/api/beta',
  '--journal',
  '/nowhere/journals',
  '--max-price',
  '1000',
  '--max-spend',
  '20000',
];
const RACE = ['--race-home', '/nowhere/home-b', '--race-payer', RACE_PAYER, '--chain', 'http://127.0.0.1:18558'];

const parsed = (list: readonly string[]): LiveArgs => {
  const r = parseLiveArgs([...list]);
  if (!r.ok) throw new Error(r.code);
  return r.args;
};
const withFormat = (format: string, extra: readonly string[] = []): LiveArgs => {
  const list = [...VALID, ...extra];
  list[list.indexOf('--format') + 1] = format;
  return parsed(list);
};

const T0 = 1_700_000_000;
const runDeps = { clock: () => T0, random: (n: number) => new Uint8Array(n).fill(0xab), sleep: async () => {} };

/** A stand-in prepared run: eleven journals that take anything, and a close that is watched. */
function stubPrepared() {
  const close = vi.fn();
  const journals = Object.fromEntries(LIVE_PAYMENT_NAMES.map((n) => [n, { append: () => ({ ok: true }) }]));
  return { ok: true, run: `live-${T0}-abababab`, journals, close } as unknown as LivePrepared & {
    close: ReturnType<typeof vi.fn>;
  };
}

/** A stand-in reader: answers the chain id question as told, and counts what it was asked. */
function stubReader(matches: boolean) {
  const calls = { chainId: 0, balance: 0 };
  const reader: RaceReader = {
    chainIdMatches: async () => {
      calls.chainId += 1;
      return matches;
    },
    readBalance: async () => {
      calls.balance += 1;
      return null;
    },
    readings: () => calls.chainId + calls.balance,
  };
  return { reader, calls };
}

const versionOf = (id: string) => {
  const e = getCheck(id);
  if (e === undefined || !('version' in e)) throw new Error(id);
  return e.version;
};
/** A valid live row for X402-04's paid-headers sub-check. */
const row = (outcome: 'found-no-problem' | 'found-a-problem') => ({
  checkId: 'X402-04',
  checkVersion: versionOf('X402-04'),
  subCheckId: 'X402-04.paid-headers',
  outcome,
  verifiedBy: 'run' as const,
  settlementPath: LABEL,
  counts: { copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 },
  note: null,
});
/** A stand-in entry: takes `slots` request slots from its own budget, sends nothing, and gives the rows. */
const standIn = (checkId: string, rows: unknown[], slots = 0): LiveRunEntry => ({
  checkId,
  declaredLabel: LABEL,
  start: async ({ budget }) => {
    for (let i = 0; i < slots; i++) {
      const s = budget.begin('/api/paid');
      if (s.ok) s.release();
    }
    return { run: null, convert: () => ({ results: rows as never, rejects: [] }) };
  },
});
/** The JSON report, checked against core's schema, with the fields these tests read. */
type LiveJson = {
  kind: string;
  exitCode: number;
  requestsCounted: number | null;
  coverage: string;
  checks: { checkId: string; results: { subCheckId: string; noteCode: string | null }[] }[];
};
const jsonOf = (stdout: string): LiveJson => {
  const value: unknown = JSON.parse(stdout);
  if (!ReportJsonSchema.safeParse(value).success) throw new Error('report JSON does not match the schema');
  return value as LiveJson;
};
const SECRET_LIKE = [/0x[0-9a-fA-F]{40}/, /[0-9a-fA-F]{64}/, /\/nowhere/, /\/Users\//, /\/home\//];
/** The five entities the HTML page writes, turned back into their characters (&amp; last). */
const decode = (s: string) =>
  s
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
/** The page checks of core's html test: nothing loaded, and exactly one style element. */
const pageProblems = (html: string) => [
  ...['<script', '<link', '<img', 'src=', 'href='].filter((t) => html.toLowerCase().includes(t)),
  ...(html.match(/<style>/g)?.length === 1 ? [] : ['style elements']),
];

describe('liveRunEntries: which checks are left out', () => {
  it('no race trio: X402-02 left out, the chain never asked, X402-06 appended last', async () => {
    const built = await liveRunEntries(parsed(VALID), stubPrepared(), runDeps, null);
    if (!built.ok) throw new Error(built.code);
    expect(built.entries.map((e) => e.checkId)).toEqual(['X402-01', 'X402-02', 'X402-03', 'X402-04', 'X402-06']);
    expect(built.leftOut).toEqual(['X402-02', 'X402-06']);
    expect(built.entries.every((e) => e.declaredLabel === LABEL)).toBe(true);
  });

  it('a chain that does not answer 84532: X402-02 left out, no balance read, and its entry sends nothing', async () => {
    const { reader, calls } = stubReader(false);
    const built = await liveRunEntries(parsed([...VALID, ...RACE]), stubPrepared(), runDeps, reader);
    if (!built.ok) throw new Error(built.code);
    expect(built.leftOut).toEqual(['X402-02', 'X402-06']);
    const entry = built.entries.find((e) => e.checkId === 'X402-02');
    const pair = (await entry?.start({ checkId: 'X402-02', budget: {} as RequestBudget })) as { run: unknown };
    expect(pair.run).toEqual(leftOutResults('X402-02', LABEL));
    expect(calls).toEqual({ chainId: 1, balance: 0 });
  });

  it('a chain that answers 84532: X402-02 is run, so only X402-06 is left out', async () => {
    const { reader, calls } = stubReader(true);
    const built = await liveRunEntries(parsed([...VALID, ...RACE]), stubPrepared(), runDeps, reader);
    if (!built.ok) throw new Error(built.code);
    expect(built.leftOut).toEqual(['X402-06']);
    expect(calls).toEqual({ chainId: 1, balance: 0 });
  });

  it('X402-02 left out by the caller: the chain is not asked even with the race trio', async () => {
    const { reader, calls } = stubReader(true);
    const args = parsed([...VALID, ...RACE, '--leave-out', 'X402-02']);
    const built = await liveRunEntries(args, stubPrepared(), runDeps, reader);
    if (!built.ok) throw new Error(built.code);
    expect([built.leftOut, calls.chainId]).toEqual([['X402-02', 'X402-06'], 0]);
  });

  it.each(['X402-01', 'X402-03', 'X402-04'])('%s left out: its entry gives its left-out rows only', async (c) => {
    const built = await liveRunEntries(parsed([...VALID, '--leave-out', c]), stubPrepared(), runDeps, null);
    if (!built.ok) throw new Error(built.code);
    expect(built.leftOut).toEqual(['X402-02', c, 'X402-06'].sort());
    const pair = (await built.entries.find((e) => e.checkId === c)?.start({ checkId: c, budget: {} as never })) as {
      run: { results: { note: string; outcome: string; counts: Record<string, number> }[] };
    };
    expect(pair.run).toEqual(leftOutResults(c, LABEL));
    expect(pair.run.results.length > 0).toBe(true);
    for (const r of pair.run.results) {
      expect([r.outcome, r.note, Object.values(r.counts).every((n) => n === 0)]).toEqual([
        'could-not-verify',
        'left-out',
        true,
      ]);
    }
  });

  it('an entry that cannot be built is one code, entries-not-built', async () => {
    const built = await liveRunEntries(parsed(VALID), stubPrepared(), { ...runDeps, sleep: undefined as never }, null);
    expect(built).toEqual({ ok: false, code: 'entries-not-built' });
  });
});

describe('runPreparedEntries: the report', () => {
  it('X402-02 and X402-06 left out show as their left-out rows, and the run exits 2', async () => {
    const built = await liveRunEntries(parsed(VALID), stubPrepared(), runDeps, null);
    if (!built.ok) throw new Error(built.code);
    // Only the two left-out entries are run: neither sends anything.
    const leftOnly = built.entries.filter((e) => e.checkId === 'X402-02' || e.checkId === 'X402-06');
    const out = await runPreparedEntries(withFormat('json'), stubPrepared(), leftOnly);
    const json = jsonOf(out.stdout);
    expect([out.exitCode, json.exitCode, out.stderr]).toEqual([2, 2, '']);
    const want = [...leftOutResults('X402-02', LABEL).results, ...leftOutResults('X402-06', LABEL).results];
    const got = json.checks.flatMap((c) => c.results.map((r) => ({ id: r.subCheckId, code: r.noteCode })));
    expect(got).toEqual(want.map((r) => ({ id: r.subCheckId, code: 'left-out' })));
    expect(json.checks.map((c) => c.checkId)).toEqual(['X402-02', 'X402-06']);
  });

  it('exit code 0 with only found-no-problem rows, 1 with a problem, 2 with a left-out row', async () => {
    const run = (rows: unknown[]) => runPreparedEntries(withFormat('json'), stubPrepared(), [standIn('X402-04', rows)]);
    expect((await run([row('found-no-problem')])).exitCode).toBe(0);
    expect((await run([row('found-a-problem')])).exitCode).toBe(1);
    expect((await run([...leftOutResults('X402-04', LABEL).results])).exitCode).toBe(2);
  });

  it('a left-out check alongside a clean one still exits 2, never 0', async () => {
    const built = await liveRunEntries(parsed(VALID), stubPrepared(), runDeps, null);
    if (!built.ok) throw new Error(built.code);
    const six = built.entries.filter((e) => e.checkId === 'X402-06');
    const entries = [standIn('X402-04', [row('found-no-problem')]), ...six];
    expect((await runPreparedEntries(withFormat('json'), stubPrepared(), entries)).exitCode).toBe(2);
  });

  it.each(['terminal', 'markdown', 'json', 'html'])(
    'the %s format: stdout is the report only, stderr empty',
    async (f) => {
      const out = await runPreparedEntries(withFormat(f), stubPrepared(), [
        standIn('X402-04', [row('found-no-problem')]),
      ]);
      expect([out.stderr, out.exitCode]).toEqual(['', 0]);
      // The coverage line, as the JSON report gives it, ends the terminal and markdown reports.
      const json = await runPreparedEntries(withFormat('json'), stubPrepared(), [
        standIn('X402-04', [row('found-no-problem')]),
      ]);
      const coverage = jsonOf(json.stdout).coverage;
      expect(coverage.length > 0).toBe(true);
      if (f === 'json') expect(jsonOf(out.stdout).kind).toBe('live-report');
      else if (f === 'html') expect(decode(out.stdout).endsWith(`<p>${coverage}</p>\n</body>\n</html>\n`)).toBe(true);
      else expect(out.stdout.endsWith(`${coverage}\n`)).toBe(true);
      expect(out.stdout.includes('127.0.0.1:4319')).toBe(true);
    },
  );

  it('the html format is the page renderHtml makes from the same document', async () => {
    const entries = () => [standIn('X402-04', [row('found-a-problem')], 2)];
    const out = await runPreparedEntries(withFormat('html'), stubPrepared(), entries());
    const json = jsonOf((await runPreparedEntries(withFormat('json'), stubPrepared(), entries())).stdout);
    const doc = buildLiveReportDocument(
      brand.productName,
      '127.0.0.1:4319',
      [row('found-a-problem')] as Parameters<typeof buildLiveReportDocument>[2],
      json.requestsCounted ?? undefined,
    );
    expect([out.stderr, out.exitCode]).toEqual(['', 1]);
    expect(out.stdout).toBe(renderHtml(doc));
    expect(pageProblems(out.stdout)).toEqual([]);
  });

  it('the requests counted equals the figure printed, in every format', async () => {
    const END = 'This is an upper bound on the requests that were sent.';
    for (const f of ['terminal', 'markdown', 'json', 'html']) {
      const entries = [standIn('X402-04', [row('found-no-problem')], 3), standIn('X402-01', [], 2)];
      const out = await runPreparedEntries(withFormat(f), stubPrepared(), entries);
      // The page holds the same line as an element of its own.
      const end = f === 'html' ? `${END}</p>` : END;
      if (f === 'json') expect(jsonOf(out.stdout).requestsCounted).toBe(5);
      else {
        const lines = out.stdout.split('\n').filter((l) => l.endsWith(end));
        expect(lines.length).toBe(1);
        expect(lines[0]?.endsWith(` 5. ${end}`)).toBe(true);
      }
    }
  });

  it('closes the journals once on success, and once when an entry throws', async () => {
    const good = stubPrepared();
    await runPreparedEntries(withFormat('json'), good, [standIn('X402-04', [row('found-no-problem')])]);
    const bad = stubPrepared();
    const throwing: LiveRunEntry = {
      checkId: 'X402-04',
      declaredLabel: LABEL,
      start: async () => {
        throw new Error('x');
      },
    };
    const out = await runPreparedEntries(withFormat('json'), bad, [throwing]);
    expect([good.close.mock.calls.length, bad.close.mock.calls.length, out.exitCode]).toEqual([1, 1, 2]);
  });

  it('shows nothing secret-like: no address, 64-hex value, home folder or journal path', async () => {
    const built = await liveRunEntries(parsed([...VALID, ...RACE]), stubPrepared(), runDeps, stubReader(false).reader);
    if (!built.ok) throw new Error(built.code);
    const leftOnly = built.entries.filter((e) => e.checkId === 'X402-02' || e.checkId === 'X402-06');
    for (const f of ['terminal', 'markdown', 'json', 'html']) {
      const out = await runPreparedEntries(withFormat(f, RACE), stubPrepared(), [
        ...leftOnly,
        standIn('X402-04', [row('found-a-problem')], 1),
      ]);
      const text = `${out.stdout}\n${out.stderr}`;
      const all = f === 'html' ? decode(text) : text;
      expect(SECRET_LIKE.filter((re) => re.test(all)).map(String)).toEqual([]);
      expect(all.includes(LIVE_NOTE_TEXT['left-out'])).toBe(true);
    }
  });
});

describe('raceReader: the chain id first, then balances, through the given sender', () => {
  /** A stand-in sender: takes a slot from the budget as send.ts does, and answers from the given table. */
  function stubSender(chainId: string, balance: string) {
    const asked: { route: string; path: string; body: { id: number; method: string; params: unknown[] } }[] = [];
    const send = (async (_t: unknown, budget: RequestBudget, route: string, path: string, body: never) => {
      const slot = budget.begin(route);
      if (!slot.ok) return slot;
      try {
        const b = body as { id: number; method: string; params: unknown[] };
        asked.push({ route, path, body: b });
        const result = b.method === 'eth_chainId' ? chainId : balance;
        const text = JSON.stringify({ jsonrpc: '2.0', id: b.id, result });
        return { ok: true, status: 200, headers: {}, body: new TextEncoder().encode(text) };
      } finally {
        slot.release();
      }
    }) as never;
    return { send, asked };
  }
  const chain = parsed([...VALID, ...RACE]).race?.chain;
  if (chain === undefined) throw new Error('no chain');
  const BALANCE = `0x${'0'.repeat(61)}3e8`;

  it('chain id 84532: the balance of the race payer in test USDC, read on its own route', async () => {
    const { send, asked } = stubSender('0x14a34', BALANCE);
    const r = raceReader(chain, RACE_PAYER, send);
    expect(await r.readBalance()).toBe(null);
    expect(await r.chainIdMatches()).toBe(true);
    expect(await r.readBalance()).toBe(1000n);
    expect(asked.map((a) => a.body.method)).toEqual(['eth_chainId', 'eth_call']);
    expect(asked.every((a) => a.route === 'race-balance' && a.path === '/')).toBe(true);
    expect(asked[1]?.body.params).toEqual([
      { to: FUND_USDC_ADDRESS, data: `${FUND_SELECTORS.balanceOf}${'0'.repeat(24)}${'d4'.repeat(20)}` },
      'latest',
    ]);
  });

  it('any other chain id: no balance is ever read, and asking again sends nothing more', async () => {
    const { send, asked } = stubSender('0x1', BALANCE);
    const r = raceReader(chain, RACE_PAYER, send);
    expect([await r.chainIdMatches(), await r.chainIdMatches(), await r.readBalance()]).toEqual([false, false, null]);
    expect([asked.length, r.readings()]).toEqual([1, 1]);
  });

  it('its own budget of 20 readings: the chain id and 19 balances, then null', async () => {
    const { send } = stubSender('0x14a34', BALANCE);
    const r = raceReader(chain, RACE_PAYER, send);
    await r.chainIdMatches();
    const got: (bigint | null)[] = [];
    for (let i = 0; i < 25; i++) got.push(await r.readBalance());
    expect([got.filter((v) => v === 1000n).length, got.slice(19).every((v) => v === null), r.readings()]).toEqual([
      19,
      true,
      20,
    ]);
  });

  it('a reply that is not a 32-byte word, or answers another id, is null', async () => {
    const short = raceReader(chain, RACE_PAYER, stubSender('0x14a34', '0x3e8').send);
    await short.chainIdMatches();
    expect(await short.readBalance()).toBe(null);
    const wrongId = (async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: new TextEncoder().encode(JSON.stringify({ id: 99, result: '0x14a34' })),
    })) as never;
    expect(await raceReader(chain, RACE_PAYER, wrongId).chainIdMatches()).toBe(false);
  });
});

// ---- runLiveCli itself, refused, on temporary folders ----

const PREFIX = 'live-cli-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const UID = typeof process.getuid === 'function' ? process.getuid() : -1;
const folders: LiveRunDeps['folders'] = {
  look: (p) => {
    const s = lstatSync(p, { throwIfNoEntry: false });
    return s === undefined
      ? null
      : { isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink(), uid: s.uid, mode: s.mode };
  },
  make: (p) => mkdirSync(p),
  setMode: (p, m) => chmodSync(p, m),
};

describe('runLiveCli: refusals', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    opened.length = 0;
  });

  it('an argument refusal is the existing refusal output, and opens no journal', async () => {
    const out = await runLiveCli(VALID.slice(1), { repoRoot: REPO, uid: UID, folders, ...runDeps });
    expect([out, opened.length]).toEqual([refusal('local-flag-required'), 0]);
  });

  it('refused after the journals opened: entries-not-built, every journal closed, and nothing sent', async () => {
    const fetchCalled = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetchCalled);
    const connect = vi.spyOn(Socket.prototype, 'connect');
    const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
    try {
      const journals = join(root, 'journals');
      mkdirSync(journals);
      chmodSync(journals, 0o700);
      const list = [...VALID];
      list[list.indexOf('--journal') + 1] = journals;
      // No sleep function: the builder refuses, after the journal step has opened all eleven journals.
      const deps = { repoRoot: REPO, uid: UID, folders, clock: runDeps.clock, random: runDeps.random } as never;
      const out = await runLiveCli(list, deps);
      expect(out).toEqual(refusal('entries-not-built'));
      expect(out.stderr.includes(root)).toBe(false);
      expect(opened.length).toBe(LIVE_PAYMENT_NAMES.length);
      for (const j of opened) {
        expect(j.append({ ev: 'refused', att: 0, t: T0, reason: 'x' })).toEqual({
          ok: false,
          reason: 'journal-write-failed',
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(fetchCalled).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});
