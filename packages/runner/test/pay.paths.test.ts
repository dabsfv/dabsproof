// payThenReplay's optional variant paths, against a fake seller on 127.0.0.1 (port 0, in this test
// only) that records the path of every request in order. The fake seller is copied from
// pay.replay.test.ts. Also: the copied path shape in pay.ts agrees with send.ts's buildRequest on a
// table of paths. No real key, signature or nonce; every 64-hex value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import { PATH_VARIANT_MAX_CHARS, type PayInput, payThenReplay, type ReplayResult, sendablePath } from '../src/pay.js';
import { buildRequest } from '../src/send.js';
import { checkTarget } from '../src/target.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'pay-paths-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const BASE = '/api/paid?a=1';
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
  secrets: string[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(sequence: readonly Mode[]): Promise<Seller> {
  const s: Seller = { port: 0, seen: [], headerTexts: [], secrets: [], close: async () => {} };
  let paid = 0;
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
    const mode = sequence[paid] ?? sequence.at(-1) ?? 'refuse';
    paid += 1;
    s.headerTexts.push(header);
    const payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    const a = payload.payload.authorization;
    s.secrets.push(a.nonce, payload.payload.signature);
    if (mode === 'refuse') return res.writeHead(402).end('{}');
    const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: a.from };
    return res
      .writeHead(200, { 'content-type': 'application/json', 'PAYMENT-RESPONSE': b64(receipt) })
      .end('{"content":"demo-paid-content"}');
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
async function withSetup(sequence: readonly Mode[], fn: (s: Setup) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller(sequence);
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
      path: BASE,
      payer: publicKeyToAddress(secp256k1.getPublicKey(key, true)),
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
      budget: new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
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

describe('payThenReplay variant paths', () => {
  it('firstPath ?b=1: the unpaid request and terms at input.path, the paid copy at ?b=1', async () => {
    await withSetup(['settled'], async ({ seller, input, journalFile }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 0 }, { firstPath: '/api/paid?b=1' }));
      expect(seller.seen).toEqual([
        [BASE, 'unpaid'],
        ['/api/paid?b=1', 'paid'],
      ]);
      expect([r.outcome, r.spent, r.route]).toEqual(['paid', '1000', ROUTE]);
      expect(r.copies[0]?.record?.url).toMatchObject({ path: '/api/paid', queryNames: ['b'] });
      expect(evs(journalFile)).toEqual(['intent', 'signed', 'send-begin', 'outcome:paid']);
    });
  });

  it('laterPath ?c=1: the first copy at input.path, the later copy at ?c=1', async () => {
    await withSetup(['settled', 'refuse'], async ({ seller, input }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 1 }, { laterPath: '/api/paid?c=1' }));
      expect(seller.seen).toEqual([
        [BASE, 'unpaid'],
        [BASE, 'paid'],
        ['/api/paid?c=1', 'paid'],
      ]);
      expect(r.copies.map((c) => [c.wave, c.status, c.record?.url?.queryNames])).toEqual([
        ['first', 200, ['a']],
        ['later', 402, ['c']],
      ]);
      expect(new Set(seller.headerTexts).size).toBe(1);
    });
  });

  it('both paths: first wave at ?b=1, later wave at ?c=1', async () => {
    await withSetup(['settled', 'refuse'], async ({ seller, input }) => {
      okOf(
        await payThenReplay(input, { first: 1, later: 1 }, { firstPath: '/api/paid?b=1', laterPath: '/api/paid?c=1' }),
      );
      expect(seller.seen.map((s) => s[0])).toEqual([BASE, '/api/paid?b=1', '/api/paid?c=1']);
    });
  });

  it.each([
    { name: 'absent', options: undefined },
    { name: '{}', options: {} },
  ])('options $name: the same requests as today, all at input.path', async ({ options }) => {
    await withSetup(['settled'], async ({ seller, input }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 0 }, options));
      expect(seller.seen).toEqual([
        [BASE, 'unpaid'],
        [BASE, 'paid'],
      ]);
      expect([r.outcome, r.spent]).toEqual(['paid', '1000']);
      expect(r.copies[0]?.record?.url?.queryNames).toEqual(['a']);
    });
  });

  it.each([
    { name: 'another pathname', options: { firstPath: '/api/other?a=1' } },
    { name: 'the same path', options: { firstPath: BASE } },
    { name: 'a non-string', options: { firstPath: 42 } },
    { name: 'an empty string', options: { laterPath: '' } },
    { name: 'an overlong path', options: { firstPath: `/api/paid?x=${'a'.repeat(PATH_VARIANT_MAX_CHARS)}` } },
    { name: 'a fragment', options: { firstPath: '/api/paid?a=2#f' } },
    { name: 'a space', options: { firstPath: '/api/paid?a=2 3' } },
    { name: 'a control character', options: { laterPath: '/api/paid?a=\u0001' } },
    { name: 'options not an object', options: null },
  ])('path variant with $name: path-variant-invalid, nothing sent or journaled', async ({ options }) => {
    await withSetup(['settled'], async ({ seller, input, journalFile }) => {
      const r = await payThenReplay(input, { first: 1, later: 1 }, options as never);
      expect(r).toEqual({
        ok: false,
        stage: 'input',
        reason: 'path-variant-invalid',
        spent: '0',
        journaled: false,
        settlementPath: 'local-facilitator',
        copies: [],
      });
      expect(seller.seen).toEqual([]);
      expect(readFileSync(journalFile, 'utf8')).toBe('');
    });
  });

  it('canary: no header text, signature or nonce in results, the journal file or any error', async () => {
    await withSetup(['settled', 'refuse'], async ({ seller, input, journalFile }) => {
      const errors: string[] = [];
      const results: unknown[] = [];
      try {
        results.push(
          await payThenReplay(
            input,
            { first: 1, later: 1 },
            { firstPath: '/api/paid?b=1', laterPath: '/api/paid?c=1' },
          ),
        );
      } catch (e) {
        errors.push(`${String(e)} ${inspect(e)}`);
      }
      expect(errors).toEqual([]);
      const [header] = seller.headerTexts;
      if (header === undefined) throw new Error('no paid request');
      const [nonce, signature] = seller.secrets as [string, string];
      const text = [
        ...results.flatMap((r) => [JSON.stringify(r), String(r), inspect(r, { depth: 12 })]),
        readFileSync(journalFile, 'utf8'),
      ].join('\n');
      for (const c of [header, header.slice(0, 32), nonce, nonce.slice(2), signature, signature.slice(2)]) {
        expect(text.includes(c)).toBe(false);
      }
    });
  });
});

