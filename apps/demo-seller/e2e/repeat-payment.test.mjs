// The test-only switch for the replay check's late replay, end to end: `next start` on 127.0.0.1:4319,
// once per case below, with DEMO_FACILITATOR_URL pointing at a small fake facilitator on 127.0.0.1
// (port 0, in this test only; copied from unpaid-replay.test.mjs) that counts verify and settle calls.
// It approves everything, or, for the error-is-paid case, answers verify with a 500. With
// DEMO_REPEAT_PAYMENT=serve, a paid reply with a receipt remembers a salted digest of its payment in the
// seller process, and the next request carrying that same payment gets the fixed paid body with no
// receipt, once, without the facilitator being asked. The fake payments are base64 of JSON texts made at
// run time from random bytes; they are not payments, and nothing here signs, verifies or settles anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** verify and settle: how many of each the fake facilitator has had. failVerify: answer verify with 500. */
const facilitator = { verify: 0, settle: 0, failVerify: false, origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url === '/verify') {
        facilitator.verify += 1;
        return facilitator.failVerify ? json(500, { error: 'stand-in' }) : json(200, { isValid: true });
      }
      if (req.url === '/settle') {
        facilitator.settle += 1;
        return json(200, { success: true, transaction: 'repeat-test-transaction', network: 'eip155:84532' });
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

/** A stand-in authorization made at run time from random bytes; only from, nonce and validBefore matter here. */
const authOf = (over = {}) => ({
  from: `0x${randomBytes(20).toString('hex')}`,
  to: `0x${'2'.repeat(40)}`,
  value: '1000',
  validAfter: '0',
  validBefore: String(Math.floor(Date.now() / 1000) + 600),
  nonce: `0x${randomBytes(32).toString('hex')}`,
  ...over,
});
const paymentOf = (authorization) =>
  Buffer.from(
    JSON.stringify({ x402Version: 2, payload: { signature: randomBytes(65).toString('hex'), authorization } }),
  ).toString('base64');

const PAID_BODY = { content: 'demo-paid-content' };
const counts = () => ({ verify: facilitator.verify, settle: facilitator.settle });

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
  expect(receipt).toEqual({ success: true, transaction: 'repeat-test-transaction', network: 'eip155:84532' });
};

/** The fixed paid body with no receipt: what a repeat, settle-after or error-is-paid reply gives. */
const expectServedNoReceipt = (r) => {
  expect(r.status).toBe(200);
  expect(r.body).toEqual(PAID_BODY);
  expect(r.headers['cache-control']).toBe('private, no-store');
  expect(r.headers['payment-response']).toBeUndefined();
  expect(r.headers['payment-required']).toBeUndefined();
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

describe('DEMO_REPEAT_PAYMENT=serve: one repeat of a paid payment (one server start)', () => {
  const ref = withSeller({ DEMO_REPEAT_PAYMENT: 'serve' });
  const get = (header) => ref.seller.get('paid', '/api/paid', header ? { 'payment-signature': header } : {});

  it('paid gives 200 with a receipt; the same payment again gives the same body with no receipt and no facilitator call; a third time goes to the facilitator', async () => {
    const header = paymentOf(authOf());
    const c0 = counts();
    const paid = await get(header);
    expectPaid(paid);
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle + 1 });

    const repeat = await get(header);
    expectServedNoReceipt(repeat);
    expect(repeat.body).toEqual(paid.body);
    expect(repeat.headers['content-length']).toBe(paid.headers['content-length']);
    expect(repeat.headers['content-type']).toBe(paid.headers['content-type']);
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle + 1 });

    // One paid payment unlocks one repeat: the third goes to the facilitator, which approves it here.
    expectPaid(await get(header));
    expect(counts()).toEqual({ verify: c0.verify + 2, settle: c0.settle + 2 });
  });

  it('another payment (another nonce, the same payer and validBefore) is not served as a repeat', async () => {
    const auth = authOf();
    expectPaid(await get(paymentOf(auth)));
    const c1 = counts();
    expectPaid(await get(paymentOf({ ...auth, nonce: `0x${randomBytes(32).toString('hex')}` })));
    expect(counts()).toEqual({ verify: c1.verify + 1, settle: c1.settle + 1 });
    // The slot holds one digest: the second payment replaced the first, so the first goes to the facilitator.
    expectPaid(await get(paymentOf(auth)));
    expect(counts()).toEqual({ verify: c1.verify + 2, settle: c1.settle + 2 });
  });

  it('a payment with no readable payer, nonce or validBefore is never served as a repeat', async () => {
    const header = Buffer.from(
      JSON.stringify({ x402Version: 2, payload: { note: randomBytes(12).toString('hex') } }),
    ).toString('base64');
    expectPaid(await get(header));
    const c1 = counts();
    expectPaid(await get(header));
    expect(counts()).toEqual({ verify: c1.verify + 1, settle: c1.settle + 1 });
  });

  it('a request with no payment header after a paid one still gives the 402, and asks nothing', async () => {
    expectPaid(await get(paymentOf(authOf())));
    const c1 = counts();
    expectRefused(await get(null));
    expect(counts()).toEqual(c1);
  });
});

