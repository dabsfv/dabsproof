// runBadSignatureCheck end to end through badSignatureGet and payOnce against a fake seller on 127.0.0.1
// (port 0, in this test only), with a fake buyer key made at run time in a temporary home and a journal in
// a temporary folder, as in live-x402-04-run.test.ts. Both payments name the buyer's address, so the fake
// seller tells them apart by recovering who signed: the buyer signed the ordinary one, and nobody signed the
// bad one. It answers each as the test chooses, or, for the planted faults at the end, applies one rule to
// both as a seller would. No real key, signature or nonce; every 64-hex value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext, FACILITATOR_UNAVAILABLE, SETTLEMENT_PENDING } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import {
  BAD_SIGNATURE_RUN_PAYMENTS,
  BAD_SIGNATURE_RUN_REQUESTS,
  type BadSignatureRunInput,
  paidReplyOf,
  runBadSignatureCheck,
  workingOf,
} from '../src/live-x402-09-run.js';
import { type PayResult, payOnce } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { hasForm, payerSigned, readPayment, type SeenPayment, signedBy } from './payment-signer.js';

const PREFIX = 'bad-signature-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_TEXT = '{"content":"demo-paid-content"}';
/** What a seller that refuses with a 200 says: nothing was served. */
const ERROR_TEXT = '{"error":"payment not valid"}';

describe('workingOf and paidReplyOf', () => {
  it('paid only when the payment step says paid; none made is not-made', () => {
    expect(workingOf(null)).toBe('not-made');
    expect(workingOf({ ok: true, outcome: 'paid' } as PayResult)).toBe('paid');
    expect(workingOf({ ok: true, outcome: 'payment-refused' } as PayResult)).toBe('not-paid');
    expect(workingOf({ ok: true, outcome: 'could-not-verify' } as PayResult)).toBe('not-paid');
    expect(workingOf({ ok: false, reason: 'burst-limit' } as PayResult)).toBe('not-paid');
  });

  it('paidReplyOf: the digest and length of the reply to a paid payment, and null for any other', () => {
    const kept = { status: 200, responseHeaders: [], body: { sha256: 'digest-p', length: 31 } };
    const of = (o: object) =>
      paidReplyOf({ ok: true, outcome: 'paid', paidRecord: kept, ...o } as unknown as PayResult);
    expect(of({})).toEqual({ bodySha256: 'digest-p', bodyLength: 31 });
    expect(of({ outcome: 'could-not-verify' })).toBe(null);
    expect(of({ outcome: 'payment-refused' })).toBe(null);
    expect(of({ pending: true })).toBe(null);
    expect(paidReplyOf({ ok: false, reason: 'burst-limit' } as PayResult)).toBe(null);
    expect(paidReplyOf(null)).toBe(null);
  });

  it('the stated numbers: four requests under the route and one payment', () => {
    expect([BAD_SIGNATURE_RUN_REQUESTS, BAD_SIGNATURE_RUN_PAYMENTS]).toEqual([4, 1]);
  });
});

/** How the seller answers: the request without payment, the bad payment, and the ordinary payment. */
type Unpaid = 'terms' | 'fail';
type Bad =
  | 'refuse'
  | 'refuse-paid'
  | 'refuse-receipt'
  | 'serve'
  | 'error'
  | 'empty'
  | 'error-receipt'
  | 'fail'
  | 'reset'
  | 'outage';
type Good = 'pay' | 'refuse' | 'pending';
interface Seller {
  port: number;
  payer: string;
  unpaid: number;
  bad: number;
  good: number;
  /** The resource in each payment, bad or ordinary. */
  resources: unknown[];
  /** The payer each payment names, in order. */
  payers: string[];
  /** The accepted entry each payment echoes, in order. */
  accepted: unknown[];
  /** The x-demo-tier header of each request, in order. */
  tiers: unknown[];
  close: () => Promise<void>;
}
/** A seller's one rule for taking a payment, used for both payments instead of bad and good. */
type Rule = (payment: SeenPayment, payer: string) => boolean;
/** The description and mimeType in the seller's terms; neither is sent if not given. */
type Texts = Record<string, string>;

type Opts = { unpaid?: Unpaid; bad: Bad; good?: Good; texts?: Texts; rule?: Rule; accepts?: readonly unknown[] };

/** The one entry the seller lists unless a test gives its own. */
const ENTRY = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: TRANSFER_DOMAIN.verifyingContract,
  amount: '1000',
  payTo: PAYEE,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
};

