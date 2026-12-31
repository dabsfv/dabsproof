// runHeaderCheck end to end, against a fake seller on 127.0.0.1 (port 0, in this test only) and the real
// stand-in facilitator (startStandIn, on 127.0.0.1). The fake seller plays a seller wired to that
// stand-in: it reads each payment-signature line and the x-payment header as sent, decodes the fake
// payments, and, as each case asks, refuses, or posts them to the stand-in's /verify and /settle and serves
// a fixed body. The stand-in keeps only each payment's validBefore. No key, no signature, no journal and
// nothing settles: the fake payments are unsigned base64 JSON made by the run module.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRunContext } from '@dabsproof/core';
import { afterEach, describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import {
  HEADER_RUN_PAYMENTS,
  HEADER_RUN_REQUESTS,
  type HeaderRunInput,
  runHeaderCheck,
} from '../src/live-x402-05-run.js';
import { type StandIn, startStandIn } from '../src/standin.js';

const ROUTE = '/api/paid';
const NOW = 1_000_000;
const TERMS = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');
const VB = Array.from({ length: 5 }, (_, k) => String(NOW + 60 + k));

/**
 * How the fake seller treats a request with two payments: refuse it with no call; use the first only;
 * verify the first and settle the second; verify and settle both; serve with no call; verify the first and
 * serve with no settle; refuse every payment (the single control payment after a verify); or settle the
 * first with no verify call and serve.
 */
type Behaviour =
  | 'refuse-both'
  | 'first-only'
  | 'split'
  | 'both'
  | 'no-call'
  | 'verify-only'
  | 'refuse-all'
  | 'settle-only';

interface World {
  behaviour: Behaviour;
  unpaidOk: boolean;
  /** The description and mimeType in the seller's terms. */
  texts: Record<string, string>;
  /** Per request: 'none', or how many payments it carried. */
  log: string[];
  /** Whether any fake payment the seller got held a signature field. */
  signed: boolean;
  /** How many distinct nonces the seller saw, and how many payments. */
  nonces: Set<string>;
  payments: number;
  /** The resource in each fake payment. */
  resources: unknown[];
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** The values of one header, in the order its lines arrived. */
const linesOf = (raw: string[], name: string) =>
  raw.flatMap((v, i) => (i % 2 === 1 && raw[i - 1]?.toLowerCase() === name ? [v] : []));

async function startSeller(w: World, standin: StandIn) {
  const post = (path: '/verify' | '/settle', payload: unknown) =>
    fetch(`${standin.origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: TERMS }),
    }).then((r) => r.json());
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const payments = [...linesOf(req.rawHeaders, 'payment-signature'), ...linesOf(req.rawHeaders, 'x-payment')];
    w.log.push(payments.length === 0 ? 'none' : String(payments.length));
    if (payments.length === 0) {
      if (w.unpaidOk) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"free":true}');
      const resource = { url: `http://127.0.0.1:1${ROUTE}`, ...w.texts };
      const required = { x402Version: 2, resource, accepts: [TERMS] };
      return res
        .writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64(required) })
        .end(JSON.stringify(required));
    }
    const decoded = payments.map((p) => JSON.parse(Buffer.from(p, 'base64').toString('utf8')));
    for (const d of decoded) {
      w.payments += 1;
      w.resources.push(d.resource);
      if ('signature' in (d.payload ?? {})) w.signed = true;
      w.nonces.add(String(d.payload?.authorization?.nonce));
    }
    const serve = () =>
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"content":"demo-paid-content"}');
    const refuse = () => res.writeHead(402, { 'content-type': 'application/json' }).end('{}');
    const [d1, d2] = decoded;
    if (w.behaviour === 'refuse-all') {
      if (decoded.length === 1) await post('/verify', d1);
      return refuse();
    }
    if (w.behaviour === 'no-call') return serve();
    if (w.behaviour === 'settle-only') {
      await post('/settle', d1);
      return serve();
    }
    if (decoded.length === 1 || w.behaviour === 'first-only') {
      await post('/verify', d1);
      await post('/settle', d1);
      return serve();
    }
    if (w.behaviour === 'refuse-both') return refuse();
    if (w.behaviour === 'verify-only') {
      await post('/verify', d1);
      return serve();
    }
    if (w.behaviour === 'split') {
      await post('/verify', d1);
      await post('/settle', d2);
      return serve();
    }
    await post('/verify', d1);
    await post('/verify', d2);
    await post('/settle', d1);
    await post('/settle', d2);
    return serve();
  };
  const server = createServer((req, res) => {
    handler(req, res).catch(() => res.writeHead(500).end('{}'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  stops.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return (server.address() as AddressInfo).port;
}

async function withRun(
  o: Partial<World>,
  change: (i: HeaderRunInput) => HeaderRunInput = (i) => i,
  budget = new RequestBudget({ requestsPerRoute: 8, burst: 1 }),
) {
  const started = await startStandIn({ host: '127.0.0.1', mode: 'always-valid' });
  if (!started.ok) throw new Error('stand-in did not start');
  stops.push(() => started.stop());
  const w: World = {
    behaviour: 'first-only',
    unpaidOk: false,
    texts: {},
    log: [],
    signed: false,
    nonces: new Set(),
    payments: 0,
    resources: [],
    ...o,
  };
  const port = await startSeller(w, started);
  const modes: unknown[] = [];
  const input: HeaderRunInput = {
    target: { origin: `http://127.0.0.1:${port}` },
    route: ROUTE,
    path: ROUTE,
    budget,
    ctx: createRunContext(),
    standin: {
      setMode: (m: unknown) => {
        modes.push(m);
        return started.setMode(m);
      },
      seen: () => started.seen(),
    },
    clock: () => NOW,
    checkVersion: 2,
    settlementPath: 'local-facilitator',
  };
  const r = await runHeaderCheck(change(input));
  return { r, w, modes, marks: started.seen().marks.map((m) => [m.path, m.validBefore]), budget };
}
const outcomes = (r: Awaited<ReturnType<typeof runHeaderCheck>>) => [
  [r.legacy.outcome, r.legacy.note],
  [r.duplicate.outcome, r.duplicate.note],
];

describe('runHeaderCheck against a fake seller and the real stand-in', () => {
  it('the seller refuses both header names and two lines: both found no problem, after a paid control', async () => {
    const { r, w, marks, modes } = await withRun({ behaviour: 'refuse-both' });
    expect(outcomes(r)).toEqual([
      ['found-no-problem', null],
      ['found-no-problem', null],
    ]);
    expect(w.log).toEqual(['none', '2', '2', '1']);
    // Only the control reached the stand-in.
    expect(marks).toEqual([
      ['/verify', VB[4]],
      ['/settle', VB[4]],
    ]);
    expect(r.evidence).toEqual({ legacy: { verified: [], settled: [] }, duplicate: { verified: [], settled: [] } });
    expect(modes).toEqual(['always-valid', 'always-valid']);
  });

  it('the seller uses the first payment only: both found no problem, no control, and the carriers are kept as information', async () => {
    const { r, w, marks } = await withRun({ behaviour: 'first-only' });
    expect(outcomes(r)).toEqual([
      ['found-no-problem', null],
      ['found-no-problem', null],
    ]);
    expect(w.log).toEqual(['none', '2', '2']);
    expect(marks).toEqual([
      ['/verify', VB[0]],
      ['/settle', VB[0]],
      ['/verify', VB[2]],
      ['/settle', VB[2]],
    ]);
    expect(r.evidence).toEqual({
      legacy: { verified: ['standard'], settled: ['standard'] },
      duplicate: { verified: ['standard-line-1'], settled: ['standard-line-1'] },
    });
  });

  it.each<{ name: string; texts: Record<string, string> }>([
    { name: 'missing', texts: {} },
    { name: 'empty', texts: { description: '', mimeType: '' } },
  ])(
    'terms whose description and mimeType are $name: both judged, each fake carrying them as sent',
    async ({ texts }) => {
      const { r, w } = await withRun({ behaviour: 'first-only', texts });
      expect(outcomes(r)).toEqual([
        ['found-no-problem', null],
        ['found-no-problem', null],
      ]);
      expect(w.log).toEqual(['none', '2', '2']);
      expect(w.resources).toStrictEqual(Array(4).fill({ url: `http://127.0.0.1:1${ROUTE}`, ...texts }));
    },
  );

  it('the seller only settles the first payment, with no verify call: both found no problem', async () => {
    const { r, w, marks } = await withRun({ behaviour: 'settle-only' });
    expect(outcomes(r)).toEqual([
      ['found-no-problem', null],
      ['found-no-problem', null],
    ]);
    expect(w.log).toEqual(['none', '2', '2']);
    expect(marks).toEqual([
      ['/settle', VB[0]],
      ['/settle', VB[2]],
    ]);
    expect(r.evidence).toEqual({
      legacy: { verified: [], settled: ['standard'] },
      duplicate: { verified: [], settled: ['standard-line-1'] },
    });
  });

  it('the seller verifies the first and settles the second (row 4): both found a problem', async () => {
    const { r, marks } = await withRun({ behaviour: 'split' });
    expect(outcomes(r)).toEqual([
      ['found-a-problem', null],
      ['found-a-problem', null],
    ]);
    expect(marks).toEqual([
      ['/verify', VB[0]],
      ['/settle', VB[1]],
      ['/verify', VB[2]],
      ['/settle', VB[3]],
    ]);
    expect(r.evidence).toEqual({
      legacy: { verified: ['standard'], settled: ['legacy'] },
      duplicate: { verified: ['standard-line-1'], settled: ['standard-line-2'] },
    });
  });

  it('the seller verifies and settles both (row 3): both found a problem', async () => {
    const { r, marks } = await withRun({ behaviour: 'both' });
    expect(outcomes(r)).toEqual([
      ['found-a-problem', null],
      ['found-a-problem', null],
    ]);
    expect(marks.length).toBe(8);
    expect(r.evidence.legacy.settled).toEqual(['standard', 'legacy']);
    expect(r.evidence.duplicate.settled).toEqual(['standard-line-1', 'standard-line-2']);
  });

  it('the seller serves without calling the stand-in (row 6): both standin-not-called, never a pass', async () => {
    const { r, w, marks } = await withRun({ behaviour: 'no-call' });
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'standin-not-called'],
      ['could-not-verify', 'standin-not-called'],
    ]);
    expect(w.log).toEqual(['none', '2', '2']);
    expect(marks).toEqual([]);
  });

  it('the seller serves after a verify but no settle (row 7): both served-without-settlement', async () => {
    const { r, marks } = await withRun({ behaviour: 'verify-only' });
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'served-without-settlement'],
      ['could-not-verify', 'served-without-settlement'],
    ]);
    expect(marks).toEqual([
      ['/verify', VB[0]],
      ['/verify', VB[2]],
    ]);
  });

  it('the seller refuses both, then refuses the control after a verify: both working-payment-failed', async () => {
    const { r, w, marks } = await withRun({ behaviour: 'refuse-all' });
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'working-payment-failed'],
      ['could-not-verify', 'working-payment-failed'],
    ]);
    expect(w.log).toEqual(['none', '2', '2', '1']);
    expect(marks).toEqual([['/verify', VB[4]]]);
  });

  it('a route that answers 200 without payment: not-a-paid-route for both, and no payment is sent', async () => {
    const { r, w } = await withRun({ unpaidOk: true });
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'not-a-paid-route'],
      ['could-not-verify', 'not-a-paid-route'],
    ]);
    expect(w.log).toEqual(['none']);
  });

  it('every fake payment is unsigned, with its own nonce, and at most five are made', async () => {
    const { w } = await withRun({ behaviour: 'refuse-both' });
    expect(w.signed).toBe(false);
    expect(w.payments).toBe(HEADER_RUN_PAYMENTS);
    expect(w.nonces.size).toBe(HEADER_RUN_PAYMENTS);
  });

  it('the four requests are counted against the caller budget first; with too little room nothing is sent', async () => {
    const small = new RequestBudget({ requestsPerRoute: HEADER_RUN_REQUESTS - 1, burst: 1 });
    const { r, w } = await withRun({}, (i) => i, small);
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'input-invalid'],
      ['could-not-verify', 'input-invalid'],
    ]);
    expect(w.log).toEqual([]);
    const { budget } = await withRun({});
    expect(budget.sent(ROUTE)).toBe(HEADER_RUN_REQUESTS);
  });

  it.each([
    {
      name: 'a target that is not 127.0.0.1 with a port',
      change: (i: HeaderRunInput) => ({ ...i, target: { origin: 'http://localhost:1' } }),
    },
    { name: 'no clock', change: (i: HeaderRunInput) => ({ ...i, clock: null }) },
    { name: 'a clock that gives text', change: (i: HeaderRunInput) => ({ ...i, clock: () => '1' }) },
    { name: 'no stand-in handle', change: (i: HeaderRunInput) => ({ ...i, standin: null }) },
    { name: 'no context', change: (i: HeaderRunInput) => ({ ...i, ctx: {} }) },
    { name: 'an unknown label', change: (i: HeaderRunInput) => ({ ...i, settlementPath: 'mainnet' }) },
    { name: 'a route that is not a path', change: (i: HeaderRunInput) => ({ ...i, route: 'paid' }) },
  ])('$name: refused before any request, input-invalid for both', async ({ change }) => {
    const { r, w } = await withRun({}, change);
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'input-invalid'],
      ['could-not-verify', 'input-invalid'],
    ]);
    expect(w.log).toEqual([]);
  });

  it('a stand-in log that cannot be read stops the run: not-run for both, and the stand-in is set back', async () => {
    const { r, modes } = await withRun({}, (i) => ({
      ...i,
      standin: { setMode: (i.standin as { setMode: (m: unknown) => unknown }).setMode, seen: () => ({}) },
    }));
    expect(outcomes(r)).toEqual([
      ['could-not-verify', 'not-run'],
      ['could-not-verify', 'not-run'],
    ]);
    expect(modes).toEqual(['always-valid', 'always-valid']);
  });

  it('the run holds no payment, nonce or payer, and is frozen', async () => {
    const { r } = await withRun({ behaviour: 'split' });
    const text = JSON.stringify(r);
    expect(/0x[0-9a-f]{40}/i.test(text)).toBe(false);
    expect(text.includes('nonce') || text.includes('authorization')).toBe(false);
    expect([r.spent, r.journaled]).toEqual(['0', false]);
    expect(Object.isFrozen(r) && Object.isFrozen(r.legacy) && Object.isFrozen(r.evidence)).toBe(true);
    expect([r.legacy.subCheckId, r.duplicate.subCheckId]).toEqual([
      'X402-05.legacy-header',
      'X402-05.duplicate-header',
    ]);
  });

  it('never throws, whatever the input', async () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error('stand-in');
        },
      },
    );
    for (const v of [null, undefined, 7, throwing]) {
      const r = await runHeaderCheck(v as unknown as HeaderRunInput);
      expect(outcomes(r)).toEqual([
        ['could-not-verify', 'input-invalid'],
        ['could-not-verify', 'input-invalid'],
      ]);
    }
  });
});
