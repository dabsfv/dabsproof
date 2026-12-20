// payUnderOnce, the one underpayment for the bad-payment check's own-terms part, against a fake seller on
// 127.0.0.1 (port 0, in this test only), with a fake buyer key made at run time in a temporary home and a
// journal in a temporary folder. The fake seller answers the unpaid request with a 402 and terms of 1000
// base units, and the paid request by mode: settled answers 200 with a settlement receipt, refuse answers
// 402. For each paid request it keeps, in this test's memory only, whether the signature recovers to the
// payer, the signed value and payee, and the echoed accepted entry. Every refusal says what was sent:
// nothing, or only the unpaid request, and that nothing was signed (no intent or signed line, spent '0').
// Last, payOnce and payThenReplay given an extra underpay field still sign the full terms amount. No real
// key, no real signature and no real nonce; every 64-hex value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import { type PayInput, payOnce, payThenReplay, payUnderOnce } from '../src/pay.js';
import { TRANSFER_DOMAIN, transferDigest } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'pay-under-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const OTHER = `0x${'3'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;

const entry = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: TRANSFER_DOMAIN.verifyingContract,
  amount: '1000',
  payTo: PAYEE,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
  ...o,
});
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

type PaidMode = 'settled' | 'refuse';
interface Paid {
  recovers: boolean;
  to: string;
  value: string;
  accepted: Record<string, unknown>;
}
interface Seller {
  port: number;
  unpaid: number;
  paid: Paid[];
  close: () => Promise<void>;
}

async function startSeller(opts: { accepts: Record<string, unknown>[]; paid: PaidMode; receipt?: object }) {
  const s: Seller = { port: 0, unpaid: 0, paid: [], close: async () => {} };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    const path = (req.url ?? '/').split('?')[0];
    if (typeof header !== 'string') {
      s.unpaid += 1;
      const required = {
        x402Version: 2,
        resource: { url: `http://127.0.0.1:${s.port}${path}` },
        accepts: opts.accepts,
      };
      return res
        .writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64(required) })
        .end(JSON.stringify(required));
    }
    const payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    const a = payload.payload.authorization;
    const d = transferDigest(a);
    let recovers = false;
    if (d.ok) {
      const sig = hexToBytes(payload.payload.signature.slice(2));
      const rec = Uint8Array.from([(sig[64] as number) - 27, ...sig.subarray(0, 64)]);
      const back = publicKeyToAddress(secp256k1.recoverPublicKey(rec, d.digest, { prehash: false }));
      recovers = back.toLowerCase() === String(a.from).toLowerCase();
    }
    s.paid.push({ recovers, to: String(a.to), value: String(a.value), accepted: payload.accepted });
    if (opts.paid === 'refuse') return res.writeHead(402).end('{}');
    const receipt = b64({
      success: true,
      transaction: TX_HASH,
      network: 'eip155:84532',
      payer: a.from,
      ...opts.receipt,
    });
    return res
      .writeHead(200, { 'content-type': 'application/json', 'PAYMENT-RESPONSE': receipt })
      .end(JSON.stringify({ content: 'demo-paid-content' }));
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