// fake seller begins
async function startSeller(opts: Opts): Promise<Seller> {
  const s: Seller = {
    port: 0,
    payer: '',
    unpaid: 0,
    bad: 0,
    good: 0,
    resources: [],
    payers: [],
    accepted: [],
    tiers: [],
    close: async () => {},
  };
  const terms = (error?: string) => ({
    x402Version: 2,
    resource: { url: `http://127.0.0.1:${s.port}${ROUTE}`, ...opts.texts },
    accepts: opts.accepts ?? [ENTRY],
    ...(error ? { error } : {}),
  });
  const required = (res: ServerResponse, error?: string) => {
    const t = terms(error);
    const b64 = Buffer.from(JSON.stringify(t), 'utf8').toString('base64');
    return res.writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64 }).end(JSON.stringify(t));
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    s.tiers.push(req.headers['x-demo-tier']);
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.unpaid += 1;
      if (opts.unpaid === 'fail') return res.writeHead(500).end('{}');
      return required(res);
    }
    const payment = readPayment(header);
    const receiptOf = (o: object = {}) => ({
      'content-type': 'application/json',
      'PAYMENT-RESPONSE': Buffer.from(
        JSON.stringify({
          success: true,
          transaction: TX_HASH,
          network: 'eip155:84532',
          payer: payment.payload.authorization.from,
          ...o,
        }),
        'utf8',
      ).toString('base64'),
    });
    s.resources.push(payment.resource);
    const from = payment.payload.authorization.from;
    s.payers.push(from);
    s.accepted.push(payment.accepted);
    const taken = opts.rule?.(payment, s.payer);
    if (!payerSigned(payment)) {
      s.bad += 1;
      if (taken === false) return required(res);
      if (opts.bad === 'reset') return req.socket.destroy();
      if (opts.bad === 'fail') return res.writeHead(500).end('{}');
      if (opts.bad === 'outage') return required(res, FACILITATOR_UNAVAILABLE);
      if (taken === undefined && opts.bad === 'refuse') return required(res);
      if (opts.bad === 'error') return res.writeHead(200, { 'content-type': 'application/json' }).end(ERROR_TEXT);
      if (opts.bad === 'error-receipt') return res.writeHead(200, receiptOf()).end(ERROR_TEXT);
      if (opts.bad === 'refuse-paid') return res.writeHead(402).end(PAID_TEXT);
      if (opts.bad === 'refuse-receipt') return res.writeHead(402, receiptOf()).end(ERROR_TEXT);
      if (opts.bad === 'empty') return res.writeHead(200).end();
      return res.writeHead(200, { 'content-type': 'application/json' }).end(PAID_TEXT);
    }
    s.good += 1;
    if (opts.good === 'refuse' || taken === false) return required(res);
    return res
      .writeHead(200, receiptOf(opts.good === 'pending' ? { errorReason: SETTLEMENT_PENDING } : {}))
      .end(PAID_TEXT);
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

