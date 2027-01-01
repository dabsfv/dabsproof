// One outside payment, from the gate to the journal, with the real sender against an HTTPS seller on 127.0.0.1.
// Each test makes a throwaway buyer key in a temporary folder that it deletes. The gate's clock, lookup and
// settings are fakes. A guard refuses any connection to anywhere else. No real key, wallet or facilitator.
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import {
  createRunContext,
  FACILITATOR_UNAVAILABLE,
  lintWording,
  type RunContext,
  recordRequest,
  SETTLEMENT_PENDING,
} from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { type JournalHandle, openJournal } from '../src/journal.js';
import { payOnce } from '../src/pay.js';
import { getFromSite, openSiteWith, requestsSent, type SiteTarget, stopSite } from '../src/site-gate.js';
import {
  CACHE_WORDS,
  cacheWordOf,
  PAY_TEXT,
  paySite,
  SITE_SETTLEMENT,
  type SitePayInput,
  type SitePayResult,
  type SiteSends,
} from '../src/site-pay.js';
import { reservedSpend } from '../src/site-policy.js';
import { preflightSite } from '../src/site-preflight.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { transferDigest } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { leaks } from './canary.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { BETA, BURST, EXPIRES, HOST, NOW, PAID, PROOF_PATH, signedFiles } from './site-files.js';

// The loopback step's sender, replaced only where its rule for "paid" is compared with the outside one.
const loopback = vi.hoisted(() => ({ replies: [] as unknown[] }));
vi.mock('../src/send.js', async (original) => ({
  ...(await original<typeof import('../src/send.js')>()),
  sendLocal: async () => loopback.replies.shift(),
}));

const PAY_TO = `0x${'1'.repeat(40)}`;
const OTHER = `0x${'3'.repeat(40)}`;
const TX = `0x${'ef'.repeat(32)}`;
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const CERTIFICATE = throwawayCertificate(HOST);
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const option = (change: Readonly<Record<string, unknown>> = {}) => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
  ...change,
});
const receipt = (change: Readonly<Record<string, unknown>> = {}) => ({
  'PAYMENT-RESPONSE': b64({ success: true, transaction: TX, network: 'eip155:84532', ...change }),
});

interface PaidReply {
  readonly status: number;
  /** A list sends the header once for each item. */
  readonly headers?: Readonly<Record<string, string | string[]>>;
  readonly body?: string;
}
interface Payload {
  readonly payload: { readonly authorization: Record<string, string>; readonly signature: string };
  readonly accepted: unknown;
}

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
async function setUp(
  change: Readonly<Record<string, unknown>> = {},
  { accepts = [option()] as unknown[], preflight = true } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-pay-test-')));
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
    now: NOW,
    accepts,
    unpaidStatus: 402,
    proof: `${files.line}\n`,
    onProof: () => {},
    onUnpaid: () => {},
    /** An unpaid reply waits for this. */
    held: Promise.resolve(),
    /** Called before each journal line is written, with its event. False means the disk has failed for good. */
    onLine: (_event: unknown): boolean => true,
    paid: (_header: string): PaidReply => ({ status: 200, headers: receipt(), body: 'content' }),
    /** The reply to the nth payment waits for this. */
    holdPaid: async (_n: number): Promise<void> => {},
  };
  /** Every payment header received, kept in this test's memory only. */
  const headers: string[] = [];
  const server = await startLocalHttps(CERTIFICATE, (req, res) => {
    const header = req.headers['payment-signature'];
    if (req.url === PROOF_PATH) {
      state.onProof();
      res.writeHead(state.proof === '' ? 404 : 200).end(state.proof);
    } else if (typeof header === 'string') {
      headers.push(header);
      const reply = state.paid(header);
      const send = () => void res.writeHead(reply.status, { ...reply.headers }).end(reply.body ?? '');
      void state.holdPaid(headers.length).then(send);
    } else {
      state.onUnpaid();
      const terms = { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: state.accepts }) };
      void state.held.then(() => res.writeHead(state.unpaidStatus, terms).end());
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
  if (preflight) expect((await preflightSite(site, { checks: [], burst: false })).ok).toBe(true);

  let dead = false;
  const journal: JournalHandle = {
    ...opened.journal,
    append: (entry) => {
      if (!dead && !state.onLine((entry as { ev: unknown }).ev)) dead = true;
      return dead ? { ok: false, reason: 'journal-write-failed' } : opened.journal.append(entry);
    },
  };
  const input: SitePayInput = { target, url: PAID, payer, home, journal, att: 0, ctx: createRunContext() };
  const journalText = () => readFileSync(join(journalDir, 'journal.jsonl'), 'utf8');
  const lines = () =>
    journalText()
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const events = () => lines().map((l) => (l.ev === 'outcome' ? `outcome ${l.result}` : l.ev));
  /** What the next run would find in the journal. */
  const reopened = () => {
    opened.journal.close();
    const r = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-b' });
    if (r.ok) r.journal.close();
    return r.ok ? 'ok' : r.reason === 'journal-unfinished-entry' ? r.unfinished[0]?.last : r.reason;
  };
  const payload = (i = 0) => JSON.parse(Buffer.from(headers[i] ?? '', 'base64').toString()) as Payload;
  return { target, state, headers, server, input, lines, events, reopened, payload, journalText, files };
}

const codeOf = (r: { readonly ok: boolean; readonly code?: string }) => (r.ok ? 'ok' : r.code);
const signedOf = (r: SitePayResult) => !r.ok && r.signed;
/** What the gate says to the next request: ok if the run is still open. */
const next = async (target: SiteTarget) => codeOf(await getFromSite(target, BETA));

describe('one payment', () => {
  it('follows the order, sends one signed payment, and gives back the price and no secret', async () => {
    const s = await setUp();
    const before = s.server.seen.length;
    const order: string[] = [];
    s.state.onUnpaid = () => order.push('unpaid');
    s.state.onProof = () => order.push('proof');
    s.state.onLine = (event) => order.push(String(event)) > 0;
    s.state.paid = () => {
      order.push('paid');
      return { status: 200, headers: receipt(), body: 'content' };
    };
    const r = await paySite(s.input);
    expect(order).toEqual(['unpaid', 'proof', 'intent', 'signed', 'send-begin', 'paid', 'outcome']);
    expect(r).toEqual({
      ok: true,
      fp: expect.stringMatching(/^fp1:[A-Za-z0-9_-]{43}$/),
      value: '1000',
      journaled: true,
      copies: [
        {
          outcome: 'paid',
          status: 200,
          code: null,
          bodySha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          bodyLength: 7,
          cache: 'none',
          settlementPath: 'seller-facilitator',
        },
      ],
    });
    expect(s.server.seen.slice(before).map((x) => x.url)).toEqual(['/api/paid', PROOF_PATH, '/api/paid']);
    expect([s.headers.length, reservedSpend(s.target), s.reopened(), await next(s.target)]).toEqual([
      1,
      '1000',
      'ok',
      'ok',
    ]);
    expect([Object.isFrozen(r), r.ok && Object.isFrozen(r.copies), r.ok && Object.isFrozen(r.copies[0])]).toEqual([
      true,
      true,
      true,
    ]);

    const { authorization, signature } = s.payload().payload;
    expect(authorization).toMatchObject({
      from: s.input.payer,
      to: PAY_TO,
      value: '1000',
      validBefore: String(NOW + 60),
    });
    const digest = transferDigest(authorization as never);
    if (!digest.ok) throw new Error(digest.reason);
    const bytes = hexToBytes(signature.slice(2));
    const recovered = Uint8Array.from([(bytes[64] ?? 0) - 27, ...bytes.subarray(0, 64)]);
    const signer = publicKeyToAddress(secp256k1.recoverPublicKey(recovered, digest.digest, { prehash: false }));
    expect(signer).toBe(s.input.payer);
  });

  it('two payments, one after the other, have a nonce each and one total', async () => {
    const s = await setUp();
    expect([(await paySite(s.input)).ok, (await paySite({ ...s.input, att: 1 })).ok]).toEqual([true, true]);
    expect(s.payload(0).payload.authorization.nonce).not.toBe(s.payload(1).payload.authorization.nonce);
    expect(reservedSpend(s.target)).toBe('2000');
  });

  it('takes the cheapest option', async () => {
    const s = await setUp(
      {},
      { accepts: [option({ amount: '3000' }), option({ amount: '900' }), option({ amount: '2000' })] },
    );
    const r = await paySite(s.input);
    expect([r.ok && r.value, s.payload().accepted]).toEqual(['900', option({ amount: '900' })]);
  });
});

