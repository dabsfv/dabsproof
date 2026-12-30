// payThenReplay against a fake seller on 127.0.0.1 (port 0, in this test only), with a fake buyer key
// made at run time in a temporary home and a journal in a temporary folder. The fake seller answers the
// unpaid request with a 402 in the demo seller's shape, and each paid request by its place in a
// sequence of modes, after a short hold so that copies sent together overlap; it counts the paid
// requests in flight. No real key, signature or nonce; every 64-hex value is built at run time.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { createRunContext, FACILITATOR_UNAVAILABLE, SETTLEMENT_PENDING } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { openJournal } from '../src/journal.js';
import { type PayInput, payOnce, payThenReplay, type ReplayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'pay-replay-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_BODY = '{"content":"demo-paid-content"}';
const HOLD_MS = 40;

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

/** settled: 200 with a receipt; ok: 200 with no receipt; refuse: 402; reset: the connection is dropped. */
type Mode = 'settled' | 'ok' | 'refuse' | 'reset' | Coded;
/**
 * A paid reply with this status and, in its PAYMENT-REQUIRED terms, this error; a 200 also has a receipt.
 * With receipt, any status has a receipt with these fields merged over the settled one.
 */
type Coded = { status: 200 | 402 | 500 | 503; error?: string; receipt?: Record<string, unknown> };
interface Seller {
  port: number;
  unpaid: number;
  paid: number;
  inFlight: number;
  maxInFlight: number;
  /** Every payment header text received, kept in this test's memory only, for the canary. */
  headerTexts: string[];
  secrets: string[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(sequence: readonly Mode[]): Promise<Seller> {
  const s: Seller = {
    port: 0,
    unpaid: 0,
    paid: 0,
    inFlight: 0,
    maxInFlight: 0,
    headerTexts: [],
    secrets: [],
    close: async () => {},
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.unpaid += 1;
      const required = { x402Version: 2, resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` }, accepts: [entry] };
      return res
        .writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64(required) })
        .end(JSON.stringify(required));
    }
    const mode = sequence[s.paid] ?? sequence.at(-1) ?? 'refuse';
    s.paid += 1;
    s.headerTexts.push(header);
    const payload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    const a = payload.payload.authorization;
    s.secrets.push(a.nonce, payload.payload.signature);
    s.inFlight += 1;
    s.maxInFlight = Math.max(s.maxInFlight, s.inFlight);
    setTimeout(() => {
      s.inFlight -= 1;
      if (mode === 'reset') return req.socket.destroy();
      if (mode === 'refuse') return res.writeHead(402).end('{}');
      const out: Record<string, string> = { 'content-type': 'application/json' };
      if (typeof mode === 'object') {
        out['PAYMENT-REQUIRED'] = b64({ x402Version: 2, error: mode.error, accepts: [entry] });
        if (mode.receipt !== undefined) {
          out['PAYMENT-RESPONSE'] = b64({
            success: true,
            transaction: TX_HASH,
            network: 'eip155:84532',
            payer: a.from,
            ...mode.receipt,
          });
          return res.writeHead(mode.status, out).end(mode.status === 200 ? PAID_BODY : '{}');
        }
        if (mode.status !== 200) return res.writeHead(mode.status, out).end('{}');
      }
      if (mode === 'settled' || typeof mode === 'object') {
        out['PAYMENT-RESPONSE'] = b64({ success: true, transaction: TX_HASH, network: 'eip155:84532', payer: a.from });
      }
      return res.writeHead(200, out).end(PAID_BODY);
    }, HOLD_MS);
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
  lines: () => Record<string, unknown>[];
};
async function withSetup(
  sequence: readonly Mode[],
  fn: (s: Setup) => Promise<void>,
  o: { budget?: RequestBudget } = {},
) {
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
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: journal.journal,
      att: 0,
      clock: () => T0,
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
      budget: o.budget ?? new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx: createRunContext(),
      settlementPath: 'local-facilitator',
    };
    const lines = () =>
      readFileSync(journalFile, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>);
    await fn({ seller, input, journalFile, lines });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}
const evs = (lines: Record<string, unknown>[]) => lines.map((l) => (l.ev === 'outcome' ? `outcome:${l.result}` : l.ev));
const okOf = (r: ReplayResult) => {
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r;
};
const refuse9 = Array<Mode>(9).fill('refuse');
const FOUR = ['intent', 'signed', 'send-begin'];

describe('payThenReplay: burst of 10 (X402-01.burst shape)', () => {
  it('burst 10, sequence settled + 9×402: paid, spent once, 4 journal lines, copies overlap', async () => {
    await withSetup(['settled', ...refuse9], async ({ seller, input, lines }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.status, r.reason, r.spent, r.journaled]).toEqual(['paid', 200, null, '1000', true]);
      expect(r.copies.length).toBe(10);
      expect(r.copies.filter((c) => c.paid).length).toBe(1);
      expect(r.copies.filter((c) => c.status === 402).length).toBe(9);
      expect(r.copies.every((c) => c.wave === 'first' && c.sent)).toBe(true);
      expect(evs(lines())).toEqual([...FOUR, 'outcome:paid']);
      expect([seller.unpaid, seller.paid]).toEqual([1, 10]);
      expect(seller.maxInFlight > 1).toBe(true);
      // Ten copies of one header, not ten payments.
      expect(new Set(seller.headerTexts).size).toBe(1);
    });
  });

  it('burst 10, sequence settled ×2 + 8×402: paid, 2 copies paid, spent still once', async () => {
    await withSetup(['settled', 'settled', ...refuse9.slice(1)], async ({ input, lines }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.spent]).toEqual(['paid', '1000']);
      expect(r.copies.filter((c) => c.paid).length).toBe(2);
      expect(lines().filter((l) => l.ev === 'outcome').length).toBe(1);
    });
  });

  it('burst 10, sequence reset + 9×402: could-not-verify (request-failed), spent once', async () => {
    await withSetup(['reset', ...refuse9], async ({ input, lines }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.reason, r.status, r.spent]).toEqual(['could-not-verify', 'request-failed', null, '1000']);
      const failed = r.copies.filter((c) => c.code === 'request-failed');
      expect(failed.length).toBe(1);
      expect([failed[0]?.sent, failed[0]?.record]).toEqual([true, null]);
      const last = lines().at(-1);
      expect([last?.ev, last?.result, last?.reason]).toEqual(['outcome', 'could-not-verify', 'request-failed']);
    });
  });

  it('burst 10, all 402: payment-refused, status 402, spent once', async () => {
    await withSetup(['refuse'], async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.status, r.reason, r.spent]).toEqual(['payment-refused', 402, null, '1000']);
    });
  });

  it('records: each copy that got a reply carries its record, with the body as SHA-256 and length', async () => {
    await withSetup(['settled', 'ok', ...refuse9.slice(1)], async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      for (const c of r.copies) {
        expect(c.record?.kind).toBe('request-record');
        expect(c.record?.status).toBe(c.status);
        expect(c.body).toEqual(c.record?.body ?? null);
      }
      const paid = r.copies.find((c) => c.paid);
      expect(paid?.body?.length).toBe(PAID_BODY.length);
      expect(paid?.receiptSuccess).toBe(true);
      const noReceipt = r.copies.find((c) => c.code === 'no-settlement-receipt');
      expect([noReceipt?.status, noReceipt?.receiptSuccess]).toEqual([200, false]);
    });
  });
});

describe('payThenReplay: late replay (X402-01.late-replay shape)', () => {
  it('first 1 later 1, sequence settled then 402: paid; the later copy got 402', async () => {
    await withSetup(['settled', 'refuse'], async ({ seller, input, lines }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 1 }));
      expect([r.outcome, r.spent]).toEqual(['paid', '1000']);
      expect(r.copies.map((c) => [c.wave, c.sent, c.status, c.paid])).toEqual([
        ['first', true, 200, true],
        ['later', true, 402, false],
      ]);
      expect(seller.paid).toBe(2);
      expect(evs(lines())).toEqual([...FOUR, 'outcome:paid']);
    });
  });

  it('first 1 later 1, sequence settled ×2: paid; both copies paid, spent once', async () => {
    await withSetup(['settled', 'settled'], async ({ seller, input }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 1 }));
      expect([r.outcome, r.spent]).toEqual(['paid', '1000']);
      expect(r.copies.map((c) => c.paid)).toEqual([true, true]);
      expect(seller.paid).toBe(2);
    });
  });

  for (const [mode, outcome] of [
    ['refuse', 'payment-refused'],
    ['ok', 'could-not-verify'],
  ] as const) {
    it(`first wave ${mode} (${outcome}): the later copy is later-skipped and never sent`, async () => {
      await withSetup([mode], async ({ seller, input }) => {
        const r = okOf(await payThenReplay(input, { first: 1, later: 1 }));
        expect(r.outcome).toBe(outcome);
        expect(r.copies[1]).toMatchObject({ wave: 'later', sent: false, code: 'later-skipped', record: null });
        expect(seller.paid).toBe(1);
      });
    });
  }
});

describe('payThenReplay: budgets', () => {
  it('shared burst 5, first 10: refused at budget (burst-limit), one refused line, nothing paid', async () => {
    await withSetup(
      ['settled'],
      async ({ seller, input, lines }) => {
        const r = await payThenReplay(input, { first: 10, later: 0 });
        expect(r).toMatchObject({ ok: false, stage: 'budget', reason: 'burst-limit', spent: '0', copies: [] });
        expect(evs(lines())).toEqual(['refused']);
        expect([seller.unpaid, seller.paid]).toEqual([1, 0]);
      },
      { budget: new RequestBudget({ requestsPerRoute: 20, burst: 5 }) },
    );
  });

  it('route limit 2 (unpaid + first): the later copy gets route-request-limit and is not sent', async () => {
    await withSetup(
      ['settled'],
      async ({ seller, input }) => {
        const r = okOf(await payThenReplay(input, { first: 1, later: 1 }));
        expect(r.outcome).toBe('paid');
        expect(r.copies[1]).toMatchObject({ wave: 'later', sent: false, code: 'route-request-limit' });
        expect(seller.paid).toBe(1);
      },
      { budget: new RequestBudget({ requestsPerRoute: 2, burst: 10 }) },
    );
  });
});

describe('payThenReplay: input', () => {
  it.each([
    { name: 'first 0', copies: { first: 0, later: 0 } },
    { name: 'first 11', copies: { first: 11, later: 0 } },
    { name: 'later -1', copies: { first: 1, later: -1 } },
    { name: 'later 10', copies: { first: 1, later: 10 } },
    { name: 'first 1.5', copies: { first: 1.5, later: 0 } },
    { name: "first '1'", copies: { first: '1', later: 0 } },
    { name: 'null', copies: null },
  ])('copies $name: copies-invalid at input, nothing sent, no journal line', async ({ copies }) => {
    await withSetup(['settled'], async ({ seller, input, journalFile }) => {
      const r = await payThenReplay(input, copies as never);
      expect(r).toEqual({
        ok: false,
        stage: 'input',
        reason: 'copies-invalid',
        spent: '0',
        journaled: false,
        settlementPath: 'local-facilitator',
        copies: [],
      });
      expect([seller.unpaid, seller.paid]).toEqual([0, 0]);
      expect(readFileSync(journalFile, 'utf8')).toBe('');
    });
  });

  it('settlementPath: carried on a paid result and on a refusal; an invalid one is refused first', async () => {
    await withSetup(['settled'], async ({ input }) => {
      expect(okOf(await payThenReplay(input, { first: 1, later: 0 })).settlementPath).toBe('local-facilitator');
      const bad = await payThenReplay({ ...input, route: 'api/paid' }, { first: 1, later: 0 });
      expect([bad.ok, bad.settlementPath]).toEqual([false, 'local-facilitator']);
      const noPath = await payThenReplay({ ...input, settlementPath: 'x' }, { first: 0, later: 0 });
      expect([noPath.ok, noPath.ok ? '' : noPath.reason]).toEqual([false, 'settlement-path-invalid']);
    });
  });
});

describe('the unavailable flag: a 402 with exactly the outage code, and nothing else', () => {
  it.each<{ name: string; mode: Mode; outcome: string; flagged: boolean }>([
    {
      name: 'a 402 with the code',
      mode: { status: 402, error: FACILITATOR_UNAVAILABLE },
      outcome: 'payment-refused',
      flagged: true,
    },
    {
      name: 'a 402 with another code',
      mode: { status: 402, error: 'insufficient_funds' },
      outcome: 'payment-refused',
      flagged: false,
    },
    {
      name: 'a 402 with a longer code',
      mode: { status: 402, error: `${FACILITATOR_UNAVAILABLE}_x` },
      outcome: 'payment-refused',
      flagged: false,
    },
    { name: 'a 402 with terms and no code', mode: { status: 402 }, outcome: 'payment-refused', flagged: false },
    { name: 'a 402 with no terms', mode: 'refuse', outcome: 'payment-refused', flagged: false },
    {
      name: 'a settled 200 with the code',
      mode: { status: 200, error: FACILITATOR_UNAVAILABLE },
      outcome: 'paid',
      flagged: false,
    },
    {
      name: 'a 503 with the code',
      mode: { status: 503, error: FACILITATOR_UNAVAILABLE },
      outcome: 'could-not-verify',
      flagged: false,
    },
  ])('$name: flagged $flagged, from payOnce and payThenReplay', async ({ mode, outcome, flagged }) => {
    await withSetup([mode], async ({ input }) => {
      const r = await payOnce(input);
      if (!r.ok) throw new Error(`refused: ${r.reason}`);
      expect([r.outcome, r.spent, 'unavailable' in r, r.unavailable === true]).toEqual([
        outcome,
        '1000',
        flagged,
        flagged,
      ]);
    });
    await withSetup([mode], async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 0 }));
      const [copy] = r.copies;
      if (copy === undefined) throw new Error('no copy');
      expect([r.outcome, r.spent, 'unavailable' in copy, copy.unavailable === true]).toEqual([
        outcome,
        '1000',
        flagged,
        flagged,
      ]);
    });
  });

  it('per copy: only the copies that got the code have the flag, and the outcome and journal lines are as without it', async () => {
    const coded: Mode = { status: 402, error: FACILITATOR_UNAVAILABLE };
    await withSetup(['settled', coded, coded, ...refuse9.slice(2)], async ({ input, lines }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.status, r.reason, r.spent]).toEqual(['paid', 200, null, '1000']);
      expect(r.copies.filter((c) => c.unavailable === true).map((c) => c.status)).toEqual([402, 402]);
      expect(r.copies.filter((c) => 'unavailable' in c).length).toBe(2);
      expect(evs(lines())).toEqual([...FOUR, 'outcome:paid']);
      expect(JSON.stringify(lines()).includes('unavailable')).toBe(false);
    });
  });

  it('core’s code and the demo seller’s marker are the same text', () => {
    const seller = readFileSync(new URL('../../../apps/demo-seller/lib/facilitator.js', import.meta.url), 'utf8');
    const m = /^export const OUTAGE_MARKER = '([^']*)';$/m.exec(seller);
    expect(m?.[1]).toBe(FACILITATOR_UNAVAILABLE);
  });
});

describe('the pending flag: a receipt with exactly the pending code is never paid and never a refusal', () => {
  const pending = (status: 200 | 402 | 500): Mode => ({
    status,
    receipt: { success: false, errorReason: SETTLEMENT_PENDING },
  });

  it.each<{ name: string; mode: Mode }>([
    { name: 'a 200 with the pending code', mode: pending(200) },
    { name: 'a 402 with the pending code', mode: pending(402) },
    { name: 'a 500 with the pending code', mode: pending(500) },
  ])('$name: could-not-verify, settlement-pending, flagged, from payOnce and payThenReplay', async ({ mode }) => {
    await withSetup([mode], async ({ input }) => {
      const r = await payOnce(input);
      if (!r.ok) throw new Error(`refused: ${r.reason}`);
      expect([r.outcome, r.reason, r.spent, r.pending]).toEqual([
        'could-not-verify',
        'settlement-pending',
        '1000',
        true,
      ]);
    });
    await withSetup([mode], async ({ input, lines }) => {
      const r = okOf(await payThenReplay(input, { first: 1, later: 0 }));
      const [copy] = r.copies;
      if (copy === undefined) throw new Error('no copy');
      expect([r.outcome, r.reason, r.spent]).toEqual(['could-not-verify', 'settlement-pending', '1000']);
      expect([copy.paid, copy.code, copy.pending]).toEqual([false, 'settlement-pending', true]);
      expect(evs(lines())).toEqual([...FOUR, 'outcome:could-not-verify']);
    });
  });

  it('a pending copy among 402s: not payment-refused; among a paid one: paid, as before', async () => {
    await withSetup([pending(402), ...refuse9], async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.reason]).toEqual(['could-not-verify', 'settlement-pending']);
      expect(r.copies.filter((c) => c.pending === true).length).toBe(1);
      expect(r.copies.filter((c) => 'pending' in c).length).toBe(1);
    });
    await withSetup(['settled', pending(200), ...refuse9.slice(1)], async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.status, r.reason]).toEqual(['paid', 200, null]);
      expect(r.copies.filter((c) => c.paid).length).toBe(1);
      expect(r.copies.filter((c) => c.pending === true).length).toBe(1);
    });
  });

  it('copies with no pending code have no pending field, and the outcomes are as without the option', async () => {
    await withSetup(['settled', ...refuse9], async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 10, later: 0 }));
      expect([r.outcome, r.status, r.reason]).toEqual(['paid', 200, null]);
      expect(r.copies.some((c) => 'pending' in c)).toBe(false);
    });
    await withSetup(refuse9, async ({ input }) => {
      const r = okOf(await payThenReplay(input, { first: 9, later: 0 }));
      expect([r.outcome, r.status, r.reason]).toEqual(['payment-refused', 402, null]);
      expect(r.copies.some((c) => 'pending' in c)).toBe(false);
    });
  });
});

describe('payThenReplay: what can be seen', () => {
  it('journal lines have the same events and keys as payOnce: intent, signed, send-begin, outcome', async () => {
    const keysOf = (ls: Record<string, unknown>[]) => ls.map((l) => Object.keys(l).join(','));
    let once: string[] = [];
    await withSetup(['settled'], async ({ input, lines }) => {
      okOf(await payThenReplay(input, { first: 3, later: 0 }));
      once = keysOf(lines());
    });
    await withSetup(['settled'], async ({ input, lines }) => {
      const r = await payOnce(input);
      expect(r.ok && r.outcome).toBe('paid');
      expect(keysOf(lines())).toEqual(once);
    });
    expect(once.length).toBe(4);
  });

  it('canary: no header text, signature or nonce in results (JSON, inspect), journal file, output or errors', async () => {
    await withSetup(['settled', 'ok', 'reset', ...refuse9], async ({ seller, input, journalFile }) => {
      const out: string[] = [];
      const grab = (...a: unknown[]) => {
        out.push(a.map((x) => (typeof x === 'string' ? x : inspect(x))).join(' '));
        return true;
      };
      for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation(grab);
      vi.spyOn(process.stdout, 'write').mockImplementation(grab);
      vi.spyOn(process.stderr, 'write').mockImplementation(grab);
      const errors: string[] = [];
      const results: unknown[] = [];
      for (const call of [
        () => payThenReplay(input, { first: 10, later: 0 }),
        () => payThenReplay({ ...input, att: 1, payer: `0x${'7'.repeat(40)}` }, { first: 1, later: 1 }),
      ]) {
        try {
          results.push(await call());
        } catch (e) {
          errors.push(`${String(e)} ${inspect(e)}`);
        }
      }
      vi.restoreAllMocks();
      expect(errors).toEqual([]);
      const [header] = seller.headerTexts;
      if (header === undefined) throw new Error('no paid request');
      const [nonce, signature] = seller.secrets as [string, string];
      const text = [
        ...results.flatMap((r) => [JSON.stringify(r), String(r), inspect(r, { depth: 12 })]),
        readFileSync(journalFile, 'utf8'),
        ...out,
        ...errors,
      ].join('\n');
      for (const c of [header, header.slice(0, 32), nonce, nonce.slice(2), signature, signature.slice(2)]) {
        expect(text.includes(c)).toBe(false);
      }
    });
  });
});
