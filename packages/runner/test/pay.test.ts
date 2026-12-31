// One paid request against a fake seller on 127.0.0.1 (port 0, in this test only), with a fake buyer
// key made at run time in a temporary home and a journal in a temporary folder. The fake seller
// answers the unpaid request with a 402 in the demo seller's shape, and the paid request by mode:
// ok answers 200 with the demo seller's paid body and no PAYMENT-RESPONSE, as a seller that sends no
// receipt would; ok-settled adds a settlement receipt, as the demo seller's /api/paid now does. It checks that each payment's signature recovers to the payer and that
// its accepted entry is one of its own. node:fs is wrapped for this file only, passing calls through,
// to record every file opened and to make one journal write fail when a test asks. No real key, no
// real signature and no real nonce; every 64-hex value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, isDeepStrictEqual } from 'node:util';
import { createRunContext, SETTLEMENT_PENDING } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import { type PayInput, payOnce, payThenReplay, SETTLEMENT_PATHS } from '../src/pay.js';
import { TRANSFER_DOMAIN, transferDigest } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const seen = vi.hoisted(() => ({ opened: [] as string[], writes: 0, failWriteAt: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const openSync = ((path: unknown, ...rest: unknown[]) => {
    seen.opened.push(String(path));
    return (real.openSync as (...a: unknown[]) => number)(path, ...rest);
  }) as typeof real.openSync;
  const writeSync = ((...args: unknown[]) => {
    seen.writes += 1;
    if (seen.failWriteAt > 0 && seen.writes === seen.failWriteAt) {
      const e = new Error('EBADF: bad file descriptor, write') as Error & { code: string };
      e.code = 'EBADF';
      throw e;
    }
    return (real.writeSync as (...a: unknown[]) => number)(...args);
  }) as typeof real.writeSync;
  return { ...real, default: { ...real, openSync, writeSync }, openSync, writeSync };
});
// core's recordRequest, passed through unless a test asks one call (counted from 1) to throw. The
// thrown message holds the request headers on purpose, so the test can show it never comes out.
const coreFault = vi.hoisted(() => ({ calls: 0, throwOnCall: 0 }));
vi.mock('@dabsproof/core', async (importOriginal) => {
  const real = await importOriginal<typeof import('@dabsproof/core')>();
  const recordRequest = ((...args: Parameters<typeof real.recordRequest>) => {
    coreFault.calls += 1;
    if (coreFault.throwOnCall > 0 && coreFault.calls === coreFault.throwOnCall) {
      throw new Error(`record failed: ${JSON.stringify(args[1].requestHeaders)}`);
    }
    return real.recordRequest(...args);
  }) as typeof real.recordRequest;
  return { ...real, recordRequest };
});
// sendLocal, passed through unless a test asks for paid requests to be refused before they leave.
const sendFault = vi.hoisted(() => ({ refusePaid: false }));
vi.mock('../src/send.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/send.js')>();
  const sendLocal: typeof real.sendLocal = async (...args) =>
    sendFault.refusePaid && 'PAYMENT-SIGNATURE' in (args[4] ?? {})
      ? { ok: false, code: 'path-invalid' }
      : real.sendLocal(...args);
  return { ...real, sendLocal };
});

const PREFIX = 'pay-test-';
const TMP = realpathSync(tmpdir());
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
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