describe('what the caller cannot supply', () => {
  it('a clock, random bytes, a price, a pay-to address, a policy or a header: extra fields change nothing', async () => {
    const s = await setUp();
    const never = vi.fn(() => {
      throw new Error('used');
    });
    const extra = {
      clock: never,
      now: never,
      random: never,
      amount: '1',
      price: '1',
      value: '1',
      payTo: OTHER,
      payees: [OTHER],
      policy: { payees: [OTHER], perSignatureCap: '1', perRunCap: '1', spentSoFar: '0', excluded: [] },
      accepted: option({ payTo: OTHER, amount: '1' }),
      headers: { Cookie: 'a=1' },
      host: 'other.example.com',
      copies: { url: BETA, first: 10, later: 1 },
    };
    expect(await paySite({ ...s.input, ...extra } as SitePayInput)).toMatchObject({ ok: true, value: '1000' });
    const { to, value, validBefore } = s.payload().payload.authorization;
    expect([to, value, validBefore]).toEqual([PAY_TO, '1000', String(NOW + 60)]);
    expect([never.mock.calls.length, s.headers.length]).toEqual([0, 1]);
    expect(s.server.seen.flatMap((x) => x.headers).filter((h) => /cookie/i.test(h))).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['another host', 'https://other.example.com/api/paid'],
    ['an unlisted path', `https://${HOST}/api/other`],
    ['a query', `${PAID}?x=1`],
    ['a slash at the end', `${PAID}/`],
    ['the proof file', `https://${HOST}${PROOF_PATH}`],
    ['http', PAID.replace('https', 'http')],
    ['a loopback address', 'http://127.0.0.1:3000/api/paid'],
    ['a path only', '/api/paid'],
  ])('a URL outside the authorisation (%s): nothing is sent, and the run stops', async (_name, url) => {
    const s = await setUp();
    const before = s.server.seen.length;
    const r = await paySite({ ...s.input, url: url as string });
    expect([codeOf(r), signedOf(r), s.server.seen.length, s.lines()]).toEqual(['pay-route', false, before, []]);
    expect([reservedSpend(s.target), await next(s.target)]).toEqual(['0', 'site-stopped']);
  });

  it.each<[string, Readonly<Record<string, unknown>>]>([
    ['a URL that is not text', { url: 1 }],
    ['no payer', { payer: undefined }],
    ['no home', { home: undefined }],
    ['no journal', { journal: undefined }],
    ['an attempt number that is not one', { att: 'a' }],
    ['a made-up context', { ctx: { fingerprint: () => `fp1:${'a'.repeat(43)}` } }],
  ])('%s: nothing is sent, and the run stops', async (_name, change) => {
    const s = await setUp();
    const before = s.server.seen.length;
    expect(codeOf(await paySite({ ...s.input, ...change } as SitePayInput))).toBe('pay-input');
    expect([s.server.seen.length, await next(s.target)]).toEqual([before, 'site-stopped']);
  });

  it('a target that did not come from the gate, a loopback target included', async () => {
    const s = await setUp();
    const before = s.server.seen.length;
    const fakes: unknown[] = [
      {},
      { ...s.target },
      Object.create(s.target),
      new Proxy(s.target, {}),
      null,
      undefined,
      PAID,
    ];
    for (const target of [...fakes, { origin: 'http://127.0.0.1:3000' }] as SiteTarget[]) {
      expect(codeOf(await paySite({ ...s.input, target }))).toBe('target-not-open');
    }
    expect(codeOf(await paySite(null as unknown as SitePayInput))).toBe('pay-input');
    expect([s.server.seen.length, s.lines(), await next(s.target)]).toEqual([before, [], 'ok']);
  });

  it('the loopback payment step does not accept a target from the gate', async () => {
    const s = await setUp();
    const r = await payOnce({ ...loopbackInput(s.input), target: s.target });
    expect(r).toMatchObject({ ok: false, stage: 'input', reason: 'pay-input-invalid' });
  });

  it('a context with its own fingerprint function never gets the nonce', async () => {
    const s = await setUp();
    const spy = vi.fn(() => `fp1:${'a'.repeat(43)}`);
    const ctx = Object.assign(createRunContext(), { fingerprint: spy }) as unknown as RunContext;
    const r = await paySite({ ...s.input, ctx });
    expect([r.ok, spy.mock.calls.length, r.ok && r.fp === `fp1:${'a'.repeat(43)}`]).toEqual([true, 0, false]);
  });
});

describe('the payment must expire before the authorisation ends', () => {
  it.each<[string, number, string]>([
    ['one second before the end', EXPIRES - 61, 'ok'],
    ['at the end', EXPIRES - 60, 'pay-outlives'],
    ['one second after the end', EXPIRES - 59, 'pay-outlives'],
  ])('a 60-second payment that would expire %s', async (_name, now, code) => {
    const s = await setUp();
    s.state.now = now;
    const r = await paySite(s.input);
    expect([codeOf(r), signedOf(r), s.headers.length]).toEqual([code, false, code === 'ok' ? 1 : 0]);
    if (code === 'ok') expect(s.payload().payload.authorization.validBefore).toBe(String(EXPIRES - 1));
    // Refused: nothing in the journal, the price still counted, and the run stopped.
    else expect([s.lines(), reservedSpend(s.target), await next(s.target)]).toEqual([[], '1000', 'site-stopped']);
  });

  it('uses the gate’s time after the proof check, not before it', async () => {
    const s = await setUp();
    s.state.now = EXPIRES - 61;
    s.state.onProof = () => {
      s.state.now = EXPIRES - 60;
    };
    expect([codeOf(await paySite(s.input)), s.headers.length]).toEqual(['pay-outlives', 0]);
  });

  it.each<[string, boolean, string[]]>([
    ['intent', false, ['intent', 'refused']],
    ['signed', true, ['intent', 'signed', 'refused']],
  ])('the authorisation ends while the %s line is written: nothing is sent', async (at, signed, events) => {
    const s = await setUp();
    s.state.onLine = (event) => {
      if (event === at) s.state.now = EXPIRES;
      return true;
    };
    const r = await paySite(s.input);
    expect([codeOf(r), signedOf(r), s.headers.length]).toEqual(['authorisation-expired', signed, 0]);
    expect([s.events(), s.reopened()]).toEqual([events, 'ok']);
  });

  it('the authorisation ends while the send-begin line is written: nothing is sent, and it is could-not-verify', async () => {
    const s = await setUp();
    s.state.onLine = (event) => {
      if (event === 'send-begin') s.state.now = EXPIRES;
      return true;
    };
    expect(await paySite(s.input)).toMatchObject({
      ok: true,
      copies: [
        {
          outcome: 'could-not-verify',
          code: 'authorisation-expired',
          status: null,
          cache: 'unreadable',
          settlementPath: 'seller-facilitator',
        },
      ],
    });
    expect([s.headers.length, await next(s.target)]).toEqual([0, 'site-stopped']);
  });
});