type Setup = { seller: Seller; input: PayInput; lines: () => Record<string, unknown>[] };
async function withSetup(
  fn: (s: Setup) => Promise<void>,
  o: {
    accepts?: Record<string, unknown>[];
    paid?: PaidMode;
    receipt?: object;
    policy?: Record<string, unknown>;
    random?: (n: number) => Uint8Array;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller({
    accepts: o.accepts ?? [entry()],
    paid: o.paid ?? 'settled',
    ...(o.receipt === undefined ? {} : { receipt: o.receipt }),
  });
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
    const payer = publicKeyToAddress(secp256k1.getPublicKey(key, true));
    const journalDir = join(root, 'journal');
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    journal = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-a' });
    if (!journal.ok) throw new Error(journal.reason);
    const journalFile = join(journalDir, 'journal.jsonl');
    const input: PayInput = {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      payer,
      policy: {
        payees: [PAYEE],
        perSignatureCap: '100000',
        perRunCap: '1000000',
        spentSoFar: '0',
        excluded: [],
        ...o.policy,
      },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: o.random ?? ((n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff)),
      budget: new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
      paidBudget: new RequestBudget({ requestsPerRoute: 2, burst: 1 }),
      ctx: createRunContext(),
      settlementPath: 'local-facilitator',
    };
    const lines = () =>
      readFileSync(journalFile, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    await fn({ seller, input, lines });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const evs = (lines: Record<string, unknown>[]) => lines.map((l) => (l.ev === 'outcome' ? `outcome:${l.result}` : l.ev));
const under = (input: PayInput, underpay: unknown) => ({ ...input, underpay });
/** The accepted entry without its amount, to compare the other fields with the seller's own. */
const withoutAmount = (e: Record<string, unknown>) => {
  const { amount: _amount, ...rest } = e;
  return rest;
};

describe('payUnderOnce: refused at input, before anything is sent', () => {
  it.each([
    { name: "'0'", underpay: '0' },
    { name: "'-1'", underpay: '-1' },
    { name: "'1.5'", underpay: '1.5' },
    { name: "'1e3'", underpay: '1e3' },
    { name: "'0500'", underpay: '0500' },
    { name: "' 500'", underpay: ' 500' },
    { name: "'500 '", underpay: '500 ' },
    { name: "'+500'", underpay: '+500' },
    { name: 'the number 500', underpay: 500 },
    { name: 'the bigint 500', underpay: 500n },
    { name: 'missing', underpay: undefined },
    { name: 'over the per-signature hard limit (100001)', underpay: '100001' },
  ])('underpay $name: underpay-invalid; nothing sent, nothing signed, no journal line', async ({ underpay }) => {
    await withSetup(async ({ seller, input, lines }) => {
      // Missing means no underpay field at all.
      const arg = underpay === undefined ? (input as PayInput & { underpay: unknown }) : under(input, underpay);
      expect('underpay' in arg).toBe(underpay !== undefined);
      const r = await payUnderOnce(arg);
      expect(r).toEqual({
        ok: false,
        stage: 'input',
        reason: 'underpay-invalid',
        unpaidRecord: null,
        spent: '0',
        journaled: false,
        settlementPath: 'local-facilitator',
      });
      expect([seller.unpaid, seller.paid.length]).toEqual([0, 0]);
      expect(lines()).toEqual([]);
    });
  });

  it('a second call on the same run context: underpay-already-made; nothing more sent, signed or journalled', async () => {
    await withSetup(
      async ({ seller, input, lines }) => {
        const first = await payUnderOnce(under(input, '500'));
        expect(first.ok && first.outcome).toBe('payment-refused');
        const before = lines().length;
        const second = await payUnderOnce({ ...under(input, '500'), att: 1 });
        expect(second).toEqual({
          ok: false,
          stage: 'input',
          reason: 'underpay-already-made',
          unpaidRecord: null,
          spent: '0',
          journaled: false,
          settlementPath: 'local-facilitator',
        });
        expect([seller.unpaid, seller.paid.length]).toEqual([1, 1]);
        expect(lines().length).toBe(before);
      },
      { paid: 'refuse' },
    );
  });

  it('the run context is spent once the first call passes input, even if that call then signs nothing', async () => {
    await withSetup(async ({ seller, input, lines }) => {
      const first = await payUnderOnce(under(input, '1000'));
      expect(first.ok ? first.outcome : first.reason).toBe('underpay-not-below-terms');
      const second = await payUnderOnce({ ...under(input, '500'), att: 1 });
      expect(second.ok ? second.outcome : second.reason).toBe('underpay-already-made');
      expect([seller.unpaid, seller.paid.length]).toEqual([1, 0]);
      expect(evs(lines())).toEqual(['refused']);
    });
  });

  it('an invalid amount does not spend the run context: a later valid call on it still runs', async () => {
    await withSetup(async ({ seller, input }) => {
      const bad = await payUnderOnce(under(input, '0'));
      expect(bad.ok ? bad.outcome : bad.reason).toBe('underpay-invalid');
      const good = await payUnderOnce({ ...under(input, '500'), att: 1 });
      expect(good.ok && good.outcome).toBe('paid');
      expect([seller.unpaid, seller.paid.length]).toEqual([1, 1]);
    });
  });

  it('another run context may make its own one underpayment', async () => {
    await withSetup(async ({ seller, input }) => {
      expect((await payUnderOnce(under(input, '500'))).ok).toBe(true);
      const other = await payUnderOnce({ ...under(input, '500'), att: 1, ctx: createRunContext() });
      expect(other.ok && other.outcome).toBe('paid');
      expect(seller.paid.length).toBe(2);
    });
  });
});

describe('payUnderOnce: refused after the unpaid request only, nothing signed', () => {
  const RULES: {
    name: string;
    underpay: string;
    reason: string;
    policyReason?: string;
    accepts?: Record<string, unknown>[];
    policy?: Record<string, unknown>;
  }[] = [
    { name: 'equal to the terms (1000)', underpay: '1000', reason: 'underpay-not-below-terms' },
    { name: 'above the terms (1001)', underpay: '1001', reason: 'underpay-not-below-terms' },
    {
      name: 'a payee not on the allow-list',
      underpay: '500',
      reason: 'no-acceptable-entry',
      policyReason: 'payee-not-allowed',
      accepts: [entry({ payTo: OTHER })],
    },
    {
      name: 'another chain (eip155:8453)',
      underpay: '500',
      reason: 'no-acceptable-entry',
      policyReason: 'chain-id-mismatch',
      accepts: [entry({ network: 'eip155:8453' })],
    },
    {
      name: 'over the signature cap (cap 999, terms 1000)',
      underpay: '500',
      reason: 'no-acceptable-entry',
      policyReason: 'amount-over-signature-cap',
      policy: { perSignatureCap: '999' },
    },
    {
      // The terms' own amount is checked first: with U below it, U cannot pass a cap the terms fail.
      name: 'over the run cap (spent 999500 of 1000000, terms 1000)',
      underpay: '500',
      reason: 'no-acceptable-entry',
      policyReason: 'amount-over-run-cap',
      policy: { spentSoFar: '999500' },
    },
  ];
  it.each(RULES)('$name: $reason; one unpaid request, no paid request, one refused line', async (c) => {
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payUnderOnce(under(input, c.underpay));
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect([r.stage, r.reason, r.policyReason, r.spent]).toEqual(['choice', c.reason, c.policyReason, '0']);
        expect([seller.unpaid, seller.paid.length]).toEqual([1, 0]);
        expect(lines().map((l) => [l.ev, l.reason])).toEqual([['refused', c.reason]]);
      },
      {
        ...(c.accepts === undefined ? {} : { accepts: c.accepts }),
        ...(c.policy === undefined ? {} : { policy: c.policy }),
      },
    );
  });

  it('the second authorise really runs on the lower amount: a random source that fails on its second use refuses it', async () => {
    let calls = 0;
    const random = (n: number) => {
      calls += 1;
      if (calls > 1) throw new Error('no more');
      return Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);
    };
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payUnderOnce(under(input, '500'));
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect([r.stage, r.reason, r.policyReason, r.spent]).toEqual([
          'choice',
          'underpay-not-authorised',
          'random-source-failed',
          '0',
        ]);
        expect([seller.unpaid, seller.paid.length, calls]).toEqual([1, 0, 2]);
        expect(evs(lines())).toEqual(['refused']);
      },
      { random },
    );
  });
});