type UnpaidMode = 'normal' | 'unpaid-200' | 'no-header' | 'bad-terms' | 'wrong-path' | 'unpaid-reset';
type PaidMode = 'ok' | 'ok-settled' | 'refuse' | '500' | 'reset' | 'redirect' | 'huge';
interface Seller {
  port: number;
  unpaid: number;
  paid: number;
  tiers: (string | undefined)[];
  /** For each paid request: did the signature recover to the payer, and was accepted one of ours. */
  checks: { recovers: boolean; acceptedOurs: boolean }[];
  /** Every payment header text received, kept in this test's memory only, for the canary. */
  headerTexts: string[];
  secrets: string[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(opts: {
  accepts: Record<string, unknown>[];
  unpaid: UnpaidMode;
  paid: PaidMode;
  /** For ok-settled: fields merged over the receipt below; a field set to undefined is left out. */
  receipt?: Record<string, unknown>;
  /** The resource's description and mimeType; neither is sent if not given. */
  texts?: Record<string, string>;
}) {
  const s: Seller = {
    port: 0,
    unpaid: 0,
    paid: 0,
    tiers: [],
    checks: [],
    headerTexts: [],
    secrets: [],
    close: async () => {},
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const tier = req.headers['x-demo-tier'];
    s.tiers.push(typeof tier === 'string' ? tier : undefined);
    const header = req.headers['payment-signature'];
    const path = (req.url ?? '/').split('?')[0];
    if (typeof header !== 'string') {
      s.unpaid += 1;
      if (opts.unpaid === 'unpaid-reset') return req.socket.destroy();
      if (opts.unpaid === 'unpaid-200') return res.writeHead(200).end('{}');
      const resourcePath = opts.unpaid === 'wrong-path' ? '/api/elsewhere' : path;
      const required = {
        x402Version: 2,
        resource: { url: `http://127.0.0.1:${s.port}${resourcePath}`, ...opts.texts },
        accepts: opts.accepts,
      };
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (opts.unpaid === 'bad-terms') headers['PAYMENT-REQUIRED'] = 'not base64!';
      else if (opts.unpaid !== 'no-header') headers['PAYMENT-REQUIRED'] = b64(required);
      return res.writeHead(402, headers).end(JSON.stringify(required));
    }
    s.paid += 1;
    s.headerTexts.push(header);
    const payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    const a = payload.payload.authorization;
    s.secrets.push(a.nonce, payload.payload.signature);
    const d = transferDigest(a);
    let recovers = false;
    if (d.ok) {
      const sig = hexToBytes(payload.payload.signature.slice(2));
      const rec = Uint8Array.from([(sig[64] as number) - 27, ...sig.subarray(0, 64)]);
      const back = publicKeyToAddress(secp256k1.recoverPublicKey(rec, d.digest, { prehash: false }));
      recovers = back.toLowerCase() === String(a.from).toLowerCase();
    }
    s.checks.push({ recovers, acceptedOurs: opts.accepts.some((e) => isDeepStrictEqual(e, payload.accepted)) });
    if (opts.paid === 'reset') return req.socket.destroy();
    if (opts.paid === 'refuse') return res.writeHead(402).end('{}');
    if (opts.paid === '500') return res.writeHead(500).end('{}');
    if (opts.paid === 'redirect') return res.writeHead(302, { location: '/elsewhere' }).end();
    if (opts.paid === 'huge') return res.writeHead(200).end(Buffer.alloc(1_100_000, 120));
    const out: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.paid === 'ok-settled') {
      out['PAYMENT-RESPONSE'] = b64({
        success: true,
        transaction: TX_HASH,
        network: 'eip155:84532',
        payer: a.from,
        ...opts.receipt,
      });
    }
    return res.writeHead(200, out).end(JSON.stringify({ content: 'demo-paid-content' }));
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
  input: PayInput;
  journalFile: string;
  journalDir: string;
  keyFile: string;
  payer: string;
  lines: () => Record<string, unknown>[];
};
async function withSetup(
  fn: (s: Setup) => Promise<void>,
  o: {
    accepts?: Record<string, unknown>[];
    unpaid?: UnpaidMode;
    paid?: PaidMode;
    receipt?: Record<string, unknown>;
    texts?: Record<string, string>;
    budget?: RequestBudget;
    paidBudget?: RequestBudget;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller({
    accepts: o.accepts ?? [entry()],
    unpaid: o.unpaid ?? 'normal',
    paid: o.paid ?? 'ok-settled',
    ...(o.receipt === undefined ? {} : { receipt: o.receipt }),
    ...(o.texts === undefined ? {} : { texts: o.texts }),
  });
  const journalDir = join(root, 'journal');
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
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    journal = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-a' });
    if (!journal.ok) throw new Error(journal.reason);
    const journalFile = join(journalDir, 'journal.jsonl');
    const input: PayInput = {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      headers: { 'x-demo-tier': 'gold' },
      payer,
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
      budget: o.budget ?? new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
      paidBudget: o.paidBudget ?? new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx: createRunContext(),
      settlementPath: 'local-facilitator',
    };
    const lines = () =>
      readFileSync(journalFile, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    await fn({ seller, input, journalFile, journalDir, keyFile, payer, lines });
  } finally {
    if (journal?.ok) journal.journal.close();
    seen.failWriteAt = 0;
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const evs = (lines: Record<string, unknown>[]) => lines.map((l) => (l.ev === 'outcome' ? `outcome:${l.result}` : l.ev));
const reasonOf = (r: { ok: boolean; reason?: string | null; outcome?: string }) => (r.ok ? r.outcome : r.reason);

beforeEach(() => {
  seen.writes = 0;
  seen.failWriteAt = 0;
  coreFault.calls = 0;
  coreFault.throwOnCall = 0;
  sendFault.refusePaid = false;
});

describe('pay: one paid request', () => {
  it('ok-settled is paid: four journal lines, one paid request that recovers to the payer and echoes our entry, spent is the value', async () => {
    await withSetup(async ({ seller, input, lines, payer }) => {
      const r = await payOnce(input);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect([r.outcome, r.status, r.reason, r.spent, r.journaled]).toEqual(['paid', 200, null, '1000', true]);
      expect(r.terms).toEqual({
        network: 'eip155:84532',
        asset: TRANSFER_DOMAIN.verifyingContract,
        payTo: PAYEE,
        value: '1000',
        validBefore: String(T0 + 300),
      });
      expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:paid']);
      expect(lines().every((l) => l.fp === r.fp)).toBe(true);
      expect([seller.unpaid, seller.paid]).toEqual([1, 1]);
      expect(seller.checks).toEqual([{ recovers: true, acceptedOurs: true }]);
      expect(r.paidRecord?.settlement?.success).toBe(true);
      expect(r.paidRecord?.payment?.fingerprint).toBe(r.fp);
      expect(payer.length).toBe(42);
      expect(Object.isFrozen(r) && Object.isFrozen(r.terms) && Object.isFrozen(r.paidRecord)).toBe(true);
    });
  });

  it.each<{ name: string; texts: Record<string, string> }>([
    { name: 'missing', texts: {} },
    { name: 'empty', texts: { description: '', mimeType: '' } },
  ])('a description and mimeType that are $name: paid, and the resource is sent back as it came', async ({ texts }) => {
    await withSetup(
      async ({ seller, input }) => {
        expect(reasonOf(await payOnce(input))).toBe('paid');
        expect([seller.unpaid, seller.paid]).toEqual([1, 1]);
        const { resource } = JSON.parse(Buffer.from(seller.headerTexts[0] ?? '', 'base64').toString('utf8'));
        expect(resource).toStrictEqual({ url: `http://127.0.0.1:${seller.port}${ROUTE}`, ...texts });
      },
      { texts },
    );
  });

  it('a 200 with no PAYMENT-RESPONSE receipt is could-not-verify, and the value counts as spent', async () => {
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payOnce(input);
        if (!r.ok) throw new Error(r.reason);
        expect([r.outcome, r.status, r.reason, r.spent]).toEqual([
          'could-not-verify',
          200,
          'no-settlement-receipt',
          '1000',
        ]);
        expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:could-not-verify']);
        expect(seller.paid).toBe(1);
      },
      { paid: 'ok' },
    );
  });

  const RECEIPT_PROBLEMS: { name: string; receipt: Record<string, unknown>; reason: string }[] = [
    { name: 'no transaction', receipt: { transaction: undefined }, reason: 'receipt-no-transaction' },
    {
      name: 'a stand-in transaction',
      receipt: { transaction: `stand-in-${'ab'.repeat(4)}` },
      reason: 'receipt-no-transaction',
    },
    { name: 'network eip155:11155111', receipt: { network: 'eip155:11155111' }, reason: 'receipt-network-mismatch' },
    { name: 'no network', receipt: { network: undefined }, reason: 'receipt-network-mismatch' },
    { name: 'amount 999', receipt: { amount: '999' }, reason: 'receipt-amount-mismatch' },
  ];
  it.each(RECEIPT_PROBLEMS)(
    'receipt with $name: could-not-verify, $reason, value spent',
    async ({ receipt, reason }) => {
      await withSetup(
        async ({ seller, input, lines }) => {
          const r = await payOnce(input);
          if (!r.ok) throw new Error(r.reason);
          expect([r.outcome, r.status, r.reason, r.spent, r.journaled]).toEqual([
            'could-not-verify',
            200,
            reason,
            '1000',
            true,
          ]);
          const outcomes = lines().filter((l) => l.ev === 'outcome');
          expect(outcomes.map((l) => [l.result, l.reason, l.fp])).toEqual([['could-not-verify', reason, r.fp]]);
          expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:could-not-verify']);
          expect(seller.paid).toBe(1);
        },
        { receipt },
      );
    },
  );

  it('a 402 on the paid request is payment-refused, and the value counts as spent', async () => {
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payOnce(input);
        if (!r.ok) throw new Error(r.reason);
        expect([r.outcome, r.status, r.spent]).toEqual(['payment-refused', 402, '1000']);
        expect(evs(lines()).at(-1)).toBe('outcome:payment-refused');
        expect(seller.paid).toBe(1);
      },
      { paid: 'refuse' },
    );
  });

  for (const [mode, reason, status] of [
    ['500', 'unexpected-status', 500],
    ['reset', 'request-failed', null],
    ['redirect', 'redirect-not-followed', null],
    ['huge', 'body-too-large', null],
  ] as const) {
    it(`a ${mode} reply after send-begin is could-not-verify (${reason}), spent the value, with exactly one paid request`, async () => {
      await withSetup(
        async ({ seller, input, lines }) => {
          const r = await payOnce(input);
          if (!r.ok) throw new Error(r.reason);
          expect([r.outcome, r.reason, r.status, r.spent]).toEqual(['could-not-verify', reason, status, '1000']);
          const last = lines().at(-1);
          expect([last?.ev, last?.result, last?.reason]).toEqual(['outcome', 'could-not-verify', reason]);
          expect(seller.paid).toBe(1);
        },
        { paid: mode },
      );
    });
  }

  it('settlementPath: carried by a paid result, a payment-refused result and refusals after its check', async () => {
    await withSetup(async ({ input }) => {
      const paid = await payOnce(input);
      expect([paid.ok, reasonOf(paid), paid.settlementPath]).toEqual([true, 'paid', 'local-facilitator']);
      const badRoute = await payOnce({ ...input, route: 'api/paid' });
      expect([badRoute.ok, reasonOf(badRoute), badRoute.settlementPath]).toEqual([
        false,
        'pay-input-invalid',
        'local-facilitator',
      ]);
    });
    await withSetup(
      async ({ input }) => {
        const r = await payOnce(input);
        expect([r.ok, reasonOf(r), r.settlementPath]).toEqual([true, 'payment-refused', 'local-facilitator']);
      },
      { paid: 'refuse' },
    );
    await withSetup(
      async ({ input }) => {
        const r = await payOnce(input);
        expect([r.ok, r.ok ? '' : r.stage, reasonOf(r), r.settlementPath]).toEqual([
          false,
          'unpaid',
          'unpaid-not-402',
          'local-facilitator',
        ]);
      },
      { unpaid: 'unpaid-200' },
    );
  });

  it.each(SETTLEMENT_PATHS)('settlementPath %s: accepted, and the paid result carries it', async (label) => {
    await withSetup(async ({ input }) => {
      const r = await payOnce({ ...input, settlementPath: label });
      expect([r.ok, reasonOf(r), r.settlementPath]).toEqual([true, 'paid', label]);
    });
  });

  it('x-demo-tier is sent on both the unpaid and the paid request', async () => {
    await withSetup(async ({ seller, input }) => {
      await payOnce(input);
      expect(seller.tiers).toEqual(['gold', 'gold']);
    });
  });
});

describe('pay: refusals before anything is signed', () => {
  it('step 0 refuses payment header names in any letter case, and bad inputs, with nothing sent and no journal line', async () => {
    await withSetup(async ({ seller, input, journalFile }) => {
      for (const name of ['PAYMENT-SIGNATURE', 'payment-signature', 'X-Payment', 'Payment-Required']) {
        const r = await payOnce({ ...input, headers: { [name]: 'x' } });
        expect([r.ok, r.ok ? '' : r.stage, reasonOf(r)]).toEqual([false, 'input', 'payment-header-not-allowed']);
      }
      const bad: Partial<PayInput>[] = [
        { target: { origin: 'http://localhost:1' } },
        { route: 'api/paid' },
        { headers: { 'x-demo-tier': 7 } },
        { att: -1 },
        { att: 1.5 },
        { budget: {} as RequestBudget },
        { ctx: {} as PayInput['ctx'] },
        { payer: 42 },
      ];
      for (const o of bad)
        expect(reasonOf(await payOnce({ ...input, ...o })), JSON.stringify(o)).toBe('pay-input-invalid');
      expect(reasonOf(await payOnce(null as unknown as PayInput))).toBe('pay-input-invalid');
      expect([seller.unpaid, seller.paid]).toEqual([0, 0]);
      expect(readFileSync(journalFile, 'utf8')).toBe('');
    });
  });

  it.each([
    { name: 'empty', value: '' },
    { name: 'another word', value: 'facilitator' },
    { name: 'wrong letter case', value: 'Local-Facilitator' },
    { name: 'undefined', value: undefined },
  ])('settlementPath $name: settlement-path-invalid, nothing sent, no journal line', async ({ value }) => {
    await withSetup(async ({ seller, input, journalFile }) => {
      const r = await payOnce({ ...input, settlementPath: value });
      expect([r.ok, r.ok ? '' : r.stage, reasonOf(r), r.settlementPath, r.spent]).toEqual([
        false,
        'input',
        'settlement-path-invalid',
        null,
        '0',
      ]);
      expect([seller.unpaid, seller.paid]).toEqual([0, 0]);
      expect(readFileSync(journalFile, 'utf8')).toBe('');
    });
  });

  const unpaidCases: [UnpaidMode, string, string][] = [
    ['unpaid-200', 'unpaid', 'unpaid-not-402'],
    ['no-header', 'terms', 'terms-missing'],
    ['bad-terms', 'terms', 'terms-header-invalid'],
    ['wrong-path', 'terms', 'terms-resource-invalid'],
    ['unpaid-reset', 'unpaid', 'request-failed'],
  ];
  for (const [mode, stage, reason] of unpaidCases) {
    it(`an unpaid reply in mode ${mode} is refused at ${stage} with ${reason}, and nothing is signed`, async () => {
      await withSetup(
        async ({ seller, input, lines, keyFile }) => {
          const r = await payOnce(input);
          expect(r).toMatchObject({ ok: false, stage, reason, spent: '0', journaled: true });
          expect(lines()).toEqual([{ v: 1, run: 'run-a', att: 0, seq: 0, t: T0, ev: 'refused', reason, route: ROUTE }]);
          expect(seller.paid).toBe(0);
          expect(seen.opened.includes(keyFile)).toBe(false);
        },
        { unpaid: mode },
      );
    });
  }

  it('an unpaid request refused by the shared budget is refused with its budget code and is never sent', async () => {
    const budget = new RequestBudget({ requestsPerRoute: 2, burst: 1 });
    for (let i = 0; i < 2; i++) {
      const slot = budget.begin(ROUTE);
      if (slot.ok) slot.release();
    }
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payOnce(input);
        expect(r).toMatchObject({ ok: false, stage: 'unpaid', reason: 'route-request-limit' });
        expect(evs(lines())).toEqual(['refused']);
        expect(seller.unpaid).toBe(0);
      },
      { budget },
    );
  });

