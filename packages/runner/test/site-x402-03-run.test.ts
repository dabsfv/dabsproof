// The outside X402-03 run module, with the real payment step and sender against an HTTPS seller on 127.0.0.1
// that serves both listed routes. Each test makes a throwaway buyer key at run time, in a temporary folder that
// it deletes. The gate's clock, lookup and settings are fakes, and a guard refuses any connection to anywhere
// else. No real key, wallet or facilitator.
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
import type { SitePayResult } from '../src/site-pay.js';
import { planRequests } from '../src/site-plan.js';
import { preflightSite } from '../src/site-preflight.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { crossOf, paidOf, runSiteRouteCheck, type SiteRouteRun } from '../src/site-x402-03-run.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { NOW, PROOF_PATH, signedFiles } from './site-files.js';

const FIRST = '/api/paid';
const SECOND = '/api/beta';
const PAY_TO = `0x${'1'.repeat(40)}`;
const TX = `0x${'ef'.repeat(32)}`;
const VERSION = 6;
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
const paid = (body: string): Reply => ({ status: 200, headers: RECEIPT, body });
const refused: Reply = { status: 402, headers: termsAt('1000') };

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

/**
 * An open site after its preflight, a seller, a throwaway buyer and a journal. By default (a) and (b) are paid
 * with the same content, the second route refuses (c), and (d) is paid. Tests change what is in state.
 */
