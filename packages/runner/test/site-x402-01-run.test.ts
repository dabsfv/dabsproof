// The outside X402-01 run module, with the real payment step and sender against an HTTPS seller on 127.0.0.1.
// Each test makes a throwaway buyer key at run time, in a temporary folder that it deletes. The gate's clock,
// lookup and settings are fakes, and a guard refuses any connection to anywhere else. No real key, wallet or
// facilitator.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { createRunContext, FACILITATOR_UNAVAILABLE, LiveCheckResultSchema, SETTLEMENT_PENDING } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openJournal } from '../src/journal.js';
import { readSiteAuthorisation } from '../src/site-authorisation.js';
import { getFromSite, openSiteWith, requestsSent, type SiteTarget, stopSite } from '../src/site-gate.js';
import type { SiteCopyResult } from '../src/site-pay.js';
import { planRequests } from '../src/site-plan.js';
import { preflightSite } from '../src/site-preflight.js';
import { collectSiteResults } from '../src/site-results.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { copiesOf, runSiteReplayCheck, type SiteReplayRun } from '../src/site-x402-01-run.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { BURST, NOW, PROOF_PATH, signedFiles } from './site-files.js';

// The gate as it is, except that a test can change one field of the authorisation it gives the module. The
// file reader refuses burstAllowed without facilitatorPermission, so this is the only way to try that pair.
const gate = vi.hoisted(() => ({ change: null as Readonly<Record<string, unknown>> | null }));
vi.mock('../src/site-gate.js', async (original) => {
  const real = await original<typeof import('../src/site-gate.js')>();
  return {
    ...real,
    authorisationOf: (target: Parameters<typeof real.authorisationOf>[0]) => {
      const a = real.authorisationOf(target);
      return gate.change === null || 'ok' in a ? a : { ...a, ...gate.change };
    },
  };
});

const ROUTE = '/api/paid';
const PAY_TO = `0x${'1'.repeat(40)}`;
const TX = `0x${'ef'.repeat(32)}`;
const VERSION = 1;
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const CERTIFICATE = throwawayCertificate('staging.example.com');
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const OPTION = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
const RECEIPT = { 'PAYMENT-RESPONSE': b64({ success: true, transaction: TX, network: 'eip155:84532' }) };
const TERMS = { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [OPTION] }) };

interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}
/** Drop: the seller closes the connection without a reply. */
type Answer = Reply | 'drop';
const paid = (body: string): Reply => ({ status: 200, headers: RECEIPT, body });
const refused: Reply = { status: 402, headers: TERMS };

let asked: string[];
let closers: (() => unknown)[];
beforeEach(() => {
  asked = loopbackOnly();
  closers = [];
  gate.change = null;
});
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  vi.restoreAllMocks();
  gate.change = null;
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

/**
 * An open site after its preflight, a seller, a throwaway buyer and a journal. The seller answers payment k (0
 * for the replayed or burst one, 1 for the ordinary one) at its nth arrival. By default the first arrival of
 * payment 0 is paid, any repeat of it is refused, and payment 1 is paid. Tests change what is in state.
 */
async function setUp(change: Readonly<Record<string, unknown>> = { checks: ['X402-01'] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-x402-01-test-')));
  closers.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const wallet = join(home, ...walletFolderParts());
  mkdirSync(wallet, { recursive: true });
  chmodSync(wallet, 0o700);
  let key: Uint8Array;
  do key = new Uint8Array(randomBytes(32));
  while (!secp256k1.utils.isValidSecretKey(key));
  writeFileSync(join(wallet, 'buyer.key'), `0x${bytesToHex(key)}\n`, { mode: 0o600 });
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
    now: NOW,
    answer: (k: number, n: number): Answer => (k === 0 ? (n === 0 ? paid('content') : refused) : paid('working')),
    /** Called as each paid reply is about to go. */
    onPaid: () => {},
  };
  const answer = (socket: { destroy: () => void }, res: ServerResponse, a: Answer) => {
    if (a === 'drop') socket.destroy();
    else res.writeHead(a.status, { ...a.headers }).end(a.body ?? '');
  };
  const server = await startLocalHttps(CERTIFICATE, (req, res) => {
    const header = req.headers['payment-signature'];
    if (req.url === PROOF_PATH) {
      res.writeHead(200).end(`${files.line}\n`);
    } else if (typeof header === 'string') {
      if (!arrivals.has(header)) headers.push(header);
      const n = arrivals.get(header) ?? 0;
      arrivals.set(header, n + 1);
      state.onPaid();
      answer(req.socket, res, state.answer(headers.indexOf(header), n));
    } else {
      res.writeHead(402, TERMS).end();
    }
  });
  closers.push(server.close);
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  const site = await openSiteWith(files.file, files.signature, {
    now: () => state.now,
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
  });
  if (!site.ok) throw new Error(site.code);
  const { target } = site;
  expect((await preflightSite(site, { checks: [], burst: false })).ok).toBe(true);
  const input = {
    target,
    payer,
    home,
    journal: opened.journal,
    att: 0,
    ctx: createRunContext(),
    checkVersion: VERSION,
    burst: false,
  };
  const journalText = () => {
    try {
      return readFileSync(join(journalDir, 'journal.jsonl'), 'utf8');
    } catch {
      return '';
    }
  };
  const seenBefore = server.seen.length;
  /** The paths the seller saw since the preflight. */
  const sentSince = () => server.seen.slice(seenBefore).map((x) => x.url);
  return { target, state, headers, arrivals, server, input, files, journalText, sentSince };
}