  it('the cheapest entry the policy allows is chosen; ties go to the first listed; other networks and payees are skipped', async () => {
    const OTHER = `0x${'5'.repeat(40)}`;
    const accepts = [
      entry({ amount: '3000' }),
      entry({ amount: '500', network: 'eip155:1' }),
      entry({ amount: '600', payTo: `0x${'9'.repeat(40)}` }),
      entry({ amount: '1500', payTo: OTHER }),
      entry({ amount: '1500' }),
    ];
    await withSetup(
      async ({ input }) => {
        const policy = {
          payees: [PAYEE, OTHER],
          perSignatureCap: '100000',
          perRunCap: '1000000',
          spentSoFar: '0',
          excluded: [],
        };
        const r = await payOnce({ ...input, policy });
        if (!r.ok) throw new Error(r.reason);
        expect([r.terms.value, r.terms.payTo]).toEqual(['1500', OTHER]);
      },
      { accepts },
    );
  });

  it("no entry the policy allows is no-acceptable-entry, with the cheapest entry's policy code", async () => {
    const accepts = [
      entry({ amount: '2000', payTo: `0x${'9'.repeat(40)}` }),
      entry({ amount: '1000', network: 'eip155:1' }),
    ];
    await withSetup(
      async ({ seller, input, lines }) => {
        const r = await payOnce(input);
        expect(r).toMatchObject({
          ok: false,
          stage: 'choice',
          reason: 'no-acceptable-entry',
          policyReason: 'chain-id-mismatch',
        });
        expect(evs(lines())).toEqual(['refused']);
        expect(seller.paid).toBe(0);
      },
      { accepts },
    );
  });
});

