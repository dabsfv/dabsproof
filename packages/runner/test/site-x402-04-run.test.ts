// The outside X402-04 run module, with the real payment step and sender against an HTTPS seller on 127.0.0.1.
// Each test makes a throwaway buyer key at run time, in a temporary folder that it deletes. The gate's clock,
// lookup and settings are fakes, and a guard refuses any connection to anywhere else. No real key, wallet or
// facilitator.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { createRunContext, FACILITATOR_UNAVAILABLE, SETTLEMENT_PENDING } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type JournalHandle, openJournal } from '../src/journal.js';
import { judgePaidHeaders, type PaidSummary } from '../src/live-x402-04.js';
import { readSiteAuthorisation } from '../src/site-authorisation.js';
import { getFromSite, openSiteWith, requestsSent, type SiteTarget, stopSite } from '../src/site-gate.js';
import { CACHE_WORDS, type CacheWord, SITE_SETTLEMENT, type SiteCopyResult } from '../src/site-pay.js';
import { planRequests } from '../src/site-plan.js';
import { preflightSite } from '../src/site-preflight.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { paidSummaryOf, runSiteCacheCheck, type SiteCacheRun } from '../src/site-x402-04-run.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { NOW, PROOF_PATH, signedFiles } from './site-files.js';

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

let asked: string[];
let closers: (() => unknown)[];
beforeEach(() => {
  asked = loopbackOnly();
  closers = [];
});
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  vi.restoreAllMocks();
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

/** An open site after its preflight, a seller, a throwaway buyer and a journal. Tests change what is in state. */
async function setUp(change: Readonly<Record<string, unknown>> = { checks: ['X402-04'] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-x402-04-test-')));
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
  const state = {
    paid: (): Answer => ({
      status: 200,
      headers: { ...RECEIPT, 'Cache-Control': 'no-store' },
      body: 'paid content',
    }),
    /** A request without payment, once a payment has come. */
    unpaidAfter: (): Answer => ({ status: 402, headers: TERMS }),
  };
  /** Every payment header received, kept in this test's memory only. */
  const payments: string[] = [];
  const answer = (socket: { destroy: () => void }, res: ServerResponse, a: Answer) => {
    if (a === 'drop') socket.destroy();
    else res.writeHead(a.status, { ...a.headers }).end(a.body ?? '');
  };
  const server = await startLocalHttps(CERTIFICATE, (req, res) => {
    const header = req.headers['payment-signature'];
    if (req.url === PROOF_PATH) {
      res.writeHead(200).end(`${files.line}\n`);
    } else if (typeof header === 'string') {
      payments.push(header);
      answer(req.socket, res, state.paid());
    } else if (payments.length > 0) {
      answer(req.socket, res, state.unpaidAfter());
    } else {
      res.writeHead(402, TERMS).end();
    }
  });
  closers.push(server.close);
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  const site = await openSiteWith(files.file, files.signature, {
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
  });
  if (!site.ok) throw new Error(site.code);
  const { target } = site;
  expect((await preflightSite(site, { checks: [], burst: false })).ok).toBe(true);
  const journal: JournalHandle = opened.journal;
  const input = { target, payer, home, journal, att: 0, ctx: createRunContext(), checkVersion: VERSION };
  const journalText = () => readFileSync(join(journalDir, 'journal.jsonl'), 'utf8');
  const seenAfterPreflight = server.seen.length;
  /** The paths the seller saw since the preflight. */
  const sentSince = () => server.seen.slice(seenAfterPreflight).map((x) => x.url);
  return { target, state, payments, server, input, files, journalText, sentSince };
}

const rows = (r: SiteCacheRun) => [
  [r.paidHeaders.outcome, r.paidHeaders.note],
  [r.unpaidAfterPaid.outcome, r.unpaidAfterPaid.note],
];
const labels = (r: SiteCacheRun) => [r.paidHeaders.settlementPath, r.unpaidAfterPaid.settlementPath];
const next = async (target: SiteTarget) => {
  const reply = await getFromSite(target, 'https://staging.example.com/api/beta');
  return reply.ok ? 'ok' : reply.code;
};
/** What the module sends in a paid run: the terms, the proof again, the paid request, the request without payment. */
const PAID_RUN = ['/api/paid', PROOF_PATH, '/api/paid', '/api/paid'];
const NOTHING_RUN = [
  ['could-not-verify', 'not-run'],
  ['could-not-verify', 'not-run'],
];

describe('found no problem', () => {
  it('no-store on the paid reply, and a 402 without payment after it', async () => {
    const s = await setUp();
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-no-problem', null],
      ['found-no-problem', null],
    ]);
    expect([labels(r), r.reason, r.value, r.signed]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      null,
      '1000',
      true,
    ]);
    expect([r.paidHeaders.checkVersion, r.paidHeaders.subCheckId, r.unpaidAfterPaid.subCheckId]).toEqual([
      VERSION,
      'X402-04.paid-headers',
      'X402-04.unpaid-after-paid',
    ]);
    expect([s.sentSince(), s.payments.length]).toEqual([PAID_RUN, 1]);
    expect(Object.isFrozen(r)).toBe(true);
  });
});