describe('the copied path shape agrees with send.ts', () => {
  const PATHS = [
    '/',
    '/api/paid',
    '/api/paid?',
    '/api/paid?a=1',
    '/api/paid?a=1&b=2',
    '/api/paid?a=%20b',
    '/café',
    '',
    'api/paid',
    '//other.example/x',
    '/api//paid',
    '/api/paid#f',
    '/api/paid?a=1 2',
    '/api/paid?a=\t',
    '/api\\paid',
    '/api@paid',
    '/api/paid?a=\u0001',
    '/api/paid?a=\u007f',
    '/api/paid\n',
  ];
  it('sendablePath equals buildRequest(...).ok for every path in the table', () => {
    const t = checkTarget('http://127.0.0.1:4319', { local: true });
    if (!t.ok) throw new Error(t.code);
    const agree = PATHS.map((p) => {
      let sends = false;
      try {
        sends = buildRequest(t.target, p).ok;
      } catch {
        sends = false;
      }
      return [p, sendablePath(t.target.origin, p) === sends];
    });
    expect(agree.filter(([, same]) => !same)).toEqual([]);
    // Both kinds are in the table: some paths send, some do not.
    const sendable = PATHS.filter((p) => sendablePath(t.target.origin, p));
    expect(sendable.length > 0 && sendable.length < PATHS.length).toBe(true);
  });
});