describe('pay: the budgets', () => {
  it('no shared slot left after the unpaid request is refused before the fingerprint: no intent, no key read, no paid request', async () => {
    const budget = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
    await withSetup(
      async ({ seller, input, lines, keyFile }) => {
        const r = await payOnce(input);
        expect(r).toMatchObject({ ok: false, stage: 'budget', reason: 'route-request-limit', spent: '0' });
        expect(evs(lines())).toEqual(['refused']);
        expect([seller.unpaid, seller.paid]).toEqual([1, 0]);
        expect(seen.opened.includes(keyFile)).toBe(false);
      },
      { budget },
    );
  });

  it('a paid budget already used for the route is refused before the fingerprint, and the shared slot is released', async () => {
    const budget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    const paidBudget = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
    paidBudget.begin(ROUTE);
    await withSetup(
      async ({ seller, input, lines, keyFile }) => {
        const r = await payOnce(input);
        expect(r).toMatchObject({ ok: false, stage: 'budget', reason: 'route-request-limit' });
        expect(evs(lines())).toEqual(['refused']);
        expect(seller.paid).toBe(0);
        expect(seen.opened.includes(keyFile)).toBe(false);
        // With a burst of 1, a slot still held would refuse this.
        const slot = budget.begin(ROUTE);
        expect(slot.ok).toBe(true);
        if (slot.ok) slot.release();
      },
      { budget, paidBudget },
    );
  });

  it('both slots are released after a completed attempt, and the paid budget allows no second paid request', async () => {
    const budget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    const paidBudget = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
    await withSetup(
      async ({ seller, input }) => {
        expect(reasonOf(await payOnce(input))).toBe('paid');
        const slot = budget.begin(ROUTE);
        expect(slot.ok).toBe(true);
        if (slot.ok) slot.release();
        const again = await payOnce({ ...input, att: 1 });
        expect(again).toMatchObject({ ok: false, stage: 'budget', reason: 'route-request-limit' });
        expect(seller.paid).toBe(1);
      },
      { budget, paidBudget },
    );
  });
});