describe('exactly one payment and one request without payment', () => {
  it('the requests match the plan’s X402-04 row, and never go over it', async () => {
    const s = await setUp();
    await runSiteCacheCheck(s.input);
    const read = readSiteAuthorisation(s.files.file, NOW);
    if (!read.ok) throw new Error(read.code);
    const planned = planRequests(read.authorisation, { checks: ['X402-04'], burst: false });
    if (!planned.ok) throw new Error(planned.code);
    // The preflight's one, the terms, the paid request and the request without payment; then the other route's
    // preflight request; then the proof at the start and before the payment.
    expect(planned.plan.routes).toEqual([4, 1]);
    expect(planned.plan.proof).toBe(2);
    expect(planned.plan.perCheck).toEqual([{ check: 'X402-04', payments: 1 }]);
    expect([
      requestsSent(s.target, '/api/paid'),
      requestsSent(s.target, '/api/beta'),
      requestsSent(s.target, PROOF_PATH),
      requestsSent(s.target),
    ]).toEqual([...planned.plan.routes, planned.plan.proof, planned.plan.total]);
    expect(s.payments.length).toBe(planned.plan.payments[0] + planned.plan.payments[1]);
    // Nothing more is sent afterwards by the module: the seller saw the four, and no more came.
    await new Promise((done) => setTimeout(done, 60));
    expect(s.sentSince()).toEqual(PAID_RUN);
  });
});

describe('found a problem', () => {
  it.each([
    ['no Cache-Control', 'none', {}],
    ['another value', 'other', { 'Cache-Control': 'max-age=60' }],
  ])('a paid reply with %s: cache word %s', async (_name, _word, cache) => {
    const s = await setUp();
    s.state.paid = () => ({ status: 200, headers: { ...RECEIPT, ...cache }, body: 'paid content' });
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-a-problem', null],
      ['found-no-problem', null],
    ]);
    expect([labels(r), s.sentSince(), s.payments.length]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      PAID_RUN,
      1,
    ]);
  });
  it('the request without payment gets the paid content again', async () => {
    const s = await setUp();
    s.state.unpaidAfter = () => ({ status: 200, body: 'paid content' });
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-no-problem', null],
      ['found-a-problem', null],
    ]);
    expect([labels(r), s.sentSince(), s.payments.length]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      PAID_RUN,
      1,
    ]);
  });
});

