// The cache check's runner: summarisePaid, summariseUnpaid and judgeCache on hand-built results, then
// runCacheCheck end to end through payOnce and unpaidGet against a fake seller on 127.0.0.1 (port 0, in
// this test only), with a fake buyer key made at run time in a temporary home and a journal in a
// temporary folder. The fake seller is copied from live-x402-01-run.test.ts and given a Cache-Control
// choice and an answer for the request without payment. No real key, signature or nonce; every 64-hex
// value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import {
  type CacheRunInput,
  judgeCache,
  runCacheCheck,
  summarisePaid,
  summariseUnpaid,
} from '../src/live-x402-04-run.js';
import type { PayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import type { UnpaidGetResult } from '../src/unpaid-get.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'cache-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_TEXT = '{"content":"demo-paid-content"}';
const OTHER_TEXT = '{"content":"something-else"}';

// ---- hand-built results ----

const keptWith = (headers: { name: string; value?: string; length: number | null }[], digest = 'digest-a') => ({
  kind: 'request-record',
  status: 200,
  responseHeaders: headers,
  body: { sha256: digest, length: 31 },
});
const paidResult = (o: Record<string, unknown> = {}) =>
  ({
    ok: true,
    outcome: 'paid',
    status: 200,
    reason: null,
    spent: '1000',
    journaled: true,
    settlementPath: 'local-facilitator',
    paidRecord: keptWith([{ name: 'cache-control', value: 'private, no-store', length: 17 }]),
    ...o,
  }) as unknown as PayResult;
const unpaidResult = (o: Partial<UnpaidGetResult> = {}): UnpaidGetResult => ({
  sent: true,
  status: 402,
  cacheControl: 'no-store',
  cacheUnreadable: false,
  bodySha256: 'digest-b',
  bodyLength: 2,
  ...o,
});

describe('summarisePaid and summariseUnpaid', () => {
  it('summarisePaid: paid, status, Cache-Control, digest and length from what the payment step kept', () => {
    expect(summarisePaid(paidResult())).toEqual({
      paid: true,
      status: 200,
      cacheControl: 'private, no-store',
      cacheUnreadable: false,
      bodySha256: 'digest-a',
      bodyLength: 31,
    });
  });

  it('summarisePaid: a header kept by name and length only is cacheUnreadable; an absent one is null', () => {
    const unread = summarisePaid(paidResult({ paidRecord: keptWith([{ name: 'cache-control', length: 300 }]) }));
    expect([unread.cacheControl, unread.cacheUnreadable]).toEqual([null, true]);
    const absent = summarisePaid(
      paidResult({ paidRecord: keptWith([{ name: 'content-type', value: 'x', length: 1 }]) }),
    );
    expect([absent.cacheControl, absent.cacheUnreadable]).toEqual([null, false]);
  });

  it('summarisePaid: a refused or unpaid payment is paid false', () => {
    const refused = summarisePaid({ ok: false, reason: 'burst-limit', settlementPath: 'local-facilitator' } as never);
    expect([refused.paid, refused.status, refused.bodySha256]).toEqual([false, null, null]);
    const four02 = summarisePaid(paidResult({ outcome: 'payment-refused', status: 402, paidRecord: null }));
    expect([four02.paid, four02.status]).toEqual([false, 402]);
  });

  it('summariseUnpaid keeps sent, status, digest and length only', () => {
    expect(summariseUnpaid(unpaidResult())).toEqual({ sent: true, status: 402, bodySha256: 'digest-b', bodyLength: 2 });
  });
});

describe('the unavailable flag', () => {
  it('summarisePaid passes it on only when true; paid-headers is then facilitator-unavailable, and unpaid-after-paid stays first-not-paid', () => {
    const refused = { outcome: 'payment-refused', status: 402, paidRecord: null };
    const plain = paidResult(refused);
    const flagged = paidResult({ ...refused, unavailable: true });
    expect(summarisePaid(flagged)).toEqual({ ...summarisePaid(plain), unavailable: true });
    expect(['unavailable' in summarisePaid(plain), 'unavailable' in summarisePaid(paidResult())]).toEqual([
      false,
      false,
    ]);
    const run = judgeCache(1, flagged, null);
    expect([run.paidHeaders.outcome, run.paidHeaders.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
    expect([run.unpaidAfterPaid.outcome, run.unpaidAfterPaid.note]).toEqual(['could-not-verify', 'first-not-paid']);
  });
});

describe('judgeCache on hand-built results', () => {
  it.each([
    {
      name: 'no-store, unpaid 402',
      r: paidResult(),
      u: unpaidResult(),
      headers: 'found-no-problem',
      after: 'found-no-problem',
    },
    {
      name: 'no Cache-Control, unpaid served the same',
      r: paidResult({ paidRecord: keptWith([]) }),
      u: unpaidResult({ status: 200, bodySha256: 'digest-a', bodyLength: 31 }),
      headers: 'found-a-problem',
      after: 'found-a-problem',
    },
    {
      name: 'not paid, nothing sent after',
      r: paidResult({ outcome: 'payment-refused', status: 402, paidRecord: null }),
      u: null,
      headers: 'could-not-verify',
      after: 'could-not-verify',
    },
  ])('$name: $headers / $after', ({ r, u, headers, after }) => {
    const run = judgeCache(1, r, u);
    expect([run.paidHeaders.outcome, run.unpaidAfterPaid.outcome]).toEqual([headers, after]);
    expect([run.spent, run.journaled, run.reason]).toEqual(['1000', true, null]);
    for (const res of [run.paidHeaders, run.unpaidAfterPaid]) {
      expect([res.checkId, res.checkVersion, res.verifiedBy, res.settlementPath]).toEqual([
        'X402-04',
        1,
        'run',
        'local-facilitator',
      ]);
    }
  });
});

// ---- end to end through payOnce and unpaidGet ----

/** What the seller answers to a request without payment once it has been paid. */
type After = 'refuse' | 'same' | 'different' | 'reset';
interface Seller {
  port: number;
  unpaid: number;
  paid: number;
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(opts: { paidCache: string | null; after: After; refusePaid?: boolean }): Promise<Seller> {
  const s: Seller = { port: 0, unpaid: 0, paid: 0, close: async () => {} };
  const terms = () => {
    const accepts = [
      {
        scheme: 'exact',
        network: 'eip155:84532',
        asset: TRANSFER_DOMAIN.verifyingContract,
        amount: '1000',
        payTo: PAYEE,
        maxTimeoutSeconds: 300,
        extra: { name: 'USDC', version: '2' },
      },
    ];
    return { x402Version: 2, resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` }, accepts };
  };
  const required = (res: ServerResponse) => {
    const t = terms();
    const b64 = Buffer.from(JSON.stringify(t), 'utf8').toString('base64');
    return res.writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64 }).end(JSON.stringify(t));
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.unpaid += 1;
      if (s.paid === 0 || opts.after === 'refuse') return required(res);
      if (opts.after === 'reset') return req.socket.destroy();
      return res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(opts.after === 'same' ? PAID_TEXT : OTHER_TEXT);
    }
    s.paid += 1;
    if (opts.refusePaid) return res.writeHead(402).end('{}');
    const from = JSON.parse(Buffer.from(header, 'base64').toString('utf8')).payload.authorization.from;
    const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: from };
    const out: Record<string, string> = {
      'content-type': 'application/json',
      'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64'),
    };
    if (opts.paidCache !== null) out['Cache-Control'] = opts.paidCache;
    return res.writeHead(200, out).end(PAID_TEXT);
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

/** One payment's worth of setup: its own seller, key, journal and budgets, removed afterwards. */
async function withSetup(
  opts: { paidCache: string | null; after: After; refusePaid?: boolean },
  fn: (s: { seller: Seller; input: CacheRunInput }) => Promise<void>,
) {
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
    const input: CacheRunInput = {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      payer: publicKeyToAddress(secp256k1.getPublicKey(key, true)),
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
      // The registry's X402-04 budget: 6 requests per route, one at a time.
      budget: new RequestBudget({ requestsPerRoute: 6, burst: 1 }),
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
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

describe('runCacheCheck, end to end', () => {
  it.each([
    {
      name: 'paid no-store, unpaid 402',
      opts: { paidCache: 'no-store', after: 'refuse' as After },
      headers: ['found-no-problem', null],
      after: ['found-no-problem', null],
    },
    {
      name: 'paid without Cache-Control, unpaid 402',
      opts: { paidCache: null, after: 'refuse' as After },
      headers: ['found-a-problem', null],
      after: ['found-no-problem', null],
    },
    {
      name: 'unpaid served the same',
      opts: { paidCache: 'private, no-store', after: 'same' as After },
      headers: ['found-no-problem', null],
      after: ['found-a-problem', null],
    },
    {
      name: 'unpaid served a different 200',
      opts: { paidCache: 'private, no-store', after: 'different' as After },
      headers: ['found-no-problem', null],
      after: ['could-not-verify', 'unpaid-2xx-different'],
    },
    {
      name: 'seller down for the unpaid request',
      opts: { paidCache: 'private, no-store', after: 'reset' as After },
      headers: ['found-no-problem', null],
      after: ['could-not-verify', 'unpaid-unclear'],
    },
  ])('$name', async ({ opts, headers, after }) => {
    await withSetup(opts, async ({ seller, input }) => {
      const r = await runCacheCheck(input);
      expect([r.paidHeaders.outcome, r.paidHeaders.note]).toEqual(headers);
      expect([r.unpaidAfterPaid.outcome, r.unpaidAfterPaid.note]).toEqual(after);
      expect([r.spent, r.journaled]).toEqual(['1000', true]);
      expect([r.paidHeaders.settlementPath, r.unpaidAfterPaid.settlementPath]).toEqual([
        'local-facilitator',
        'local-facilitator',
      ]);
      // The unpaid request before paying, the paid one, and one unpaid request after.
      expect([seller.unpaid, seller.paid]).toEqual([2, 1]);
    });
  });

  it('a payment the seller refuses: no request without payment follows; both first-not-paid', async () => {
    await withSetup({ paidCache: 'no-store', after: 'same', refusePaid: true }, async ({ seller, input }) => {
      const r = await runCacheCheck(input);
      expect([r.paidHeaders.note, r.unpaidAfterPaid.note]).toEqual(['first-not-paid', 'first-not-paid']);
      expect([r.spent, r.reason]).toEqual(['1000', null]);
      expect([seller.unpaid, seller.paid]).toEqual([1, 1]);
    });
  });

  it('an invalid checkVersion: input-invalid, no payment made, nothing sent', async () => {
    await withSetup({ paidCache: 'no-store', after: 'refuse' }, async ({ seller, input }) => {
      const r = await runCacheCheck({ ...input, checkVersion: 0 });
      expect([r.paidHeaders.note, r.unpaidAfterPaid.note]).toEqual(['input-invalid', 'input-invalid']);
      expect([r.paidHeaders.settlementPath, r.spent, r.journaled, r.reason]).toEqual([
        'local-facilitator',
        '0',
        false,
        'check-version-invalid',
      ]);
      expect([seller.unpaid, seller.paid]).toEqual([0, 0]);
    });
  });
});