describe('pay: after the intent line', () => {
  it('a signer refusal after the intent line writes refused (payer-mismatch), and nothing is sent', async () => {
    await withSetup(async ({ seller, input, lines }) => {
      const r = await payOnce({ ...input, payer: `0x${'7'.repeat(40)}` });
      expect(r).toMatchObject({ ok: false, stage: 'sign', reason: 'payer-mismatch', journaled: true });
      expect(evs(lines())).toEqual(['intent', 'refused']);
      expect(seller.paid).toBe(0);
    });
  });

  it('a signer refusal counts nothing as spent, as nothing was signed', async () => {
    await withSetup(async ({ input }) => {
      expect((await payOnce({ ...input, payer: `0x${'7'.repeat(40)}` })).spent).toBe('0');
    });
  });

  it('a signed payment that never leaves (send-failed) still counts as spent, sent once or as copies', async () => {
    for (const pay of [payOnce, (input: PayInput) => payThenReplay(input, { first: 2, later: 1 })]) {
      await withSetup(async ({ seller, input, lines }) => {
        sendFault.refusePaid = true;
        const r = await pay(input);
        sendFault.refusePaid = false;
        expect(r).toMatchObject({ ok: true, outcome: 'send-failed', reason: 'path-invalid', spent: '1000' });
        expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:send-failed']);
        expect([seller.unpaid, seller.paid]).toEqual([1, 0]);
      });
    }
  });

  it('a journal write failure at intent, signed, send-begin or outcome stops there; only the outcome case sent; the next open says what is left', async () => {
    const cases = [
      // Nothing is signed before the intent line is written. From signing on, the value counts as spent.
      { at: 1, stage: 'intent', sent: 0, next: 'ok', spent: '0' },
      { at: 2, stage: 'signed', sent: 0, next: 'intent', spent: '1000' },
      { at: 3, stage: 'send-begin', sent: 0, next: 'signed', spent: '1000' },
      { at: 4, stage: 'outcome', sent: 1, next: 'send-begin', spent: '1000' },
    ];
    for (const c of cases) {
      await withSetup(async ({ seller, input, journalDir }) => {
        seen.writes = 0;
        seen.failWriteAt = c.at;
        const r = await payOnce(input);
        seen.failWriteAt = 0;
        if (c.stage === 'outcome') {
          expect(r).toMatchObject({ ok: true, outcome: 'paid', journaled: false, spent: '1000' });
        } else {
          expect(r).toMatchObject({
            ok: false,
            stage: c.stage,
            reason: 'journal-write-failed',
            journaled: false,
            spent: c.spent,
          });
        }
        expect(seller.paid, c.stage).toBe(c.sent);
        input.journal.close();
        const reopened = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-b' });
        if (c.next === 'ok') expect(reopened.ok).toBe(true);
        else
          expect(reopened).toMatchObject({
            ok: false,
            reason: 'journal-unfinished-entry',
            unfinished: [{ last: c.next }],
          });
        if (reopened.ok) reopened.journal.close();
      });
    }
  });

  it('a reused attempt number is refused by the journal order, and no second paid request is sent', async () => {
    await withSetup(async ({ seller, input }) => {
      expect(reasonOf(await payOnce(input))).toBe('paid');
      const again = await payOnce({ ...input, paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }) });
      expect(again).toMatchObject({ ok: false, stage: 'intent', reason: 'order-invalid' });
      expect(seller.paid).toBe(1);
    });
  });
});