describe('could not verify', () => {
  it('the payment is refused: no request without payment is sent', async () => {
    const s = await setUp();
    s.state.paid = () => ({ status: 402, headers: TERMS });
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['could-not-verify', 'first-not-paid'],
      ['could-not-verify', 'first-not-paid'],
    ]);
    expect([labels(r), r.signed, s.sentSince(), s.payments.length]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      true,
      ['/api/paid', PROOF_PATH, '/api/paid'],
      1,
    ]);
  });
  it('the gate refuses: the run had stopped, so nothing is sent or signed', async () => {
    const s = await setUp();
    stopSite(s.target);
    const r = await runSiteCacheCheck(s.input);
    expect([rows(r), labels(r), r.reason, r.signed, r.value]).toEqual([
      NOTHING_RUN,
      ['seller-facilitator', 'seller-facilitator'],
      'site-stopped',
      false,
      null,
    ]);
    expect([s.sentSince(), s.payments.length]).toEqual([[], 0]);
  });
  it('X402-04 is not in the authorisation: nothing is sent, and the run stops', async () => {
    const s = await setUp({ checks: ['X402-01'] });
    const r = await runSiteCacheCheck(s.input);
    expect([rows(r), labels(r), r.reason, r.signed]).toEqual([
      NOTHING_RUN,
      ['seller-facilitator', 'seller-facilitator'],
      'check-not-listed',
      false,
    ]);
    expect([s.sentSince(), s.payments.length, await next(s.target)]).toEqual([[], 0, 'site-stopped']);
  });
  it('no reply to the paid request', async () => {
    const s = await setUp();
    s.state.paid = () => 'drop';
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['could-not-verify', 'first-not-paid'],
      ['could-not-verify', 'first-not-paid'],
    ]);
    expect([labels(r), r.reason, s.sentSince(), s.payments.length]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      'site-connection',
      ['/api/paid', PROOF_PATH, '/api/paid'],
      1,
    ]);
  });
  it('no reply to the request without payment', async () => {
    const s = await setUp();
    s.state.unpaidAfter = () => 'drop';
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-no-problem', null],
      ['could-not-verify', 'unpaid-unclear'],
    ]);
    expect([labels(r), r.reason, s.sentSince(), s.payments.length]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      'site-connection',
      PAID_RUN,
      1,
    ]);
  });
  it('no-cache alone needs a person to look', async () => {
    const s = await setUp();
    s.state.paid = () => ({ status: 200, headers: { ...RECEIPT, 'Cache-Control': 'no-cache' }, body: 'x' });
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['could-not-verify', 'cache-needs-review'],
      ['found-no-problem', null],
    ]);
  });
  it('a check version that is not valid: nothing is sent, and the run stays open', async () => {
    const s = await setUp();
    for (const checkVersion of [0, -1, 1.5, Number.NaN, '1' as unknown as number]) {
      const r = await runSiteCacheCheck({ ...s.input, checkVersion });
      expect([rows(r), labels(r), r.reason]).toEqual([
        [
          ['could-not-verify', 'input-invalid'],
          ['could-not-verify', 'input-invalid'],
        ],
        ['seller-facilitator', 'seller-facilitator'],
        'check-version-invalid',
      ]);
    }
    expect([s.sentSince(), s.payments.length, await next(s.target)]).toEqual([[], 0, 'ok']);
  });
});

describe('the cache word, handed to the judge', () => {
  const digest = createHash('sha256').update('x').digest('hex');
  const copyWith = (cache: CacheWord): SiteCopyResult => ({
    outcome: 'paid',
    status: 200,
    code: null,
    bodySha256: digest,
    bodyLength: 1,
    cache,
    settlementPath: SITE_SETTLEMENT,
  });
  /** A real header of each kind, as the judge would see it on the loopback path. */
  const REAL: Record<CacheWord, Pick<PaidSummary, 'cacheControl' | 'cacheUnreadable'>> = {
    'no-store': { cacheControl: 'Private, No-Store', cacheUnreadable: false },
    private: { cacheControl: 'private, max-age=60', cacheUnreadable: false },
    'no-cache': { cacheControl: 'no-cache, max-age=0', cacheUnreadable: false },
    other: { cacheControl: 'public, max-age=60', cacheUnreadable: false },
    none: { cacheControl: null, cacheUnreadable: false },
    unreadable: { cacheControl: null, cacheUnreadable: true },
  };
  const verdict = (paid: PaidSummary) => {
    const r = judgePaidHeaders({ checkVersion: VERSION, settlementPath: SITE_SETTLEMENT, paid });
    return [r.outcome, r.note];
  };
  it.each(CACHE_WORDS.map((w) => [w]))('%s gives the judge’s verdict for a real header of that kind', (word) => {
    const summary = paidSummaryOf(copyWith(word));
    const real = { paid: true, status: 200, bodySha256: digest, bodyLength: 1, ...REAL[word] };
    expect(verdict(summary)).toEqual(verdict(real));
  });
  it('the six words give the judge’s three verdicts as expected, and a missing copy is not paid', () => {
    expect(CACHE_WORDS.map((w) => verdict(paidSummaryOf(copyWith(w))))).toEqual([
      ['found-no-problem', null],
      ['found-no-problem', null],
      ['could-not-verify', 'cache-needs-review'],
      ['found-a-problem', null],
      ['found-a-problem', null],
      ['could-not-verify', 'cache-unreadable'],
    ]);
    expect(paidSummaryOf(undefined).paid).toBe(false);
  });
});