async function setUp(
  change: Readonly<Record<string, unknown>> = { checks: ['X402-03'] },
  { preflight = true, secondPrice = '1000' } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-x402-03-test-')));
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
  /** Every payment header received, kept in this test's memory only. */
  const payments: string[] = [];
  const state = {
    /** The price each route asks without payment. */
    price: (path: string): string => (path === SECOND ? secondPrice : '1000'),
    /** The reply to the nth payment (0 to 3), at the path it was sent to. */
    paid: (n: number, _path: string): Answer =>
      [paid('first content'), paid('first content'), refused, paid('second content')][n] ?? refused,
  };
  const answer = (socket: { destroy: () => void }, res: ServerResponse, a: Answer) => {
    if (a === 'drop') socket.destroy();
    else res.writeHead(a.status, { ...a.headers }).end(a.body ?? '');
  };
  const server = await startLocalHttps(CERTIFICATE, (req, res) => {
    const header = req.headers['payment-signature'];
    const path = req.url ?? '';
    if (path === PROOF_PATH) {
      res.writeHead(200).end(`${files.line}\n`);
    } else if (typeof header === 'string') {
      payments.push(header);
      answer(req.socket, res, state.paid(payments.length - 1, path));
    } else {
      res.writeHead(402, termsAt(state.price(path))).end();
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
  if (preflight) expect((await preflightSite(site, { checks: [], burst: false })).ok).toBe(true);
  const input = {
    target,
    payer,
    home,
    journal: opened.journal,
    att: 0,
    ctx: createRunContext(),
    checkVersion: VERSION,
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
  return { target, state, payments, server, input, files, journalText, sentSince };
}

/** The cross row's outcome and note, after both rows pass core's own schema and carry the label. */
function crossOutcome(r: SiteRouteRun) {
  for (const row of [r.crossRoute, r.queryVariants]) {
    expect(LiveCheckResultSchema.parse(row)).toEqual(row);
    expect(row.settlementPath).toBe('seller-facilitator');
  }
  expect([r.crossRoute.subCheckId, r.queryVariants.subCheckId]).toEqual([
    'X402-03.cross-route',
    'X402-03.query-variants',
  ]);
  return [r.crossRoute.outcome, r.crossRoute.note];
}
const queryRow = (r: SiteRouteRun) => [r.queryVariants.outcome, r.queryVariants.note];
const LEFT_OUT = ['could-not-verify', 'outside-no-query'];
const next = async (target: SiteTarget) => {
  const reply = await getFromSite(target, 'https://staging.example.com/api/beta');
  return reply.ok ? 'ok' : reply.code;
};
/** What each payment sends: (a) and (b) to the first route; (c) its terms there and its copy to the second; (d). */
const A = [FIRST, PROOF_PATH, FIRST];
const C = [FIRST, PROOF_PATH, SECOND];
const D = [SECOND, PROOF_PATH, SECOND];

describe('found no problem', () => {
  it('the second route refuses the payment made for the first, and then takes an ordinary one: (d) is sent', async () => {
    const s = await setUp();
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r)]).toEqual([['found-no-problem', null], LEFT_OUT]);
    expect([r.values, r.signed, r.reason]).toEqual([['1000', '1000', '1000', '1000'], 4, null]);
    expect([s.sentSince(), s.payments.length]).toEqual([[...A, ...A, ...C, ...D], 4]);
    expect(r.crossRoute.counts).toEqual({ copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 });
    expect(Object.isFrozen(r)).toBe(true);
  });
});

describe('exactly four payments, and the plan’s X402-03 row', () => {
  it('the requests to each route and the proof match the plan, and nothing more is sent', async () => {
    const s = await setUp();
    await runSiteRouteCheck(s.input);
    const read = readSiteAuthorisation(s.files.file, NOW);
    if (!read.ok) throw new Error(read.code);
    const planned = planRequests(read.authorisation, { checks: ['X402-03'], burst: false });
    if (!planned.ok) throw new Error(planned.code);
    expect([planned.plan.routes, planned.plan.proof, planned.plan.total]).toEqual([[6, 4], 5, 15]);
    expect(planned.plan.perCheck).toEqual([{ check: 'X402-03', payments: 4 }]);
    expect([
      requestsSent(s.target, FIRST),
      requestsSent(s.target, SECOND),
      requestsSent(s.target, PROOF_PATH),
      requestsSent(s.target),
    ]).toEqual([...planned.plan.routes, planned.plan.proof, planned.plan.total]);
    expect(s.payments.length).toBe(planned.plan.payments[0] + planned.plan.payments[1]);
    await new Promise((done) => setTimeout(done, 60));
    expect(s.payments.length).toBe(4);
  });
});

describe('found a problem', () => {
  it('a payment signed for the first route is accepted on the second, with other content: no (d)', async () => {
    const s = await setUp();
    s.state.paid = (n) => [paid('first content'), paid('first content'), paid('second content')][n] ?? refused;
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r), r.reason]).toEqual([['found-a-problem', null], LEFT_OUT, null]);
    expect([s.sentSince(), s.payments.length, r.signed]).toEqual([[...A, ...A, ...C], 3, 3]);
  });
});