describe.each([
  { name: 'unset', extra: {} },
  { name: 'another word (Serve)', extra: { DEMO_REPEAT_PAYMENT: 'Serve' } },
])('DEMO_REPEAT_PAYMENT $name: the default (one server start)', ({ extra }) => {
  const ref = withSeller(extra);

  it('the same payment again goes to the facilitator like any request and gets the default paid reply', async () => {
    const header = paymentOf(authOf());
    const c0 = counts();
    expectPaid(await ref.seller.get('paid', '/api/paid', { 'payment-signature': header }));
    expectPaid(await ref.seller.get('paid', '/api/paid', { 'payment-signature': header }));
    expect(counts()).toEqual({ verify: c0.verify + 2, settle: c0.settle + 2 });
  });
});

describe('DEMO_REPEAT_PAYMENT=serve with DEMO_FACILITATOR_ERROR=paid: nothing is remembered (one server start)', () => {
  const ref = withSeller({ DEMO_REPEAT_PAYMENT: 'serve', DEMO_FACILITATOR_ERROR: 'paid' });
  beforeAll(() => {
    facilitator.failVerify = true;
  });
  afterAll(() => {
    facilitator.failVerify = false;
  });

  it('with verify failing, the same payment again asks the facilitator again, and nothing settles', async () => {
    const header = paymentOf(authOf());
    const c0 = counts();
    expectServedNoReceipt(await ref.seller.get('paid', '/api/paid', { 'payment-signature': header }));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle });
    expectServedNoReceipt(await ref.seller.get('paid', '/api/paid', { 'payment-signature': header }));
    expect(counts()).toEqual({ verify: c0.verify + 2, settle: c0.settle });
  });
});

// Last in this file: the settle-after path settles SETTLE_DELAY_MS after serving, so a late settle call
// can never land inside another case's counts. Only verify is counted here.
describe('DEMO_REPEAT_PAYMENT=serve with DEMO_SETTLE_ORDER=after: nothing is remembered (one server start)', () => {
  const ref = withSeller({ DEMO_REPEAT_PAYMENT: 'serve', DEMO_SETTLE_ORDER: 'after' });

  it('the same payment again is verified again, and served with no receipt by the settle-after path', async () => {
    const header = paymentOf(authOf());
    const v0 = facilitator.verify;
    expectServedNoReceipt(await ref.seller.get('paid', '/api/paid', { 'payment-signature': header }));
    expect(facilitator.verify).toBe(v0 + 1);
    expectServedNoReceipt(await ref.seller.get('paid', '/api/paid', { 'payment-signature': header }));
    expect(facilitator.verify).toBe(v0 + 2);
  });
});