/** The row's outcome and note, after it passes core's own schema and carries the label and its sub-check. */
function outcome(r: SiteReplayRun, sub: 'X402-01.late-replay' | 'X402-01.burst') {
  expect(LiveCheckResultSchema.parse(r.result)).toEqual(r.result);
  expect([r.result.settlementPath, r.result.subCheckId]).toEqual(['seller-facilitator', sub]);
  return [r.result.outcome, r.result.note];
}
const LATE = 'X402-01.late-replay';
const BURST_SUB = 'X402-01.burst';
const next = async (target: SiteTarget) => {
  const reply = await getFromSite(target, 'https://staging.example.com/api/beta');
  return reply.ok ? 'ok' : reply.code;
};
const times = <T>(n: number, value: T): T[] => Array.from({ length: n }, () => value);
/** The replayed payment: its terms, the proof, the first copy and the later copy. Then the ordinary one. */
const REPLAYED = [ROUTE, PROOF_PATH, ROUTE, ROUTE];
const BURSTED = [ROUTE, PROOF_PATH, ...times(10, ROUTE)];
const ORDINARY = [ROUTE, PROOF_PATH, ROUTE];
const plannedFor = (s: Awaited<ReturnType<typeof setUp>>, burst: boolean) => {
  const read = readSiteAuthorisation(s.files.file, NOW);
  if (!read.ok) throw new Error(read.code);
  const planned = planRequests(read.authorisation, { checks: ['X402-01'], burst });
  if (!planned.ok) throw new Error(planned.code);
  return planned.plan;
};
const sentPerRoute = (s: Awaited<ReturnType<typeof setUp>>) => [
  requestsSent(s.target, ROUTE),
  requestsSent(s.target, '/api/beta'),
  requestsSent(s.target, PROOF_PATH),
  requestsSent(s.target),
];

describe('late replay', () => {
  it('found no problem: the later copy is refused, and the ordinary payment is paid; the plan’s X402-01 row', async () => {
    const s = await setUp();
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.values, r.signed, r.reason]).toEqual([
      ['found-no-problem', null],
      ['1000', '1000'],
      2,
      null,
    ]);
    expect(r.result.counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 });
    expect([s.sentSince(), s.headers.length]).toEqual([[...REPLAYED, ...ORDINARY], 2]);
    const plan = plannedFor(s, false);
    expect([plan.routes, plan.proof, plan.total, plan.perCheck]).toEqual([
      [6, 1],
      3,
      10,
      [{ check: 'X402-01', payments: 2 }],
    ]);
    expect(sentPerRoute(s)).toEqual([...plan.routes, plan.proof, plan.total]);
    await new Promise((done) => setTimeout(done, 60));
    expect(s.headers.length).toBe(2);
  });
  it('found a problem: the later copy is answered with content, and there is no ordinary payment', async () => {
    const s = await setUp();
    s.state.answer = (k, n) => (k === 0 ? paid(n === 0 ? 'content' : 'content again') : paid('working'));
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.signed]).toEqual([['found-a-problem', null], 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([REPLAYED, 1]);
  });
  it('the first copy is paid but the later copy is not sent: later-not-sent, and no ordinary payment', async () => {
    const s = await setUp();
    // The gate's clock passes the payment's expiry while the first reply is on its way, so no later copy goes.
    s.state.onPaid = () => {
      s.state.now = NOW + 600;
    };
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.signed]).toEqual([['could-not-verify', 'later-not-sent'], 1]);
    expect([s.sentSince(), s.headers.length, s.arrivals.get(s.headers[0] ?? '')]).toEqual([
      [ROUTE, PROOF_PATH, ROUTE],
      1,
      1,
    ]);
  });
});

