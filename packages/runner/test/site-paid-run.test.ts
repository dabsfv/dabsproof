// The paid run on an outside site, with the real gate, preflight, payment step, sender and run modules against
// an HTTPS seller on 127.0.0.1 that serves both listed routes. Each test makes a throwaway buyer key at run time,
// in a temporary folder that it deletes. The gate's clock, lookup and settings are fakes, and a guard refuses any
// connection to anywhere else. The receipts are made up: no chain, no real key, wallet or facilitator, and no
// real payment.
//
// openSite is replaced by openSiteWith with those fakes, and each run module by a wrapper that records the call
// and then calls the real one.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openJournal } from '../src/journal.js';
import { readSiteAuthorisation } from '../src/site-authorisation.js';
import { type GateParts, getFromSite, type SiteTarget } from '../src/site-gate.js';
import { runSitePaidChecks, type SitePaidInput, type SitePaidRun } from '../src/site-paid-run.js';
import { type PlanChoice, planRequests } from '../src/site-plan.js';
import { collectSiteResults } from '../src/site-results.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { type LocalHttps, loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { BURST, NOW, PAID, PROOF_PATH, signedFiles } from './site-files.js';

const fake = vi.hoisted(() => {
  const f = {
    parts: null as unknown,
    opened: 0,
    target: null as unknown,
    /** Each run module call, in order. */
    order: [] as string[],
    /** Changes what a run module gives back, after the real one has run. */
    change: null as null | ((check: string, run: unknown) => unknown),
    wrap<I, R>(check: string, run: (input: I) => Promise<R>) {
      return async (input: I): Promise<R> => {
        f.order.push(check);
        const r = await run(input);
        return (f.change === null ? r : f.change(check, r)) as R;
      };
    },
  };
  return f;
});
vi.mock('../src/site-gate.js', async (original) => {
  const real = await original<typeof import('../src/site-gate.js')>();
  const openSite: typeof real.openSite = async (file, signature) => {
    fake.opened += 1;
    const opened = await real.openSiteWith(file, signature, fake.parts as GateParts);
    if (opened.ok) fake.target = opened.target;
    return opened;
  };
  return { ...real, openSite };
});
vi.mock('../src/site-x402-01-run.js', async (original) => {
  const real = await original<typeof import('../src/site-x402-01-run.js')>();
  return { ...real, runSiteReplayCheck: fake.wrap('X402-01', real.runSiteReplayCheck) };
});
vi.mock('../src/site-x402-03-run.js', async (original) => {
  const real = await original<typeof import('../src/site-x402-03-run.js')>();
  return { ...real, runSiteRouteCheck: fake.wrap('X402-03', real.runSiteRouteCheck) };
});
vi.mock('../src/site-x402-04-run.js', async (original) => {
  const real = await original<typeof import('../src/site-x402-04-run.js')>();
  return { ...real, runSiteCacheCheck: fake.wrap('X402-04', real.runSiteCacheCheck) };
});

const FIRST = '/api/paid';
const SECOND = '/api/beta';
const PAY_TO = `0x${'1'.repeat(40)}`;
const TX = `0x${'ef'.repeat(32)}`;
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const CERTIFICATE = throwawayCertificate('staging.example.com');
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const optionAt = (amount: string) => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount,
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
});
const RECEIPT = { 'PAYMENT-RESPONSE': b64({ success: true, transaction: TX, network: 'eip155:84532' }) };
const termsAt = (amount: string) => ({ 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [optionAt(amount)] }) });

interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}
/** Drop: the seller closes the connection without a reply. */
type Answer = Reply | 'drop';
const paid = (body: string): Reply => ({ status: 200, headers: { ...RECEIPT, 'Cache-Control': 'no-store' }, body });
const refused: Reply = { status: 402, headers: termsAt('1000') };

const ALL = ['X402-01', 'X402-03', 'X402-04'] as const;
/** What the seller answers to each distinct payment's first arrival, check by check. */
const SCRIPT: Readonly<Record<(typeof ALL)[number], readonly Answer[]>> = {
  // The replayed or burst payment, then the ordinary one.
  'X402-01': [paid('replay content'), paid('working content')],
  // (a) and (b) with the same content, (c) refused at the second route, then (d).
  'X402-03': [paid('first content'), paid('first content'), refused, paid('second content')],
  'X402-04': [paid('cache content')],
};
const scriptOf = (checks: readonly string[]) => ALL.filter((c) => checks.includes(c)).flatMap((c) => SCRIPT[c]);

