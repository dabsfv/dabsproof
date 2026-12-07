// The replay check's runner: summariseCopies and judgeReplay on hand-built results, then runBurst and
// runLateReplay end to end through payThenReplay against a fake seller on 127.0.0.1 (port 0, in this
// test only), with a fake buyer key made at run time in a temporary home and a journal in a temporary
// folder. The fake seller is copied from pay.replay.test.ts. No real key, signature or nonce; every
// 64-hex value is built at run time.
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
import { judgeReplay, type ReplayRunInput, runBurst, runLateReplay, summariseCopies } from '../src/live-x402-01-run.js';
import type { CopyResult, ReplayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'live-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_BODY = '{"content":"demo-paid-content"}';
const HOLD_MS = 40;
const ZERO = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

// ---- hand-built payment step results ----

const copyR = (o: Partial<CopyResult> = {}): CopyResult => ({
  wave: 'first',
  sent: true,
  code: null,
  status: 402,
  body: null,
  receiptSuccess: false,
  paid: false,
  record: null,
  ...o,
});
const paidR = (o: Partial<CopyResult> = {}) => copyR({ status: 200, paid: true, receiptSuccess: true, ...o });
const refusedR = (n: number) => Array.from({ length: n }, () => copyR());
const okResult = (copies: CopyResult[], o: Partial<Extract<ReplayResult, { ok: true }>> = {}): ReplayResult => ({
  ok: true,
  att: 0,
  route: ROUTE,
  fp: `fp1:${'D'.repeat(43)}`,
  outcome: 'paid',
  reason: null,
  status: 200,
  terms: {
    network: 'eip155:84532',
    asset: TRANSFER_DOMAIN.verifyingContract,
    payTo: PAYEE,
    value: '1000',
    validBefore: '1',
  },
  spent: '1000',
  journaled: true,
  settlementPath: 'local-facilitator',
  copies,
  ...o,
});

describe('summariseCopies', () => {
  it('keeps wave, sent, code, status and paid, in order; drops body, record and receiptSuccess', () => {
    const fakeRecord = { kind: 'request-record' } as unknown as CopyResult['record'];
    const input = [
      paidR({ body: { sha256: 'a'.repeat(64), length: 31 }, record: fakeRecord }),
      copyR({ code: 'request-failed', status: null }),
      copyR({ wave: 'later', sent: false, code: 'later-skipped', status: null }),
    ];
    const out = summariseCopies(input);
    expect(out).toEqual([
      { wave: 'first', sent: true, code: null, status: 200, paid: true },
      { wave: 'first', sent: true, code: 'request-failed', status: null, paid: false },
      { wave: 'later', sent: false, code: 'later-skipped', status: null, paid: false },
    ]);
    for (const c of out) expect(Object.keys(c)).toEqual(['wave', 'sent', 'code', 'status', 'paid']);
  });
});

describe('the unavailable flag', () => {
  it('summariseCopies passes it on only when true, and the verdict is the same with it', () => {
    const plain = [paidR(), copyR({ wave: 'later' })];
    const flagged = [paidR(), copyR({ wave: 'later', unavailable: true })];
    expect(summariseCopies(flagged)).toEqual([
      { wave: 'first', sent: true, code: null, status: 200, paid: true },
      { wave: 'later', sent: true, code: null, status: 402, paid: false, unavailable: true },
    ]);
    expect(summariseCopies(flagged).map((c) => 'unavailable' in c)).toEqual([false, true]);
    for (const kind of ['burst', 'late-replay'] as const) {
      expect(judgeReplay(kind, 1, okResult(flagged))).toEqual(judgeReplay(kind, 1, okResult(plain)));
    }
  });
});

describe('judgeReplay on hand-built results', () => {
  it.each([
    {
      name: 'burst 1×200 + 9×402',
      kind: 'burst',
      copies: [paidR(), ...refusedR(9)],
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'burst 2×200 + 8×402',
      kind: 'burst',
      copies: [paidR(), paidR(), ...refusedR(8)],
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'late replay, later 402',
      kind: 'late-replay',
      copies: [paidR(), copyR({ wave: 'later' })],
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'late replay, later 200',
      kind: 'late-replay',
      copies: [paidR(), paidR({ wave: 'later' })],
      outcome: 'found-a-problem',
      note: null,
    },
  ] as const)('$name: $outcome', ({ kind, copies, outcome, note }) => {
    const run = judgeReplay(kind, 1, okResult([...copies], { reason: null }));
    expect([run.result.outcome, run.result.note, run.result.settlementPath]).toEqual([
      outcome,
      note,
      'local-facilitator',
    ]);
    expect([run.spent, run.journaled, run.reason]).toEqual(['1000', true, null]);
    expect([run.result.checkId, run.result.checkVersion, run.result.verifiedBy]).toEqual(['X402-01', 1, 'run']);
  });

  it('ok false: could-not-verify (not-run), zero counts, spent and reason passed on', () => {
    const refused: ReplayResult = {
      ok: false,
      stage: 'budget',
      reason: 'burst-limit',
      spent: '0',
      journaled: true,
      settlementPath: 'own-relayer',
      copies: [],
    };
    for (const kind of ['burst', 'late-replay'] as const) {
      const run = judgeReplay(kind, 2, refused);
      expect([run.result.outcome, run.result.note, run.result.settlementPath]).toEqual([
        'could-not-verify',
        'not-run',
        'own-relayer',
      ]);
      expect(run.result.counts).toEqual(ZERO);
      expect([run.spent, run.journaled, run.reason, run.result.checkVersion]).toEqual(['0', true, 'burst-limit', 2]);
    }
  });

  it('a run that sent nothing (send-failed): could-not-verify (not-run), zero counts', () => {
    const unsent = Array.from({ length: 10 }, () => copyR({ sent: false, status: null, code: 'path-invalid' }));
    const run = judgeReplay(
      'burst',
      1,
      okResult(unsent, { outcome: 'send-failed', spent: '0', reason: 'path-invalid' }),
    );
    expect([run.result.outcome, run.result.note, run.spent, run.reason]).toEqual([
      'could-not-verify',
      'not-run',
      '0',
      'path-invalid',
    ]);
    expect(run.result.counts).toEqual(ZERO);
  });

  it('a null label: could-not-verify (input-invalid)', () => {
    const noLabel: ReplayResult = {
      ok: false,
      stage: 'input',
      reason: 'settlement-path-invalid',
      spent: '0',
      journaled: false,
      settlementPath: null,
      copies: [],
    };
    const run = judgeReplay('late-replay', 1, noLabel);
    expect([run.result.outcome, run.result.note, run.result.settlementPath]).toEqual([
      'could-not-verify',
      'input-invalid',
      null,
    ]);
  });
});

// ---- end to end through payThenReplay ----

/** settled: 200 with a receipt; refuse: 402; reset: the connection is dropped (the seller is down). */
type Mode = 'settled' | 'refuse' | 'reset';
interface Seller {
  port: number;
  unpaid: number;
  paid: number;
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(sequence: readonly Mode[]): Promise<Seller> {
  const s: Seller = { port: 0, unpaid: 0, paid: 0, close: async () => {} };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.unpaid += 1;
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
      const required = { x402Version: 2, resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` }, accepts };
      const b64 = Buffer.from(JSON.stringify(required), 'utf8').toString('base64');
      return res
        .writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64 })
        .end(JSON.stringify(required));
    }
    const mode = sequence[s.paid] ?? sequence.at(-1) ?? 'refuse';
    s.paid += 1;
    const from = JSON.parse(Buffer.from(header, 'base64').toString('utf8')).payload.authorization.from;
    setTimeout(() => {
      if (mode === 'reset') return req.socket.destroy();
      if (mode === 'refuse') return res.writeHead(402).end('{}');
      const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: from };
      const out = {
        'content-type': 'application/json',
        'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64'),
      };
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

/** One payment's worth of setup: its own seller, key, journal and budgets, removed afterwards. */
async function withSetup(
  sequence: readonly Mode[],
  fn: (s: { seller: Seller; input: ReplayRunInput }) => Promise<void>,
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
    const journalDir = join(root, 'journal');
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    journal = openJournal({ dir: journalDir, repoRoot: REPO, run: 'run-a' });
    if (!journal.ok) throw new Error(journal.reason);
    const input: ReplayRunInput = {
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
      budget: new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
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
const nine = (m: Mode) => Array<Mode>(9).fill(m);

describe('runBurst and runLateReplay, end to end', () => {
  it.each([
    {
      name: 'burst, settled + 9×402',
      run: runBurst,
      sequence: ['settled', ...nine('refuse')],
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 10, sent: 10, delivered: 1, refused: 9, unclear: 0 },
      paid: 10,
    },
    {
      name: 'burst, settled ×2 + 8×402',
      run: runBurst,
      sequence: ['settled', 'settled', ...nine('refuse').slice(1)],
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 10, sent: 10, delivered: 2, refused: 8, unclear: 0 },
      paid: 10,
    },
    {
      name: 'late replay, settled then 402',
      run: runLateReplay,
      sequence: ['settled', 'refuse'],
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
      paid: 2,
    },
    {
      name: 'late replay, settled then 200',
      run: runLateReplay,
      sequence: ['settled', 'settled'],
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
      paid: 2,
    },
    {
      name: 'burst, seller down after one settled copy',
      run: runBurst,
      sequence: ['settled', ...nine('reset')],
      outcome: 'could-not-verify',
      note: 'copies-unclear',
      counts: { copies: 10, sent: 10, delivered: 1, refused: 0, unclear: 9 },
      paid: 10,
    },
    {
      name: 'late replay, seller down after the paid first copy',
      run: runLateReplay,
      sequence: ['settled', 'reset'],
      outcome: 'could-not-verify',
      note: 'later-unclear',
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
      paid: 2,
    },
  ] as const)('$name: $outcome', async ({ run, sequence, outcome, note, counts, paid }) => {
    await withSetup(sequence, async ({ seller, input }) => {
      const r = await run(input);
      expect([r.result.outcome, r.result.note, r.result.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
      expect(r.result.counts).toEqual(counts);
      expect([r.spent, r.journaled]).toEqual(['1000', true]);
      expect([seller.unpaid, seller.paid]).toEqual([1, paid]);
    });
  });

  it('an invalid checkVersion: input-invalid, no payment made, nothing sent', async () => {
    await withSetup(['settled'], async ({ seller, input }) => {
      for (const run of [runBurst, runLateReplay]) {
        const r = await run({ ...input, checkVersion: 0 });
        expect([r.result.outcome, r.result.note, r.result.settlementPath]).toEqual([
          'could-not-verify',
          'input-invalid',
          'local-facilitator',
        ]);
        expect([r.spent, r.journaled, r.reason]).toEqual(['0', false, 'check-version-invalid']);
      }
      expect([seller.unpaid, seller.paid]).toEqual([0, 0]);
    });
  });
});