describe('burst', () => {
  it('found no problem: one copy delivered, nine refused, and the ordinary payment is paid; the plan’s burst row', async () => {
    const s = await setUp({ checks: ['X402-01'], ...BURST });
    const r = await runSiteReplayCheck({ ...s.input, burst: true });
    expect([outcome(r, BURST_SUB), r.signed, r.reason]).toEqual([['found-no-problem', null], 2, null]);
    expect(r.result.counts).toEqual({ copies: 10, sent: 10, delivered: 1, refused: 9, unclear: 0 });
    expect([s.sentSince(), s.headers.length]).toEqual([[...BURSTED, ...ORDINARY], 2]);
    const plan = plannedFor(s, true);
    expect([plan.routes, plan.proof, plan.total, plan.perCheck]).toEqual([
      [14, 1],
      3,
      18,
      [{ check: 'X402-01', payments: 2 }],
    ]);
    expect(sentPerRoute(s)).toEqual([...plan.routes, plan.proof, plan.total]);
  });
  it('found a problem: two copies delivered, and there is no ordinary payment', async () => {
    const s = await setUp({ checks: ['X402-01'], ...BURST });
    s.state.answer = (k, n) => (k === 0 && n < 2 ? paid('content') : refused);
    const r = await runSiteReplayCheck({ ...s.input, burst: true });
    expect([outcome(r, BURST_SUB), r.signed]).toEqual([['found-a-problem', null], 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([BURSTED, 1]);
  });
  it('the ordinary payment after a burst that found no problem is refused: working-payment-failed', async () => {
    const s = await setUp({ checks: ['X402-01'], ...BURST });
    s.state.answer = (k, n) => (k === 0 && n === 0 ? paid('content') : refused);
    const r = await runSiteReplayCheck({ ...s.input, burst: true });
    expect([outcome(r, BURST_SUB), r.signed]).toEqual([['could-not-verify', 'working-payment-failed'], 2]);
    expect([s.sentSince(), s.headers.length]).toEqual([[...BURSTED, ...ORDINARY], 2]);
  });
});

describe('a burst that is not allowed: nothing is sent or signed, and the run stays open', () => {
  it.each([
    ['the authorisation does not allow bursts', {}, null],
    ['burstAllowed but no facilitatorPermission', BURST, { facilitatorPermission: false }],
    ['facilitatorPermission but not burstAllowed', BURST, { burstAllowed: false }],
  ])('%s', async (_name, allow, change) => {
    const s = await setUp({ checks: ['X402-01'], ...allow });
    gate.change = change;
    const r = await runSiteReplayCheck({ ...s.input, burst: true });
    expect([outcome(r, BURST_SUB), r.reason, r.signed, r.values]).toEqual([
      ['could-not-verify', 'not-run'],
      'plan-burst',
      0,
      [],
    ]);
    expect([s.sentSince(), s.headers.length, await next(s.target)]).toEqual([[], 0, 'ok']);
  });
});

describe('could not verify', () => {
  it('the first copy is refused: no later copy and no ordinary payment', async () => {
    const s = await setUp();
    s.state.answer = () => refused;
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.signed]).toEqual([['could-not-verify', 'first-not-paid'], 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([[ROUTE, PROOF_PATH, ROUTE], 1]);
  });
  it('the gate refuses: the run had stopped, so nothing is sent or signed', async () => {
    const s = await setUp();
    stopSite(s.target);
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.reason, r.signed]).toEqual([['could-not-verify', 'not-run'], 'site-stopped', 0]);
    expect([s.sentSince(), s.headers.length]).toEqual([[], 0]);
  });
  it('X402-01 is not in the authorisation: nothing is sent, and the run stops', async () => {
    const s = await setUp({ checks: ['X402-04'] });
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.reason, r.signed]).toEqual([['could-not-verify', 'not-run'], 'check-not-listed', 0]);
    expect([s.sentSince(), s.headers.length, await next(s.target)]).toEqual([[], 0, 'site-stopped']);
  });
  it('no reply to the first copy', async () => {
    const s = await setUp();
    s.state.answer = () => 'drop';
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.reason]).toEqual([['could-not-verify', 'first-not-paid'], 'site-connection']);
    expect([s.sentSince(), s.headers.length]).toEqual([[ROUTE, PROOF_PATH, ROUTE], 1]);
  });
  it.each([
    ['refused', refused],
    ['dropped', 'drop' as const],
  ])(
    'the ordinary payment after a late replay that found no problem is %s: working-payment-failed',
    async (_name, a) => {
      const s = await setUp();
      s.state.answer = (k, n) => (k === 0 ? (n === 0 ? paid('content') : refused) : a);
      const r = await runSiteReplayCheck(s.input);
      expect([outcome(r, LATE), r.signed]).toEqual([['could-not-verify', 'working-payment-failed'], 2]);
      expect([s.sentSince(), s.headers.length]).toEqual([[...REPLAYED, ...ORDINARY], 2]);
    },
  );
  it('a check version or a burst choice that is not valid: nothing is sent, and the run stays open', async () => {
    const s = await setUp();
    const bad: [number, unknown][] = [
      [0, false],
      [-1, false],
      [1.5, true],
      [Number.NaN, false],
      ['1' as unknown as number, false],
      [VERSION, 'yes'],
      [VERSION, undefined],
    ];
    for (const [checkVersion, burst] of bad) {
      const r = await runSiteReplayCheck({ ...s.input, checkVersion, burst: burst as boolean });
      expect(LiveCheckResultSchema.parse(r.result)).toEqual(r.result);
      expect([r.result.outcome, r.result.note, r.result.settlementPath, r.reason]).toEqual([
        'could-not-verify',
        'input-invalid',
        'seller-facilitator',
        'check-version-invalid',
      ]);
    }
    expect([s.sentSince(), s.headers.length, await next(s.target)]).toEqual([[], 0, 'ok']);
  });
});