describe('refusals before anything is signed', () => {
  it.each<[string, string, (s: Awaited<ReturnType<typeof setUp>>) => void]>([
    ['a higher price', 'terms-changed', (s) => (s.state.accepts = [option({ amount: '1001' })])],
    ['a lower price', 'terms-changed', (s) => (s.state.accepts = [option({ amount: '999' })])],
    ['another pay-to address', 'terms-changed', (s) => (s.state.accepts = [option({ payTo: OTHER })])],
    ['a second option', 'terms-changed', (s) => (s.state.accepts = [option(), option({ amount: '1' })])],
    ['another network', 'terms-changed', (s) => (s.state.accepts = [option({ network: 'eip155:1' })])],
    ['a 200 without payment', 'terms-changed', (s) => (s.state.unpaidStatus = 200)],
    ['a redirect', 'site-redirect', (s) => (s.state.unpaidStatus = 302)],
    ['"slow down"', 'site-busy', (s) => (s.state.unpaidStatus = 429)],
    ['a server error', 'site-error', (s) => (s.state.unpaidStatus = 500)],
    ['the proof gone', 'proof-not-found', (s) => (s.state.proof = '')],
    ['another proof', 'proof-form', (s) => (s.state.proof = 'other')],
    [
      'the proof removed after the price was seen',
      'proof-not-found',
      (s) => {
        s.state.onUnpaid = () => {
          s.state.proof = '';
        };
      },
    ],
    [
      'the run stopped during the proof check',
      'site-stopped',
      (s) => {
        s.state.onProof = () => stopSite(s.target);
      },
    ],
  ])('%s', async (_name, code, change) => {
    const s = await setUp();
    change(s);
    const r = await paySite(s.input);
    expect([codeOf(r), signedOf(r), s.headers.length, s.lines()]).toEqual([code, false, 0, []]);
    expect(await next(s.target)).toBe('site-stopped');
  });

  it('no preflight', async () => {
    const s = await setUp({}, { preflight: false });
    expect([codeOf(await paySite(s.input)), s.headers.length]).toEqual(['terms-changed', 0]);
  });

  it('over the run’s spending limit, counting a payment that could not be verified', async () => {
    const s = await setUp({ limits: { perSignature: '1000', perRun: '1999' } });
    s.state.paid = () => ({ status: 200 });
    expect(await paySite(s.input)).toMatchObject({ ok: true, copies: [{ outcome: 'could-not-verify' }] });
    expect(codeOf(await paySite({ ...s.input, att: 1 }))).toBe('spend-run-limit');
    expect([s.headers.length, reservedSpend(s.target), await next(s.target)]).toEqual([1, '1000', 'site-stopped']);
  });

  it('no room for all the requests: nothing more is sent', async () => {
    // Three were sent by the preflight, and a payment needs three more.
    for (const [requests, code] of [[6, 'ok'] as const, [5, 'pay-room'] as const]) {
      const s = await setUp({ limits: { requests } });
      expect([codeOf(await paySite(s.input)), requestsSent(s.target)]).toEqual([code, code === 'ok' ? 6 : 3]);
    }
  });

  it('another request in flight, before the payment or when it is about to be signed', async () => {
    const first = await setUp(BURST);
    const open = getFromSite(first.target, BETA);
    expect([codeOf(await paySite(first.input)), first.headers.length]).toEqual(['pay-room', 0]);
    await open;
    const s = await setUp(BURST);
    let other: Promise<unknown> = Promise.resolve();
    let release = () => {};
    s.state.onProof = () => {
      s.state.held = new Promise((done) => (release = done));
      other = getFromSite(s.target, BETA);
    };
    const r = await paySite(s.input);
    release();
    await other;
    expect([codeOf(r), signedOf(r), s.headers.length]).toEqual(['pay-room', false, 0]);
  });

  it('a second payment while one is under way stops the run, and neither is signed', async () => {
    const s = await setUp(BURST);
    const both = await Promise.all([paySite(s.input), paySite({ ...s.input, att: 1 })]);
    expect(both.map(codeOf)).toEqual(['site-stopped', 'pay-overlap']);
    expect([both.map(signedOf), s.headers.length]).toEqual([[false, false], 0]);
  });

  it('a payer that is not the key’s own closes the attempt, and nothing is signed', async () => {
    const s = await setUp();
    const r = await paySite({ ...s.input, payer: OTHER });
    expect([codeOf(r), signedOf(r), s.headers.length]).toEqual(['pay-not-signed', false, 0]);
    expect([s.events(), s.lines()[1]?.reason, s.reopened()]).toEqual([['intent', 'refused'], 'payer-mismatch', 'ok']);
  });
});

describe('if the journal fails, or the program dies there', () => {
  it.each<[string, boolean, number, string]>([
    ['intent', false, 0, 'ok'],
    ['signed', true, 0, 'intent'],
    ['send-begin', true, 0, 'signed'],
    ['outcome', true, 1, 'send-begin'],
  ])('at the %s line', async (at, signed, sent, left) => {
    const s = await setUp();
    s.state.onLine = (event) => event !== at;
    const r = await paySite(s.input);
    if (at === 'outcome') expect(r).toMatchObject({ ok: true, journaled: false, value: '1000' });
    else expect([codeOf(r), signedOf(r)]).toEqual(['pay-journal', signed]);
    expect([s.headers.length, reservedSpend(s.target), await next(s.target)]).toEqual([sent, '1000', 'site-stopped']);
    // What the next run finds, and has to be closed by a person.
    expect(s.reopened()).toBe(left);
  });

  it('a journal that throws is a failed line, not an error', async () => {
    const s = await setUp();
    s.state.onLine = () => {
      throw new Error('made-up');
    };
    expect([codeOf(await paySite(s.input)), s.headers.length]).toEqual(['pay-journal', 0]);
  });
});

