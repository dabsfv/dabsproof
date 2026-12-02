// The settlement check's runner: the pure parts on their own, then runBalanceRace end to end through
// payOnce against a fake seller on 127.0.0.1 (port 0, in this test only), with a fake balance reader
// and a fake sleep that records its pauses and returns at once. The fake seller is copied from
// live-x402-03-cross-run.test.ts, with one more mode: it can hold the paid replies until both paid
// requests have arrived. A fake buyer key is made at run time in a temporary home, with two journals
// in temporary folders. No real key, signature or nonce; every 64-hex value is built at run time.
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
  type BalanceRaceInput,
  type BalanceRaceRun,
  inputsProblem,
  MAX_READINGS,
  READING_PAUSE_MS,
  runBalanceRace,
  SETTLE_DEADLINE_MS,
  settledCount,
  summarisePayment,
  unitsOf,
} from '../src/live-x402-02-run.js';
import type { PayInput, PayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'race-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_TEXT = '{"content":"demo-paid-content"}';
const RUN_FIELDS = ['journaled', 'reason', 'result', 'settled', 'spent'];
const FIELDS = ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'];

// ---- the pure parts ----

const kept = (digest: string, length: number) => ({
  kind: 'request-record',
  status: 200,
  responseHeaders: [],
  body: { sha256: digest, length },
});

describe('summaries, readings and the input checks', () => {
  it('summarisePayment: sent, status, digest and length only; send-failed and refusals before the send are not sent', () => {
    const ok = (outcome: string, status: number | null, paidRecord: unknown) =>
      ({ ok: true, outcome, status, paidRecord, extra: 'never-read' }) as unknown as PayResult;
    expect(summarisePayment(ok('paid', 200, kept('digest-p', 31)))).toEqual({
      sent: true,
      status: 200,
      bodySha256: 'digest-p',
      bodyLength: 31,
    });
    expect(summarisePayment(ok('payment-refused', 402, null))).toEqual({
      sent: true,
      status: 402,
      bodySha256: null,
      bodyLength: null,
    });
    expect(summarisePayment(ok('send-failed', null, null)).sent).toBe(false);
    const failed = (stage: string) => ({ ok: false, stage, reason: 'x', spent: '0' }) as unknown as PayResult;
    expect([summarisePayment(failed('budget')).sent, summarisePayment(failed('send')).sent]).toEqual([false, true]);
    expect(Object.keys(summarisePayment(failed('send'))).sort()).toEqual([
      'bodyLength',
      'bodySha256',
      'sent',
      'status',
    ]);
  });

  it('unitsOf and settledCount: whole units only; settled only for an exact fall of 0 or 1 price', () => {
    expect([unitsOf('1000'), unitsOf(1000n), unitsOf('0'), unitsOf('01'), unitsOf(1000), unitsOf(-1n)]).toEqual([
      1000n,
      1000n,
      0n,
      null,
      null,
      null,
    ]);
    expect([
      settledCount(1000n, 1000n, 1000n),
      settledCount(1000n, 0n, 1000n),
      settledCount(3000n, 1000n, 1000n),
      settledCount(1000n, 500n, 1000n),
      settledCount(1000n, 2000n, 1000n),
      settledCount(1000n, null, 1000n),
    ]).toEqual([0, 1, null, null, null, null]);
  });

  it('inputsProblem: separate paid budgets and journals, one route budget, one origin, route, path and label', () => {
    const shared = new RequestBudget({ requestsPerRoute: 4, burst: 2 });
    const base = () => ({
      target: { origin: 'http://127.0.0.1:1' },
      route: ROUTE,
      path: ROUTE,
      budget: shared,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      journal: { append: () => ({ ok: true }) },
      settlementPath: 'local-facilitator',
    });
    const fn = async () => null;
    const check = (a: unknown, b: unknown, price: unknown = '1000', read: unknown = fn, sleep: unknown = fn) =>
      inputsProblem(a, b, price, read, sleep, 'local-facilitator');
    expect(check(base(), base())).toBe(null);
    const one = base();
    expect(check(one, { ...base(), paidBudget: one.paidBudget })).toBe('inputs-invalid');
    expect(check(one, { ...base(), journal: one.journal })).toBe('inputs-invalid');
    expect(check(base(), { ...base(), budget: new RequestBudget({ requestsPerRoute: 4, burst: 2 }) })).toBe(
      'inputs-invalid',
    );
    expect(check(base(), { ...base(), path: '/api/paid?a=1' })).toBe('inputs-invalid');
    expect(check(base(), { ...base(), route: '/api/beta' })).toBe('inputs-invalid');
    expect(check(base(), { ...base(), target: { origin: 'http://127.0.0.1:2' } })).toBe('inputs-invalid');
    expect(check(base(), { ...base(), settlementPath: 'own-relayer' })).toBe('inputs-invalid');
    for (const price of ['0', '1e3', '-1', '01', 1000, 1000n, null]) {
      expect(check(base(), base(), price), String(price)).toBe('inputs-invalid');
    }
    // Called directly: check's default would put a sleep function back for undefined.
    expect([
      check(base(), base(), '1000', null),
      inputsProblem(base(), base(), '1000', fn, undefined, 'local-facilitator'),
    ]).toEqual(['inputs-invalid', 'inputs-invalid']);
    expect(check(null, base())).toBe('inputs-invalid');
  });
});

// ---- end to end through payOnce ----

type Answer = { status: 200; receipt: boolean } | { status: 402 } | { status: 'reset' };
interface Seller {
  port: number;
  /** Every request and answer in order. */
  log: ('unpaid' | 'paid' | 'answer')[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(answer: (paidIndex: number) => Answer, hold: boolean): Promise<Seller> {
  const s: Seller = { port: 0, log: [], close: async () => {} };
  let paid = 0;
  const waiting: (() => void)[] = [];
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const respond = (req: IncomingMessage, res: ServerResponse, header: string, a: Answer) => {
    s.log.push('answer');
    if (a.status === 'reset') return req.socket.destroy();
    if (a.status === 402) return res.writeHead(402).end('{}');
    if (!a.receipt) return res.writeHead(200, { 'content-type': 'application/json' }).end(PAID_TEXT);
    const from = JSON.parse(Buffer.from(header, 'base64').toString('utf8')).payload.authorization.from;
    const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: from };
    return res
      .writeHead(200, {
        'content-type': 'application/json',
        'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64'),
      })
      .end(PAID_TEXT);
  };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.log.push('unpaid');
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
    s.log.push('paid');
    const a = answer(paid);
    paid += 1;
    if (!hold) return respond(req, res, header, a);
    // Held until both paid requests have arrived; a fallback answers alone after 3 s so a run that
    // sends one at a time fails the test instead of hanging.
    waiting.push(() => respond(req, res, header, a));
    const flush = () => {
      clearTimeout(fallback);
      for (const go of waiting.splice(0)) go();
    };
    if (waiting.length === 2) flush();
    else fallback = setTimeout(flush, 3000);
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

/** A balance reader that gives these readings in turn, then the last one again; it counts its calls. */
function balances(readings: readonly (string | bigint | null)[] | ((i: number) => unknown)) {
  const b = { calls: 0, read: async () => null as unknown };
  b.read = async () => {
    const i = b.calls++;
    if (typeof readings === 'function') return readings(i);
    return readings[Math.min(i, readings.length - 1)];
  };
  return b;
}
/** A sleep that records each pause and returns at once. */
function sleeper() {
  const pauses: number[] = [];
  return {
    pauses,
    fn: async (ms: number) => {
      pauses.push(ms);
    },
  };
}

interface Setup {
  seller: Seller;
  input: BalanceRaceInput;
  shared: RequestBudget;
}

/** One run's setup: one seller, one key, two journals, one route budget, and two paid budgets. */
async function withSetup(
  opts: { answer: (paidIndex: number) => Answer; hold?: boolean; read: () => Promise<unknown>; sleep: unknown },
  fn: (s: Setup) => Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller(opts.answer, opts.hold === true);
  const journals: ReturnType<typeof openJournal>[] = [];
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
    // One journal folder and one run id per payment: journal.ts has no lock.
    const journalFor = (name: string) => {
      const dir = join(root, `journal-${name}`);
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      const opened = openJournal({ dir, repoRoot: REPO, run: `race-${name}` });
      journals.push(opened);
      if (!opened.ok) throw new Error(opened.reason);
      return opened.journal;
    };
    const shared = new RequestBudget({ requestsPerRoute: 4, burst: 2 });
    const ctx = createRunContext();
    const one = (att: number, name: string): PayInput => ({
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      payer: publicKeyToAddress(secp256k1.getPublicKey(key, true)),
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: journalFor(name),
      att,
      clock: () => T0,
      // Each payment its own nonce: the random bytes start from the attempt number.
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3 + att * 11) & 0xff),
      budget: shared,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx,
      settlementPath: 'local-facilitator',
    });
    const input: BalanceRaceInput = {
      first: one(0, 'first'),
      second: one(1, 'second'),
      price: '1000',
      readBalance: opts.read,
      sleep: opts.sleep,
      checkVersion: 2,
      settlementPath: 'local-facilitator',
    };
    await fn({ seller, input, shared });
  } finally {
    for (const j of journals) if (j.ok) j.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const shapeOf = (r: BalanceRaceRun) => {
  expect(Object.keys(r).sort()).toEqual(RUN_FIELDS);
  expect(Object.keys(r.result).sort()).toEqual(FIELDS);
  expect(Object.isFrozen(r) && Object.isFrozen(r.result) && Object.isFrozen(r.result.counts)).toBe(true);
  expect([r.result.checkId, r.result.subCheckId, r.result.verifiedBy]).toEqual([
    'X402-02',
    'X402-02.balance-race',
    'run',
  ]);
};
const RECEIPT: Answer = { status: 200, receipt: true };
const PLAIN: Answer = { status: 200, receipt: false };
const REFUSED: Answer = { status: 402 };
const correct = (n: number) => (n === 0 ? RECEIPT : REFUSED);
const PAID_THEN_ANSWERED = ['paid', 'paid', 'answer', 'answer'];

describe('runBalanceRace, end to end', () => {
  it.each([
    {
      name: 'a correct seller: one served with a receipt, one 402; balance 1000 then 0',
      answer: correct,
      outcome: ['found-no-problem', null],
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
      reason: null,
    },
    {
      name: 'a seller that serves before it settles: both 200 with no receipt; balance 1000 then 0',
      answer: () => PLAIN,
      outcome: ['found-a-problem', null],
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
      reason: 'no-settlement-receipt',
    },
  ])('$name: $outcome', async ({ answer, outcome, counts, reason }) => {
    const b = balances(['1000', '0', '0']);
    const sleep = sleeper();
    await withSetup({ answer, hold: true, read: b.read, sleep: sleep.fn }, async ({ seller, input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.result.checkVersion, r.result.settlementPath]).toEqual([
        ...outcome,
        2,
        'local-facilitator',
      ]);
      expect(r.result.counts).toEqual(counts);
      // pay.ts counts both payments' value, though the wallet could settle only one.
      expect([r.spent, r.journaled, r.reason]).toEqual(['2000', true, reason]);
      // Both paid requests arrived before either was answered: the two were in flight together.
      expect(seller.log.filter((e) => e !== 'unpaid')).toEqual(PAID_THEN_ANSWERED);
      expect(seller.log.filter((e) => e === 'unpaid').length).toBe(2);
      // A pause before each reading after the payments; the drop shows at once and the next agrees.
      expect([b.calls, sleep.pauses, r.settled]).toEqual([3, [READING_PAUSE_MS, READING_PAUSE_MS], 1]);
    });
  });

  it('balance moving 1000, 600, 0: a second change after the drop is unknown (balance-unclear)', async () => {
    const b = balances(['1000', '1000', '600', '0', '0']);
    const sleep = sleeper();
    await withSetup({ answer: correct, read: b.read, sleep: sleep.fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.settled]).toEqual(['could-not-verify', 'balance-unclear', null]);
      expect([b.calls, sleep.pauses]).toEqual([4, [500, 500, 500]]);
    });
  });

  it('a balance that keeps changing after it drops (1000, 0, 1000, ...): balance-unclear at the second change', async () => {
    const b = balances((i) => (i === 0 ? '1000' : i % 2 === 0 ? '0' : '1000'));
    const sleep = sleeper();
    await withSetup({ answer: () => PLAIN, read: b.read, sleep: sleep.fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.settled]).toEqual(['could-not-verify', 'balance-unclear', null]);
      expect(b.calls).toBe(4);
      expect(sleep.pauses).toEqual([READING_PAUSE_MS, READING_PAUSE_MS, READING_PAUSE_MS]);
      expect(r.spent).toBe('2000');
    });
  });

  it.each([
    { name: 'unreadable after the payments', readings: ['1000', null], calls: 2 },
    { name: 'unreadable on the second reading', readings: ['1000', '0', null], calls: 3 },
    { name: 'higher after than before', readings: ['1000', '2000', '2000'], calls: 2 },
    { name: 'a fall that is not a whole price', readings: ['1000', '500', '500'], calls: 3 },
    { name: 'a reading that is not a whole number', readings: ['1000', '1e3', '1e3'], calls: 2 },
    { name: 'unreadable part-way, before any drop', readings: ['1000', '1000', '1000', null], calls: 4 },
  ])('balance $name: could-not-verify (balance-unclear)', async ({ readings, calls }) => {
    const b = balances(readings);
    await withSetup({ answer: () => PLAIN, read: b.read, sleep: sleeper().fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.settled]).toEqual(['could-not-verify', 'balance-unclear', null]);
      expect([b.calls, r.spent]).toEqual([calls, '2000']);
    });
  });

  it('a drop seen only at reading 5, then held: settled 1, after waiting past where two equal readings came first', async () => {
    const b = balances(['1000', '1000', '1000', '1000', '1000', '0', '0']);
    const sleep = sleeper();
    await withSetup({ answer: correct, read: b.read, sleep: sleep.fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.settled]).toEqual(['found-no-problem', null, 1]);
      // Readings 1 and 2 already agreed at 1000; the run kept reading until the drop at 5 and its
      // confirmation at 6: 1 before and 6 after.
      expect([b.calls, sleep.pauses.length]).toEqual([7, 6]);
    });
  });

  it('a drop at reading 5 and a different reading next (500, then 0): settled null', async () => {
    const b = balances(['1000', '1000', '1000', '1000', '1000', '500', '0']);
    await withSetup({ answer: correct, read: b.read, sleep: sleeper().fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.settled]).toEqual(['could-not-verify', 'balance-unclear', null]);
      expect(b.calls).toBe(7);
    });
  });

  it(`never drops: exactly ${MAX_READINGS} readings after the payments (${SETTLE_DEADLINE_MS} ms), settled 0`, async () => {
    const b = balances(['1000']);
    const sleep = sleeper();
    await withSetup({ answer: () => REFUSED, read: b.read, sleep: sleep.fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.settled]).toEqual(['could-not-verify', 'nothing-settled', 0]);
      expect([MAX_READINGS, b.calls]).toEqual([16, 17]);
      expect(sleep.pauses).toEqual(Array.from({ length: 16 }, () => 500));
      expect(sleep.pauses.reduce((a, n) => a + n, 0)).toBe(8000);
    });
  });

  it('drops at once and holds: stops after 2 readings, settled 1', async () => {
    const b = balances(['1000', '0', '0', '0', '0']);
    const sleep = sleeper();
    await withSetup({ answer: correct, read: b.read, sleep: sleep.fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      expect([r.settled, b.calls, sleep.pauses.length]).toEqual([1, 3, 2]);
    });
  });

  it.each([
    { name: 'never drops', readings: ['1000'], settled: 0 },
    { name: 'drops only at the last reading', readings: [...Array(16).fill('1000'), '0'], settled: null },
    { name: 'drops at reading 15 and holds', readings: [...Array(15).fill('1000'), '0', '0'], settled: 1 },
  ])(
    'reads never above 17 (1 before, at most 16 after): $name gives settled $settled',
    async ({ readings, settled }) => {
      const b = balances(readings);
      await withSetup({ answer: () => PLAIN, read: b.read, sleep: sleeper().fn }, async ({ input }) => {
        const r = await runBalanceRace(input);
        expect(r.settled).toBe(settled);
        expect(b.calls <= 17).toBe(true);
        expect(b.calls).toBe(17);
      });
    },
  );

  it.each([
    { name: '0', before: '0' },
    { name: '999', before: '999' },
    { name: '2000', before: '2000' },
    { name: 'unreadable', before: null },
    { name: 'a bigint 2000n', before: 2000n },
  ])('a starting balance of $name: nothing sent, funding-unclear', async ({ before }) => {
    const b = balances([before]);
    const sleep = sleeper();
    await withSetup({ answer: () => PLAIN, read: b.read, sleep: sleep.fn }, async ({ seller, input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'payment-not-sent']);
      expect(r.result.counts).toEqual({ copies: 2, sent: 0, delivered: 0, refused: 0, unclear: 2 });
      expect([r.spent, r.journaled, r.reason, r.settled]).toEqual(['0', false, 'funding-unclear', null]);
      expect([seller.log, b.calls, sleep.pauses]).toEqual([[], 1, []]);
    });
  });

  it('starting balance 1000n (a bigint): accepted', async () => {
    const b = balances([1000n, 0n, 0n]);
    await withSetup({ answer: correct, read: b.read, sleep: sleeper().fn }, async ({ input }) => {
      const r = await runBalanceRace(input);
      expect([r.result.outcome, r.spent, r.settled]).toEqual(['found-no-problem', '2000', 1]);
    });
  });

  it('a payment that is not sent (its paid budget already used): payment-not-sent, and only one value spent', async () => {
    const b = balances(['1000', '0', '0']);
    await withSetup({ answer: () => RECEIPT, read: b.read, sleep: sleeper().fn }, async ({ seller, input }) => {
      expect(input.second.paidBudget.begin(ROUTE).ok).toBe(true);
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'payment-not-sent']);
      expect(r.result.counts).toEqual({ copies: 2, sent: 1, delivered: 1, refused: 0, unclear: 1 });
      expect([r.spent, r.journaled, r.reason, r.settled]).toEqual(['1000', true, 'route-request-limit', 1]);
      expect(seller.log.filter((e) => e === 'paid').length).toBe(1);
    });
  });

  it('one journal written, the other failing (journal-full): journaled false, and that payment not sent', async () => {
    const b = balances(['1000', '0', '0']);
    await withSetup({ answer: () => RECEIPT, read: b.read, sleep: sleeper().fn }, async ({ seller, input }) => {
      const full = { append: () => ({ ok: false, reason: 'journal-full' }), unfinished: () => [], close: () => {} };
      const r = await runBalanceRace({ ...input, second: { ...input.second, journal: full } } as BalanceRaceInput);
      shapeOf(r);
      expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'payment-not-sent']);
      expect([r.spent, r.journaled, r.reason, r.settled]).toEqual(['1000', false, 'journal-full', 1]);
      expect(seller.log.filter((e) => e === 'paid').length).toBe(1);
    });
  });

  it('a throw: not-run, keeping what is known (before the payments: nothing spent; after: both values)', async () => {
    const throwing = async () => {
      throw new Error('reader');
    };
    await withSetup({ answer: correct, read: throwing, sleep: sleeper().fn }, async ({ seller, input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note, r.result.checkVersion]).toEqual(['could-not-verify', 'not-run', 2]);
      expect([r.spent, r.journaled, r.reason, seller.log, r.settled]).toEqual(['0', false, null, [], null]);
    });
    const b = balances(['1000', '0', '0']);
    const badSleep = async () => {
      throw new Error('sleep');
    };
    await withSetup({ answer: correct, read: b.read, sleep: badSleep }, async ({ input }) => {
      const r = await runBalanceRace(input);
      shapeOf(r);
      expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'not-run']);
      expect([r.spent, r.journaled, r.settled]).toEqual(['2000', true, null]);
    });
  });

  it.each([
    {
      name: 'a shared paid budget',
      change: (i: BalanceRaceInput) => ({ second: { ...i.second, paidBudget: i.first.paidBudget } }),
    },
    {
      name: 'one journal for both',
      change: (i: BalanceRaceInput) => ({ second: { ...i.second, journal: i.first.journal } }),
    },
    {
      name: 'different route budgets',
      change: (i: BalanceRaceInput) => ({
        second: { ...i.second, budget: new RequestBudget({ requestsPerRoute: 4, burst: 2 }) },
      }),
    },
    { name: 'a different path', change: (i: BalanceRaceInput) => ({ second: { ...i.second, path: '/api/paid?x=1' } }) },
    {
      name: 'a different origin',
      change: (i: BalanceRaceInput) => ({ second: { ...i.second, target: { origin: 'http://127.0.0.1:1' } } }),
    },
    { name: 'a bad price', change: () => ({ price: '1e3' }) },
    { name: 'a price as a number', change: () => ({ price: 1000 }) },
    { name: 'no sleep', change: () => ({ sleep: undefined }) },
    { name: 'no balance reader', change: () => ({ readBalance: 'x' }) },
    { name: 'a label that is not a live label', change: () => ({ settlementPath: 'Local' }) },
    { name: 'version 0', change: () => ({ checkVersion: 0 }) },
  ])('inputs refused before any request: $name', async ({ change }) => {
    const b = balances(['1000', '0', '0']);
    const sleep = sleeper();
    await withSetup({ answer: () => PLAIN, read: b.read, sleep: sleep.fn }, async ({ seller, input }) => {
      const r = await runBalanceRace({ ...input, ...change(input) } as BalanceRaceInput);
      shapeOf(r);
      expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'input-invalid']);
      expect(r.result.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
      expect([r.spent, r.journaled, r.reason, r.settled]).toEqual(['0', false, 'inputs-invalid', null]);
      expect([seller.log, b.calls, sleep.pauses]).toEqual([[], 0, []]);
    });
  });

  it('input that is not an object, or a getter that throws: refused or not-run, never a throw', async () => {
    const r1 = await runBalanceRace(null as never);
    expect([r1.result.note, r1.spent, r1.reason, r1.settled]).toEqual(['input-invalid', '0', 'inputs-invalid', null]);
    const hostile = new Proxy({} as BalanceRaceInput, {
      ownKeys() {
        throw new Error('trap');
      },
    });
    const r2 = await runBalanceRace(hostile);
    shapeOf(r2);
    expect([r2.result.note, r2.spent, r2.settled]).toEqual(['not-run', '0', null]);
  });

  it('input fields: each of the 7 read once, nothing else read', async () => {
    const b = balances(['1000', '0', '0']);
    await withSetup({ answer: correct, read: b.read, sleep: sleeper().fn }, async ({ input }) => {
      const reads: string[] = [];
      const watched = new Proxy(input, {
        get(t, k, rcv) {
          reads.push(String(k));
          return Reflect.get(t, k, rcv);
        },
      });
      const r = await runBalanceRace(watched);
      expect([r.result.outcome, r.settled]).toEqual(['found-no-problem', 1]);
      expect(reads.sort()).toEqual([
        'checkVersion',
        'first',
        'price',
        'readBalance',
        'second',
        'settlementPath',
        'sleep',
      ]);
    });
  });
});
