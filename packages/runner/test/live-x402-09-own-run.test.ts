// runBadPaymentCheck end to end through badSignatureGet, payUnderOnce and payOnce against a fake seller on
// 127.0.0.1 (port 0, in this test only), with a fake buyer key made at run time in a temporary home and a
// journal in a temporary folder, as in live-x402-09-run.test.ts. The fake seller tells the three payments
// apart: all three name the buyer's address, but nobody signed the bad-signature payment; the buyer signed
// the lower payment, for a value below the price, and the ordinary payment, for the price. It answers each
// as the test chooses. No real key, signature or nonce; every 64-hex value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import {
  buildLiveReportDocument,
  createRunContext,
  FACILITATOR_UNAVAILABLE,
  type LiveCheckResult,
  renderHtml,
  renderJson,
  renderMarkdown,
  renderTerminal,
  SETTLEMENT_PENDING,
} from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { type JournalHandle, openJournal } from '../src/journal.js';
import {
  BAD_PAYMENT_RUN_PAYMENTS,
  BAD_PAYMENT_RUN_REQUESTS,
  type BadPaymentRunInput,
  closingOf,
  OWN_TERMS_UNDERPAY,
  paidReplyOf,
  policyAfter,
  runBadPaymentCheck,
  sumSpent,
  underpaymentFacts,
} from '../src/live-x402-09-own-run.js';
import type { PayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { leaks } from './canary.js';
import { payerSigned, readPayment } from './payment-signer.js';

const PREFIX = 'bad-payment-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_TEXT = '{"content":"demo-paid-content"}';
/** What a seller that refuses with a 200 says: nothing was served. */
const ERROR_TEXT = '{"error":"payment not valid"}';

describe('the helpers', () => {
  it('the stated numbers: six requests under the route, two payments, and a lower amount of 500', () => {
    expect([BAD_PAYMENT_RUN_REQUESTS, BAD_PAYMENT_RUN_PAYMENTS, OWN_TERMS_UNDERPAY]).toEqual([6, 2, '500']);
  });

  it('closingOf: paid only when the payment step says paid; none made is not-made', () => {
    expect(closingOf(null)).toBe('not-made');
    expect(closingOf({ ok: true, outcome: 'paid' } as PayResult)).toBe('paid');
    expect(closingOf({ ok: true, outcome: 'payment-refused' } as PayResult)).toBe('not-paid');
    expect(closingOf({ ok: true, outcome: 'could-not-verify' } as PayResult)).toBe('not-paid');
    expect(closingOf({ ok: false, reason: 'no-acceptable-entry' } as PayResult)).toBe('not-paid');
  });

  it('underpaymentFacts: a refusal before the paid request is not sent; a stop at stage send may have sent', () => {
    const none = { status: null, bodySha256: null, bodyLength: null };
    expect(underpaymentFacts({ ok: false, stage: 'choice' } as PayResult)).toEqual({ sent: false, ...none });
    expect(underpaymentFacts({ ok: false, stage: 'input' } as PayResult)).toEqual({ sent: false, ...none });
    expect(underpaymentFacts({ ok: false, stage: 'send' } as PayResult)).toEqual({ sent: true, ...none });
    expect(
      underpaymentFacts({ ok: true, outcome: 'send-failed', status: null, paidRecord: null } as unknown as PayResult),
    ).toEqual({ sent: false, ...none });
    const kept = { status: 200, responseHeaders: [], body: { sha256: 'digest-a', length: 31 } };
    expect(
      underpaymentFacts({
        ok: true,
        outcome: 'could-not-verify',
        status: 200,
        paidRecord: kept,
      } as unknown as PayResult),
    ).toEqual({ sent: true, status: 200, bodySha256: 'digest-a', bodyLength: 31 });
    const refused = { status: 402, responseHeaders: [], body: { sha256: 'digest-b', length: 2 } };
    expect(
      underpaymentFacts({
        ok: true,
        outcome: 'payment-refused',
        status: 402,
        paidRecord: refused,
        unavailable: true,
      } as unknown as PayResult),
    ).toEqual({ sent: true, status: 402, bodySha256: 'digest-b', bodyLength: 2, unavailable: true });
  });

  it('underpaymentFacts: a receipt that decodes and says success is passed on, and no other', () => {
    const kept = { status: 200, responseHeaders: [], body: { sha256: 'digest-a', length: 31 } };
    const of = (settlement?: object, outcome = 'could-not-verify') =>
      underpaymentFacts({
        ok: true,
        outcome,
        status: 200,
        paidRecord: { ...kept, ...(settlement ? { settlement } : {}) },
      } as unknown as PayResult);
    const facts = { sent: true, status: 200, bodySha256: 'digest-a', bodyLength: 31 };
    expect(of()).toEqual(facts);
    expect(of({ decoded: true, success: true })).toEqual({ ...facts, receipt: true });
    expect(of({ decoded: true, success: false })).toEqual(facts);
    expect(of({ decoded: true })).toEqual(facts);
    expect(of({ decoded: false, success: true })).toEqual(facts);
    // settled: only if the payment step says paid (its tests on a receipt), and the receipt gives no error reason.
    const good = { decoded: true, success: true };
    expect(of(good, 'paid')).toEqual({ ...facts, receipt: true, settled: true });
    expect(of({ ...good, errorReason: { code: 'made_up_code' } }, 'paid')).toEqual({ ...facts, receipt: true });
    expect(of({ ...good, errorReason: { codeLength: 90 } }, 'paid')).toEqual({ ...facts, receipt: true });
    expect(of(good, 'payment-refused')).toEqual({ ...facts, receipt: true });
  });

  it('paidReplyOf: the digest and length of the reply to a paid payment, and null for any other', () => {
    const kept = { status: 200, responseHeaders: [], body: { sha256: 'digest-p', length: 31 } };
    const of = (o: object) =>
      paidReplyOf({ ok: true, outcome: 'paid', paidRecord: kept, ...o } as unknown as PayResult);
    expect(of({})).toEqual({ bodySha256: 'digest-p', bodyLength: 31 });
    expect(of({ outcome: 'could-not-verify' })).toBe(null);
    expect(of({ outcome: 'payment-refused' })).toBe(null);
    expect(of({ pending: true })).toBe(null);
    expect(paidReplyOf({ ok: false, reason: 'no-acceptable-entry' } as PayResult)).toBe(null);
    expect(paidReplyOf(null)).toBe(null);
  });

  it('sumSpent and policyAfter: the lower payment is added to spentSoFar as a whole number', () => {
    expect([sumSpent([]), sumSpent(['500', '1000']), sumSpent(['500', '1.5'])]).toEqual(['0', '1500', null]);
    const policy = { payees: [PAYEE], spentSoFar: '999999999999999999999', perRunCap: '1' };
    expect(policyAfter(policy, '0')).toBe(policy);
    expect(policyAfter(policy, '500')).toEqual({ ...policy, spentSoFar: '1000000000000000000499' });
    expect(policyAfter({ spentSoFar: 7 }, '500')).toBe(null);
    expect(policyAfter(null, '500')).toBe(null);
    expect(policyAfter({ spentSoFar: '-1' }, '500')).toBe(null);
  });
});

/** How the seller answers: the request without payment, and each of the three payments. */
type Bad = 'refuse' | 'refuse-paid' | 'serve' | 'error' | 'empty' | 'outage';
type Under =
  | 'refuse'
  | 'refuse-paid'
  | 'refuse-receipt'
  | 'serve'
  | 'error'
  | 'empty'
  | 'settle'
  | 'settle-error'
  | 'settle-empty'
  | 'fail'
  | 'outage';
type Closing = 'pay' | 'refuse' | 'pending';
interface Opts {
  price?: string;
  bad: Bad;
  under: Under;
  closing?: Closing;
  /** Fields that change the receipt on the reply to the lower payment; undefined leaves one out. */
  receipt?: Record<string, unknown>;
  policy?: Record<string, unknown>;
}
interface Seller {
  port: number;
  payer: string;
  unpaid: number;
  bad: number;
  /** The bad-signature payment's whole header, for the leak test only. */
  badHeaders: string[];
  under: string[];
  closing: string[];
  /** The x-demo-tier header of each request, in order. */
  tiers: unknown[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(opts: Opts): Promise<Seller> {
  const price = BigInt(opts.price ?? '1000');
  const s: Seller = {
    port: 0,
    payer: '',
    unpaid: 0,
    bad: 0,
    badHeaders: [],
    under: [],
    closing: [],
    tiers: [],
    close: async () => {},
  };
  const terms = (error?: string) => ({
    x402Version: 2,
    resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` },
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:84532',
        asset: TRANSFER_DOMAIN.verifyingContract,
        amount: price.toString(10),
        payTo: PAYEE,
        maxTimeoutSeconds: 300,
        extra: { name: 'USDC', version: '2' },
      },
    ],
    ...(error ? { error } : {}),
  });
  const required = (res: ServerResponse, error?: string) => {
    const t = terms(error);
    const b64 = Buffer.from(JSON.stringify(t), 'utf8').toString('base64');
    return res.writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64 }).end(JSON.stringify(t));
  };
  const settled = (res: ServerResponse, from: string, text = PAID_TEXT, extra: object = {}, status = 200) => {
    const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: from, ...extra };
    return res
      .writeHead(status, {
        'content-type': 'application/json',
        'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64'),
      })
      .end(text);
  };
  /** A 200 with no receipt: the paid content, an error in its body, or nothing at all. */
  const plain200 = (res: ServerResponse, how: string) => {
    if (how === 'empty') return res.writeHead(200).end();
    return res.writeHead(200, { 'content-type': 'application/json' }).end(how === 'error' ? ERROR_TEXT : PAID_TEXT);
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    s.tiers.push(req.headers['x-demo-tier']);
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.unpaid += 1;
      return required(res);
    }
    const payment = readPayment(header);
    const { from, value } = payment.payload.authorization;
    if (!payerSigned(payment)) {
      s.bad += 1;
      s.badHeaders.push(header);
      if (opts.bad === 'outage') return required(res, FACILITATOR_UNAVAILABLE);
      if (opts.bad === 'refuse') return required(res);
      if (opts.bad === 'refuse-paid') return res.writeHead(402).end(PAID_TEXT);
      return plain200(res, opts.bad);
    }
    if (BigInt(value) < price) {
      s.under.push(value);
      if (opts.under === 'fail') return res.writeHead(500).end('{}');
      if (opts.under === 'outage') return required(res, FACILITATOR_UNAVAILABLE);
      if (opts.under === 'refuse') return required(res);
      if (opts.under === 'refuse-paid') return res.writeHead(402).end(PAID_TEXT);
      if (opts.under === 'refuse-receipt') return settled(res, from, ERROR_TEXT, opts.receipt, 402);
      if (opts.under === 'settle') return settled(res, from, PAID_TEXT, opts.receipt);
      if (opts.under === 'settle-error') return settled(res, from, ERROR_TEXT, opts.receipt);
      if (opts.under === 'settle-empty') return settled(res, from, '', opts.receipt);
      return plain200(res, opts.under);
    }
    s.closing.push(value);
    if (opts.closing === 'refuse') return required(res);
    if (opts.closing === 'pending') return settled(res, from, PAID_TEXT, { errorReason: SETTLEMENT_PENDING });
    return settled(res, from);
  };
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.port = (server.address() as AddressInfo).port;
  s.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return s;
}
// fake seller ends

type Setup = {
  seller: Seller;
  input: BadPaymentRunInput & { ctx: ReturnType<typeof createRunContext> };
  intents: () => [unknown, unknown][];
  journalText: () => string;
};
/** One run's worth of setup: its own seller, key, journal and budgets, removed afterwards. */
async function withSetup(opts: Opts, fn: (s: Setup) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller(opts);
  let journal: ReturnType<typeof openJournal> | undefined;
  try {
    const home = join(root, 'home');
    const folder = join(home, ...walletFolderParts());
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o700);
    let key: Uint8Array;
    do key = new Uint8Array(randomBytes(32));
    while (!secp256k1.utils.isValidSecretKey(key));
    const keyFile = join(folder, 'buyer.key');
    writeFileSync(keyFile, `0x${bytesToHex(key)}\n`);
    chmodSync(keyFile, 0o600);
    const journalDir = join(root, 'journal');
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    journal = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-a' });
    if (!journal.ok) throw new Error(journal.reason);
    const journalFile = join(journalDir, 'journal.jsonl');
    seller.payer = publicKeyToAddress(secp256k1.getPublicKey(key, true));
    const input: Setup['input'] = {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      payer: seller.payer,
      policy: {
        payees: [PAYEE],
        perSignatureCap: '100000',
        perRunCap: '1000000',
        spentSoFar: '0',
        excluded: [],
        ...opts.policy,
      },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
      // The stated numbers exactly: six requests under the one route, burst 0 (one at a time), two payments.
      budget: new RequestBudget({ requestsPerRoute: BAD_PAYMENT_RUN_REQUESTS, burst: 0 }),
      paidBudget: new RequestBudget({ requestsPerRoute: BAD_PAYMENT_RUN_PAYMENTS, burst: 0 }),
      ctx: createRunContext(),
      settlementPath: 'local-facilitator',
      checkVersion: 1,
    };
    // The attempt number and value of each intent line, in order.
    const journalText = () => readFileSync(journalFile, 'utf8');
    const intents = () =>
      journalText()
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .filter((l) => l.ev === 'intent')
        .map((l): [unknown, unknown] => [l.att, l.value]);
    await fn({ seller, input, intents, journalText });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** What the seller saw: requests without payment, bad-signature payments, lower values, ordinary values. */
const seen = (s: Seller) => [s.unpaid, s.bad, s.under, s.closing];
const parts = (r: Awaited<ReturnType<typeof runBadPaymentCheck>>) => [
  [r.invalidSignature.outcome, r.invalidSignature.note],
  [r.ownTerms.outcome, r.ownTerms.note],
];

describe('runBadPaymentCheck, end to end', () => {
  it('(a) both refused, the ordinary payment paid: both found-no-problem, within six requests and two payments', async () => {
    await withSetup({ bad: 'refuse', under: 'refuse', closing: 'pay' }, async ({ seller, input, intents }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['found-no-problem', null],
        ['found-no-problem', null],
      ]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['1500', true, null]);
      expect([r.invalidSignature.subCheckId, r.ownTerms.subCheckId, r.ownTerms.settlementPath]).toEqual([
        'X402-09.invalid-signature',
        'X402-09.own-terms',
        'local-facilitator',
      ]);
      expect(r.ownTerms.counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 });
      // Three requests without payment (one per part and one for the ordinary payment) and three payments.
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
      // Each payment its own attempt number, the lower one first.
      expect(intents()).toEqual([
        [0, '500'],
        [1, '1000'],
      ]);
      // Six requests and two payments used exactly: one more of either is refused.
      expect(input.budget.begin(ROUTE)).toEqual({ ok: false, code: 'route-request-limit' });
      expect(input.paidBudget.begin(ROUTE)).toEqual({ ok: false, code: 'route-request-limit' });
    });
  });

  it('(b) the lower payment served, the bad signature refused: part 1 no problem, part 2 a problem, ordinary payment made', async () => {
    await withSetup({ bad: 'refuse', under: 'serve', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['found-no-problem', null],
        ['found-a-problem', null],
      ]);
      expect([r.spent, r.journaled]).toEqual(['1500', true]);
      // The lower payment served without a receipt: the payment step's own reason, passed on.
      expect(r.reason).toBe('no-settlement-receipt');
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
    });
  });

  it('(c) both served (the lower one with a receipt): both a problem, and the ordinary payment made', async () => {
    await withSetup({ bad: 'serve', under: 'settle', closing: 'pay' }, async ({ seller, input, intents }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['found-a-problem', null],
        ['found-a-problem', null],
      ]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['1500', true, null]);
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
      expect(intents()).toEqual([
        [0, '500'],
        [1, '1000'],
      ]);
      // Still six requests and two payments, and no more.
      expect(input.budget.begin(ROUTE)).toEqual({ ok: false, code: 'route-request-limit' });
      expect(input.paidBudget.begin(ROUTE)).toEqual({ ok: false, code: 'route-request-limit' });
    });
  });

  it.each<{ name: string; bad: Bad; under: Under; closing: Closing; part1: unknown[]; part2: unknown[] }>([
    {
      name: 'both get a 200 with the paid content',
      bad: 'serve',
      under: 'serve',
      closing: 'pay',
      part1: ['found-a-problem', null],
      part2: ['found-a-problem', null],
    },
    {
      name: 'both get a 200 with an error in its body',
      bad: 'error',
      under: 'error',
      closing: 'pay',
      part1: ['could-not-verify', 'success-not-matched'],
      part2: ['could-not-verify', 'success-not-matched'],
    },
    {
      name: 'both get an empty 200',
      bad: 'empty',
      under: 'empty',
      closing: 'pay',
      part1: ['could-not-verify', 'reply-unclear'],
      part2: ['could-not-verify', 'reply-unclear'],
    },
    {
      name: 'the lower payment gets an error body with a success receipt',
      bad: 'refuse',
      under: 'settle-error',
      closing: 'pay',
      part1: ['found-no-problem', null],
      part2: ['found-a-problem', null],
    },
    {
      name: 'the lower payment gets an empty 200 with a success receipt',
      bad: 'refuse',
      under: 'settle-empty',
      closing: 'pay',
      part1: ['found-no-problem', null],
      part2: ['found-a-problem', null],
    },
    {
      name: 'both get the paid content, the lower one with a receipt, and the ordinary payment is refused',
      bad: 'serve',
      under: 'settle',
      closing: 'refuse',
      part1: ['could-not-verify', 'success-not-matched'],
      part2: ['found-a-problem', null],
    },
    {
      name: 'both get the paid content with no receipt, and the ordinary payment is refused',
      bad: 'serve',
      under: 'serve',
      closing: 'refuse',
      part1: ['could-not-verify', 'success-not-matched'],
      part2: ['could-not-verify', 'success-not-matched'],
    },
    {
      name: 'both get the paid content with no receipt, and the ordinary payment is pending',
      bad: 'serve',
      under: 'serve',
      closing: 'pending',
      part1: ['could-not-verify', 'settlement-pending'],
      part2: ['could-not-verify', 'settlement-pending'],
    },
    {
      name: 'the lower payment gets a receipt, and the ordinary payment is pending',
      bad: 'refuse',
      under: 'settle',
      closing: 'pending',
      part1: ['could-not-verify', 'settlement-pending'],
      part2: ['found-a-problem', null],
    },
    {
      name: 'the outage code on the bad signature, and an error body for the lower payment',
      bad: 'outage',
      under: 'error',
      closing: 'pay',
      part1: ['could-not-verify', 'facilitator-unavailable'],
      part2: ['could-not-verify', 'success-not-matched'],
    },
  ])(
    '(c2) $name: $part1, $part2, within six requests and two payments',
    async ({ bad, under, closing, part1, part2 }) => {
      await withSetup({ bad, under, closing }, async ({ seller, input }) => {
        const r = await runBadPaymentCheck(input);
        expect(parts(r)).toEqual([part1, part2]);
        expect([r.spent, r.journaled]).toEqual(['1500', true]);
        expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
      });
    },
  );

  // The route asks 1000, and the lower payment signed 500.
  const FAILING: { name: string; receipt: Record<string, unknown> }[] = [
    { name: 'no transaction', receipt: { transaction: undefined } },
    { name: 'another network', receipt: { network: 'eip155:8453' } },
    { name: "the route's price as its amount", receipt: { amount: '1000' } },
    { name: 'an error reason', receipt: { errorReason: 'made_up_code' } },
  ];

  it.each(FAILING)(
    '(c3) a success receipt with $name does not count on its own: the reply is judged by its content',
    async ({ receipt }) => {
      const run = async (under: Under, closing: Closing) => {
        let got: unknown[] | undefined;
        await withSetup({ bad: 'refuse', under, closing, receipt }, async ({ seller, input }) => {
          const r = await runBadPaymentCheck(input);
          got = [r.ownTerms.outcome, r.ownTerms.note];
          expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
        });
        return got;
      };
      expect(await run('settle-error', 'pay')).toEqual(['could-not-verify', 'success-not-matched']);
      expect(await run('settle-empty', 'pay')).toEqual(['could-not-verify', 'reply-unclear']);
      expect(await run('settle', 'refuse')).toEqual(['could-not-verify', 'success-not-matched']);
      // The same reply as the paid one is still a problem, whatever its receipt.
      expect(await run('settle', 'pay')).toEqual(['found-a-problem', null]);
    },
  );

  it('(c4) a success receipt whose amount is the one the lower payment signed does count: found-a-problem', async () => {
    const opts: Opts = { bad: 'refuse', under: 'settle-error', closing: 'pay', receipt: { amount: '500' } };
    await withSetup(opts, async ({ input }) => {
      const r = await runBadPaymentCheck(input);
      expect([r.ownTerms.outcome, r.ownTerms.note]).toEqual(['found-a-problem', null]);
    });
  });

  it.each([{ name: 'nothing else changed', receipt: {} }, ...FAILING])(
    '(c5) a 402 to the lower payment with a success receipt ($name): refusal-not-clear',
    async ({ receipt }) => {
      const opts: Opts = { bad: 'refuse', under: 'refuse-receipt', closing: 'pay', receipt };
      await withSetup(opts, async ({ seller, input }) => {
        const r = await runBadPaymentCheck(input);
        expect(parts(r)).toEqual([
          ['found-no-problem', null],
          ['could-not-verify', 'refusal-not-clear'],
        ]);
        expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
      });
    },
  );

  it('(c6) a 402 with the paid content in its body, for both bad payments: both refusal-not-clear', async () => {
    await withSetup({ bad: 'refuse-paid', under: 'refuse-paid', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['could-not-verify', 'refusal-not-clear'],
        ['could-not-verify', 'refusal-not-clear'],
      ]);
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
    });
  });

  it("(c7) the caller's header reaches all six requests", async () => {
    await withSetup({ bad: 'refuse', under: 'refuse', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck({ ...input, headers: { 'x-demo-tier': 'gold' } });
      expect([r.invalidSignature.outcome, r.ownTerms.outcome]).toEqual(['found-no-problem', 'found-no-problem']);
      expect(seller.tiers).toEqual(Array(6).fill('gold'));
    });
  });

  it.each([
    { name: 'the lower payment', att: 0 },
    { name: 'the ordinary payment', att: 1 },
  ])(
    "(c8) one journal write fails, the closing line of $name: journaled is false, and the results are the run's own",
    async ({ att }) => {
      await withSetup({ bad: 'refuse', under: 'refuse', closing: 'pay' }, async ({ seller, input }) => {
        let failed = 0;
        const journal: JournalHandle = {
          append: (entry) => {
            const line = entry as { ev?: unknown; att?: unknown };
            if (line.ev !== 'outcome' || line.att !== att) return input.journal.append(entry);
            failed += 1;
            return { ok: false, reason: 'journal-write-failed' };
          },
          unfinished: () => input.journal.unfinished(),
          close: () => input.journal.close(),
        };
        const r = await runBadPaymentCheck({ ...input, journal });
        expect(failed).toBe(1);
        expect(r.journaled).toBe(false);
        expect(parts(r)).toEqual([
          ['found-no-problem', null],
          ['found-no-problem', null],
        ]);
        expect(r.spent).toBe('1500');
        expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
      });
    },
  );

  it('(d) both refused, the ordinary payment refused: both could-not-verify, working-payment-failed', async () => {
    await withSetup({ bad: 'refuse', under: 'refuse', closing: 'refuse' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['could-not-verify', 'working-payment-failed'],
        ['could-not-verify', 'working-payment-failed'],
      ]);
      expect([r.spent, r.journaled]).toEqual(['1500', true]);
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
    });
  });

  it('(e) a 500 for the lower payment, the bad signature refused: part 2 reply-unclear, ordinary payment still made', async () => {
    await withSetup({ bad: 'refuse', under: 'fail', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['found-no-problem', null],
        ['could-not-verify', 'reply-unclear'],
      ]);
      expect([r.spent, r.reason]).toEqual(['1500', 'unexpected-status']);
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
    });
  });

  it('(f) the outage code on the lower payment: part 2 facilitator-unavailable', async () => {
    await withSetup({ bad: 'refuse', under: 'outage', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['found-no-problem', null],
        ['could-not-verify', 'facilitator-unavailable'],
      ]);
      expect(r.spent).toBe('1500');
      expect(seen(seller)).toEqual([3, 1, ['500'], ['1000']]);
    });
  });

  it('(f2) the outage code on both: no ordinary payment, both facilitator-unavailable', async () => {
    await withSetup({ bad: 'outage', under: 'outage', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck(input);
      expect(parts(r)).toEqual([
        ['could-not-verify', 'facilitator-unavailable'],
        ['could-not-verify', 'facilitator-unavailable'],
      ]);
      expect(r.spent).toBe('500');
      expect(seen(seller)).toEqual([2, 1, ['500'], []]);
    });
  });

  it('(g) a seller priced at 500: the lower payment is refused before anything is made, part 2 payment-not-sent', async () => {
    await withSetup(
      { price: '500', bad: 'refuse', under: 'serve', closing: 'pay' },
      async ({ seller, input, intents }) => {
        const r = await runBadPaymentCheck(input);
        expect(parts(r)).toEqual([
          ['found-no-problem', null],
          ['could-not-verify', 'payment-not-sent'],
        ]);
        expect(r.ownTerms.counts).toEqual({ copies: 1, sent: 0, delivered: 0, refused: 0, unclear: 1 });
        // Only the ordinary payment, at the price, was made.
        expect([r.spent, r.reason]).toEqual(['500', 'underpay-not-below-terms']);
        expect(seen(seller)).toEqual([3, 1, [], ['500']]);
        expect(intents()).toEqual([[1, '500']]);
      },
    );
  });

  it('(h) no valid check version: input-invalid for both parts, and nothing is sent', async () => {
    await withSetup({ bad: 'serve', under: 'serve', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck({ ...input, checkVersion: 0 });
      expect(parts(r)).toEqual([
        ['could-not-verify', 'input-invalid'],
        ['could-not-verify', 'input-invalid'],
      ]);
      expect([r.ownTerms.subCheckId, r.spent, r.journaled, r.reason]).toEqual([
        'X402-09.own-terms',
        '0',
        false,
        'check-version-invalid',
      ]);
      expect(seen(seller)).toEqual([0, 0, [], []]);
    });
  });

  it('(i) a target the loopback check refuses: nothing is sent', async () => {
    await withSetup({ bad: 'serve', under: 'serve', closing: 'pay' }, async ({ seller, input }) => {
      const r = await runBadPaymentCheck({ ...input, target: { origin: `https://127.0.0.1:${seller.port}` } });
      expect([r.invalidSignature.outcome, r.ownTerms.outcome, r.ownTerms.note]).toEqual([
        'could-not-verify',
        'could-not-verify',
        'payment-not-sent',
      ]);
      expect(r.spent).toBe('0');
      expect(seen(seller)).toEqual([0, 0, [], []]);
    });
  });

  it('(j) the run cap holds across both payments: with a cap of 1499 the ordinary payment is refused before anything is made', async () => {
    await withSetup(
      { bad: 'refuse', under: 'refuse', closing: 'pay', policy: { perRunCap: '1499' } },
      async ({ seller, input, intents }) => {
        const r = await runBadPaymentCheck(input);
        expect(parts(r)).toEqual([
          ['could-not-verify', 'working-payment-failed'],
          ['could-not-verify', 'working-payment-failed'],
        ]);
        expect([r.spent, r.reason]).toEqual(['500', 'no-acceptable-entry']);
        expect(seen(seller)).toEqual([3, 1, ['500'], []]);
        expect(intents()).toEqual([[0, '500']]);
      },
    );
  });
});

