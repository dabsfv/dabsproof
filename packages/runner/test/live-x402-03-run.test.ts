// The query check's runner: the pure parts on their own, then runQueryCheck end to end through payOnce
// and payThenReplay against a fake seller on 127.0.0.1 (port 0, in this test only) whose paid answers
// depend on the path asked for and on the paid request's place in order, and which logs every request.
// The fake seller is copied from live-x402-04-run.test.ts. A fake buyer key is made at run time in a
// temporary home, with one journal in a temporary folder. No real key, signature or nonce; every 64-hex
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
import { judgeQueryVariant } from '../src/live-x402-03.js';
import {
  inputsProblem,
  type QueryRunInput,
  runQueryCheck,
  summarisePaid,
  summariseVariant,
  sumSpent,
} from '../src/live-x402-03-run.js';
import type { PayInput, PayResult, ReplayResult } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const PREFIX = 'query-run-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const ROUTE = '/api/paid';
const A = '/api/paid?a=1';
const B = '/api/paid?b=1';
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
// A fake settlement transaction hash, 32 bytes of 0xef, made at run time.
const TX_HASH = `0x${'ef'.repeat(32)}`;
const SAME = '{"content":"demo-paid-content"}';
const OTHER = '{"content":"other-paid-content"}';

// ---- the pure parts ----

const kept = (digest: string, length: number) => ({
  kind: 'request-record',
  status: 200,
  responseHeaders: [],
  body: { sha256: digest, length },
});