describe('payUnderOnce: the one underpayment is sent', () => {
  it('a seller that serves: paid; the signed value, the echoed amount and the intent line are 500, every other echoed field is the seller’s', async () => {
    await withSetup(async ({ seller, input, lines }) => {
      const r = await payUnderOnce(under(input, '500'));
      if (!r.ok) throw new Error(r.reason);
      expect([r.outcome, r.status, r.reason, r.spent, r.terms.value, r.terms.payTo]).toEqual([
        'paid',
        200,
        null,
        '500',
        '500',
        PAYEE,
      ]);
      expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:paid']);
      expect(lines()[0]?.value).toBe('500');
      expect([seller.unpaid, seller.paid.length]).toEqual([1, 1]);
      const p = seller.paid[0] as Paid;
      expect([p.recovers, p.to, p.value, p.accepted.amount]).toEqual([true, PAYEE, '500', '500']);
      expect(withoutAmount(p.accepted)).toEqual(withoutAmount(entry()));
    });
  });

  it('the receipt check compares with the signed 500: a receipt for 500 is paid, one for 1000 is receipt-amount-mismatch', async () => {
    await withSetup(
      async ({ input }) => {
        const r = await payUnderOnce(under(input, '500'));
        expect(r.ok && [r.outcome, r.reason]).toEqual(['paid', null]);
      },
      { receipt: { amount: '500' } },
    );
    await withSetup(
      async ({ input }) => {
        const r = await payUnderOnce(under(input, '500'));
        expect(r.ok && [r.outcome, r.reason, r.spent]).toEqual(['could-not-verify', 'receipt-amount-mismatch', '500']);
      },
      { receipt: { amount: '1000' } },
    );
  });

  it('a seller that answers 402: payment-refused, and 500 counts as spent from signing', async () => {
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payUnderOnce(under(input, '500'));
        if (!r.ok) throw new Error(r.reason);
        expect([r.outcome, r.status, r.spent, r.terms.value]).toEqual(['payment-refused', 402, '500', '500']);
        expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:payment-refused']);
        expect([seller.unpaid, seller.paid.length, seller.paid[0]?.value]).toEqual([1, 1, '500']);
      },
      { paid: 'refuse' },
    );
  });
});

