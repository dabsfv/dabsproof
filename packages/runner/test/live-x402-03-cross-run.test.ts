// The cross-route check's runner: the pure parts on their own, then runCrossRouteCheck end to end
// through payOnce and payThenReplay (firstRoute) against a fake seller on 127.0.0.1 (port 0, in this
// test only) whose paid answers depend on the path asked for and on the paid request's place in order,
// and which logs every request. The fake seller is copied from live-x402-03-run.test.ts, with one more
// answer: a 200 without a receipt. A fake buyer key is made at run time in a temporary home, with one
// journal in a temporary folder. No real key, signature or nonce; every 64-hex value is built at run
// time.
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
import { judgeCrossRoute } from '../src/live-x402-03-cross.js';
import {
  type CrossRunInput,
  inputsProblem,
  runCrossRouteCheck,
  summariseCross,
  summarisePaid,
  sumSpent,
} from '../src/live-x402-03-cross-run.js';
import type { PayInput, ReplayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'cross-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const BETA = '/api/beta';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const PAID_TEXT = '{"content":"demo-paid-content"}';
const BETA_TEXT = '{"content":"demo-beta-content"}';

// ---- the pure parts ----

const kept = (digest: string, length: number) => ({
  kind: 'request-record',
  status: 200,
  responseHeaders: [],
  body: { sha256: digest, length },
});

describe('summaries, the spent sum and the input checks', () => {
  it('summariseCross: its one copy with its own paid flag; a refusal before sending is not sent; a stop at send counts as sent', () => {
    const one = {
      ok: true,
      copies: [{ wave: 'first', sent: true, code: null, status: 200, paid: true, record: kept('digest-b', 32) }],
    } as unknown as ReplayResult;
    expect(summariseCross(one)).toEqual({
      sent: true,
      status: 200,
      paid: true,
      bodySha256: 'digest-b',
      bodyLength: 32,
    });
    const refused = { ok: false, stage: 'input', reason: 'route-request-limit', copies: [] } as unknown as ReplayResult;
    expect(summariseCross(refused)).toEqual({
      sent: false,
      status: null,
      paid: false,
      bodySha256: null,
      bodyLength: null,
    });
    const atSend = { ok: false, stage: 'send', reason: 'pay-failed', copies: [] } as unknown as ReplayResult;
    expect(summariseCross(atSend)).toEqual({
      sent: true,
      status: null,
      paid: false,
      bodySha256: null,
      bodyLength: null,
    });
  });

  it('the unavailable flag: both summaries pass it on only when true, and the verdict is then could-not-verify (facilitator-unavailable)', () => {
    const paid = (o: object = {}) =>
      summarisePaid({ ok: true, outcome: 'paid', status: 200, paidRecord: kept('d', 1), ...o } as never);
    const refused = (o: object = {}) =>
      summarisePaid({ ok: true, outcome: 'payment-refused', status: 402, paidRecord: null, ...o } as never);
    const cross = (o: object = {}) =>
      summariseCross({ ok: true, copies: [{ sent: true, status: 402, paid: false, record: null, ...o }] } as never);
    expect(refused({ unavailable: true })).toEqual({ ...refused(), unavailable: true });
    expect(cross({ unavailable: true })).toEqual({ ...cross(), unavailable: true });
    expect([paid(), refused(), cross()].map((s) => 'unavailable' in s)).toEqual([false, false, false]);
    const judge = (control: unknown, x: unknown) =>
      judgeCrossRoute({ checkVersion: 1, settlementPath: 'local-facilitator', baseline: paid(), control, cross: x });
    for (const r of [judge(paid(), cross({ unavailable: true })), judge(refused({ unavailable: true }), null)]) {
      expect([r.outcome, r.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
    }
  });

  it('sumSpent: whole numbers added; none is 0; a null or non-number gives null', () => {
    expect([sumSpent(['1000', '1000', '1000']), sumSpent([]), sumSpent(['1000', null]), sumSpent(['1e3'])]).toEqual([
      '3000',
      '0',
      null,
      null,
    ]);
  });

  it('inputsProblem: objects, three paid budgets, one origin, route, path and label, and a usable other route', () => {
    const base = () => ({
      target: { origin: 'http://127.0.0.1:1' },
      route: ROUTE,
      path: ROUTE,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      settlementPath: 'local-facilitator',
    });
    const check = (b: unknown, c: unknown, x: unknown, route: unknown = BETA, path: unknown = BETA) =>
      inputsProblem(b, c, x, route, path, 'local-facilitator');
    expect(check(base(), base(), base())).toBe(null);
    const shared = base();
    expect(check(shared, { ...base(), paidBudget: shared.paidBudget }, base())).toBe('inputs-invalid');
    expect(check(base(), base(), { ...base(), target: { origin: 'http://127.0.0.1:2' } })).toBe('inputs-invalid');
    expect(check(base(), { ...base(), path: '/api/paid?a=1' }, base())).toBe('inputs-invalid');
    expect(check(base(), base(), { ...base(), settlementPath: 'own-relayer' })).toBe('inputs-invalid');
    expect(check(base(), base(), base(), ROUTE)).toBe('inputs-invalid');
    expect(check(base(), base(), base(), 'api/beta')).toBe('inputs-invalid');
    expect(check(base(), base(), base(), BETA, '/api/paid?b=1')).toBe('inputs-invalid');
    expect(check(base(), base(), base(), BETA, '//other.example/api/beta')).toBe('inputs-invalid');
    expect(check(base(), null, base())).toBe('inputs-invalid');
  });
});

// ---- end to end through payOnce and payThenReplay ----

type Answer = { status: 200; text: string; receipt?: false } | { status: 402 } | { status: 'reset' };
interface Seller {
  port: number;
  /** Every request in order: the path asked for, and whether it carried a payment header. */
  log: [string, 'unpaid' | 'paid'][];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(answer: (path: string, paidIndex: number) => Answer): Promise<Seller> {
  const s: Seller = { port: 0, log: [], close: async () => {} };
  let paid = 0;
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    const asked = req.url ?? '/';
    if (typeof header !== 'string') {
      s.log.push([asked, 'unpaid']);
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
    s.log.push([asked, 'paid']);
    const a = answer(asked, paid);
    paid += 1;
    if (a.status === 'reset') return req.socket.destroy();
    if (a.status === 402) return res.writeHead(402).end('{}');
    if (a.receipt === false) return res.writeHead(200, { 'content-type': 'application/json' }).end(a.text);
    const from = JSON.parse(Buffer.from(header, 'base64').toString('utf8')).payload.authorization.from;
    const receipt = { success: true, transaction: TX_HASH, network: 'eip155:84532', payer: from };
    return res
      .writeHead(200, {
        'content-type': 'application/json',
        'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64'),
      })
      .end(a.text);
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

/** One run's setup: one seller, one key, one journal, one shared budget, and three paid budgets. */
async function withSetup(
  answer: (path: string, paidIndex: number) => Answer,
  fn: (s: { seller: Seller; input: CrossRunInput; shared: RequestBudget }) => Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  const seller = await startSeller(answer);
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
    const shared = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    const ctx = createRunContext();
    const one = (att: number): PayInput => ({
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      payer: publicKeyToAddress(secp256k1.getPublicKey(key, true)),
      policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
      home,
      journal: (journal as { ok: true; journal: PayInput['journal'] }).journal,
      att,
      clock: () => T0,
      // Each payment its own nonce: the random bytes start from the attempt number.
      random: (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3 + att * 11) & 0xff),
      budget: shared,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx,
      settlementPath: 'local-facilitator',
    });
    const input: CrossRunInput = {
      baseline: one(0),
      control: one(1),
      cross: one(2),
      crossRoute: BETA,
      crossPath: BETA,
      checkVersion: 5,
      settlementPath: 'local-facilitator',
    };
    await fn({ seller, input, shared });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const settled = (text: string): Answer => ({ status: 200, text });
const atBeta = (beta: Answer) => (p: string) => (p === BETA ? beta : settled(PAID_TEXT));
const THREE = [
  [ROUTE, 'unpaid'],
  [ROUTE, 'paid'],
  [ROUTE, 'unpaid'],
  [ROUTE, 'paid'],
  [ROUTE, 'unpaid'],
  [BETA, 'paid'],
];
const FIELDS = ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'];

describe('runCrossRouteCheck, end to end', () => {
  it.each([
    {
      name: 'beta refuses with a 402',
      answer: atBeta({ status: 402 }),
      outcome: ['found-no-problem', null],
      spent: '3000',
      reason: null,
      counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
      log: THREE,
    },
    {
      name: 'beta accepts and serves its own content',
      answer: atBeta(settled(BETA_TEXT)),
      outcome: ['found-a-problem', null],
      spent: '3000',
      reason: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'beta accepts and serves the paid content',
      answer: atBeta(settled(PAID_TEXT)),
      outcome: ['could-not-verify', 'same-content'],
      spent: '3000',
      reason: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'content changes on every request',
      answer: (_p: string, n: number) => settled(`{"n":${n}}`),
      outcome: ['could-not-verify', 'content-varies'],
      spent: '3000',
      reason: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'baseline refused',
      answer: () => ({ status: 402 }) as Answer,
      outcome: ['could-not-verify', 'baseline-not-paid'],
      spent: '1000',
      reason: null,
      counts: { copies: 2, sent: 1, delivered: 0, refused: 1, unclear: 1 },
      log: THREE.slice(0, 2),
    },
    {
      name: 'control refused',
      answer: (_p: string, n: number) => (n === 1 ? ({ status: 402 } as Answer) : settled(PAID_TEXT)),
      outcome: ['could-not-verify', 'control-not-paid'],
      spent: '2000',
      reason: null,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
      log: THREE.slice(0, 4),
    },
    {
      name: 'beta answers 200 without a receipt',
      answer: atBeta({ status: 200, text: BETA_TEXT, receipt: false }),
      outcome: ['could-not-verify', 'no-receipt'],
      spent: '3000',
      reason: 'no-settlement-receipt',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'beta down',
      answer: atBeta({ status: 'reset' }),
      outcome: ['could-not-verify', 'cross-unclear'],
      spent: '3000',
      reason: null,
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
      log: THREE,
    },
  ])('$name: $outcome', async ({ answer, outcome, spent, reason, counts, log }) => {
    await withSetup(answer, async ({ seller, input }) => {
      const r = await runCrossRouteCheck(input);
      expect([r.result.outcome, r.result.note]).toEqual(outcome);
      expect([r.result.checkId, r.result.subCheckId, r.result.checkVersion, r.result.settlementPath]).toEqual([
        'X402-03',
        'X402-03.cross-route',
        5,
        'local-facilitator',
      ]);
      expect(Object.keys(r.result).sort()).toEqual(FIELDS);
      expect(Object.keys(r).sort()).toEqual(['journaled', 'reason', 'result', 'spent']);
      expect(r.spent).toBe(spent);
      expect(r.journaled).toBe(true);
      if (reason !== null) expect(r.reason).toBe(reason);
      expect(r.result.counts).toEqual(counts);
      expect(seller.log).toEqual(log);
    });
  });

  it('no slot left for beta in the shared budget: could-not-verify (cross-not-sent), nothing paid for the cross step', async () => {
    await withSetup(atBeta(settled(BETA_TEXT)), async ({ seller, input, shared }) => {
      for (let i = 0; i < 20; i++) {
        const slot = shared.begin(BETA);
        if (slot.ok) slot.release();
      }
      const r = await runCrossRouteCheck(input);
      expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'cross-not-sent']);
      expect([r.spent, r.journaled, r.reason]).toEqual(['2000', false, 'route-request-limit']);
      expect(r.result.counts).toEqual({ copies: 3, sent: 2, delivered: 2, refused: 0, unclear: 1 });
      expect(seller.log).toEqual(THREE.slice(0, 4));
    });
  });

  it.each([
    {
      name: 'a shared paid budget',
      change: (i: CrossRunInput) => ({ ...i, control: { ...i.control, paidBudget: i.baseline.paidBudget } }),
    },
    {
      name: 'a different origin',
      change: (i: CrossRunInput) => ({ ...i, cross: { ...i.cross, target: { origin: 'http://127.0.0.1:1' } } }),
    },
    {
      name: 'a different path',
      change: (i: CrossRunInput) => ({ ...i, control: { ...i.control, path: '/api/paid?a=1' } }),
    },
    { name: 'a bad crossRoute', change: (i: CrossRunInput) => ({ ...i, crossRoute: ROUTE }) },
    { name: 'a bad crossPath', change: (i: CrossRunInput) => ({ ...i, crossPath: '/api/paid?b=1' }) },
  ])('inputs with $name: refused before any request, spent 0', async ({ change }) => {
    await withSetup(atBeta(settled(BETA_TEXT)), async ({ seller, input }) => {
      const r = await runCrossRouteCheck(change(input));
      expect([r.result.outcome, r.result.note, r.result.settlementPath]).toEqual([
        'could-not-verify',
        'input-invalid',
        'local-facilitator',
      ]);
      expect([r.spent, r.journaled, r.reason]).toEqual(['0', false, 'inputs-invalid']);
      expect(seller.log).toEqual([]);
    });
  });

  it('a throw while reading the input: could-not-verify (not-run), nothing sent', async () => {
    await withSetup(atBeta(settled(BETA_TEXT)), async ({ seller, input }) => {
      const bad = Object.defineProperty({ ...input.baseline }, 'payer', {
        enumerable: true,
        get() {
          throw new Error('getter');
        },
      });
      const r = await runCrossRouteCheck({ ...input, baseline: bad });
      expect([r.result.outcome, r.result.note, r.result.subCheckId]).toEqual([
        'could-not-verify',
        'not-run',
        'X402-03.cross-route',
      ]);
      expect([r.spent, r.reason]).toEqual([null, null]);
      expect(seller.log).toEqual([]);
    });
  });
});