let asked: string[];
let closers: (() => unknown)[];
let last: { result: SitePaidRun; typed: unknown; choice: PlanChoice; s: Site } | null;
beforeEach(() => {
  asked = loopbackOnly();
  closers = [];
  last = null;
  Object.assign(fake, { parts: null, opened: 0, target: null, order: [], change: null });
});
afterEach(async () => {
  try {
    if (last !== null) await checkEveryRun(last);
  } finally {
    for (const close of closers.reverse()) await close();
    vi.restoreAllMocks();
  }
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

/** For every run: the limits on payments and journal numbers, the order of the checks, and a stopped site. */
async function checkEveryRun({ result, typed, choice, s }: NonNullable<typeof last>) {
  const bound = typeof typed === 'number' && Number.isSafeInteger(typed) && typed > 0 ? typed : 0;
  // Signatures in the journal, at most the signatures made, at most the typed number.
  const lines = s.journalLines();
  expect(lines.filter((l) => l.ev === 'signed').length).toBeLessThanOrEqual(result.made);
  expect(result.made).toBeLessThanOrEqual(bound);
  // Every payment has its own journal number, within the typed number.
  const atts = lines.filter((l) => l.ev === 'intent').map((l) => l.att);
  expect(new Set(atts).size).toBe(atts.length);
  expect(atts.every((a) => typeof a === 'number' && Number.isSafeInteger(a) && a >= 0 && a < bound)).toBe(true);
  // Each run module at most once, in the plan's order; all of them when nothing ended the run early.
  expect(new Set(fake.order).size).toBe(fake.order.length);
  const read = readSiteAuthorisation(s.files.file, NOW);
  const planned = read.ok && Array.isArray(choice?.checks) ? planRequests(read.authorisation, choice) : null;
  const planOrder = planned?.ok ? planned.plan.perCheck.map((c) => c.check) : [];
  expect(fake.order).toEqual(planOrder.slice(0, fake.order.length));
  if (result.code === null) expect(fake.order).toEqual(planOrder);
  // However it ended, the site sends nothing more.
  if (fake.target !== null) {
    const after = await getFromSite(fake.target as SiteTarget, PAID);
    expect(after.ok ? 'sent' : after.code).toBe('site-stopped');
  }
  expect(Object.isFrozen(result) && Object.isFrozen(result.runs)).toBe(true);
}

type Site = Awaited<ReturnType<typeof setUp>>;

/**
 * A seller, a throwaway buyer and a journal; the gate's fakes point at the seller. The seller answers the kth
 * distinct payment's first arrival from the script, and refuses any repeat of a payment with a 402. Tests
 * change what is in state.
 */
async function setUp(change: Readonly<Record<string, unknown>> = { checks: [...ALL] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-paid-run-test-')));
  closers.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const wallet = join(home, ...walletFolderParts());
  mkdirSync(wallet, { recursive: true });
  chmodSync(wallet, 0o700);
  let key: Uint8Array;
  do key = new Uint8Array(randomBytes(32));
  while (!secp256k1.utils.isValidSecretKey(key));
  const keyHex = bytesToHex(key);
  writeFileSync(join(wallet, 'buyer.key'), `0x${keyHex}\n`, { mode: 0o600 });
  const payer = publicKeyToAddress(secp256k1.getPublicKey(key, true));
  const journalDir = join(root, 'journal');
  mkdirSync(journalDir, { mode: 0o700 });
  const opened = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-a' });
  if (!opened.ok) throw new Error(opened.reason);
  closers.push(() => opened.journal.close());

  const files = signedFiles('file', change);
  /** Every payment header received, kept in this test's memory only, and each one's arrivals. */
  const headers: string[] = [];
  const arrivals = new Map<string, number>();
  const state = {
    script: scriptOf((change.checks as readonly string[] | undefined) ?? []) as readonly Answer[],
    /** The reply to the kth distinct payment at its nth arrival. */
    answer: (k: number, n: number): Answer => (n > 0 ? refused : (state.script[k] ?? refused)),
    /** The reply to a request without payment. */
    unpaid: (_path: string): Answer => ({ status: 402, headers: termsAt('1000') }),
    proofLine: files.line,
  };
  const answer = (socket: { destroy: () => void }, res: ServerResponse, a: Answer) => {
    if (a === 'drop') socket.destroy();
    else res.writeHead(a.status, { ...a.headers }).end(a.body ?? '');
  };
  const server: LocalHttps = await startLocalHttps(CERTIFICATE, (req, res) => {
    const header = req.headers['payment-signature'];
    const path = req.url ?? '';
    if (path === PROOF_PATH) {
      res.writeHead(200).end(`${state.proofLine}\n`);
    } else if (typeof header === 'string') {
      if (!arrivals.has(header)) headers.push(header);
      const n = arrivals.get(header) ?? 0;
      arrivals.set(header, n + 1);
      answer(req.socket, res, state.answer(headers.indexOf(header), n));
    } else {
      answer(req.socket, res, state.unpaid(path));
    }
  });
  closers.push(server.close);
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  fake.parts = {
    now: () => NOW,
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: async () => ['8.8.8.8'],
      resolve6: none,
      resolveTxt: none,
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: () => ({}),
    startupFlags: () => [],
    send: (ask) =>
      sendSiteGetVia(
        { ...ask, address: '127.0.0.1' },
        { port: server.port, ca: [CERTIFICATE.cert], totalMs: 5000, idleMs: 2000 },
      ),
  } satisfies GateParts;
  const journalLines = (): Record<string, unknown>[] => {
    let text = '';
    try {
      text = readFileSync(join(journalDir, 'journal.jsonl'), 'utf8');
    } catch {
      return [];
    }
    return text
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  const base = { authorisationFile: files.file, signatureFile: files.signature, now: NOW, payer, home };
  const input = (choice: PlanChoice, typed: unknown): SitePaidInput => ({
    ...base,
    choice,
    typed,
    journal: opened.journal,
    ctx: createRunContext(),
  });
  /** The paths the seller saw, in order. */
  const seen = () => server.seen.map((x) => x.url);
  return { files, state, headers, server, input, seen, journalLines, keyHex };
}

/** One paid run, kept for the checks every run gets. */
async function run(s: Site, choice: PlanChoice, typed: unknown, input = s.input(choice, typed)) {
  const result = await runSitePaidChecks(input);
  last = { result, typed, choice, s };
  return result;
}
/** Requests the seller saw to each route and to the proof file. */
const countsOf = (s: Site) => [FIRST, SECOND, PROOF_PATH].map((p) => s.seen().filter((u) => u === p).length);
const nothingSent = (s: Site) => {
  expect([fake.opened, s.server.connections(), s.seen(), fake.order]).toEqual([0, 0, [], []]);
  expect(s.journalLines()).toEqual([]);
};

describe('the three checks', () => {
  it('all three run once each, in the plan order, with found-no-problem and seven payments', async () => {
    const s = await setUp();
    const choice = { checks: [...ALL], burst: false };
    const r = await run(s, choice, 7);
    expect([r.code, r.made]).toEqual([null, 7]);
    expect(fake.order).toEqual(['X402-01', 'X402-03', 'X402-04']);
    expect(fake.opened).toBe(1);
    expect(r.runs.replay?.burst).toBe(false);
    expect([
      r.runs.replay?.run.result.subCheckId,
      r.runs.replay?.run.result.outcome,
      r.runs.route?.crossRoute.outcome,
      r.runs.cache?.paidHeaders.outcome,
      r.runs.cache?.unpaidAfterPaid.outcome,
    ]).toEqual(['X402-01.late-replay', 'found-no-problem', 'found-no-problem', 'found-no-problem', 'found-no-problem']);
    // Exactly the plan's requests: 14 to the first route, 4 to the second and 8 for the proof.
    const read = readSiteAuthorisation(s.files.file, NOW);
    const planned = read.ok ? planRequests(read.authorisation, choice) : null;
    expect(planned?.ok && [...planned.plan.routes, planned.plan.proof]).toEqual([14, 4, 8]);
    expect(countsOf(s)).toEqual([14, 4, 8]);
    // The journal numbers: X402-01 0 and 1, X402-03 2 to 5, X402-04 6.
    expect(s.journalLines().flatMap((l) => (l.ev === 'intent' ? [l.att] : []))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // What the collector makes of it.
    const collected = collectSiteResults(r.runs);
    expect([collected.payments, collected.unreadable, collected.results.length]).toEqual([
      { count: 7, spent: '7000' },
      0,
      6,
    ]);
  });

  it('gives back only the runs, the signatures made, a code and the public facts for the bundle: no payment header, body or key', async () => {
    const s = await setUp();
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect(Object.keys(r).sort()).toEqual(['code', 'made', 'proof', 'requests', 'routes', 'runs']);
    // For the bundle: the proof's code, the preflight's facts and the gate's counts, as the unpaid bundle has them.
    expect([r.proof, r.routes.map((x) => x.code), r.requests.total]).toEqual([
      'proof-matched',
      ['as-authorised', 'as-authorised'],
      26,
    ]);
    expect(r.requests.perRoute).toEqual([
      { path: FIRST, count: 14 },
      { path: SECOND, count: 4 },
      { path: PROOF_PATH, count: 8 },
    ]);
    expect(Object.keys(r.runs).sort()).toEqual(['cache', 'replay', 'route']);
    const json = JSON.stringify(r);
    expect(s.headers.length).toBe(7);
    for (const marker of [
      ...s.headers,
      s.keyHex,
      'replay content',
      'working content',
      'cache content',
      'first content',
    ]) {
      expect(json.includes(marker)).toBe(false);
    }
  });

  it.each([
    ['X402-01', 2],
    ['X402-03', 4],
    ['X402-04', 1],
  ] as const)('%s alone, with its own number of payments, calls only its own module', async (check, typed) => {
    const s = await setUp({ checks: [check] });
    const r = await run(s, { checks: [check], burst: false }, typed);
    expect([r.code, r.made, fake.order]).toEqual([null, typed, [check]]);
  });

  it('a check that is not listed is left out, is never asked for at the gate, and does not stop the others', async () => {
    const s = await setUp({ checks: ['X402-01', 'X402-04'] });
    const r = await run(s, { checks: ['X402-01', 'X402-04'], burst: false }, 3);
    expect([r.code, r.made, fake.order]).toEqual([null, 3, ['X402-01', 'X402-04']]);
    expect(r.runs.route).toBeUndefined();
    const collected = collectSiteResults(r.runs);
    expect(collected.checks.find((c) => c.id === 'X402-03')?.rows.map((x) => x.note)).toEqual(['left-out', 'left-out']);
    // X402-04 ran after X402-01, so nothing stopped the run in between.
    expect(r.runs.cache?.paidHeaders.outcome).toBe('found-no-problem');
  });

  it('the burst with X402-01 and X402-04: the burst runs instead of the late replay, within three payments', async () => {
    const s = await setUp({ checks: ['X402-01', 'X402-04'], ...BURST });
    const r = await run(s, { checks: ['X402-01', 'X402-04'], burst: true }, 3);
    expect([r.code, r.made, fake.order]).toEqual([null, 3, ['X402-01', 'X402-04']]);
    expect([r.runs.replay?.burst, r.runs.replay?.run.result.subCheckId, r.runs.replay?.run.result.outcome]).toEqual([
      true,
      'X402-01.burst',
      'found-no-problem',
    ]);
  });
});

describe('the typed number of payments', () => {
  it.each([6, 8, '7', 7n, Number.NaN, null, undefined, -7, 0, 7.5])(
    'typed %s for a plan of 7: paid-typed, and nothing is sent at all',
    async (typed) => {
      const s = await setUp();
      const r = await run(s, { checks: [...ALL], burst: false }, typed);
      expect([r.code, r.made, r.runs]).toEqual(['paid-typed', 0, {}]);
      nothingSent(s);
      expect(asked).toEqual([]);
    },
  );
});

describe('refused by the plan before anything is sent', () => {
  it.each([
    [
      'a check that is not in the authorisation',
      { checks: ['X402-01'] },
      ['X402-01', 'X402-04'],
      false,
      3,
      'plan-check',
    ],
    ['a check listed twice', { checks: [...ALL] }, ['X402-01', 'X402-01'], false, 4, 'plan-check'],
    ['no check at all', { checks: [...ALL] }, [], false, 0, 'paid-none'],
    ['the burst with all three', { checks: [...ALL], ...BURST }, [...ALL], true, 7, 'plan-route'],
    ['the burst without both permissions', { checks: ['X402-01'] }, ['X402-01'], true, 2, 'plan-burst'],
  ] as const)('%s', async (_name, change, checks, burst, typed, code) => {
    const s = await setUp(change);
    const r = await run(s, { checks, burst }, typed);
    expect([r.code, r.made, r.runs]).toEqual([code, 0, {}]);
    nothingSent(s);
  });
});

describe('stopping', () => {
  it('the gate stops the run in X402-03: X402-04 is never called, and the runs so far are given back', async () => {
    const s = await setUp();
    // (a), the third distinct payment, gets a server error, which stops the run.
    const script = [...s.state.script];
    script[2] = { status: 500 };
    s.state.script = script;
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code, r.made, fake.order]).toEqual(['site-error', 3, ['X402-01', 'X402-03']]);
    expect([r.runs.replay === undefined, r.runs.route === undefined, r.runs.cache]).toEqual([false, false, undefined]);
    // Nothing was sent after the reply that stopped it.
    const seen = s.seen();
    expect(seen.slice(seen.lastIndexOf(FIRST) + 1)).toEqual([]);
  });

  it('a dropped connection in X402-01: X402-03 and X402-04 are never called', async () => {
    const s = await setUp();
    s.state.answer = (k, n) => (k === 0 && n === 0 ? 'drop' : refused);
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code === null, r.made, fake.order]).toEqual([false, 1, ['X402-01']]);
    expect([r.runs.route, r.runs.cache]).toEqual([undefined, undefined]);
  });

  it('a check that ends could-not-verify without a stop does not stop the others', async () => {
    const s = await setUp();
    // X402-01's ordinary payment is refused: working-payment-failed, and the run is still open.
    const script = [...s.state.script];
    script[1] = refused;
    s.state.script = script;
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code, r.made, fake.order]).toEqual([null, 7, [...ALL]]);
    expect([r.runs.replay?.run.result.outcome, r.runs.replay?.run.result.note]).toEqual([
      'could-not-verify',
      'working-payment-failed',
    ]);
    expect(r.runs.cache?.paidHeaders.outcome).toBe('found-no-problem');
  });

  it('X402-03 not applicable (the routes differ in price): no payment for it, and X402-04 still runs', async () => {
    const s = await setUp();
    s.state.unpaid = (path) => ({ status: 402, headers: termsAt(path === SECOND ? '2000' : '1000') });
    s.state.script = scriptOf(['X402-01', 'X402-04']);
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code, r.made, fake.order]).toEqual([null, 3, [...ALL]]);
    expect([r.runs.route?.crossRoute.outcome, r.runs.route?.signed]).toEqual(['not-applicable', 0]);
    expect(r.runs.cache?.paidHeaders.outcome).toBe('found-no-problem');
  });

  it('a check refused for the request limit ends the run, which the paid run stops itself', async () => {
    const s = await setUp();
    fake.change = (check, r) => (check === 'X402-01' ? { ...(r as object), reason: 'run-request-limit' } : r);
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code, r.made, fake.order]).toEqual(['run-request-limit', 2, ['X402-01']]);
  });

  it('a preflight refusal: no check is called and nothing is paid', async () => {
    const s = await setUp();
    s.state.unpaid = (path) => (path === SECOND ? { status: 200, body: 'free' } : refused);
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code, r.made, r.runs, fake.order]).toEqual(['preflight-open', 0, {}, []]);
    expect(s.seen()).toEqual([PROOF_PATH, FIRST, SECOND]);
    expect(s.journalLines()).toEqual([]);
  });

  it('a proof that does not match: the gate refuses, and only the proof file was asked for', async () => {
    const s = await setUp();
    s.state.proofLine = 'site-authorisation-v1 file-sha256=0 key-sha256=0';
    const r = await run(s, { checks: [...ALL], burst: false }, 7);
    expect([r.code === null, r.made, r.runs, fake.order, fake.target]).toEqual([false, 0, {}, [], null]);
    expect(s.seen()).toEqual([PROOF_PATH]);
  });
});

describe('input of the wrong shape', () => {
  const ok = { checks: [...ALL], burst: false };
  it.each([
    ['an authorisation that is not bytes', { authorisationFile: 'text' }],
    ['a signature that is not bytes', { signatureFile: null }],
    ['no choice', { choice: null }],
    ['checks that are not a list', { choice: { checks: 'X402-01', burst: false } }],
    ['a burst that is not true or false', { choice: { checks: [...ALL], burst: 'yes' } }],
  ])('%s: paid-input, and nothing is sent', async (_name, wrong) => {
    const s = await setUp();
    const r = await run(s, ok, 7, { ...s.input(ok, 7), ...wrong } as unknown as SitePaidInput);
    expect([r.code, r.made, r.runs]).toEqual(['paid-input', 0, {}]);
    nothingSent(s);
  });

  it('a field that throws when read: run-failed, and nothing is sent', async () => {
    const s = await setUp();
    const input = Object.defineProperty({ ...s.input(ok, 7) }, 'typed', {
      enumerable: true,
      get: () => {
        throw new Error('zqThrowMarker');
      },
    });
    const r = await run(s, ok, 7, input);
    expect([r.code, r.made, r.runs]).toEqual(['run-failed', 0, {}]);
    nothingSent(s);
  });
});