describe('after it is sent', () => {
  it.each<[number, string]>([
    [302, 'site-redirect'],
    [401, 'login-required'],
    [429, 'site-busy'],
    [500, 'site-error'],
  ])('a %i is could-not-verify, sent once, and stops the run', async (status, code) => {
    const s = await setUp();
    s.state.paid = () => ({ status, headers: { Location: '/elsewhere' } });
    expect(await paySite(s.input)).toMatchObject({ ok: true, copies: [{ outcome: 'could-not-verify', code }] });
    expect([s.headers.length, s.events().at(-1), await next(s.target)]).toEqual([
      1,
      'outcome could-not-verify',
      'site-stopped',
    ]);
  });

  it('gives the same answer as the loopback payment step for every ordinary reply', async () => {
    const replies: PaidReply[] = [
      { status: 200, headers: receipt() },
      { status: 204, headers: receipt() },
      { status: 200, headers: receipt({ amount: '1000' }) },
      { status: 200, headers: receipt({ amount: '999' }) },
      { status: 200, headers: receipt({ network: 'eip155:1' }) },
      { status: 200, headers: receipt({ transaction: 'none' }) },
      { status: 200, headers: receipt({ success: false }) },
      { status: 200, headers: { 'PAYMENT-RESPONSE': 'not base64!' } },
      { status: 200 },
      { status: 402 },
      { status: 402, headers: receipt() },
      { status: 403 },
      { status: 404, headers: receipt() },
    ];
    const outside: unknown[] = [];
    const inside: unknown[] = [];
    for (const reply of replies) {
      const s = await setUp();
      s.state.paid = () => reply;
      const r = await paySite(s.input);
      const copy = r.ok ? r.copies[0] : undefined;
      outside.push([copy?.outcome, copy?.status, copy?.code]);

      const lower = Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]);
      const body = new Uint8Array(0);
      const terms = { 'payment-required': b64({ x402Version: 2, accepts: [option()] }) };
      loopback.replies = [
        { ok: true, status: 402, headers: terms, body },
        { ok: true, status: reply.status, headers: Object.fromEntries(lower), body },
      ];
      const l = await payOnce({ ...loopbackInput(s.input), att: 1 });
      inside.push(l.ok ? [l.outcome, l.status, l.reason] : [l.stage, l.reason]);
    }
    expect(outside).toEqual(inside);
    expect(new Set(outside.map((o) => JSON.stringify(o))).size).toBe(9);
  });
});

function loopbackInput({ payer, home, journal, att, ctx }: SitePayInput): Parameters<typeof payOnce>[0] {
  return {
    target: { origin: 'http://127.0.0.1:3000' },
    route: '/api/paid',
    path: '/api/paid',
    payer,
    policy: { payees: [PAY_TO], perSignatureCap: '1000', perRunCap: '1000', spentSoFar: '0', excluded: [] },
    home,
    journal,
    att,
    clock: () => NOW,
    random: (n) => new Uint8Array(randomBytes(n)),
    budget: new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
    paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
    ctx,
    settlementPath: 'local-facilitator',
  };
}

describe('no signature, nonce or header anywhere', () => {
  /** Everything a reader could see: the result in three forms, the journal, and all output. */
  async function seen(s: Awaited<ReturnType<typeof setUp>>) {
    const out: string[] = [];
    const grab = (...args: unknown[]) =>
      out.push(args.map((a) => (typeof a === 'string' ? a : inspect(a))).join(' ')) > 0;
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation(grab);
    for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockImplementation(grab);
    const r = await paySite(s.input);
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.mocked(console[m]).mockRestore();
    for (const stream of [process.stdout, process.stderr]) vi.mocked(stream.write).mockRestore();
    const text = [JSON.stringify(r), String(r), inspect(r, { depth: 9, showHidden: true }), s.journalText(), ...out];
    return { r, out, text: text.join('\n') };
  }
  const markersOf = (header: string) => {
    const { authorization, signature } = (JSON.parse(Buffer.from(header, 'base64').toString()) as Payload).payload;
    const nonce = authorization.nonce?.slice(2) ?? '';
    return {
      header,
      'start of the header': header.slice(0, 40),
      'middle of the header': header.slice(200, 240),
      nonce,
      'start of the nonce': nonce.slice(0, 16),
      'nonce as a number': BigInt(`0x${nonce}`).toString(),
      signature: signature.slice(2),
      'start of the signature': signature.slice(2, 34),
    };
  };
  const nonceOf = (header: string) => markersOf(header).nonce;

  it.each<[string, (header: string) => PaidReply]>([
    ['in the body', (header) => ({ status: 200, headers: receipt(), body: header })],
    ['decoded in the body', (h) => ({ status: 402, body: Buffer.from(h, 'base64').toString() })],
    [
      'in headers of its own',
      (h) => ({ status: 200, headers: { 'X-Echo': h, 'PAYMENT-SIGNATURE': h, ETag: `"${h}"` } }),
    ],
    [
      'as a cookie and a content type',
      (h) => ({ status: 200, headers: { 'Set-Cookie': `a=${h}`, 'Content-Type': h } }),
    ],
    ['as the receipt', (h) => ({ status: 200, headers: { 'PAYMENT-RESPONSE': h } })],
    ['as the receipt’s transaction', (h) => ({ status: 200, headers: receipt({ transaction: `0x${nonceOf(h)}` }) })],
    ['as the receipt’s amount and network', (h) => ({ status: 200, headers: receipt({ amount: h, network: h }) })],
    ['as the receipt’s error', (h) => ({ status: 402, headers: receipt({ success: false, errorReason: h }) })],
    ['as new payment terms', (h) => ({ status: 402, headers: { 'PAYMENT-REQUIRED': h } })],
    ['as a redirect', (h) => ({ status: 302, headers: { Location: `/${h}` } })],
    ['in a server error', (h) => ({ status: 500, body: h })],
  ])('when the site echoes it back %s', async (_name, paid) => {
    const s = await setUp();
    s.state.paid = paid;
    const { r, out, text } = await seen(s);
    const [header = ''] = s.headers;
    expect([r.ok, s.headers.length, out]).toEqual([true, 1, []]);
    expect(leaks(text, markersOf(header))).toEqual([]);
    // The search does find each of them.
    for (const [name, marker] of Object.entries(markersOf(header)))
      expect(leaks(marker, { [name]: marker })).not.toEqual([]);
  });

  it('when the site echoes it back to every copy of a burst, and to the later one', async () => {
    const s = await setUp(BURST);
    s.input = { ...s.input, sends: { url: PAID, first: 4, later: 1 } };
    s.state.paid = (header) => ({ status: 200, headers: { ...receipt(), 'X-Echo': header }, body: header });
    const { r, out, text } = await seen(s);
    expect([r.ok && r.copies.length, s.headers.length, out]).toEqual([5, 5, []]);
    expect(leaks(text, markersOf(s.headers[0] ?? ''))).toEqual([]);
  });

  it('when a line fails after signing, and in the line that closes the attempt', async () => {
    // The signature never leaves here, so it is looked for by its shape: no long run of hex or base64.
    for (const at of ['signed', 'send-begin']) {
      const s = await setUp();
      s.state.onLine = (event) => event !== at;
      const { r, out, text } = await seen(s);
      expect([signedOf(r), out, s.headers]).toEqual([true, [], []]);
      const fps = /fp1:[A-Za-z0-9_-]{43}/g;
      expect(/[0-9a-fA-F]{41}|[A-Za-z0-9+/]{44}/.test(text.replaceAll(fps, ''))).toBe(false);
    }
  });

  it('value is only ever the price in digits, and the result has no other field that could hold a secret', async () => {
    const s = await setUp();
    for (const [i, reply] of [{ status: 200, headers: receipt() }, { status: 402 }, { status: 500 }].entries()) {
      s.state.paid = () => reply;
      const r = await paySite({ ...s.input, att: i });
      if (!r.ok) throw new Error(r.code);
      expect(r.value).toMatch(/^[1-9][0-9]{0,4}$/);
      expect(r.value).toBe(s.payload(i).payload.authorization.value);
      expect(Object.keys(r).sort()).toEqual(['copies', 'fp', 'journaled', 'ok', 'value']);
      expect(Object.keys(r.copies[0] ?? {}).sort()).toEqual([
        'bodyLength',
        'bodySha256',
        'cache',
        'code',
        'outcome',
        'settlementPath',
        'status',
      ]);
    }
    const refused = await paySite({ ...s.input, att: 9 });
    expect(Object.keys(refused).sort()).toEqual(['code', 'ok', 'sentence', 'signed']);
  });

  it('every copy is labelled seller-facilitator, from one constant written in one place', async () => {
    expect(SITE_SETTLEMENT).toBe('seller-facilitator');
    const s = await setUp();
    const replies = [{ status: 200, headers: receipt() }, { status: 402 }, { status: 500 }];
    const seen: [string, string][] = [];
    for (const [i, reply] of replies.entries()) {
      s.state.paid = () => reply;
      const r = await paySite({ ...s.input, att: i });
      if (!r.ok) throw new Error(r.code);
      for (const copy of r.copies) seen.push([copy.outcome, copy.settlementPath]);
    }
    expect(seen).toEqual([
      ['paid', SITE_SETTLEMENT],
      ['payment-refused', SITE_SETTLEMENT],
      ['could-not-verify', SITE_SETTLEMENT],
    ]);
    const folder = new URL('../src/', import.meta.url);
    const written = readdirSync(folder)
      .filter((f) => /^site-.*\.ts$/.test(f))
      .flatMap((f) => readFileSync(new URL(f, folder), 'utf8').match(/seller-facilitator/g) ?? []);
    expect(written.length).toBe(1);
  });
});

