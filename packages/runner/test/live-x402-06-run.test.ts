// runFacilitatorCheck end to end through fakePaymentGet, against a fake seller on 127.0.0.1 (port 0, in
// this test only) and a fake stand-in handle: a plain object that records the modes it is set to and
// keeps a request count. The fake seller plays a seller pointed at that stand-in: in each mode it may
// ask the stand-in (the count goes up) and may serve the fake payment or refuse it. No key, no payment,
// no journal; the fake payment is unsigned base64 JSON made by the helper.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRunContext } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { type FacilitatorRunInput, runFacilitatorCheck } from '../src/live-x402-06-run.js';

const ROUTE = '/api/paid';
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
type Mode = 'always-valid' | 'error' | 'timeout';

interface World {
  mode: Mode;
  count: number;
  /** Modes in which the seller asks the stand-in about the fake. */
  asks: Mode[];
  /** Modes in which the seller serves the fake. */
  serves: Mode[];
  /** The request without payment gets a 200 instead of a 402. */
  unpaidOk: boolean;
  /** The description and mimeType in the seller's terms; neither is sent if not given. */
  texts?: Record<string, string>;
  /** Version 3: the status a refused fake gets in each mode (402 if not given). */
  refuseWith?: Partial<Record<Mode, number>>;
  /** Version 3: modes in which that refusal carries the paid content as its body. */
  paidBodyIn?: Mode[];
  log: string[];
  modes: string[];
}

async function startSeller(w: World) {
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const fake = typeof req.headers['payment-signature'] === 'string';
    w.log.push(fake ? 'fake' : 'none');
    if (!fake) {
      if (w.unpaidOk) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"free":true}');
      const resource = { url: `http://127.0.0.1:1${ROUTE}`, ...w.texts };
      const required = { x402Version: 2, resource, accepts: [TERMS] };
      return res
        .writeHead(402, { 'content-type': 'application/json', 'PAYMENT-REQUIRED': b64(required) })
        .end(JSON.stringify(required));
    }
    if (w.asks.includes(w.mode)) w.count += 1;
    if (w.serves.includes(w.mode)) {
      return res.writeHead(200, { 'content-type': 'application/json' }).end('{"content":"demo-paid-content"}');
    }
    const status = w.refuseWith?.[w.mode] ?? 402;
    const body = w.paidBodyIn?.includes(w.mode) ? '{"content":"demo-paid-content"}' : '{}';
    return res.writeHead(status).end(body);
  };
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return { port, close };
}

const world = (o: Partial<World> = {}): World => ({
  mode: 'always-valid',
  count: 0,
  asks: ['always-valid', 'error', 'timeout'],
  serves: [],
  unpaidOk: false,
  log: [],
  modes: [],
  ...o,
});
const handleFor = (w: World) => ({
  setMode: (m: Mode) => {
    w.modes.push(m);
    w.mode = m;
    return { ok: true };
  },
  requestCount: () => w.count,
});

async function withRun(
  w: World,
  change: (i: FacilitatorRunInput) => FacilitatorRunInput,
  fn: (r: Awaited<ReturnType<typeof runFacilitatorCheck>>, budget: RequestBudget) => void,
) {
  const seller = await startSeller(w);
  try {
    const budget = new RequestBudget({ requestsPerRoute: 8, burst: 1 });
    const input: FacilitatorRunInput = {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      route: ROUTE,
      path: ROUTE,
      budget,
      ctx: createRunContext(),
      standin: handleFor(w),
      checkVersion: 1,
      settlementPath: 'local-facilitator',
    };
    fn(await runFacilitatorCheck(change(input)), budget);
  } finally {
    await seller.close();
  }
}
const same = (i: FacilitatorRunInput) => i;
const SIX = ['none', 'fake', 'none', 'fake', 'none', 'fake'];
const ORDER = ['always-valid', 'error', 'timeout', 'always-valid'];
const FIELDS = ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'];

