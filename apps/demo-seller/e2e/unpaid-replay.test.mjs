// The test-only switch for the cache check's unpaid-after-paid part, end to end: `next start` on
// 127.0.0.1:4319, three times in turn (the switch on, with a paid request first; the switch on, with no
// paid request; and no switch), with DEMO_FACILITATOR_URL pointing at a small fake facilitator on
// 127.0.0.1 (port 0, in this test only; copied from cache-weakened.test.mjs) whose verify and settle
// always succeed. With DEMO_UNPAID_AFTER_PAID=serve, a paid reply arms a one-time flag in the seller
// process, and the next request with no payment header gets the same fixed paid body once; the first
// case also shows that the flag set by one request is seen by a later one under `next start`. The fake
// payment is base64 of a JSON text made at run time; it is not a payment, and nothing here signs,
// verifies or settles anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** calls: how many requests the fake facilitator has had. */
const facilitator = { calls: 0, origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      facilitator.calls += 1;
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/verify') return json(200, { isValid: true });
      if (req.url === '/settle') {
        return json(200, { success: true, transaction: 'replay-test-transaction', network: 'eip155:84532' });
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

const fakePayment = () =>
  Buffer.from(JSON.stringify({ x402Version: 2, payload: { note: randomBytes(12).toString('hex') } })).toString(
    'base64',
  );

const PAID_BODY = { content: 'demo-paid-content' };

/** The usual 402 of /api/paid: no-store, PAYMENT-REQUIRED, and no receipt. */
const expectRefused = (r) => {
  expect(r.status).toBe(402);
  expect(r.headers['cache-control']).toBe('no-store');
  expect(typeof r.headers['payment-required']).toBe('string');
  expect(r.headers['payment-response']).toBeUndefined();
};

/** A paid 200: the fixed body, private, no-store, and a receipt from the fake settle. */
const expectPaid = (r) => {
  expect(r.status).toBe(200);
  expect(r.body).toEqual(PAID_BODY);
  expect(r.headers['cache-control']).toBe('private, no-store');
  const receipt = JSON.parse(atob(r.headers['payment-response']));
  expect(receipt).toEqual({ success: true, transaction: 'replay-test-transaction', network: 'eip155:84532' });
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

describe('DEMO_UNPAID_AFTER_PAID=serve: one free reply after a paid one (one server start)', () => {
  const ref = withSeller({ DEMO_UNPAID_AFTER_PAID: 'serve' });

  it('paid gives 200; the next unpaid gives 200 with the same body and no receipt; the one after gives 402', async () => {
    const paid = await ref.seller.get('paid', '/api/paid', { 'payment-signature': fakePayment() });
    expectPaid(paid);

    const before = facilitator.calls;
    const free = await ref.seller.get('paid', '/api/paid');
    expect(free.status).toBe(200);
    expect(free.body).toEqual(paid.body);
    expect(free.headers['content-length']).toBe(paid.headers['content-length']);
    expect(free.headers['cache-control']).toBe('private, no-store');
    expect(free.headers['payment-response']).toBeUndefined();
    expect(free.headers['payment-required']).toBeUndefined();

    expectRefused(await ref.seller.get('paid', '/api/paid'));
    // Neither request without payment asked the facilitator.
    expect(facilitator.calls).toBe(before);
  });

  it('/api/beta is unchanged: a paid reply there arms nothing, so the next unpaid /api/paid gives 402', async () => {
    const beta = await ref.seller.get('beta', '/api/beta', { 'payment-signature': fakePayment() });
    expect(beta.status).toBe(200);
    expect(beta.body).toEqual({ content: 'demo-beta-content' });
    expect(typeof beta.headers['payment-response']).toBe('string');
    expectRefused(await ref.seller.get('paid', '/api/paid'));
  });
});

describe('DEMO_UNPAID_AFTER_PAID=serve, no paid request first (one server start)', () => {
  const ref = withSeller({ DEMO_UNPAID_AFTER_PAID: 'serve' });

  it('an unpaid request before any paid request gives 402, and the facilitator is not asked', async () => {
    const before = facilitator.calls;
    expectRefused(await ref.seller.get('paid', '/api/paid'));
    expect(facilitator.calls).toBe(before);
  });
});

describe('no switch: the unpaid request after a paid one is refused (one server start)', () => {
  const ref = withSeller({});

  it('paid gives 200; the next unpaid gives 402', async () => {
    expectPaid(await ref.seller.get('paid', '/api/paid', { 'payment-signature': fakePayment() }));
    expectRefused(await ref.seller.get('paid', '/api/paid'));
  });
});