describe('no header text and no body', () => {
  it('none is in the result, its inspect form or the journal', async () => {
    const s = await setUp();
    s.state.paid = () => ({
      status: 200,
      headers: { ...RECEIPT, 'Cache-Control': 'private, ZqHeaderMarker=1', Vary: 'ZqVaryMarker' },
      body: 'ZqBodyMarker paid',
    });
    s.state.unpaidAfter = () => ({ status: 200, headers: { Vary: 'ZqVaryMarker' }, body: 'ZqBodyMarker unpaid' });
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-no-problem', null],
      ['could-not-verify', 'unpaid-2xx-different'],
    ]);
    const shown = [JSON.stringify(r), inspect(r, { depth: null }), s.journalText()].join('\n').toLowerCase();
    for (const marker of ['zqheadermarker', 'zqvarymarker', 'zqbodymarker', 'private,', 'paid content']) {
      expect(shown.includes(marker), marker).toBe(false);
    }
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

  it.each([200, 402, 500])(
    'the payment is pending with a %i: both rows say so, and nothing more is sent',
    async (status) => {
      const s = await setUp();
      s.state.paid = () => pending(status);
      const r = await runSiteCacheCheck(s.input);
      expect(rows(r)).toEqual([
        ['could-not-verify', 'settlement-pending'],
        ['could-not-verify', 'settlement-pending'],
      ]);
      expect([labels(r), r.value, r.signed, r.reason]).toEqual([
        ['seller-facilitator', 'seller-facilitator'],
        '1000',
        true,
        'settlement-pending',
      ]);
      expect([s.sentSince(), s.payments.length]).toEqual([['/api/paid', PROOF_PATH, '/api/paid'], 1]);
    },
  );
  it('the flag is handed to the judge only when true', () => {
    const copy: SiteCopyResult = {
      outcome: 'could-not-verify',
      status: 402,
      code: 'settlement-pending',
      bodySha256: null,
      bodyLength: null,
      cache: 'none',
      settlementPath: SITE_SETTLEMENT,
    };
    expect(['pending' in paidSummaryOf(copy), paidSummaryOf({ ...copy, pending: true }).pending]).toEqual([
      false,
      true,
    ]);
  });
});

describe('a marked 402: the seller says its payment service failed', () => {
  const withError = (error: unknown): Reply => ({
    status: 402,
    headers: { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [OPTION], error }) },
  });
  const marked = withError(FACILITATOR_UNAVAILABLE);

  it('the request without payment after a paid one is marked: could not verify, not a refusal', async () => {
    const s = await setUp();
    s.state.unpaidAfter = () => marked;
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-no-problem', null],
      ['could-not-verify', 'facilitator-unavailable'],
    ]);
    expect(r.unpaidAfterPaid.counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 });
    expect([labels(r), r.reason, s.sentSince(), s.payments.length]).toEqual([
      ['seller-facilitator', 'seller-facilitator'],
      null,
      PAID_RUN,
      1,
    ]);
  });
  it('the payment is marked: paid headers says so, and no request without payment is sent', async () => {
    const s = await setUp();
    s.state.paid = () => marked;
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['could-not-verify', 'facilitator-unavailable'],
      ['could-not-verify', 'first-not-paid'],
    ]);
    expect([r.signed, s.sentSince(), s.payments.length]).toEqual([true, ['/api/paid', PROOF_PATH, '/api/paid'], 1]);
  });
  it.each([
    ['another code', 'payment_required'],
    ['capitals', FACILITATOR_UNAVAILABLE.toUpperCase()],
    ['a longer code', `${FACILITATOR_UNAVAILABLE}_x`],
    ['the code inside a sentence', `error: ${FACILITATOR_UNAVAILABLE}`],
  ])('%s is not the marker: a plain 402 behaves as before', async (_name, error) => {
    const s = await setUp();
    s.state.unpaidAfter = () => withError(error);
    const r = await runSiteCacheCheck(s.input);
    expect(rows(r)).toEqual([
      ['found-no-problem', null],
      ['found-no-problem', null],
    ]);
  });
  it('the marker with another status, or in the body only, is not read', async () => {
    const s = await setUp();
    s.state.unpaidAfter = () => ({ status: 200, headers: marked.headers ?? {}, body: 'paid content' });
    expect(rows(await runSiteCacheCheck(s.input))[1]).toEqual(['found-a-problem', null]);
    const t = await setUp();
    t.state.unpaidAfter = () => ({ status: 402, headers: TERMS, body: `{"error":"${FACILITATOR_UNAVAILABLE}"}` });
    expect(rows(await runSiteCacheCheck(t.input))[1]).toEqual(['found-no-problem', null]);
  });
  it('the flag is handed to the judge only when true', () => {
    const copy: SiteCopyResult = {
      outcome: 'payment-refused',
      status: 402,
      code: null,
      bodySha256: null,
      bodyLength: null,
      cache: 'none',
      settlementPath: SITE_SETTLEMENT,
    };
    const flagged = paidSummaryOf({ ...copy, unavailable: true });
    expect(['unavailable' in paidSummaryOf(copy), flagged.unavailable]).toEqual([false, true]);
  });
});