describe('could not verify, and what is not sent', () => {
  it('(a) is refused: nothing after it', async () => {
    const s = await setUp();
    s.state.paid = () => refused;
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r)]).toEqual([['could-not-verify', 'baseline-not-paid'], LEFT_OUT]);
    expect([s.sentSince(), s.payments.length]).toEqual([A, 1]);
  });
  it('(b) is refused: no (c) or (d)', async () => {
    const s = await setUp();
    s.state.paid = (n) => (n === 0 ? paid('first content') : refused);
    const r = await runSiteRouteCheck(s.input);
    expect(crossOutcome(r)).toEqual(['could-not-verify', 'control-not-paid']);
    expect([s.sentSince(), s.payments.length]).toEqual([[...A, ...A], 2]);
  });
  it('the gate refuses: the run had stopped, so nothing is sent or signed', async () => {
    const s = await setUp();
    stopSite(s.target);
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r), r.reason, r.signed, r.values]).toEqual([
      ['could-not-verify', 'not-run'],
      LEFT_OUT,
      'site-stopped',
      0,
      [],
    ]);
    expect([s.sentSince(), s.payments.length]).toEqual([[], 0]);
  });
  it('X402-03 is not in the authorisation: nothing is sent, and the run stops', async () => {
    const s = await setUp({ checks: ['X402-04'] });
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r), r.reason, r.signed]).toEqual([
      ['could-not-verify', 'not-run'],
      LEFT_OUT,
      'check-not-listed',
      0,
    ]);
    expect([s.sentSince(), s.payments.length, await next(s.target)]).toEqual([[], 0, 'site-stopped']);
  });
  it('no reply to (a): nothing after it', async () => {
    const s = await setUp();
    s.state.paid = () => 'drop';
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), r.reason]).toEqual([['could-not-verify', 'baseline-not-paid'], 'site-connection']);
    expect([s.sentSince(), s.payments.length]).toEqual([A, 1]);
  });
  it('no reply to (c): it was sent, so the reply is unclear, and no (d)', async () => {
    const s = await setUp();
    s.state.paid = (n) => (n < 2 ? paid('first content') : 'drop');
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), r.reason]).toEqual([['could-not-verify', 'cross-unclear'], 'site-connection']);
    expect([s.sentSince(), s.payments.length, requestsSent(s.target, SECOND)]).toEqual([[...A, ...A, ...C], 3, 2]);
  });
  it('(c) is stopped before its copy goes: the second route’s count did not go up, so it was not sent', async () => {
    const s = await setUp();
    // The first route's terms change before (c), so the payment step stops before it signs.
    s.state.price = (path) => (path === FIRST && s.payments.length >= 2 ? '1001' : '1000');
    const r = await runSiteRouteCheck(s.input);
    // No (d) either: the sent list ends with the request for (c)'s terms.
    expect([crossOutcome(r), r.reason]).toEqual([['could-not-verify', 'cross-not-sent'], 'terms-changed']);
    expect([s.sentSince(), s.payments.length, requestsSent(s.target, SECOND)]).toEqual([[...A, ...A, FIRST], 2, 1]);
  });
  it('the sent flag is the second route’s count going up, and nothing else', () => {
    const copy = { outcome: 'payment-refused', status: 402, code: null, bodySha256: null, bodyLength: 0 } as const;
    const result = {
      ok: true,
      fp: 'fp1:x',
      value: '1000',
      journaled: true,
      copies: [{ ...copy, cache: 'none', settlementPath: 'seller-facilitator' }],
    } as SitePayResult;
    expect([crossOf(result, true).sent, crossOf(result, false).sent]).toEqual([true, false]);
    const notSent = { ok: false, code: 'pay-terms', sentence: 'x', signed: false } as SitePayResult;
    expect(crossOf(notSent, false)).toEqual({
      sent: false,
      status: null,
      paid: false,
      bodySha256: null,
      bodyLength: null,
    });
  });
  it.each([
    ['refused', refused],
    ['dropped', 'drop' as const],
  ])('the working payment (d) is %s: a refusal at (c) could have been an outage', async (_name, d) => {
    const s = await setUp();
    s.state.paid = (n) => [paid('first content'), paid('first content'), refused][n] ?? d;
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r)]).toEqual([['could-not-verify', 'working-payment-failed'], LEFT_OUT]);
    expect([s.sentSince(), s.payments.length]).toEqual([[...A, ...A, ...C, ...D], 4]);
  });
  it('the second route sends the first route’s own content: no (d)', async () => {
    const s = await setUp();
    s.state.paid = (n) => (n < 3 ? paid('first content') : refused);
    const r = await runSiteRouteCheck(s.input);
    expect(crossOutcome(r)).toEqual(['could-not-verify', 'same-content']);
    expect([s.sentSince(), s.payments.length]).toEqual([[...A, ...A, ...C], 3]);
  });
  it('the second route answers 2xx without a receipt: no (d)', async () => {
    const s = await setUp();
    s.state.paid = (n) => (n < 2 ? paid('first content') : { status: 200, body: 'second content' });
    const r = await runSiteRouteCheck(s.input);
    expect(crossOutcome(r)).toEqual(['could-not-verify', 'no-receipt']);
    expect([s.sentSince(), s.payments.length]).toEqual([[...A, ...A, ...C], 3]);
  });
  it('the content changes between (a) and (b), and the second route refuses (c) with a 402: no (d)', async () => {
    const s = await setUp();
    s.state.paid = (n) => [paid('first content'), paid('changed content'), refused][n] ?? paid('second');
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r)]).toEqual([['could-not-verify', 'content-varies'], LEFT_OUT]);
    expect([s.sentSince(), s.payments.length]).toEqual([[...A, ...A, ...C], 3]);
  });
  it('a check version that is not valid: nothing is sent, and the run stays open', async () => {
    const s = await setUp();
    for (const checkVersion of [0, -1, 1.5, Number.NaN, '6' as unknown as number]) {
      const r = await runSiteRouteCheck({ ...s.input, checkVersion });
      expect([crossOutcome(r), queryRow(r), r.reason]).toEqual([
        ['could-not-verify', 'input-invalid'],
        ['could-not-verify', 'input-invalid'],
        'check-version-invalid',
      ]);
    }
    expect([s.sentSince(), s.payments.length, await next(s.target)]).toEqual([[], 0, 'ok']);
  });
});