describe('the judges’ copies', () => {
  const copy = (status: number | null, outcome: SiteCopyResult['outcome'] = 'payment-refused'): SiteCopyResult => ({
    outcome,
    status,
    code: status === null ? 'site-connection' : null,
    bodySha256: null,
    bodyLength: null,
    cache: 'none',
    settlementPath: 'seller-facilitator',
  });
  it('a copy with a status was sent; of those without one, only as many as the gate counted', () => {
    const copies = [copy(200, 'paid'), copy(null), copy(402), copy(null)];
    expect(copiesOf(copies, 4, 2).map((c) => c.sent)).toEqual([true, false, true, false]);
    expect(copiesOf(copies, 4, 3).map((c) => c.sent)).toEqual([true, true, true, false]);
    expect(copiesOf(copies, 4, 4).map((c) => c.sent)).toEqual([true, true, true, true]);
  });
  it('the first `first` copies are the first wave, and the one after them is the later one', () => {
    const r = copiesOf([copy(200, 'paid'), copy(402)], 1, 2);
    expect(r).toEqual([
      { wave: 'first', sent: true, code: null, status: 200, paid: true },
      { wave: 'later', sent: true, code: null, status: 402, paid: false },
    ]);
  });
});

describe('no header text, body or payment header', () => {
  it('none is in the result, its inspect form or the journal', async () => {
    const s = await setUp();
    const marked = (body: string): Reply => ({
      status: 200,
      headers: { ...RECEIPT, 'Cache-Control': 'private, ZqHeaderMarker=1', Vary: 'ZqVaryMarker' },
      body,
    });
    s.state.answer = (k, n) =>
      k === 0 ? (n === 0 ? marked('ZqBodyMarker one') : refused) : marked('ZqBodyMarker two');
    const r = await runSiteReplayCheck(s.input);
    expect(outcome(r, LATE)).toEqual(['found-no-problem', null]);
    const shown = [JSON.stringify(r), inspect(r, { depth: null }), s.journalText()].join('\n');
    for (const marker of ['zqheadermarker', 'zqvarymarker', 'zqbodymarker', 'private,']) {
      expect(shown.toLowerCase().includes(marker), marker).toBe(false);
    }
    expect(s.headers.length).toBe(2);
    // The end of each header holds its signature; every header starts with the same JSON, so the start proves nothing.
    for (const header of s.headers) expect(shown.includes(header.slice(-32))).toBe(false);
  });
});