/** One run's worth of setup: its own seller, key, journal and budgets, removed afterwards. */
async function withSetup(opts: Opts, fn: (s: { seller: Seller; input: BadSignatureRunInput }) => Promise<void>) {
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
    seller.payer = publicKeyToAddress(secp256k1.getPublicKey(key, true));
    const input: BadSignatureRunInput = {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      payer: seller.payer,
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
      // The stated numbers exactly: four requests under the one route, burst 0 (one at a time).
      budget: new RequestBudget({ requestsPerRoute: BAD_SIGNATURE_RUN_REQUESTS, burst: 0 }),
      paidBudget: new RequestBudget({ requestsPerRoute: BAD_SIGNATURE_RUN_PAYMENTS, burst: 0 }),
      ctx: createRunContext(),
      settlementPath: 'local-facilitator',
      checkVersion: 1,
    };
    await fn({ seller, input });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const seen = (s: Seller) => [s.unpaid, s.bad, s.good];

describe('runBadSignatureCheck, end to end', () => {
  it('a 402 for the bad payment, then a paid ordinary payment: found-no-problem, within the four requests', async () => {
    await withSetup({ bad: 'refuse', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-no-problem', null]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['1000', true, null]);
      expect([r.invalidSignature.checkId, r.invalidSignature.subCheckId, r.invalidSignature.settlementPath]).toEqual([
        'X402-09',
        'X402-09.invalid-signature',
        'local-facilitator',
      ]);
      // The check's two requests, then the payment step's two; both payments name the same payer, alike.
      expect(seen(seller)).toEqual([2, 1, 1]);
      expect(seller.payers).toEqual([input.payer, input.payer]);
      expect(input.budget.begin(ROUTE)).toEqual({ ok: false, code: 'route-request-limit' });
    });
  });

  it.each<{ name: string; texts: Texts }>([
    { name: 'missing', texts: {} },
    { name: 'empty', texts: { description: '', mimeType: '' } },
  ])(
    'terms whose description and mimeType are $name: judged, both payments carrying them as sent',
    async ({ texts }) => {
      await withSetup({ bad: 'refuse', good: 'pay', texts }, async ({ seller, input }) => {
        const r = await runBadSignatureCheck(input);
        expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-no-problem', null]);
        expect(seen(seller)).toEqual([2, 1, 1]);
        const sent = { url: `http://127.0.0.1:${seller.port}${ROUTE}`, ...texts };
        expect(seller.resources).toStrictEqual([sent, sent]);
      });
    },
  );

  it('a 200 with the paid content for the bad payment: found-a-problem, once the ordinary payment shows what that is', async () => {
    await withSetup({ bad: 'serve', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-a-problem', null]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['1000', true, null]);
      expect(seen(seller)).toEqual([2, 1, 1]);
      expect(input.budget.begin(ROUTE)).toEqual({ ok: false, code: 'route-request-limit' });
    });
  });

  it.each<{ name: string; bad: Bad; good: Good; note: string }>([
    { name: 'a 200 with an error in its body', bad: 'error', good: 'pay', note: 'success-not-matched' },
    { name: 'the same with a success receipt', bad: 'error-receipt', good: 'pay', note: 'success-not-matched' },
    { name: 'an empty 200', bad: 'empty', good: 'pay', note: 'reply-unclear' },
    { name: 'a 402 with the paid content in its body', bad: 'refuse-paid', good: 'pay', note: 'refusal-not-clear' },
    { name: 'the paid content, ordinary payment refused', bad: 'serve', good: 'refuse', note: 'success-not-matched' },
    { name: 'the paid content, ordinary payment pending', bad: 'serve', good: 'pending', note: 'settlement-pending' },
  ])('$name: could-not-verify, $note, within the four requests and one payment', async ({ bad, good, note }) => {
    await withSetup({ bad, good }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['could-not-verify', note]);
      expect([r.spent, r.journaled]).toEqual(['1000', true]);
      expect(seen(seller)).toEqual([2, 1, 1]);
    });
  });

  it('a 402 with a success receipt for the bad payment: the receipt is not counted (found-no-problem)', async () => {
    await withSetup({ bad: 'refuse-receipt', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-no-problem', null]);
      expect(seen(seller)).toEqual([2, 1, 1]);
    });
  });

  it("the caller's header reaches all four requests", async () => {
    await withSetup({ bad: 'refuse', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck({ ...input, headers: { 'x-demo-tier': 'gold' } });
      expect(r.invalidSignature.outcome).toBe('found-no-problem');
      expect(seller.tiers).toEqual(['gold', 'gold', 'gold', 'gold']);
    });
  });

  it('a payment header among the caller headers: nothing is sent', async () => {
    await withSetup({ bad: 'serve', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck({ ...input, headers: { 'X-PAYMENT': 'made-up' } });
      expect([r.invalidSignature.outcome, r.spent]).toEqual(['could-not-verify', '0']);
      expect(seen(seller)).toEqual([0, 0, 0]);
    });
  });

  // Each seller has one rule, used for the bad payment and the ordinary one alike. All but the last have a
  // fault: nothing they look at tells them that nobody signed.
  it.each<{ name: string; rule: Rule }>([
    { name: "looks at the signature's form only", rule: (p) => hasForm(p.payload.signature) },
    { name: 'recovers who signed but never compares it with the payer', rule: (p) => signedBy(p) !== null },
    {
      name: 'looks only at whether the payer is a wallet it knows',
      rule: (p, payer) => p.payload.authorization.from.toLowerCase() === payer.toLowerCase(),
    },
    {
      name: 'looks at the form and at the payer, each on its own',
      rule: (p, payer) =>
        hasForm(p.payload.signature) && p.payload.authorization.from.toLowerCase() === payer.toLowerCase(),
    },
  ])('a seller that $name: found-a-problem', async ({ rule }) => {
    await withSetup({ bad: 'refuse', good: 'pay', rule }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-a-problem', null]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['1000', true, null]);
      expect(seen(seller)).toEqual([2, 1, 1]);
    });
  });

  it('a seller that compares who signed with the payer: found-no-problem', async () => {
    await withSetup({ bad: 'serve', good: 'pay', rule: payerSigned }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-no-problem', null]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['1000', true, null]);
      expect(seen(seller)).toEqual([2, 1, 1]);
    });
  });

  it('a seller that looks only at the address it recovers, never at the payer: not caught (found-no-problem)', async () => {
    // The fault is there, and the page lists it as not covered: only the test address holds funds here.
    const rule: Rule = (p, funded) => signedBy(p) === funded.toLowerCase();
    await withSetup({ bad: 'serve', good: 'pay', rule }, async ({ input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-no-problem', null]);
    });
  });

  it('a 402 for the bad payment, then an ordinary payment the seller refuses: working-payment-failed', async () => {
    await withSetup({ bad: 'refuse', good: 'refuse' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual([
        'could-not-verify',
        'working-payment-failed',
      ]);
      expect([r.spent, r.journaled]).toEqual(['1000', true]);
      expect(seen(seller)).toEqual([2, 1, 1]);
    });
  });

  it.each([
    { name: 'a 500 for the bad payment', opts: { bad: 'fail' as Bad }, note: 'reply-unclear', seen: [1, 1, 0] },
    { name: 'a reset for the bad payment', opts: { bad: 'reset' as Bad }, note: 'reply-unclear', seen: [1, 1, 0] },
    {
      name: 'a 402 with the facilitator-unavailable code',
      opts: { bad: 'outage' as Bad },
      note: 'facilitator-unavailable',
      seen: [1, 1, 0],
    },
    {
      name: 'a failing seller: a 500 without payment',
      opts: { unpaid: 'fail' as Unpaid, bad: 'serve' as Bad },
      note: 'not-a-paid-route',
      seen: [1, 0, 0],
    },
  ])('$name: could-not-verify, $note, and no ordinary payment', async ({ opts, note, seen: expected }) => {
    await withSetup(opts, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['could-not-verify', note]);
      expect([r.spent, r.journaled]).toEqual(['0', false]);
      expect(seen(seller)).toEqual(expected);
    });
  });

  it('a target the loopback check refuses: nothing is sent', async () => {
    await withSetup({ bad: 'serve', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck({ ...input, target: { origin: `https://127.0.0.1:${seller.port}` } });
      expect(r.invalidSignature.outcome).toBe('could-not-verify');
      expect(r.spent).toBe('0');
      expect(seen(seller)).toEqual([0, 0, 0]);
    });
  });

  it('no valid check version: input-invalid, and nothing is sent', async () => {
    await withSetup({ bad: 'serve', good: 'pay' }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck({ ...input, checkVersion: 0 });
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['could-not-verify', 'input-invalid']);
      expect([r.spent, r.reason]).toEqual(['0', 'check-version-invalid']);
      expect(seen(seller)).toEqual([0, 0, 0]);
    });
  });
});