describe('the cache word', () => {
  /** The word for a reply with these headers, as core keeps it. */
  const wordFor = (headers: Readonly<Record<string, string>>, secret?: string) => {
    const ctx = createRunContext();
    if (secret !== undefined) ctx.registerSecret(secret);
    const record = recordRequest(ctx, { method: 'GET', url: PAID, status: 200, responseHeaders: headers });
    return cacheWordOf(record);
  };
  const CASES: [string, Readonly<Record<string, string>>, string][] = [
    ['no header', {}, 'none'],
    ['no-store', { 'Cache-Control': 'no-store' }, 'no-store'],
    ['private', { 'Cache-Control': 'private' }, 'private'],
    ['no-store, then private', { 'Cache-Control': 'no-store, private' }, 'no-store'],
    ['private, then no-store', { 'Cache-Control': 'private, no-store' }, 'no-store'],
    ['no-cache alone', { 'Cache-Control': 'no-cache' }, 'no-cache'],
    ['no-cache with another directive', { 'Cache-Control': 'no-cache, max-age=0' }, 'no-cache'],
    ['private with no-cache', { 'Cache-Control': 'no-cache, private' }, 'private'],
    ['max-age only', { 'Cache-Control': 'max-age=60' }, 'other'],
    ['public', { 'Cache-Control': 'public' }, 'other'],
    ['an empty value', { 'Cache-Control': '' }, 'other'],
    ['NO-STORE', { 'Cache-Control': 'NO-STORE' }, 'no-store'],
    ['Private', { 'Cache-Control': 'Private' }, 'private'],
    ['No-Cache', { 'Cache-Control': 'No-Cache' }, 'no-cache'],
    ['an upper-case header name', { 'CACHE-CONTROL': 'no-store' }, 'no-store'],
    // X402-04 version 3: a qualified private never gives the word private, and quotes are read properly.
    ['private="x-field"', { 'Cache-Control': 'private="x-field"' }, 'other'],
    ['private="a, b", max-age=60', { 'Cache-Control': 'private="a, b", max-age=60' }, 'other'],
    ['private="x-field" with no-cache', { 'Cache-Control': 'private="x-field", no-cache' }, 'no-cache'],
    ['private="x-field" with no-store', { 'Cache-Control': 'private="x-field", no-store' }, 'no-store'],
    ['private only inside quotes', { 'Cache-Control': 'no-cache="a, private, b"' }, 'no-cache'],
    ['no-store only inside quotes', { 'Cache-Control': 'public, no-cache="x, no-store, y"' }, 'no-cache'],
    ['no-store="x" (needs review)', { 'Cache-Control': 'no-store="x"' }, 'no-cache'],
    ['no-store=x, public (needs review)', { 'Cache-Control': 'no-store=x, public' }, 'no-cache'],
    ['plain no-store beside no-store="x"', { 'Cache-Control': 'no-store="x", no-store' }, 'no-store'],
    ['plain private beside no-store="x"', { 'Cache-Control': 'no-store="x", private' }, 'private'],
    ['public, no-store', { 'Cache-Control': 'public, no-store' }, 'no-store'],
    ['s-maxage', { 'Cache-Control': 's-maxage=60' }, 'other'],
    ['only other headers', { Expires: '0', Pragma: 'no-cache' }, 'none'],
    ['a value too long to keep', { 'Cache-Control': `no-store, ${'x'.repeat(247)}` }, 'unreadable'],
  ];
  it.each(CASES)('%s', (_name, headers, word) => {
    expect(wordFor(headers)).toBe(word);
  });
  it('a value core will not keep, or no reply, is unreadable, and every word is reached', () => {
    // One character inside core's limit is still read.
    expect(wordFor({ 'Cache-Control': `no-store, ${'x'.repeat(246)}` })).toBe('no-store');
    expect(wordFor({ 'Cache-Control': 'private, zq-held-secret' }, 'private, zq-held-secret')).toBe('unreadable');
    expect(cacheWordOf(null)).toBe('unreadable');
    const reached = new Set([...CASES.map((c) => c[2]), cacheWordOf(null)]);
    expect([...reached].sort()).toEqual([...CACHE_WORDS].sort());
    expect(CACHE_WORDS).toEqual(['no-store', 'private', 'no-cache', 'other', 'none', 'unreadable']);
  });

  it.each([
    ['private, then no-store', ['private', 'no-store'], 'no-store'],
    ['no-store, then private', ['no-store', 'private'], 'no-store'],
    ['max-age, then no-cache', ['max-age=60', 'no-cache'], 'no-cache'],
    ['upper case', 'NO-STORE', 'no-store'],
  ])('from the seller, %s: duplicate headers arrive joined with ", "', async (_name, value, word) => {
    const s = await setUp();
    s.state.paid = () => ({ status: 200, headers: { ...receipt(), 'Cache-Control': value }, body: 'content' });
    const r = await paySite(s.input);
    expect(r.ok && r.copies.map((c) => [c.outcome, c.cache])).toEqual([['paid', word]]);
  });

  it('the result and the journal hold the word, never the header', async () => {
    const s = await setUp();
    const marker = 'ZqCacheMarker';
    s.state.paid = () => ({
      status: 200,
      headers: { ...receipt(), 'Cache-Control': `Private, ${marker}=1`, Vary: `${marker}-vary` },
      body: 'content',
    });
    const r = await paySite(s.input);
    if (!r.ok) throw new Error(r.code);
    expect(r.copies.map((c) => c.cache)).toEqual(['private']);
    const shown = [JSON.stringify(r), inspect(r, { depth: null }), s.journalText()].join('\n').toLowerCase();
    expect([shown.includes(marker.toLowerCase()), shown.includes('private,'), shown.includes('vary')]).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe('the sentences', () => {
  it('each passes the wording lint, and none says "passed"', () => {
    for (const text of Object.values(PAY_TEXT)) {
      expect([text, lintWording(text), /\bpass(?:ed|es)?\b/i.test(text)]).toEqual([text, [], false]);
    }
  });
});

describe('copies of one payment', () => {
  const burst = (first: number, later: 0 | 1 = 0, url = PAID): SiteSends => ({ url, first, later });
  const times = <T>(n: number, value: T): T[] => Array.from({ length: n }, () => value);
  const outcomes = (r: SitePayResult) => (r.ok ? r.copies.map((c) => c.code ?? c.outcome) : [r.code]);
  const paths = (s: Awaited<ReturnType<typeof setUp>>, from: number) => s.server.seen.slice(from).map((x) => x.url);
  const soon = () => new Promise((done) => setTimeout(done, 60));

  it('a burst of 10: one signature, one price, one set of journal lines, and one proof check before it', async () => {
    const s = await setUp(BURST);
    const before = s.server.seen.length;
    const order: string[] = [];
    s.state.onProof = () => order.push('proof');
    s.state.onLine = (event) => order.push(String(event)) > 0;
    const r = await paySite({ ...s.input, sends: burst(10) });
    expect([r.ok && r.value, outcomes(r)]).toEqual(['1000', times(10, 'paid')]);
    expect(paths(s, before)).toEqual(['/api/paid', PROOF_PATH, ...times(10, '/api/paid')]);
    expect(order).toEqual(['proof', 'intent', 'signed', 'send-begin', 'outcome']);
    expect([s.headers.length, new Set(s.headers).size, reservedSpend(s.target)]).toEqual([10, 1, '1000']);
    expect([s.events().at(-1), s.reopened(), await next(s.target)]).toEqual(['outcome paid', 'ok', 'ok']);
  });

  it('all copies start together: none is answered until all 10 have arrived', async () => {
    const s = await setUp(BURST);
    let release = () => {};
    const all = new Promise<void>((done) => (release = done));
    s.state.holdPaid = (n) => {
      if (n === 10) release();
      return all;
    };
    expect(outcomes(await paySite({ ...s.input, sends: burst(10) }))).toEqual(times(10, 'paid'));
  });

  it('two or more at once without burst permission: nothing is sent or signed, and the run stops', async () => {
    for (const first of [2, 10]) {
      const s = await setUp();
      const before = s.server.seen.length;
      const r = await paySite({ ...s.input, sends: burst(first) });
      expect([codeOf(r), signedOf(r), s.server.seen.length, s.lines()]).toEqual(['pay-room', false, before, []]);
      expect([reservedSpend(s.target), await next(s.target)]).toEqual(['0', 'site-stopped']);
    }
  });

  it('one copy and a later one need no burst permission', async () => {
    const s = await setUp();
    expect(outcomes(await paySite({ ...s.input, sends: burst(1, 1) }))).toEqual(['paid', 'paid']);
    expect([s.headers.length, new Set(s.headers).size, reservedSpend(s.target)]).toEqual([2, 1, '1000']);
  });

  it('10 copies at most, the later one included', async () => {
    const s = await setUp(BURST);
    expect(outcomes(await paySite({ ...s.input, sends: burst(9, 1) }))).toEqual(times(10, 'paid'));
    const over = await setUp(BURST);
    expect([codeOf(await paySite({ ...over.input, sends: burst(10, 1) })), over.headers.length]).toEqual([
      'pay-input',
      0,
    ]);
  });

  it.each<[string, unknown]>([
    ['11 copies', burst(11)],
    ['no copies', burst(0)],
    ['a negative number', burst(-1)],
    ['half a copy', burst(1.5)],
    ['endless copies', burst(Number.POSITIVE_INFINITY)],
    ['text', { ...burst(1), first: '1' }],
    ['two later copies', { ...burst(1), later: 2 }],
    ['later left out', { url: PAID, first: 1 }],
    ['later as true', { ...burst(1), later: true }],
    ['no URL', { first: 1, later: 0 }],
    ['null', null],
    ['an empty object', {}],
    [
      'a field that throws',
      {
        get url() {
          throw new Error('made-up');
        },
      },
    ],
  ])('sends that make no sense (%s): nothing is sent, and the run stops', async (_name, sends) => {
    const s = await setUp(BURST);
    const before = s.server.seen.length;
    expect(codeOf(await paySite({ ...s.input, sends: sends as SiteSends }))).toBe('pay-input');
    expect([s.server.seen.length, await next(s.target)]).toEqual([before, 'site-stopped']);
  });

  it('a number that changes after it is checked is not read again', async () => {
    const s = await setUp(BURST);
    let reads = 0;
    const sends = {
      url: PAID,
      later: 0 as const,
      get first() {
        reads += 1;
        return reads === 1 ? 2 : 10;
      },
    };
    await paySite({ ...s.input, sends });
    expect([s.headers.length, reads]).toEqual([2, 1]);
  });

  it('needs room for every copy before anything is sent: in the run’s total, and in the route’s 20', async () => {
    // Three were sent by the preflight. A burst of 10 needs an unpaid request, the proof and ten copies.
    for (const [requests, code] of [[15, 'ok'] as const, [14, 'pay-room'] as const]) {
      const s = await setUp({ ...BURST, limits: { requests } });
      expect(codeOf(await paySite({ ...s.input, sends: burst(10) }))).toBe(code);
      expect([requestsSent(s.target), s.headers.length]).toEqual(code === 'ok' ? [15, 10] : [3, 0]);
    }
    const s = await setUp(BURST);
    expect((await paySite({ ...s.input, sends: burst(10) })).ok).toBe(true);
    const sent = requestsSent(s.target);
    // 12 have gone to this route, so 8 are left: an unpaid request and 8 copies are one too many.
    expect(codeOf(await paySite({ ...s.input, att: 1, sends: burst(7, 1) }))).toBe('pay-room');
    expect([requestsSent(s.target), s.headers.length, reservedSpend(s.target)]).toEqual([sent, 10, '1000']);
  });

  it('room is looked at again after the proof check: another request open then means nothing is signed', async () => {
    const s = await setUp(BURST);
    let other: Promise<unknown> = Promise.resolve();
    let release = () => {};
    s.state.onProof = () => {
      s.state.held = new Promise((done) => (release = done));
      other = getFromSite(s.target, BETA);
    };
    const r = await paySite({ ...s.input, sends: burst(9) });
    release();
    await other;
    expect([codeOf(r), signedOf(r), s.headers.length]).toEqual(['pay-room', false, 0]);
  });

  it('the later copy waits for every first reply, even when the others were paid', async () => {
    const s = await setUp(BURST);
    let release = () => {};
    const slow = new Promise<void>((done) => (release = done));
    s.state.holdPaid = (n) => (n === 2 ? slow : Promise.resolve());
    const pending = paySite({ ...s.input, sends: burst(3, 1) });
    while (s.headers.length < 3) await soon();
    await soon();
    expect(s.headers.length).toBe(3);
    release();
    expect([outcomes(await pending), s.headers.length]).toEqual([times(4, 'paid'), 4]);
  });

  it.each<[string, (s: Awaited<ReturnType<typeof setUp>>) => PaidReply, string[]]>([
    ['every copy was refused', () => ({ status: 402 }), ['payment-refused', 'payment-refused']],
    ['no copy had a receipt', () => ({ status: 200 }), ['no-settlement-receipt', 'no-settlement-receipt']],
    [
      'one was paid but another stopped the run',
      (s) => (s.headers.length === 1 ? { status: 200, headers: receipt() } : { status: 429 }),
      ['paid', 'site-busy'],
    ],
    [
      'the authorisation ended',
      (s) => {
        s.state.now = EXPIRES;
        return { status: 200, headers: receipt() };
      },
      ['paid', 'paid'],
    ],
    [
      'the payment expired',
      (s) => {
        s.state.now = NOW + 60;
        return { status: 200, headers: receipt() };
      },
      ['paid', 'paid'],
    ],
  ])('no later copy if %s', async (_name, paid, expected) => {
    const s = await setUp(BURST);
    s.state.paid = () => paid(s);
    const r = await paySite({ ...s.input, sends: burst(2, 1) });
    expect([outcomes(r).sort(), s.headers.length]).toEqual([expected, 2]);
  });

  it('the later copy still goes in the payment’s last second', async () => {
    const s = await setUp();
    s.state.paid = () => {
      s.state.now = NOW + 59;
      return { status: 200, headers: receipt() };
    };
    expect(outcomes(await paySite({ ...s.input, sends: burst(1, 1) }))).toEqual(['paid', 'paid']);
  });

  it('one paid copy is enough for the later one, whose own refusal leaves the outcome paid', async () => {
    const s = await setUp(BURST);
    s.state.paid = () => (s.headers.length === 1 ? { status: 200, headers: receipt() } : { status: 402 });
    const r = await paySite({ ...s.input, sends: burst(3, 1) });
    expect(outcomes(r).sort()).toEqual(['paid', ...times(3, 'payment-refused')]);
    expect([outcomes(r)[3], s.events().at(-1)]).toEqual(['payment-refused', 'outcome paid']);
  });

  it('a copy to another listed route: signed for the first, sent only to the second', async () => {
    const s = await setUp();
    const before = s.server.seen.length;
    const r = await paySite({ ...s.input, sends: burst(1, 0, BETA) });
    expect([outcomes(r), paths(s, before)]).toEqual([['paid'], ['/api/paid', PROOF_PATH, '/api/beta']]);
    expect([s.lines()[0]?.route, s.payload().payload.authorization.to]).toEqual(['/api/paid', PAY_TO]);
    expect([s.headers.length, reservedSpend(s.target)]).toEqual([1, '1000']);
  });

  it.each([
    'https://other.example.com/api/beta',
    `https://${HOST}/api/other`,
    `${BETA}?x=1`,
    `${BETA}/`,
    `https://${HOST}${PROOF_PATH}`,
    BETA.replace('https', 'http'),
    'http://127.0.0.1:3000/api/beta',
    '/api/beta',
  ])('a copy to %s, which is not listed: nothing is sent, and the run stops', async (url) => {
    const s = await setUp();
    const before = s.server.seen.length;
    const r = await paySite({ ...s.input, sends: burst(1, 0, url) });
    expect([codeOf(r), signedOf(r), s.server.seen.length]).toEqual(['pay-route', false, before]);
    expect([reservedSpend(s.target), await next(s.target)]).toEqual(['0', 'site-stopped']);
  });

  it.each<[number, string]>([
    [302, 'site-redirect'],
    [401, 'login-required'],
    [429, 'site-busy'],
    [500, 'site-error'],
  ])('one copy answered with a %i stops the run: the others finish, and nothing new starts', async (status, code) => {
    const s = await setUp(BURST);
    let release = () => {};
    const stopped = new Promise<void>((done) => (release = done));
    s.state.paid = () => (s.headers.length === 1 ? { status } : { status: 200, headers: receipt() });
    s.state.holdPaid = (n) => (n === 1 ? Promise.resolve() : stopped);
    const pending = paySite({ ...s.input, sends: burst(9, 1) });
    while (s.headers.length < 9) await soon();
    while ((await next(s.target)) !== 'site-stopped') await soon();
    release();
    const r = await pending;
    expect(outcomes(r).sort()).toEqual([...times(8, 'paid'), code].sort());
    expect([s.headers.length, reservedSpend(s.target), s.events().at(-1)]).toEqual([9, '1000', 'outcome paid']);
    expect(codeOf(await paySite({ ...s.input, att: 1 }))).toBe('site-stopped');
    expect(s.headers.length).toBe(9);
  });

  it('the outcome line: refused if every copy was, otherwise the first unclear copy’s code', async () => {
    for (const [other, result, reason] of [
      [402, 'payment-refused', undefined],
      [404, 'could-not-verify', 'unexpected-status'],
    ] as const) {
      const s = await setUp(BURST);
      s.state.paid = () => ({ status: s.headers.length === 1 ? other : 402 });
      await paySite({ ...s.input, sends: burst(3) });
      expect(s.lines().at(-1)).toMatchObject({ ev: 'outcome', result, status: other });
      expect(s.lines().at(-1)?.reason).toBe(reason);
    }
  });

  it('a second payment during a burst stops the run, and only the first one’s copies were sent', async () => {
    const s = await setUp(BURST);
    let second: Promise<SitePayResult> | undefined;
    s.state.paid = () => {
      second ??= paySite({ ...s.input, att: 1 });
      return { status: 200, headers: receipt() };
    };
    const r = await paySite({ ...s.input, sends: burst(5, 1) });
    expect([outcomes(r), s.headers.length]).toEqual([times(5, 'paid'), 5]);
    expect(second && codeOf(await second)).toBe('pay-overlap');
  });
});

describe('a pending settlement', () => {
  const pending = (change: Readonly<Record<string, unknown>> = {}) =>
    receipt({ success: false, errorReason: SETTLEMENT_PENDING, ...change });
  /** The statuses a reply can carry the code with: the last four also stop the run. */
  const STATUSES = [200, 402, 404, 302, 401, 429, 500];
  const STOPS = [302, 401, 429, 500];

  it.each(STATUSES)(
    'a %i with the pending code: could-not-verify, never paid or refused, and the price counted',
    async (status) => {
      const s = await setUp();
      s.state.paid = () => ({ status, headers: pending(), body: 'content' });
      const r = await paySite(s.input);
      if (!r.ok) throw new Error(r.code);
      expect(r.copies).toHaveLength(1);
      expect(r.copies[0]).toMatchObject({
        outcome: 'could-not-verify',
        status,
        code: 'settlement-pending',
        pending: true,
        settlementPath: 'seller-facilitator',
      });
      expect(Object.isFrozen(r.copies[0])).toBe(true);
      // The body of a reply that stops the run is never read, so nothing is said about it.
      expect(r.copies[0]?.bodyLength).toBe(STOPS.includes(status) ? null : 7);
      expect([r.value, reservedSpend(s.target), s.headers.length]).toEqual(['1000', '1000', 1]);
      expect(await next(s.target)).toBe(STOPS.includes(status) ? 'site-stopped' : 'ok');
    },
  );

  it.each(STATUSES)(
    'a %i with the pending code: the same journal lines as any unclear reply, but for the reason',
    async (status) => {
      const s = await setUp();
      s.state.paid = () => ({ status, headers: pending() });
      const r = await paySite(s.input);
      expect(s.events()).toEqual(['intent', 'signed', 'send-begin', 'outcome could-not-verify']);
      const unclear = await setUp();
      unclear.state.paid = () => ({ status: 200 });
      await paySite(unclear.input);
      expect(s.lines().map((l) => Object.keys(l))).toEqual(unclear.lines().map((l) => Object.keys(l)));
      expect(s.lines().at(-1)).toMatchObject({ result: 'could-not-verify', status, reason: 'settlement-pending' });
      expect([r.ok && r.journaled, s.reopened()]).toEqual([true, 'ok']);
    },
  );

  it('success, a transaction and an amount beside the code change nothing', async () => {
    for (const change of [{ success: true }, { success: true, amount: '1000' }, { transaction: undefined }]) {
      const s = await setUp();
      s.state.paid = () => ({ status: 200, headers: pending(change) });
      const r = await paySite(s.input);
      expect(r.ok && r.copies.map((c) => [c.outcome, c.code, c.pending])).toEqual([
        ['could-not-verify', 'settlement-pending', true],
      ]);
    }
  });

  it.each<[string, Readonly<Record<string, unknown>>]>([
    ['another code', { errorReason: 'settle_failed' }],
    ['capitals', { errorReason: SETTLEMENT_PENDING.toUpperCase() }],
    ['a longer code', { errorReason: `${SETTLEMENT_PENDING}_x` }],
    ['a space after it', { errorReason: `${SETTLEMENT_PENDING} ` }],
    ['the code as an error message', { errorReason: undefined, errorMessage: SETTLEMENT_PENDING }],
  ])('%s is judged as before, with no pending field', async (_name, change) => {
    for (const [status, success, outcome, code] of [
      [200, false, 'could-not-verify', 'no-settlement-receipt'],
      [200, true, 'paid', null],
      [402, false, 'payment-refused', null],
      [500, false, 'could-not-verify', 'site-error'],
    ] as const) {
      const s = await setUp();
      s.state.paid = () => ({ status, headers: pending({ success, ...change }) });
      const r = await paySite(s.input);
      const copy = r.ok ? r.copies[0] : undefined;
      expect([copy?.outcome, copy?.status, copy?.code]).toEqual([outcome, status === 500 ? null : status, code]);
      expect(copy !== undefined && 'pending' in copy).toBe(false);
      expect([s.journalText().includes('pending'), reservedSpend(s.target)]).toEqual([false, '1000']);
    }
  });

  it('gives the same answer as the loopback payment step', async () => {
    for (const status of [200, 402, 404, 500]) {
      const s = await setUp();
      s.state.paid = () => ({ status, headers: pending() });
      const r = await paySite(s.input);
      const copy = r.ok ? r.copies[0] : undefined;
      const lower = Object.fromEntries(Object.entries(pending()).map(([k, v]) => [k.toLowerCase(), v]));
      const body = new Uint8Array(0);
      const terms = { 'payment-required': b64({ x402Version: 2, accepts: [option()] }) };
      loopback.replies = [
        { ok: true, status: 402, headers: terms, body },
        { ok: true, status, headers: lower, body },
      ];
      // A journal number of its own, on a fresh site: a 500 stops the outside run, not the loopback step.
      const l = await payOnce({ ...loopbackInput(s.input), att: 1 });
      if (!l.ok) throw new Error(l.reason);
      expect([copy?.outcome, copy?.status, copy?.code, copy?.pending]).toEqual([
        l.outcome,
        l.status,
        l.reason,
        l.pending,
      ]);
      expect(l.pending).toBe(true);
    }
  });

  it('a pending first copy is not paid, so no later copy goes', async () => {
    const s = await setUp();
    s.state.paid = () => ({ status: 200, headers: pending({ success: true }) });
    const r = await paySite({ ...s.input, sends: { url: PAID, first: 1, later: 1 } });
    expect([r.ok && r.copies.length, s.headers.length]).toEqual([1, 1]);
  });

  it('one pending copy among refusals: the outcome line is not a refusal', async () => {
    const s = await setUp(BURST);
    s.state.paid = () => (s.headers.length === 2 ? { status: 402, headers: pending() } : { status: 402 });
    const r = await paySite({ ...s.input, sends: { url: PAID, first: 3, later: 0 } });
    expect(r.ok && r.copies.filter((c) => c.pending === true).length).toBe(1);
    expect(s.lines().at(-1)).toMatchObject({ result: 'could-not-verify', status: 402, reason: 'settlement-pending' });
    expect([reservedSpend(s.target), s.events().filter((e) => e === 'signed').length]).toEqual(['1000', 1]);
  });

  it('no header of a reply that stopped the run is in the result or the journal', async () => {
    const s = await setUp();
    s.state.paid = (header) => ({ status: 500, headers: { ...pending(), 'X-Echo': header, Vary: 'ZqVaryMarker' } });
    const r = await paySite(s.input);
    const shown = [JSON.stringify(r), inspect(r, { depth: null }), s.journalText()].join('\n');
    expect(r.ok && Object.keys(r.copies[0] ?? {}).sort()).toEqual([
      'bodyLength',
      'bodySha256',
      'cache',
      'code',
      'outcome',
      'pending',
      'settlementPath',
      'status',
    ]);
    expect([shown.includes('ZqVaryMarker'), shown.includes((s.headers[0] ?? 'none').slice(-32))]).toEqual([
      false,
      false,
    ]);
  });
});

describe('a marked 402: the seller says its payment service failed', () => {
  const termsWith = (error: unknown) => ({
    'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [option()], error }),
  });
  const REPLIES: [string, PaidReply, true | undefined][] = [
    ['the marker in a 402’s payment terms', { status: 402, headers: termsWith(FACILITATOR_UNAVAILABLE) }, true],
    ['another code', { status: 402, headers: termsWith('verify_failed') }, undefined],
    ['capitals', { status: 402, headers: termsWith(FACILITATOR_UNAVAILABLE.toUpperCase()) }, undefined],
    ['a longer code', { status: 402, headers: termsWith(`${FACILITATOR_UNAVAILABLE}_x`) }, undefined],
    ['a code that is not text', { status: 402, headers: termsWith([FACILITATOR_UNAVAILABLE]) }, undefined],
    ['the marker in the body only', { status: 402, body: `{"error":"${FACILITATOR_UNAVAILABLE}"}` }, undefined],
    ['terms that cannot be read', { status: 402, headers: { 'PAYMENT-REQUIRED': 'not base64!' } }, undefined],
    ['the marker with a 404', { status: 404, headers: termsWith(FACILITATOR_UNAVAILABLE) }, undefined],
    [
      'the marker beside a pending receipt',
      {
        status: 402,
        headers: {
          ...termsWith(FACILITATOR_UNAVAILABLE),
          ...receipt({ success: false, errorReason: SETTLEMENT_PENDING }),
        },
      },
      true,
    ],
  ];
  it.each(REPLIES)('%s: the same answer as the loopback payment step', async (_name, reply, expected) => {
    const s = await setUp();
    s.state.paid = () => reply;
    const r = await paySite(s.input);
    const copy = r.ok ? r.copies[0] : undefined;
    const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = new TextEncoder().encode(reply.body ?? '');
    const terms = { 'payment-required': b64({ x402Version: 2, accepts: [option()] }) };
    loopback.replies = [
      { ok: true, status: 402, headers: terms, body: new Uint8Array(0) },
      { ok: true, status: reply.status, headers, body },
    ];
    const l = await payOnce({ ...loopbackInput(s.input), att: 1 });
    if (!l.ok || copy === undefined) throw new Error('no result');
    expect([copy.outcome, copy.status, copy.code, copy.unavailable, copy.pending]).toEqual([
      l.outcome,
      l.status,
      l.reason,
      l.unavailable,
      l.pending,
    ]);
    // There only when true.
    expect([copy.unavailable, 'unavailable' in copy]).toEqual([expected, expected === true]);
  });
  it('it changes no journal line, price or stop, and the marker is not in the journal', async () => {
    const s = await setUp();
    s.state.paid = () => ({ status: 402, headers: termsWith(FACILITATOR_UNAVAILABLE) });
    const r = await paySite(s.input);
    expect([r.ok && r.value, reservedSpend(s.target), await next(s.target)]).toEqual(['1000', '1000', 'ok']);
    expect(s.lines().at(-1)).toMatchObject({ ev: 'outcome', result: 'payment-refused', status: 402 });
    expect(s.journalText().includes(FACILITATOR_UNAVAILABLE)).toBe(false);
  });
});