describe('a pending settlement', () => {
  const pending = (status: number): Reply => ({
    status,
    headers: {
      'PAYMENT-RESPONSE': b64({
        success: false,
        errorReason: SETTLEMENT_PENDING,
        transaction: TX,
        network: 'eip155:84532',
      }),
    },
    body: 'content',
  });
  const PENDING = ['could-not-verify', 'settlement-pending'];
  const STATUSES = [200, 402, 500];

  it.each(STATUSES)('the first copy is pending with a %i: no later copy and no ordinary payment', async (status) => {
    const s = await setUp();
    s.state.answer = () => pending(status);
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.values, r.signed, r.reason]).toEqual([PENDING, ['1000'], 1, 'settlement-pending']);
    expect([s.sentSince(), s.headers.length]).toEqual([[ROUTE, PROOF_PATH, ROUTE], 1]);
  });
  it.each(STATUSES)('the later copy is pending with a %i: not a refusal, so no ordinary payment', async (status) => {
    const s = await setUp();
    s.state.answer = (k, n) => (k === 0 && n === 0 ? paid('content') : pending(status));
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.values, r.signed]).toEqual([PENDING, ['1000'], 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([REPLAYED, 1]);
  });
  it.each(STATUSES)(
    'the ordinary payment after a pass is pending with a %i: settlement-pending, and both prices counted',
    async (status) => {
      const s = await setUp();
      s.state.answer = (k, n) => (k === 0 ? (n === 0 ? paid('content') : refused) : pending(status));
      const r = await runSiteReplayCheck(s.input);
      expect([outcome(r, LATE), r.values, r.signed]).toEqual([PENDING, ['1000', '1000'], 2]);
      expect([s.sentSince(), s.headers.length]).toEqual([[...REPLAYED, ...ORDINARY], 2]);
      // The collector keeps the row and adds up both prices.
      const collected = collectSiteResults({ replay: { run: r, burst: false } });
      expect(collected.results.find((x) => x.subCheckId === LATE)).toEqual(r.result);
      expect([collected.payments, collected.unreadable]).toEqual([{ count: 2, spent: '2000' }, 0]);
    },
  );
  it('a burst with one pending copy among the refusals is not a pass', async () => {
    const s = await setUp({ checks: ['X402-01'], ...BURST });
    s.state.answer = (k, n) => (k === 0 && n === 0 ? paid('content') : n === 1 ? pending(402) : refused);
    const r = await runSiteReplayCheck({ ...s.input, burst: true });
    expect([outcome(r, BURST_SUB), r.signed]).toEqual([PENDING, 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([BURSTED, 1]);
  });
  it('the flag is handed to the judge only when true', () => {
    const copy: SiteCopyResult = {
      outcome: 'could-not-verify',
      status: 402,
      code: 'settlement-pending',
      bodySha256: null,
      bodyLength: null,
      cache: 'none',
      settlementPath: 'seller-facilitator',
    };
    const [plain, flagged] = copiesOf([copy, { ...copy, pending: true }], 2, 2);
    expect([plain !== undefined && 'pending' in plain, flagged?.pending]).toEqual([false, true]);
  });
});

describe('a marked 402: the seller says its payment service failed', () => {
  const marked: Reply = {
    status: 402,
    headers: { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [OPTION], error: FACILITATOR_UNAVAILABLE }) },
  };
  const MARKED = ['could-not-verify', 'facilitator-unavailable'];

  it('the later copy is marked: not a refusal, so could not verify and no ordinary payment', async () => {
    const s = await setUp();
    s.state.answer = (k, n) => (k === 0 ? (n === 0 ? paid('content') : marked) : paid('working'));
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.values, r.signed]).toEqual([MARKED, ['1000'], 1]);
    expect(r.result.counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 });
    expect([s.sentSince(), s.headers.length]).toEqual([REPLAYED, 1]);
  });
  it('the first copy is marked: nothing after it', async () => {
    const s = await setUp();
    s.state.answer = () => marked;
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.signed]).toEqual([MARKED, 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([[ROUTE, PROOF_PATH, ROUTE], 1]);
  });
  it('the ordinary payment after a pass is marked', async () => {
    const s = await setUp();
    s.state.answer = (k, n) => (k === 0 ? (n === 0 ? paid('content') : refused) : marked);
    const r = await runSiteReplayCheck(s.input);
    expect([outcome(r, LATE), r.signed]).toEqual([MARKED, 2]);
    expect([s.sentSince(), s.headers.length]).toEqual([[...REPLAYED, ...ORDINARY], 2]);
  });
  it('a burst with one marked copy among the refusals is not a pass', async () => {
    const s = await setUp({ checks: ['X402-01'], ...BURST });
    s.state.answer = (k, n) => (k === 0 && n === 0 ? paid('content') : n === 1 ? marked : refused);
    const r = await runSiteReplayCheck({ ...s.input, burst: true });
    expect([outcome(r, BURST_SUB), r.signed]).toEqual([MARKED, 1]);
    expect([s.sentSince(), s.headers.length]).toEqual([BURSTED, 1]);
  });
  it('the flag is handed to the judge only when true', () => {
    const copy: SiteCopyResult = {
      outcome: 'payment-refused',
      status: 402,
      code: null,
      bodySha256: null,
      bodyLength: null,
      cache: 'none',
      settlementPath: 'seller-facilitator',
    };
    const [plain, flagged] = copiesOf([copy, { ...copy, unavailable: true }], 2, 2);
    expect([plain !== undefined && 'unavailable' in plain, flagged?.unavailable]).toEqual([false, true]);
  });
});