describe('the default entry points ignore an underpay field and sign the full terms amount', () => {
  it('payOnce given underpay 500: intent line, signed value and echoed amount are all 1000, and the echoed entry is the seller’s', async () => {
    await withSetup(async ({ seller, input, lines }) => {
      const r = await payOnce(under(input, '500') as PayInput);
      if (!r.ok) throw new Error(r.reason);
      expect([r.outcome, r.spent, r.terms.value]).toEqual(['paid', '1000', '1000']);
      expect(lines()[0]?.value).toBe('1000');
      const p = seller.paid[0] as Paid;
      expect([p.value, p.accepted.amount]).toEqual(['1000', '1000']);
      expect(p.accepted).toEqual(entry());
    });
  });

  it('payThenReplay given underpay 500: the same, for its one signed payment', async () => {
    await withSetup(async ({ seller, input, lines }) => {
      const r = await payThenReplay(under(input, '500') as PayInput, { first: 1, later: 0 });
      if (!r.ok) throw new Error(r.reason);
      expect([r.outcome, r.spent, r.terms.value]).toEqual(['paid', '1000', '1000']);
      expect(lines()[0]?.value).toBe('1000');
      const p = seller.paid[0] as Paid;
      expect([p.value, p.accepted.amount]).toEqual(['1000', '1000']);
      expect(p.accepted).toEqual(entry());
    });
  });

  it('payOnce after an underpayment on the same run context still signs the full amount', async () => {
    await withSetup(async ({ seller, input }) => {
      expect((await payUnderOnce(under(input, '500'))).ok).toBe(true);
      const r = await payOnce({ ...input, att: 1 });
      expect(r.ok && [r.outcome, r.terms.value]).toEqual(['paid', '1000']);
      expect(seller.paid.map((p) => p.value)).toEqual(['500', '1000']);
    });
  });
});