describe('pay: after the paid request has left', () => {
  it('recordRequest throwing on the paid reply still closes the attempt with outcome could-not-verify', async () => {
    await withSetup(async ({ seller, input, lines, journalFile }) => {
      coreFault.throwOnCall = 2;
      const r = await payOnce(input);
      coreFault.throwOnCall = 0;
      expect(coreFault.calls).toBe(2);
      expect(r).toMatchObject({
        ok: true,
        outcome: 'could-not-verify',
        reason: 'record-failed',
        status: 200,
        spent: '1000',
        paidRecord: null,
        journaled: true,
      });
      expect(seller.paid).toBe(1);
      expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:could-not-verify']);
      expect(lines().at(-1)?.reason).toBe('record-failed');
      expect(lines().some((l) => l.ev === 'refused')).toBe(false);
      const [header] = seller.headerTexts;
      if (header === undefined) throw new Error('no paid request');
      const [nonce, signature] = seller.secrets as [string, string];
      const text = [JSON.stringify(r), String(r), inspect(r, { depth: 12 }), readFileSync(journalFile, 'utf8')].join(
        '\n',
      );
      for (const c of [header, header.slice(0, 32), nonce.slice(2), signature.slice(2), 'record failed']) {
        expect(text.includes(c)).toBe(false);
      }
    });
  });
});

