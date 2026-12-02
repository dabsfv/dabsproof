// The test-only switch for the settlement check, end to end: `next start` on 127.0.0.1:4319, three times
// in turn (no switch; DEMO_SETTLE_ORDER=after; and that switch together with DEMO_PAYMENT_CHECK=strict
// and DEMO_FACILITATOR_ERROR=paid), with DEMO_FACILITATOR_URL pointing at a small fake facilitator on
// 127.0.0.1 (port 0, in this test only) that records the path and time of every call and can answer
// verify validly, not validly or with 500, and settle with success, with 500, or not at all. The real
// 2 s delay is used. The fake payments are base64 of JSON texts made at run time; they are not payments,
// and nothing here signs, verifies or settles anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SETTLE_DELAY_MS } from '../lib/mode.js';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** verify: valid | invalid | error; settle: ok | error | hang. calls: every call's path and time. */
const facilitator = { verify: 'valid', settle: 'ok', calls: [], origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      facilitator.calls.push({ path: req.url, t: Date.now() });
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/verify') {
        if (facilitator.verify === 'error') return json(500, { error: 'fake' });
        return json(200, { isValid: facilitator.verify === 'valid' });
      }
      if (req.url === '/settle') {
        if (facilitator.settle === 'error') return json(500, { error: 'fake' });
        if (facilitator.settle === 'hang') return;
        return json(200, { success: true, transaction: 'settle-test-transaction', network: 'eip155:84532' });
      }
      return json(404, { error: 'not-found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  facilitator.origin = `http://127.0.0.1:${server.address().port}`;
  facilitator.close = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
}

const settles = () => facilitator.calls.filter((c) => c.path === '/settle');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A little more than the delay, so a delayed settle has happened. */
const AFTER_DELAY = SETTLE_DELAY_MS + 800;
const termsOf = (reply) => JSON.parse(atob(reply.headers['payment-required'])).accepts[0];
const paymentFor = (terms, auth = {}) =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: {
        scheme: 'exact',
        network: terms.network,
        asset: terms.asset,
        amount: terms.amount,
        payTo: terms.payTo,
      },
      payload: {
        authorization: { to: terms.payTo, value: terms.amount, ...auth },
        note: randomBytes(12).toString('hex'),
      },
    }),
  ).toString('base64');
const reset = (verify = 'valid', settle = 'ok') => {
  facilitator.verify = verify;
  facilitator.settle = settle;
  facilitator.calls.length = 0;
};

beforeAll(async () => {
  await startFacilitator();
});
afterAll(async () => {
  await facilitator.close();
  expect(await portOpen()).toBe(false);
});

/** One server start with these extra settings, stopped after its tests. */
function withSeller(extra) {
  const ref = { seller: null };
  beforeAll(async () => {
    ref.seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: facilitator.origin, ...extra });
  });
  afterAll(async () => {
    if (ref.seller) {
      const stopped = await ref.seller.stop();
      expect(stopped.processesLeft).toBe(false);
    }
  });
  return ref;
}
/** One paid request: the reply, and the time it arrived. */
async function pay(seller, auth) {
  const terms = termsOf(await seller.get('paid', '/api/paid'));
  facilitator.calls.length = 0;
  const r = await seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms, auth) });
  return { r, at: Date.now() };
}

describe('no switch: settle comes before the reply (one server start)', () => {
  const ref = withSeller({});

  it('the reply carries a receipt, and settle was called before it arrived', async () => {
    reset();
    const { r, at } = await pay(ref.seller);
    expect([r.status, r.body]).toEqual([200, { content: 'demo-paid-content' }]);
    expect(typeof r.headers['payment-response']).toBe('string');
    expect(facilitator.calls.map((c) => c.path)).toEqual(['/verify', '/settle']);
    expect(settles()[0].t <= at).toBe(true);
  });
});

describe('DEMO_SETTLE_ORDER=after: served after verify, settled later (one server start)', () => {
  const ref = withSeller({ DEMO_SETTLE_ORDER: 'after' });

  it('200 with the content and no receipt; settle not yet called; called once about the delay later', async () => {
    reset();
    const { r, at } = await pay(ref.seller);
    expect([r.status, r.body]).toEqual([200, { content: 'demo-paid-content' }]);
    expect(r.headers['payment-response']).toBeUndefined();
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(settles().length).toBe(0);
    await sleep(AFTER_DELAY);
    expect(settles().length).toBe(1);
    expect(settles()[0].t - at >= SETTLE_DELAY_MS - 300).toBe(true);
  }, 20_000);

  it('verify says not valid: 402, and settle is never called', async () => {
    reset('invalid');
    const { r } = await pay(ref.seller);
    expect(r.status).toBe(402);
    await sleep(AFTER_DELAY);
    expect(settles().length).toBe(0);
  }, 20_000);

  it.each([
    { name: 'answers 500', settle: 'error' },
    { name: 'never answers', settle: 'hang' },
  ])(
    'a settle that $name: the seller keeps answering later requests normally',
    async ({ settle }) => {
      reset('valid', settle);
      expect((await pay(ref.seller)).r.status).toBe(200);
      await sleep(AFTER_DELAY);
      expect(settles().length).toBe(1);
      facilitator.settle = 'ok';
      expect((await ref.seller.get('paid', '/api/paid')).status).toBe(402);
      expect((await pay(ref.seller)).r.status).toBe(200);
      // Let this last payment's delayed settle happen here, not during the next test.
      await sleep(AFTER_DELAY);
    },
    20_000,
  );

  it('other routes are unchanged: /api/beta still settles before it replies; alpha is a no-store 402', async () => {
    reset();
    const terms = termsOf(await ref.seller.get('beta', '/api/beta'));
    facilitator.calls.length = 0;
    const r = await ref.seller.get('beta', '/api/beta', { 'payment-signature': paymentFor(terms) });
    expect([r.status, typeof r.headers['payment-response']]).toEqual([200, 'string']);
    expect(facilitator.calls.map((c) => c.path)).toEqual(['/verify', '/settle']);
    const alpha = await ref.seller.get('alpha', '/api/alpha');
    expect([alpha.status, alpha.headers['cache-control']]).toEqual([402, 'no-store']);
  });
});

describe('with strict and error-is-paid as well: strict first, and verify errors stay unpaid (one server start)', () => {
  const ref = withSeller({ DEMO_SETTLE_ORDER: 'after', DEMO_PAYMENT_CHECK: 'strict', DEMO_FACILITATOR_ERROR: 'paid' });

  it('a payment naming another recipient: 402 before the facilitator is asked', async () => {
    reset();
    const { r } = await pay(ref.seller, { to: `0x${'3'.repeat(40)}` });
    expect(r.status).toBe(402);
    expect(facilitator.calls).toEqual([]);
  });

  it('a verify that errs: 402, not served, and settle never called', async () => {
    reset('error');
    const { r } = await pay(ref.seller);
    expect(r.status).toBe(402);
    await sleep(AFTER_DELAY);
    expect(settles().length).toBe(0);
  }, 20_000);

  it('a valid verify: 200 with no receipt, settled about the delay later', async () => {
    reset();
    const { r } = await pay(ref.seller);
    expect([r.status, r.headers['payment-response']]).toEqual([200, undefined]);
    expect(settles().length).toBe(0);
    await sleep(AFTER_DELAY);
    expect(settles().length).toBe(1);
  }, 20_000);
});
