// The second paying route and the shared pay-to switch, end to end: `next start` on 127.0.0.1:4319,
// twice in turn (without DEMO_PAYTO, then with DEMO_PAYTO=shared), with DEMO_FACILITATOR_URL pointing
// at a small fake facilitator on 127.0.0.1 (port 0, in this test only). Like the installed
// @x402/evm exact verify, the fake refuses a payment whose recipient is not the requirement's payTo; it
// checks nothing else and keeps no record of payments, so it says nothing about replay or the chain.
// The fake payment is base64 of a JSON text made at run time from the /api/paid 402; it is not a
// payment, and nothing here signs, verifies or settles anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, startServer } from './harness.mjs';
import { expectedAt, TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

const facilitator = { calls: 0, origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      facilitator.calls += 1;
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      } catch {
        return json(400, { error: 'bad-json' });
      }
      const to = String(body?.paymentPayload?.payload?.authorization?.to ?? '').toLowerCase();
      const payTo = String(body?.paymentRequirements?.payTo ?? '').toLowerCase();
      const matches = to !== '' && to === payTo;
      if (req.url === '/verify') return json(200, { isValid: matches });
      if (req.url === '/settle') {
        if (!matches) return json(200, { success: false });
        return json(200, { success: true, transaction: 'route-test-transaction', network: 'eip155:84532' });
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

/** The pay-to address a 402 names. */
const payToOf = (reply) => JSON.parse(atob(reply.headers['payment-required'])).accepts[0].payTo;

/** A fake payment made for the address the /api/paid 402 named. */
const paymentFor = (to) =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      payload: { authorization: { to, value: '1000' }, note: randomBytes(12).toString('hex') },
    }),
  ).toString('base64');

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

describe('default: each paying route has its own pay-to (one server start)', () => {
  const ref = withSeller({});

  it('the two 402s name different addresses: index 2 for /api/paid, index 3 for /api/beta', async () => {
    const paid = await ref.seller.get('paid', '/api/paid');
    const beta = await ref.seller.get('beta', '/api/beta');
    expect([paid.status, beta.status]).toEqual([402, 402]);
    expect([payToOf(paid), payToOf(beta)]).toEqual([expectedAt(2), expectedAt(3)]);
    expect(JSON.parse(atob(beta.headers['payment-required'])).accepts[0].amount).toBe(
      JSON.parse(atob(paid.headers['payment-required'])).accepts[0].amount,
    );
  });

  it('a payment made for /api/paid is refused on /api/beta (402, no receipt) and accepted on /api/paid', async () => {
    const payment = paymentFor(payToOf(await ref.seller.get('paid', '/api/paid')));
    const before = facilitator.calls;
    const onBeta = await ref.seller.get('beta', '/api/beta', { 'payment-signature': payment });
    expect(onBeta.status).toBe(402);
    expect(onBeta.headers['payment-response']).toBeUndefined();
    expect(onBeta.headers['cache-control']).toBe('no-store');
    expect(facilitator.calls).toBe(before + 1);
    const onPaid = await ref.seller.get('paid', '/api/paid', { 'payment-signature': payment });
    expect(onPaid.status).toBe(200);
    expect(onPaid.body).toEqual({ content: 'demo-paid-content' });
  });
});

describe('DEMO_PAYTO=shared: both paying routes use the /api/paid address (one server start)', () => {
  const ref = withSeller({ DEMO_PAYTO: 'shared' });

  it('both 402s name the /api/paid address', async () => {
    const paid = await ref.seller.get('paid', '/api/paid');
    const beta = await ref.seller.get('beta', '/api/beta');
    expect([payToOf(paid), payToOf(beta)]).toEqual([expectedAt(2), expectedAt(2)]);
  });

  it('a payment made for /api/paid is accepted on /api/beta: 200, its own body, a receipt, private, no-store', async () => {
    const payment = paymentFor(payToOf(await ref.seller.get('paid', '/api/paid')));
    const onBeta = await ref.seller.get('beta', '/api/beta', { 'payment-signature': payment });
    expect(onBeta.status).toBe(200);
    expect(onBeta.body).toEqual({ content: 'demo-beta-content' });
    expect(onBeta.headers['cache-control']).toBe('private, no-store');
    expect(JSON.parse(atob(onBeta.headers['payment-response']))).toEqual({
      success: true,
      transaction: 'route-test-transaction',
      network: 'eip155:84532',
    });
  });
});