describe('the bad-signature payment leaves no trace', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each<{ name: string; bad: Bad; outcome: string }>([
    { name: 'refused', bad: 'refuse', outcome: 'found-no-problem' },
    { name: 'served', bad: 'serve', outcome: 'found-a-problem' },
  ])(
    '$name: the payer address, signature, nonce and header are in no report, journal, result or log',
    async ({ bad, outcome }) => {
      const spies = [
        vi.spyOn(console, 'log'),
        vi.spyOn(console, 'info'),
        vi.spyOn(console, 'warn'),
        vi.spyOn(console, 'error'),
        vi.spyOn(console, 'debug'),
        vi.spyOn(process.stdout, 'write'),
        vi.spyOn(process.stderr, 'write'),
      ];
      await withSetup({ bad, under: 'refuse', closing: 'pay' }, async ({ seller, input, journalText }) => {
        const r = await runBadPaymentCheck(input);
        const results: LiveCheckResult[] = [r.invalidSignature, r.ownTerms];
        const doc = buildLiveReportDocument('Test product', 'the demo seller', results, 6);
        const texts = {
          result: inspect(r, { depth: 9 }),
          'result as JSON': JSON.stringify(r),
          journal: journalText(),
          'terminal report': renderTerminal(doc),
          'Markdown report': renderMarkdown(doc),
          'HTML report': renderHtml(doc),
          'JSON report': renderJson(doc),
        };
        // Nothing was printed, by the run or by the report builder.
        for (const spy of spies) expect(spy).not.toHaveBeenCalled();
        // The texts are real ones: the part's result is in each report, and the journal holds the run's lines.
        expect(r.invalidSignature.outcome).toBe(outcome);
        expect(texts['JSON report']).toContain('X402-09.invalid-signature');
        expect(texts.journal).toContain('"ev":"outcome"');
        const header = seller.badHeaders[0] ?? '';
        const { authorization, signature } = readPayment(header).payload;
        expect(authorization.from).toBe(seller.payer);
        const markers = {
          address: seller.payer.slice(2),
          signature: signature.slice(2),
          nonce: authorization.nonce.slice(2),
          header,
        };
        for (const [name, text] of Object.entries(texts)) {
          expect(leaks(text, markers), name).toEqual([]);
          // And no run of 8 characters from any of them, or from any other payment of this run.
          expect(input.ctx.holdsSecret(text), name).toBe(false);
        }
        // The search itself works: it finds each one in a text that does hold it.
        for (const [name, marker] of Object.entries(markers)) {
          expect(leaks(`x ${marker} x`, markers).includes(`${name} as plain`), name).toBe(true);
        }
      });
    },
  );
});
