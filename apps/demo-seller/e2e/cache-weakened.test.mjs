// The test-only weakened mode, end to end: `next start` on 127.0.0.1:4319 (one start, after the other
// e2e files have stopped theirs) with DEMO_MODE=weakened and DEMO_FACILITATOR_URL pointing at a small
// fake facilitator on 127.0.0.1 (port 0, in this test only; copied from cache.test.mjs). Every 402 and
// the paid 200 must carry no Cache-Control header at all; everything else is as in cache.test.mjs,
// which starts the seller without the variable. The fake payment is base64 of a JSON text made at run
// time; it is not a payment, and nothing here signs, verifies or settles anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** valid: verify and settle succeed; invalid: verify says not valid; settle-fails: settle answers 500. */
const facilitator = { mode: 'valid', calls: 0, origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      facilitator.calls += 1;
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/verify') return json(200, { isValid: facilitator.mode !== 'invalid' });
      if (req.url === '/settle') {
        if (facilitator.mode === 'settle-fails') return json(500, { error: 'fake' });
        return json(200, { success: true, transaction: 'cache-test-transaction', network: 'eip155:84532' });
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

/** A 402 in the weakened mode: no Cache-Control at all, and its usual headers still there. */
const expectRefused = (r) => {
  expect(r.status).toBe(402);
  expect(Object.keys(r.headers)).not.toContain('cache-control');
  expect(typeof r.headers['payment-required']).toBe('string');
  expect(r.headers['content-type']).toBe('application/json');
  expect(r.headers['payment-response']).toBeUndefined();
};

let seller;
beforeAll(async () => {
  await startFacilitator();
  seller = await startServer({
    [XPUB_VARIABLE]: TEST_XPUB,
    DEMO_FACILITATOR_URL: facilitator.origin,
    DEMO_MODE: 'weakened',
  });
});
afterAll(async () => {
  if (seller) {
    const stopped = await seller.stop();
    expect(stopped.processesLeft).toBe(false);
  }
  await facilitator.close();
  expect(await portOpen()).toBe(false);
});

describe('weakened mode: no Cache-Control on any reply (one server start)', () => {
  it('alpha, item and tiered 402s: no Cache-Control, PAYMENT-REQUIRED still there', async () => {
    expectRefused(await seller.get('alpha', '/api/alpha'));
    expectRefused(await seller.get('item', '/api/item/5'));
    expectRefused(await seller.get('tiered', '/api/tiered', { 'x-demo-tier': 'pro' }));
  });

  it('/api/paid with no payment header: 402 without Cache-Control; the facilitator is not called', async () => {
    const before = facilitator.calls;
    expectRefused(await seller.get('paid', '/api/paid'));
    expect(facilitator.calls).toBe(before);
  });

  it('/api/paid with a header that is not base64 JSON: 402 without Cache-Control', async () => {
    const before = facilitator.calls;
    expectRefused(await seller.get('paid', '/api/paid', { 'payment-signature': 'not base64!' }));
    expect(facilitator.calls).toBe(before);
  });

  it('/api/paid, verify says not valid: 402 without Cache-Control', async () => {
    facilitator.mode = 'invalid';
    const before = facilitator.calls;
    expectRefused(await seller.get('paid', '/api/paid', { 'payment-signature': fakePayment() }));
    expect(facilitator.calls).toBe(before + 1);
  });

  it('/api/paid, settle fails: 402 without Cache-Control', async () => {
    facilitator.mode = 'settle-fails';
    const before = facilitator.calls;
    expectRefused(await seller.get('paid', '/api/paid', { 'payment-signature': fakePayment() }));
    expect(facilitator.calls).toBe(before + 2);
  });

  it('/api/paid, verify and settle succeed: 200 with the receipt and no Cache-Control', async () => {
    facilitator.mode = 'valid';
    const r = await seller.get('paid', '/api/paid', { 'payment-signature': fakePayment() });
    expect(r.status).toBe(200);
    expect(Object.keys(r.headers)).not.toContain('cache-control');
    expect(r.headers['content-type']).toMatch(/^application\/json/);
    expect(r.body).toEqual({ content: 'demo-paid-content' });
    const receipt = JSON.parse(atob(r.headers['payment-response']));
    expect(receipt).toEqual({ success: true, transaction: 'cache-test-transaction', network: 'eip155:84532' });
    expect(r.headers['payment-required']).toBeUndefined();
  });
});