describe('pay: a receipt that says the settlement is pending', () => {
  it.each<{ name: string; receipt: Record<string, unknown> }>([
    { name: 'success false', receipt: { success: false, errorReason: SETTLEMENT_PENDING } },
    { name: 'success true', receipt: { success: true, errorReason: SETTLEMENT_PENDING } },
    { name: 'no transaction', receipt: { success: false, errorReason: SETTLEMENT_PENDING, transaction: undefined } },
  ])(
    'a 200 with the pending code and $name: could-not-verify, settlement-pending, pending, value spent',
    async ({ receipt }) => {
      await withSetup(
        async ({ seller, input, lines }) => {
          const r = await payOnce(input);
          if (!r.ok) throw new Error(r.reason);
          expect([r.outcome, r.status, r.reason, r.spent, r.journaled, r.pending]).toEqual([
            'could-not-verify',
            200,
            'settlement-pending',
            '1000',
            true,
            true,
          ]);
          const outcomes = lines().filter((l) => l.ev === 'outcome');
          expect(outcomes.map((l) => [l.result, l.reason, l.fp])).toEqual([
            ['could-not-verify', 'settlement-pending', r.fp],
          ]);
          expect(evs(lines())).toEqual(['intent', 'signed', 'send-begin', 'outcome:could-not-verify']);
          expect(seller.paid).toBe(1);
        },
        { receipt },
      );
    },
  );

  // A receipt without the exact code is judged as before: these give what the tests above already pin.
  it.each<{ name: string; receipt: Record<string, unknown>; outcome: string; reason: string | null }>([
    { name: 'a settled receipt', receipt: {}, outcome: 'paid', reason: null },
    {
      name: 'another code',
      receipt: { success: false, errorReason: 'insufficient_funds' },
      outcome: 'could-not-verify',
      reason: 'no-settlement-receipt',
    },
    {
      name: 'the code in capitals',
      receipt: { success: false, errorReason: SETTLEMENT_PENDING.toUpperCase() },
      outcome: 'could-not-verify',
      reason: 'no-settlement-receipt',
    },
    {
      name: 'a longer code',
      receipt: { success: false, errorReason: `${SETTLEMENT_PENDING}_x` },
      outcome: 'could-not-verify',
      reason: 'no-settlement-receipt',
    },
    {
      name: 'the code as an error message',
      receipt: { success: false, errorMessage: SETTLEMENT_PENDING },
      outcome: 'could-not-verify',
      reason: 'no-settlement-receipt',
    },
    { name: 'amount 999', receipt: { amount: '999' }, outcome: 'could-not-verify', reason: 'receipt-amount-mismatch' },
  ])('$name: $outcome, $reason, and no pending field', async ({ receipt, outcome, reason }) => {
    await withSetup(
      async ({ input, lines }) => {
        const r = await payOnce(input);
        if (!r.ok) throw new Error(r.reason);
        expect([r.outcome, r.status, r.reason, r.spent, r.journaled]).toEqual([outcome, 200, reason, '1000', true]);
        expect('pending' in r).toBe(false);
        expect(JSON.stringify(lines()).includes('pending')).toBe(false);
      },
      { receipt },
    );
  });
});

