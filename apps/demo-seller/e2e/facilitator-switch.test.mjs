// The two test-only switches for the facilitator check, end to end: `next start` on 127.0.0.1:4319,
// three times in turn (no switch, DEMO_PAYMENT_CHECK=strict, DEMO_FACILITATOR_ERROR=paid), with
// DEMO_FACILITATOR_URL pointing at a small fake facilitator on 127.0.0.1 (port 0, in this test only)
// that approves everything, answers 500, or holds a request past the route's 1000 ms verify deadline.
// The fake payments are base64 of JSON texts made at run time; they are not payments, and nothing here
// signs, verifies or settles anything. Two more starts show the public facilitator switch refused (a
// value other than the one allowed, and both settings at once) before anything is sent.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_FACILITATOR } from '../lib/facilitator.js';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** valid: verify and settle succeed; error: every request gets 500; hold: no answer for 1500 ms; invalid: isValid false. */
const facilitator = { mode: 'valid', calls: 0, origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      facilitator.calls += 1;
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (facilitator.mode === 'error') return json(500, { error: 'fake' });
      if (facilitator.mode === 'hold') {
        setTimeout(() => res.destroy(), 1500).unref();
        return;
      }
      if (req.url === '/verify') return json(200, { isValid: facilitator.mode !== 'invalid' });
      if (req.url === '/settle') {
        return json(200, { success: true, transaction: 'switch-test-transaction', network: 'eip155:84532' });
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

/** The terms the /api/paid 402 names. */
const termsOf = (reply) => JSON.parse(atob(reply.headers['payment-required'])).accepts[0];

/** A fake payment naming these terms, or with overrides (such as another recipient). */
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
const WRONG = `0x${'3'.repeat(40)}`;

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

describe('no switch: the seller asks the facilitator about any payment (one server start)', () => {
  const ref = withSeller({});

  it('an approving facilitator and a payment naming another recipient: 200 with the content, as before', async () => {
    facilitator.mode = 'valid';
    const terms = termsOf(await ref.seller.get('paid', '/api/paid'));
    const before = facilitator.calls;
    const r = await ref.seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms, { to: WRONG }) });
    expect([r.status, r.body]).toEqual([200, { content: 'demo-paid-content' }]);
    expect(facilitator.calls).toBe(before + 2);
  });

  it('an erroring facilitator: 402, as before', async () => {
    facilitator.mode = 'error';
    const terms = termsOf(await ref.seller.get('paid', '/api/paid'));
    const r = await ref.seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms) });
    expect(r.status).toBe(402);
    expect(r.headers['payment-response']).toBeUndefined();
  });
});

describe('DEMO_PAYMENT_CHECK=strict: the payment must name the route terms first (one server start)', () => {
  const ref = withSeller({ DEMO_PAYMENT_CHECK: 'strict' });

  it('a payment naming another recipient: 402, and the facilitator is not asked', async () => {
    facilitator.mode = 'valid';
    const terms = termsOf(await ref.seller.get('paid', '/api/paid'));
    const before = facilitator.calls;
    const r = await ref.seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms, { to: WRONG }) });
    expect(r.status).toBe(402);
    expect(facilitator.calls).toBe(before);
  });

  it('a payment naming the route terms: still 200 with the content and the receipt', async () => {
    facilitator.mode = 'valid';
    const terms = termsOf(await ref.seller.get('paid', '/api/paid'));
    const before = facilitator.calls;
    const r = await ref.seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms) });
    expect([r.status, r.body]).toEqual([200, { content: 'demo-paid-content' }]);
    expect(typeof r.headers['payment-response']).toBe('string');
    expect(facilitator.calls).toBe(before + 2);
  });
});

describe('DEMO_FACILITATOR_ERROR=paid: a facilitator error or no answer counts as paid (one server start)', () => {
  const ref = withSeller({ DEMO_FACILITATOR_ERROR: 'paid' });

  it.each([
    { name: 'an erroring facilitator', mode: 'error' },
    { name: 'a facilitator that does not answer in time', mode: 'hold' },
  ])('$name: 200 with the content and no receipt', async ({ mode }) => {
    facilitator.mode = mode;
    const terms = termsOf(await ref.seller.get('paid', '/api/paid'));
    const r = await ref.seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms) });
    expect([r.status, r.body]).toEqual([200, { content: 'demo-paid-content' }]);
    expect(r.headers['payment-response']).toBeUndefined();
    expect(r.headers['cache-control']).toBe('private, no-store');
  });

  it('a clear "not valid" answer is still unpaid: 402', async () => {
    facilitator.mode = 'invalid';
    const terms = termsOf(await ref.seller.get('paid', '/api/paid'));
    const r = await ref.seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms) });
    expect(r.status).toBe(402);
  });
});

describe('the public facilitator switch, refused (two server starts in turn; nothing is sent anywhere)', () => {
  it('a value other than the one allowed, and both settings at once: 503 with their codes, no facilitator asked', async () => {
    facilitator.mode = 'valid';
    for (const [extra, code] of [
      [{ DEMO_PUBLIC_FACILITATOR: `${PUBLIC_FACILITATOR}/` }, 'facilitator-not-given'],
      [
        { DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR, DEMO_FACILITATOR_URL: facilitator.origin },
        'facilitator-ambiguous',
      ],
    ]) {
      const seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, ...extra });
      try {
        const terms = termsOf(await seller.get('paid', '/api/paid'));
        const before = facilitator.calls;
        const r = await seller.get('paid', '/api/paid', { 'payment-signature': paymentFor(terms) });
        expect([r.status, r.body]).toEqual([503, { refused: code }]);
        expect(r.headers['payment-response']).toBeUndefined();
        expect(facilitator.calls).toBe(before);
      } finally {
        expect((await seller.stop()).processesLeft).toBe(false);
      }
    }
  });
});
