// payThenReplay's firstRoute option (the route check), against a fake seller on 127.0.0.1 (port 0, in
// this test only) that records the path of every request in order. The fake seller is copied from
// pay.paths.test.ts. No real key, signature or nonce; every 64-hex value is built at run time.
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
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import { PATH_VARIANT_MAX_CHARS, type PayInput, payThenReplay, type ReplayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'pay-cross-route-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const OTHER = '/api/beta';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;

const entry = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: TRANSFER_DOMAIN.verifyingContract,
  amount: '1000',
  payTo: PAYEE,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

type Mode = 'settled' | 'refuse';
interface Seller {
  port: number;
  /** Each request in order: the path asked for, and whether it carried a payment header. */
  seen: [string, 'unpaid' | 'paid'][];
  headerTexts: string[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(mode: Mode): Promise<Seller> {
  const s: Seller = { port: 0, seen: [], headerTexts: [], close: async () => {} };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    const asked = req.url ?? '/';
    if (typeof header !== 'string') {
      s.seen.push([asked, 'unpaid']);
      const required = { x402Version: 2, resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` }, accepts: [entry] };
      return res
        .writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64(required) })
        .end(JSON.stringify(required));
    }
    s.seen.push([asked, 'paid']);
    s.headerTexts.push(header);
    if (mode === 'refuse') return res.writeHead(402).end('{}');
    const from = JSON.parse(Buffer.from(header, 'base64').toString('utf8')).payload.authorization.from;
    const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: from };
    return res
      .writeHead(200, { 'content-type': 'application/json', 'PAYMENT-RESPONSE': b64(receipt) })
      .end('{"content":"demo-beta-content"}');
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

type Setup = { seller: Seller; input: PayInput; journalFile: string };
async function withSetup(
  mode: Mode,
  budgets: { budget: RequestBudget; paidBudget: RequestBudget },
  fn: (s: Setup) => Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller(mode);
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
    const input: PayInput = {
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
      ...budgets,
      ctx: createRunContext(),
      settlementPath: 'local-facilitator',
    };
    await fn({ seller, input, journalFile: join(journalDir, 'journal.jsonl') });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const fresh = () => ({
  budget: new RequestBudget({ requestsPerRoute: 20, burst: 1 }),
  paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
});
const okOf = (r: ReplayResult) => {
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r;
};
const evs = (file: string) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .map((l) => (l.ev === 'outcome' ? `outcome:${l.result}` : l.ev));
const CROSS = { firstRoute: OTHER, firstPath: OTHER };

describe('payThenReplay with firstRoute: one payment for one route, sent to another', () => {
  it('the unpaid request and terms at input.path; the one paid copy at the other route; one signature', async () => {
    await withSetup('settled', fresh(), async ({ seller, input, journalFile }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 0 }, CROSS));
      expect(seller.seen).toEqual([
        [ROUTE, 'unpaid'],
        [OTHER, 'paid'],
      ]);
      expect(seller.headerTexts.length).toBe(1);
      expect([r.outcome, r.spent, r.route, r.copies.length]).toEqual(['paid', '1000', ROUTE, 1]);
      expect(r.copies[0]?.record?.url).toMatchObject({ path: OTHER });
      expect(evs(journalFile)).toEqual(['intent', 'signed', 'send-begin', 'outcome:paid']);
    });
  });

  it('a 402 at the other route: payment-refused, and the value is still counted as spent', async () => {
    await withSetup('refuse', fresh(), async ({ seller, input }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 0 }, CROSS));
      expect(seller.seen.map((s) => s[0])).toEqual([ROUTE, OTHER]);
      expect([r.outcome, r.status, r.spent, r.copies[0]?.sent]).toEqual(['payment-refused', 402, '1000', true]);
    });
  });

  it('counts: the copy under the other route in the shared budget; the paid slot under the signing route', async () => {
    // One request per route: if the copy were counted under input.route, the unpaid request would
    // have used that route's only slot and the copy would be refused.
    const budgets = {
      budget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
    };
    await withSetup('settled', budgets, async ({ seller, input }) => {
      okOf(await payThenReplay(input, { first: 1, later: 0 }, CROSS));
      expect(seller.seen.length).toBe(2);
      expect([budgets.budget.begin(ROUTE).ok, budgets.budget.begin(OTHER).ok]).toEqual([false, false]);
      expect([budgets.paidBudget.begin(ROUTE).ok, budgets.paidBudget.begin(OTHER).ok]).toEqual([false, true]);
    });
  });

  it('no free slot for the other route in the shared budget: refused at input, nothing sent or journaled', async () => {
    const budgets = fresh();
    // The other route's 20 requests are already used (each begun and released).
    for (let i = 0; i < 20; i++) {
      const slot = budgets.budget.begin(OTHER);
      if (slot.ok) slot.release();
    }
    await withSetup('settled', budgets, async ({ seller, input, journalFile }) => {
      const r = await payThenReplay(input, { first: 1, later: 0 }, CROSS);
      expect(r).toEqual({
        ok: false,
        stage: 'input',
        reason: 'route-request-limit',
        spent: '0',
        journaled: false,
        settlementPath: 'local-facilitator',
        copies: [],
      });
      expect(seller.seen).toEqual([]);
      expect(readFileSync(journalFile, 'utf8')).toBe('');
    });
  });

  it.each([
    { name: 'a route that is not text', options: { firstRoute: 42, firstPath: OTHER }, copies: { first: 1, later: 0 } },
    { name: 'the same route', options: { firstRoute: ROUTE, firstPath: OTHER }, copies: { first: 1, later: 0 } },
    {
      name: 'a route without a leading slash',
      options: { firstRoute: 'api/beta', firstPath: OTHER },
      copies: { first: 1, later: 0 },
    },
    {
      name: 'a route with a space',
      options: { firstRoute: '/api beta', firstPath: OTHER },
      copies: { first: 1, later: 0 },
    },
    {
      name: 'an overlong route',
      options: { firstRoute: `/${'r'.repeat(PATH_VARIANT_MAX_CHARS)}`, firstPath: OTHER },
      copies: { first: 1, later: 0 },
    },
    { name: 'no firstPath', options: { firstRoute: OTHER }, copies: { first: 1, later: 0 } },
    {
      name: 'the same pathname',
      options: { firstRoute: OTHER, firstPath: '/api/paid?b=1' },
      copies: { first: 1, later: 0 },
    },
    {
      name: 'another origin',
      options: { firstRoute: OTHER, firstPath: '//other.example/api/beta' },
      copies: { first: 1, later: 0 },
    },
    {
      name: 'an overlong path',
      options: { firstRoute: OTHER, firstPath: `/api/beta?x=${'a'.repeat(PATH_VARIANT_MAX_CHARS)}` },
      copies: { first: 1, later: 0 },
    },
    { name: 'later copies', options: CROSS, copies: { first: 1, later: 1 } },
    {
      name: 'a later path as well',
      options: { ...CROSS, laterPath: '/api/paid?c=1' },
      copies: { first: 1, later: 0 },
    },
  ])('$name: route-variant-invalid at input, nothing sent or journaled', async ({ options, copies }) => {
    await withSetup('settled', fresh(), async ({ seller, input, journalFile }) => {
      const r = await payThenReplay(input, copies, options as never);
      expect(r).toEqual({
        ok: false,
        stage: 'input',
        reason: 'route-variant-invalid',
        spent: '0',
        journaled: false,
        settlementPath: 'local-facilitator',
        copies: [],
      });
      expect(seller.seen).toEqual([]);
      expect(readFileSync(journalFile, 'utf8')).toBe('');
    });
  });

  it('without firstRoute, calls behave as before: a firstPath at another pathname is still path-variant-invalid', async () => {
    await withSetup('settled', fresh(), async ({ seller, input }) => {
      const a = await payThenReplay(input, { first: 1, later: 0 }, { firstPath: OTHER });
      expect(a.ok ? null : [a.stage, a.reason]).toEqual(['input', 'path-variant-invalid']);
      expect(seller.seen).toEqual([]);
      const b = okOf(
        await payThenReplay(input, { first: 1, later: 0 }, { firstPath: '/api/paid?b=1', firstRoute: undefined }),
      );
      expect(seller.seen).toEqual([
        [ROUTE, 'unpaid'],
        ['/api/paid?b=1', 'paid'],
      ]);
      expect([b.outcome, b.route]).toEqual(['paid', ROUTE]);
    });
  });
});