describe('pay: what can be seen', () => {
  it('no signature, nonce or header text is in the result, the records, the journal file or any output', async () => {
    await withSetup(async ({ seller, input, journalFile }) => {
      const out: string[] = [];
      const grab = (...a: unknown[]) => {
        out.push(a.map((x) => (typeof x === 'string' ? x : inspect(x))).join(' '));
        return true;
      };
      for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation(grab);
      vi.spyOn(process.stdout, 'write').mockImplementation(grab);
      vi.spyOn(process.stderr, 'write').mockImplementation(grab);
      const results = [await payOnce(input), await payOnce({ ...input, att: 1, payer: `0x${'7'.repeat(40)}` })];
      vi.restoreAllMocks();
      const [header] = seller.headerTexts;
      if (header === undefined) throw new Error('no paid request');
      const [nonce, signature] = seller.secrets as [string, string];
      const text = [
        ...results.flatMap((r) => [JSON.stringify(r), String(r), inspect(r, { depth: 12 })]),
        readFileSync(journalFile, 'utf8'),
        ...out,
      ].join('\n');
      for (const c of [header, header.slice(0, 32), nonce, nonce.slice(2), signature, signature.slice(2)]) {
        expect(text.includes(c)).toBe(false);
      }
    });
  });

  it('every file the tests opened lies in their temporary folders', () => {
    expect(seen.opened.length > 0).toBe(true);
    expect(seen.opened.filter((p) => !p.startsWith(join(TMP, PREFIX)))).toEqual([]);
  });
});