describe('summaries, the spent sum and the input checks', () => {
  it('summarisePaid: paid only for outcome paid; digest and length from what the payment step kept', () => {
    const paid = { ok: true, outcome: 'paid', status: 200, paidRecord: kept('digest-a', 31) } as unknown as PayResult;
    expect(summarisePaid(paid)).toEqual({ paid: true, status: 200, bodySha256: 'digest-a', bodyLength: 31 });
    const refused = { ok: true, outcome: 'payment-refused', status: 402, paidRecord: null } as unknown as PayResult;
    expect(summarisePaid(refused)).toEqual({ paid: false, status: 402, bodySha256: null, bodyLength: null });
    const notRun = { ok: false, stage: 'budget', reason: 'burst-limit' } as unknown as PayResult;
    expect(summarisePaid(notRun)).toEqual({ paid: false, status: null, bodySha256: null, bodyLength: null });
  });

  it('summariseVariant: its one copy; a refusal before sending is not sent; a stop at send counts as sent', () => {
    const one = {
      ok: true,
      copies: [{ wave: 'first', sent: true, code: null, status: 200, record: kept('digest-b', 32) }],
    } as unknown as ReplayResult;
    expect(summariseVariant(one)).toEqual({ sent: true, status: 200, bodySha256: 'digest-b', bodyLength: 32 });
    const refused = {
      ok: false,
      stage: 'input',
      reason: 'path-variant-invalid',
      copies: [],
    } as unknown as ReplayResult;
    expect(summariseVariant(refused)).toEqual({ sent: false, status: null, bodySha256: null, bodyLength: null });
    const stoppedAtSend = { ok: false, stage: 'send', reason: 'pay-failed', copies: [] } as unknown as ReplayResult;
    expect(summariseVariant(stoppedAtSend)).toEqual({ sent: true, status: null, bodySha256: null, bodyLength: null });
  });

  it('the unavailable flag: both summaries pass it on only when true, and the verdict is then could-not-verify (facilitator-unavailable)', () => {
    const paid = (o: object = {}) =>
      summarisePaid({ ok: true, outcome: 'paid', status: 200, paidRecord: kept('d', 1), ...o } as unknown as PayResult);
    const refused = (o: object = {}) =>
      summarisePaid({ ok: true, outcome: 'payment-refused', status: 402, paidRecord: null, ...o } as never);
    const variant = (o: object = {}) =>
      summariseVariant({ ok: true, copies: [{ sent: true, status: 402, record: null, ...o }] } as never);
    expect(refused({ unavailable: true })).toEqual({ ...refused(), unavailable: true });
    expect(variant({ unavailable: true })).toEqual({ ...variant(), unavailable: true });
    expect([paid(), refused(), variant()].map((s) => 'unavailable' in s)).toEqual([false, false, false]);
    const judge = (control: unknown, v: unknown) =>
      judgeQueryVariant({
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        baseline: paid(),
        control,
        variant: v,
      });
    for (const r of [judge(paid(), variant({ unavailable: true })), judge(refused({ unavailable: true }), null)]) {
      expect([r.outcome, r.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
    }
  });

  it('sumSpent: whole numbers added; none is 0; a null or non-number gives null', () => {
    expect([sumSpent(['1000', '1000', '1000']), sumSpent([]), sumSpent(['1000', null]), sumSpent(['1.5'])]).toEqual([
      '3000',
      '0',
      null,
      null,
    ]);
  });

  it('inputsProblem: objects, three paid budgets, one target and one route', () => {
    const base = () => ({
      target: { origin: 'http://127.0.0.1:1' },
      route: ROUTE,
      path: A,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
    });
    expect(inputsProblem(base(), base(), base())).toBe(null);
    const shared = base();
    expect(inputsProblem(shared, { ...base(), paidBudget: shared.paidBudget }, base())).toBe('inputs-invalid');
    expect(inputsProblem(base(), { ...base(), route: '/api/other' }, base())).toBe('inputs-invalid');
    expect(inputsProblem(base(), base(), { ...base(), target: { origin: 'http://127.0.0.1:2' } })).toBe(
      'inputs-invalid',
    );
    expect(inputsProblem(base(), null, base())).toBe('inputs-invalid');
  });

  it('inputsProblem: the three paths must be the same string', () => {
    const base = () => ({
      target: { origin: 'http://127.0.0.1:1' },
      route: ROUTE,
      path: A,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
    });
    expect(inputsProblem(base(), base(), base())).toBe(null);
    expect(inputsProblem(base(), { ...base(), path: B }, base())).toBe('inputs-invalid');
    expect(inputsProblem(base(), base(), { ...base(), path: B })).toBe('inputs-invalid');
    expect(
      inputsProblem({ ...base(), path: undefined }, { ...base(), path: undefined }, { ...base(), path: undefined }),
    ).toBe('inputs-invalid');
  });
});

// ---- end to end through payOnce and payThenReplay ----

type Answer = { status: 200; text: string } | { status: 402 } | { status: 'reset' };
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
  fn: (s: { seller: Seller; input: QueryRunInput }) => Promise<void>,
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
      path: A,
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
    const input: QueryRunInput = {
      baseline: one(0),
      control: one(1),
      variant: one(2),
      variantPath: B,
      checkVersion: 4,
    };
    await fn({ seller, input });
  } finally {
    if (journal?.ok) journal.journal.close();
    await seller.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const settled = (text: string): Answer => ({ status: 200, text });
const THREE = [
  [A, 'unpaid'],
  [A, 'paid'],
  [A, 'unpaid'],
  [A, 'paid'],
  [A, 'unpaid'],
  [B, 'paid'],
];

describe('runQueryCheck, end to end', () => {
  it.each([
    {
      name: 'same content everywhere, accepted at B',
      answer: () => settled(SAME),
      outcome: ['could-not-verify', 'query-ignored'],
      spent: '3000',
      journaled: true,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'refused at B with a 402',
      answer: (p: string) => (p === B ? ({ status: 402 } as Answer) : settled(SAME)),
      outcome: ['found-no-problem', null],
      spent: '3000',
      journaled: true,
      counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
      log: THREE,
    },
    {
      name: 'accepted at B with different content',
      answer: (p: string) => settled(p === B ? OTHER : SAME),
      outcome: ['found-a-problem', null],
      spent: '3000',
      journaled: true,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'content changes on every request',
      answer: (_p: string, n: number) => settled(`{"n":${n}}`),
      outcome: ['could-not-verify', 'content-varies'],
      spent: '3000',
      journaled: true,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
      log: THREE,
    },
    {
      name: 'baseline refused',
      answer: () => ({ status: 402 }) as Answer,
      outcome: ['could-not-verify', 'baseline-not-paid'],
      spent: '1000',
      journaled: true,
      counts: { copies: 2, sent: 1, delivered: 0, refused: 1, unclear: 1 },
      log: THREE.slice(0, 2),
    },
    {
      name: 'control refused',
      answer: (_p: string, n: number) => (n === 1 ? ({ status: 402 } as Answer) : settled(SAME)),
      outcome: ['could-not-verify', 'control-not-paid'],
      spent: '2000',
      journaled: true,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
      log: THREE.slice(0, 4),
    },
    {
      name: 'seller down for the variant',
      answer: (p: string) => (p === B ? ({ status: 'reset' } as Answer) : settled(SAME)),
      outcome: ['could-not-verify', 'variant-unclear'],
      spent: '3000',
      journaled: true,
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
      log: THREE,
    },
  ])('$name: $outcome', async ({ answer, outcome, spent, journaled, counts, log }) => {
    await withSetup(answer, async ({ seller, input }) => {
      const r = await runQueryCheck(input);
      expect([r.result.outcome, r.result.note]).toEqual(outcome);
      expect([r.result.checkId, r.result.subCheckId, r.result.checkVersion, r.result.settlementPath]).toEqual([
        'X402-03',
        'X402-03.query-variants',
        4,
        'local-facilitator',
      ]);
      expect([r.spent, r.journaled]).toEqual([spent, journaled]);
      expect(r.result.counts).toEqual(counts);
      expect(seller.log).toEqual(log);
    });
  });

  it('two inputs sharing one paid budget: refused before any request', async () => {
    await withSetup(
      () => settled(SAME),
      async ({ seller, input }) => {
        const r = await runQueryCheck({
          ...input,
          control: { ...input.control, paidBudget: input.baseline.paidBudget },
        });
        expect([r.result.outcome, r.result.note, r.result.settlementPath]).toEqual([
          'could-not-verify',
          'input-invalid',
          'local-facilitator',
        ]);
        expect([r.spent, r.journaled, r.reason]).toEqual(['0', false, 'inputs-invalid']);
        expect(seller.log).toEqual([]);
      },
    );
  });

  it('a control input at another path: refused before any request', async () => {
    await withSetup(
      () => settled(SAME),
      async ({ seller, input }) => {
        const r = await runQueryCheck({ ...input, control: { ...input.control, path: '/api/paid?a=2' } });
        expect([r.result.outcome, r.result.note, r.result.settlementPath]).toEqual([
          'could-not-verify',
          'input-invalid',
          'local-facilitator',
        ]);
        expect([r.spent, r.journaled, r.reason]).toEqual(['0', false, 'inputs-invalid']);
        expect(r.result.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
        expect(seller.log).toEqual([]);
      },
    );
  });

  it('a variant path with another pathname: refused by payThenReplay before signing; nothing sent for the variant', async () => {
    await withSetup(
      () => settled(SAME),
      async ({ seller, input }) => {
        const r = await runQueryCheck({ ...input, variantPath: '/api/other?a=1' });
        expect([r.result.outcome, r.result.note]).toEqual(['could-not-verify', 'variant-not-sent']);
        expect([r.spent, r.journaled, r.reason]).toEqual(['2000', false, 'path-variant-invalid']);
        expect(r.result.counts).toEqual({ copies: 3, sent: 2, delivered: 2, refused: 0, unclear: 1 });
        expect(seller.log).toEqual(THREE.slice(0, 4));
      },
    );
  });
});