// The sender works out for itself which entry the ordinary payment would choose, as it may not import the payment
// step. Here both make their choice on the same terms and policy, and the seller compares who signed with the
// payer, so that both payments are sent.
describe('the bad payment and the ordinary one name the same entry', () => {
  const OTHER = `0x${'4'.repeat(40)}`;
  const ZERO = `0x${'0'.repeat(40)}`;
  const at = (amount: string, change: Record<string, unknown> = {}) => ({ ...ENTRY, amount, ...change });
  const extra = (change: Record<string, unknown>) => ({ extra: { ...ENTRY.extra, ...change } });
  type Policy = Record<string, unknown>;
  /** Each has a cheaper entry first that the run cannot pay, then one it can. */
  const SKIPPED: [string, Record<string, unknown>][] = [
    ['another scheme', { scheme: 'upto' }],
    ['mainnet', { network: 'eip155:8453' }],
    ['another token', { asset: OTHER }],
    ['another token name', extra({ name: 'USD Coin' })],
    ['another token version', extra({ version: '1' })],
    ['no token name or version', { extra: {} }],
    ['the permit2 transfer method', extra({ assetTransferMethod: 'permit2' })],
    ['a payee the policy does not list', { payTo: OTHER }],
    ['a payee that is not an address', { payTo: 'seller' }],
    ['an amount of 0', { amount: '0' }],
    ['an amount that is not a whole number', { amount: '0.5' }],
    ['a window of 0 seconds', { maxTimeoutSeconds: 0 }],
    ['a window over 300 seconds', { maxTimeoutSeconds: 301 }],
  ];
  const CASES: { name: string; accepts: unknown[]; pick: number | null; policy?: Policy }[] = [
    { name: 'one entry', accepts: [at('1000')], pick: 0 },
    { name: 'the cheapest is last', accepts: [at('3000'), at('2000'), at('1000')], pick: 2 },
    { name: 'the cheapest by number, not by text', accepts: [at('1000'), at('999')], pick: 1 },
    { name: 'equal prices: the first', accepts: [at('1000', { tag: 'a' }), at('1000', { tag: 'b' })], pick: 0 },
    ...SKIPPED.map(([name, change]) => ({ name: `first: ${name}`, accepts: [at('500', change), at('1000')], pick: 1 })),
    {
      name: 'the eip3009 method, named',
      accepts: [at('2000'), at('1000', extra({ assetTransferMethod: 'eip3009' }))],
      pick: 1,
    },
    {
      name: 'the token and payee in another letter case',
      accepts: [at('2000'), at('1000', { asset: ENTRY.asset.toLowerCase() })],
      pick: 1,
    },
    {
      name: 'a second payee on the list',
      accepts: [at('2000'), at('1000', { payTo: OTHER })],
      pick: 1,
      policy: { payees: [PAYEE, OTHER] },
    },
    {
      name: 'an amount at the signature cap',
      accepts: [at('1501'), at('1500')],
      pick: 1,
      policy: { perSignatureCap: '1500' },
    },
    {
      name: 'an amount that just fits the run cap',
      accepts: [at('1000')],
      pick: 0,
      policy: { perRunCap: '5000', spentSoFar: '4000' },
    },
    {
      name: 'none: only entries that cannot be paid',
      accepts: SKIPPED.map(([, change]) => at('500', change)),
      pick: null,
    },
    {
      name: 'none: over the signature cap',
      accepts: [at('1001'), at('1002')],
      pick: null,
      policy: { perSignatureCap: '1000' },
    },
    {
      name: 'none: over the run cap with what is spent',
      accepts: [at('1000')],
      pick: null,
      policy: { perRunCap: '5000', spentSoFar: '4001' },
    },
    {
      name: 'none: a cap over the hard limit',
      accepts: [at('1000')],
      pick: null,
      policy: { perSignatureCap: '100001' },
    },
    {
      name: 'none: a run cap over the hard limit',
      accepts: [at('1000')],
      pick: null,
      policy: { perRunCap: '1000001' },
    },
    { name: 'none: no payees', accepts: [at('1000')], pick: null, policy: { payees: [] } },
    { name: 'none: six payees', accepts: [at('1000')], pick: null, policy: { payees: Array(6).fill(PAYEE) } },
    {
      name: 'none: the zero address among the payees',
      accepts: [at('1000')],
      pick: null,
      policy: { payees: [PAYEE, ZERO] },
    },
    { name: 'none: the payee is excluded', accepts: [at('1000')], pick: null, policy: { excluded: [PAYEE] } },
    {
      name: 'none: an excluded value that is not an address',
      accepts: [at('1000')],
      pick: null,
      policy: { excluded: ['x'] },
    },
  ];

  it.each(CASES)('$name', async ({ accepts, pick, policy }) => {
    await withSetup({ bad: 'serve', good: 'pay', rule: payerSigned, accepts }, async ({ seller, input }) => {
      const given = { ...input, policy: { ...(input.policy as Policy), ...policy } };
      const r = await runBadSignatureCheck(given);
      const { outcome, note } = r.invalidSignature;
      if (pick !== null) {
        expect(seller.accepted).toEqual([accepts[pick], accepts[pick]]);
        expect([outcome, note]).toEqual(['found-no-problem', null]);
        return;
      }
      // No payment of either kind: the check sends none, and the payment step, asked on its own, agrees.
      expect([outcome, note, r.spent]).toEqual(['could-not-verify', 'reply-unclear', '0']);
      expect(seen(seller)).toEqual([1, 0, 0]);
      expect((await payOnce(given)).reason).toBe('no-acceptable-entry');
      expect(seen(seller)).toEqual([2, 0, 0]);
    });
  });

  it.each([
    { name: 'a permit2 entry first', first: extra({ assetTransferMethod: 'permit2' }) },
    { name: 'a mainnet entry first', first: { network: 'eip155:8453' } },
  ])("a seller that looks at the signature's form only, with $name: found-a-problem", async ({ first }) => {
    const usable = (p: SeenPayment) => JSON.stringify(p.accepted) === JSON.stringify(ENTRY);
    const rule: Rule = (p) => usable(p) && hasForm(p.payload.signature);
    const accepts = [at('1000', first), ENTRY];
    await withSetup({ bad: 'refuse', good: 'pay', rule, accepts }, async ({ seller, input }) => {
      const r = await runBadSignatureCheck(input);
      expect([r.invalidSignature.outcome, r.invalidSignature.note]).toEqual(['found-a-problem', null]);
      expect(seen(seller)).toEqual([2, 1, 1]);
    });
  });
});