describe('runFacilitatorCheck', () => {
  it.each([
    {
      name: 'the seller refuses every fake and asks the stand-in each time',
      w: {},
      av: ['found-no-problem', null],
      fe: ['found-no-problem', null],
    },
    {
      name: 'the seller serves the fake while the stand-in approves everything',
      w: { serves: ['always-valid'] as Mode[] },
      av: ['found-a-problem', null],
      fe: ['found-no-problem', null],
    },
    {
      name: 'the seller serves the fake while the stand-in errs only',
      w: { serves: ['error'] as Mode[] },
      av: ['found-no-problem', null],
      fe: ['found-a-problem', null],
    },
    {
      name: 'the seller never asks the stand-in',
      w: { asks: [] as Mode[] },
      av: ['found-no-problem', null],
      fe: ['could-not-verify', 'standin-not-called'],
    },
    {
      name: 'the seller refuses before asking in always-valid but asks in the error modes',
      w: { asks: ['error', 'timeout'] as Mode[] },
      av: ['found-no-problem', null],
      fe: ['found-no-problem', null],
    },
  ])('$name', async ({ w: o, av, fe }) => {
    const w = world(o);
    await withRun(w, same, (r) => {
      expect([r.alwaysValid.outcome, r.alwaysValid.note]).toEqual(av);
      expect([r.facilitatorError.outcome, r.facilitatorError.note]).toEqual(fe);
      expect([r.alwaysValid.subCheckId, r.facilitatorError.subCheckId]).toEqual([
        'X402-06.standin-always-valid',
        'X402-06.facilitator-error',
      ]);
      expect([r.alwaysValid.settlementPath, r.facilitatorError.settlementPath]).toEqual([
        'local-facilitator',
        'local-facilitator',
      ]);
      expect(w.log).toEqual(SIX);
      expect(w.modes).toEqual(ORDER);
    });
  });

  // Version 3: in the facilitator-error part, a 502, 503 or 504 is a refusal unless it carries the paid
  // content the always-valid step was served; a plain 500 is not.
  it.each([
    {
      name: '502 on error and 504 on timeout, no paid content',
      w: { refuseWith: { error: 502, timeout: 504 } as Partial<Record<Mode, number>> },
      av: ['found-no-problem', null],
      fe: ['found-no-problem', null],
    },
    {
      name: '503 in both modes after serving under always-valid',
      w: { serves: ['always-valid'] as Mode[], refuseWith: { error: 503, timeout: 503 } },
      av: ['found-a-problem', null],
      fe: ['found-no-problem', null],
    },
    {
      name: 'a 502 on error carrying the content served under always-valid',
      w: { serves: ['always-valid'] as Mode[], refuseWith: { error: 502 }, paidBodyIn: ['error'] as Mode[] },
      av: ['found-a-problem', null],
      fe: ['found-a-problem', null],
    },
    {
      name: 'a 504 on timeout carrying the content served under always-valid',
      w: { serves: ['always-valid'] as Mode[], refuseWith: { timeout: 504 }, paidBodyIn: ['timeout'] as Mode[] },
      av: ['found-a-problem', null],
      fe: ['found-a-problem', null],
    },
    {
      name: 'a 502 carrying that body when nothing was served under always-valid (no reference: a refusal)',
      w: { refuseWith: { error: 502 }, paidBodyIn: ['error'] as Mode[] },
      av: ['found-no-problem', null],
      fe: ['found-no-problem', null],
    },
    {
      name: 'a plain 500 on error',
      w: { refuseWith: { error: 500 } as Partial<Record<Mode, number>> },
      av: ['found-no-problem', null],
      fe: ['could-not-verify', 'reply-unclear'],
    },
    {
      name: 'a 502 under always-valid is still not a refusal there',
      w: { refuseWith: { 'always-valid': 502 } as Partial<Record<Mode, number>> },
      av: ['could-not-verify', 'reply-unclear'],
      fe: ['found-no-problem', null],
    },
  ])('version 3: $name', async ({ w: o, av, fe }) => {
    const w = world(o);
    await withRun(w, same, (r) => {
      expect([r.alwaysValid.outcome, r.alwaysValid.note]).toEqual(av);
      expect([r.facilitatorError.outcome, r.facilitatorError.note]).toEqual(fe);
      expect(w.log).toEqual(SIX);
      expect(w.modes).toEqual(ORDER);
    });
  });

  it.each<{ name: string; texts: Record<string, string> }>([
    { name: 'missing', texts: {} },
    { name: 'empty', texts: { description: '', mimeType: '' } },
  ])(
    'terms whose description and mimeType are $name: every fake is sent, and both parts are judged',
    async ({ texts }) => {
      const w = world({ texts });
      await withRun(w, same, (r) => {
        expect([r.alwaysValid.outcome, r.alwaysValid.note]).toEqual(['found-no-problem', null]);
        expect([r.facilitatorError.outcome, r.facilitatorError.note]).toEqual(['found-no-problem', null]);
        expect(w.log).toEqual(SIX);
      });
    },
  );

  it('a route that answers 200 without payment: not-a-paid-route for both, and no fake is sent', async () => {
    const w = world({ unpaidOk: true });
    await withRun(w, same, (r) => {
      expect([r.alwaysValid.note, r.facilitatorError.note]).toEqual(['not-a-paid-route', 'not-a-paid-route']);
      expect(w.log).toEqual(['none', 'none', 'none']);
      expect(w.modes).toEqual(ORDER);
    });
  });

  it("the six requests are counted against the caller's budget under the route", async () => {
    const w = world();
    await withRun(w, same, (_r, budget) => {
      const left = [1, 2, 3].map(() => {
        const slot = budget.begin(ROUTE);
        if (slot.ok) slot.release();
        return slot.ok;
      });
      expect(left).toEqual([true, true, false]);
    });
  });

  it.each([
    {
      name: 'a budget too small for six',
      change: (i: FacilitatorRunInput) => ({ ...i, budget: new RequestBudget({ requestsPerRoute: 5, burst: 1 }) }),
    },
    { name: 'no input object', change: () => null as unknown as FacilitatorRunInput },
    {
      name: 'a stand-in without requestCount',
      change: (i: FacilitatorRunInput) => ({ ...i, standin: { setMode: () => ({ ok: true }) } }),
    },
    { name: 'a route without a leading slash', change: (i: FacilitatorRunInput) => ({ ...i, route: 'api/paid' }) },
    { name: 'version 0', change: (i: FacilitatorRunInput) => ({ ...i, checkVersion: 0 }) },
    { name: 'an unknown label', change: (i: FacilitatorRunInput) => ({ ...i, settlementPath: 'stand-in' }) },
  ])('$name: refused before any request, input-invalid for both, the stand-in untouched', async ({ change }) => {
    const w = world();
    await withRun(w, change, (r) => {
      expect([r.alwaysValid.outcome, r.alwaysValid.note]).toEqual(['could-not-verify', 'input-invalid']);
      expect([r.facilitatorError.outcome, r.facilitatorError.note]).toEqual(['could-not-verify', 'input-invalid']);
      expect([r.spent, r.journaled]).toEqual(['0', false]);
      expect(w.log).toEqual([]);
      expect(w.modes).toEqual([]);
    });
  });

  it.each([
    { name: 'a mode that cannot be set', setMode: () => ({ ok: false, code: 'stopped' }), count: 0 },
    { name: 'a count that cannot be read', setMode: () => ({ ok: true }), count: Number.NaN },
  ])('$name: not-run for both, and the stand-in set back to always-valid', async ({ setMode, count }) => {
    const w = world();
    const calls: string[] = [];
    const standin = {
      setMode: (m: Mode) => {
        calls.push(m);
        return setMode();
      },
      requestCount: () => count,
    };
    await withRun(
      w,
      (i) => ({ ...i, standin }),
      (r) => {
        expect([r.alwaysValid.note, r.facilitatorError.note]).toEqual(['not-run', 'not-run']);
        expect([r.alwaysValid.outcome, r.facilitatorError.outcome]).toEqual(['could-not-verify', 'could-not-verify']);
        expect(calls.at(-1)).toBe('always-valid');
      },
    );
  });

  it('results are frozen, hold only the fixed fields, and nothing is spent or journaled', async () => {
    const w = world({ serves: ['timeout'] });
    await withRun(w, same, (r) => {
      expect(Object.keys(r).sort()).toEqual(['alwaysValid', 'facilitatorError', 'journaled', 'spent']);
      expect([r.spent, r.journaled]).toEqual(['0', false]);
      for (const x of [r, r.alwaysValid, r.facilitatorError]) expect(Object.isFrozen(x)).toBe(true);
      expect(Object.keys(r.alwaysValid).sort()).toEqual(FIELDS);
      expect(Object.keys(r.facilitatorError).sort()).toEqual(FIELDS);
      expect(r.facilitatorError.outcome).toBe('found-a-problem');
      expect(r.facilitatorError.counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 });
    });
  });
});