describe('the prices, before anything is sent', () => {
  it('the two routes’ lowest prices differ: not applicable, nothing sent, no payment', async () => {
    const s = await setUp(undefined, { secondPrice: '2000' });
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r), r.reason, r.signed]).toEqual([
      ['not-applicable', null],
      LEFT_OUT,
      'prices-differ',
      0,
    ]);
    expect([s.sentSince(), s.payments.length, await next(s.target)]).toEqual([[], 0, 'ok']);
  });
  it('no finished preflight, so the prices are unknown: could not verify, nothing sent, no payment', async () => {
    const s = await setUp(undefined, { preflight: false });
    const r = await runSiteRouteCheck(s.input);
    expect([crossOutcome(r), queryRow(r), r.reason, r.signed]).toEqual([
      ['could-not-verify', 'not-run'],
      LEFT_OUT,
      'prices-unknown',
      0,
    ]);
    expect([s.sentSince(), s.payments.length]).toEqual([[], 0]);
  });
});

describe('the journal numbers', () => {
  it('a second run that reuses a number is refused by the journal before anything is signed', async () => {
    const s = await setUp();
    expect(crossOutcome(await runSiteRouteCheck(s.input))).toEqual(['found-no-problem', null]);
    // The first run used 0 to 3. This one starts at 2.
    const r = await runSiteRouteCheck({ ...s.input, att: 2 });
    expect([crossOutcome(r), r.reason, r.signed, r.values]).toEqual([
      ['could-not-verify', 'baseline-not-paid'],
      'pay-journal',
      0,
      [],
    ]);
    expect([s.payments.length, await next(s.target)]).toEqual([4, 'site-stopped']);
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
    s.state.paid = (n) =>
      [marked('ZqBodyMarker one'), marked('ZqBodyMarker one'), refused, marked('ZqBodyMarker two')][n] ?? refused;
    const r = await runSiteRouteCheck(s.input);
    expect(crossOutcome(r)).toEqual(['found-no-problem', null]);
    const shown = [JSON.stringify(r), inspect(r, { depth: null }), s.journalText()].join('\n');
    for (const marker of ['zqheadermarker', 'zqvarymarker', 'zqbodymarker', 'private,']) {
      expect(shown.toLowerCase().includes(marker), marker).toBe(false);
    }
    expect(s.payments.length).toBe(4);
    // The end of each header holds its signature; every header starts with the same JSON, so the start proves nothing.
    for (const header of s.payments) expect(shown.includes(header.slice(-32))).toBe(false);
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
  const first = paid('first content');
  /** Payment n is pending; the ones before it are as in a pass. What was sent, up to that payment. */
  const CASES = [
    { name: '(a)', before: [], sent: [...A] },
    { name: '(b)', before: [first], sent: [...A, ...A] },
    { name: '(c)', before: [first, first], sent: [...A, ...A, ...C] },
    { name: 'the ordinary payment (d)', before: [first, first, refused], sent: [...A, ...A, ...C, ...D] },
  ];
  it.each(CASES.flatMap((c) => STATUSES.map((status) => ({ ...c, status }))))(
    '$name is pending with a $status: settlement-pending, its price counted, and nothing after it',
    async ({ before, sent, status }) => {
      const s = await setUp();
      s.state.paid = (n) => before[n] ?? pending(status);
      const r = await runSiteRouteCheck(s.input);
      const made = before.length + 1;
      expect([crossOutcome(r), queryRow(r)]).toEqual([PENDING, LEFT_OUT]);
      expect([r.values, r.signed, r.reason]).toEqual([
        Array.from({ length: made }, () => '1000'),
        made,
        'settlement-pending',
      ]);
      expect([s.sentSince(), s.payments.length]).toEqual([sent, made]);
    },
  );
  it('the flag is handed to the judge only when true', () => {
    const copy = { outcome: 'could-not-verify', status: 402, code: 'settlement-pending', bodySha256: null } as const;
    const result = (change: object) =>
      ({
        ok: true,
        fp: 'fp1:x',
        value: '1000',
        journaled: true,
        copies: [{ ...copy, ...change }],
      }) as unknown as SitePayResult;
    for (const of of [paidOf, (r: SitePayResult) => crossOf(r, true)]) {
      expect(['pending' in of(result({})), of(result({ pending: true })).pending]).toEqual([false, true]);
    }
  });
});

describe('a marked 402: the seller says its payment service failed', () => {
  const marked: Reply = {
    status: 402,
    headers: {
      'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [optionAt('1000')], error: FACILITATOR_UNAVAILABLE }),
    },
  };
  const first = paid('first content');
  /** Payment n is marked; the ones before it are as in a pass. What was sent, up to that payment. */
  const CASES = [
    { name: '(a)', before: [], sent: [...A] },
    { name: '(b)', before: [first], sent: [...A, ...A] },
    { name: 'the cross-route copy (c)', before: [first, first], sent: [...A, ...A, ...C] },
    { name: 'the ordinary payment (d)', before: [first, first, refused], sent: [...A, ...A, ...C, ...D] },
  ];
  it.each(CASES)('$name is marked: could not verify, never a refusal, and nothing after it', async (c) => {
    const s = await setUp();
    s.state.paid = (n) => c.before[n] ?? marked;
    const r = await runSiteRouteCheck(s.input);
    const made = c.before.length + 1;
    expect([crossOutcome(r), queryRow(r)]).toEqual([['could-not-verify', 'facilitator-unavailable'], LEFT_OUT]);
    expect([r.signed, s.sentSince(), s.payments.length]).toEqual([made, c.sent, made]);
  });
  it('a marked cross-route copy is counted as unclear, not refused', async () => {
    const s = await setUp();
    s.state.paid = (n) => [first, first][n] ?? marked;
    const r = await runSiteRouteCheck(s.input);
    expect(r.crossRoute.counts).toEqual({ copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 });
  });
  it('the flag is handed to the judge only when true', () => {
    const copy = { outcome: 'payment-refused', status: 402, code: null, bodySha256: null } as const;
    const result = (change: object) =>
      ({
        ok: true,
        fp: 'fp1:x',
        value: '1000',
        journaled: true,
        copies: [{ ...copy, ...change }],
      }) as unknown as SitePayResult;
    for (const of of [paidOf, (r: SitePayResult) => crossOf(r, true)]) {
      expect(['unavailable' in of(result({})), of(result({ unavailable: true })).unavailable]).toEqual([false, true]);
    }
  });
});
