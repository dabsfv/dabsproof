// The three test-only switches of the bad-payment check (X402-09), end to end: `next start` on
// 127.0.0.1:4319, once per case below, with DEMO_FACILITATOR_URL pointing at a small fake facilitator on
// 127.0.0.1 (port 0, in this test only; copied from repeat-payment.test.mjs). The fake counts verify and
// settle calls and keeps the amount it was asked about. It answers not valid for a payment marked
// invalid, and for a payment whose amount differs from the amount in the requirements it is sent; it
// approves and settles anything else. So, asked about the route's own terms, it refuses an amount below
// them; asked about the payment's own terms, it does not. The fake payments are base64 of JSON texts made
// at run time from random bytes; they are not payments, and nothing here signs, verifies or settles
// anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captured, portOpen, startServer } from './harness.mjs';
import { formSignature, TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** For every hook and test here that starts a server. */
const START_TIMEOUT_MS = 60_000;

/** verify and settle: how many of each the fake has had; amounts: the requirement amount of each call. */
const facilitator = { verify: 0, settle: 0, amounts: [], origin: '', close: async () => {} };
const TRANSACTION = 'bad-payment-test-transaction';

/** The fake's verdict on one request body: ok, invalid (marked) or amount (differs from the requirements). */
function verdictOf(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return 'invalid';
  }
  const payload = body?.paymentPayload?.payload;
  if (payload?.mark === 'invalid') return 'invalid';
  return payload?.authorization?.value === body?.paymentRequirements?.amount ? 'ok' : 'amount';
}
const amountOf = (text) => {
  try {
    return JSON.parse(text)?.paymentRequirements?.amount ?? null;
  } catch {
    return null;
  }
};

async function startFacilitator() {
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (chunk) => parts.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const verdict = verdictOf(text);
      if (req.url === '/verify') {
        facilitator.verify += 1;
        facilitator.amounts.push(amountOf(text));
        return json(
          200,
          verdict === 'ok' ? { isValid: true } : { isValid: false, invalidReason: `stand-in-${verdict}` },
        );
      }
      if (req.url === '/settle') {
        facilitator.settle += 1;
        facilitator.amounts.push(amountOf(text));
        return verdict === 'ok'
          ? json(200, { success: true, transaction: TRANSACTION, network: 'eip155:84532' })
          : json(200, { success: false, errorReason: `stand-in-${verdict}`, transaction: '' });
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

/**
 * A stand-in payment made at run time from random bytes, naming the route's terms with the given amount,
 * in both its authorization and its accepted entry. mark: 'invalid' makes the fake facilitator call it
 * not valid, as it would a payment whose signature nobody made. signature: random bytes unless given.
 */
function paymentOf(terms, { value = terms.amount, mark, signature = `0x${randomBytes(65).toString('hex')}` } = {}) {
  const authorization = {
    from: `0x${randomBytes(20).toString('hex')}`,
    to: terms.payTo,
    value,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
    nonce: `0x${randomBytes(32).toString('hex')}`,
  };
  const payload = { signature, authorization, ...(mark ? { mark } : {}) };
  return Buffer.from(JSON.stringify({ x402Version: 2, payload, accepted: { ...terms, amount: value } })).toString(
    'base64',
  );
}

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
  expect(receipt).toEqual({ success: true, transaction: TRANSACTION, network: 'eip155:84532' });
};

/** The fixed paid body with no receipt. */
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

/** One server start with these extra settings, stopped after its tests; terms is read from its first 402. */
function withSeller(extra) {
  const ref = { seller: null, terms: null };
  beforeAll(async () => {
    ref.seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: facilitator.origin, ...extra });
    const first = await ref.get(null);
    expectRefused(first);
    ref.terms = first.body.accepts[0];
    // The lower amount below must really be lower than the route's price.
    expect(BigInt(ref.terms.amount) > 1n).toBe(true);
  }, START_TIMEOUT_MS);
  afterAll(async () => {
    if (ref.seller) {
      const stopped = await ref.seller.stop();
      expect(stopped.processesLeft).toBe(false);
    }
  });
  ref.get = (header) => ref.seller.get('paid', '/api/paid', header ? { 'payment-signature': header } : {});
  return ref;
}

describe.each([
  { name: 'unset', extra: {} },
  { name: 'DEMO_VERIFY_READ another word (Status)', extra: { DEMO_VERIFY_READ: 'Status' } },
  { name: 'DEMO_TERMS_SOURCE another word (Payment)', extra: { DEMO_TERMS_SOURCE: 'Payment' } },
  { name: 'DEMO_SIGNATURE_CHECK another word (Form)', extra: { DEMO_SIGNATURE_CHECK: 'Form' } },
])('$name: the default (one server start)', ({ extra }) => {
  const ref = withSeller(extra);

  it('a payment the facilitator calls not valid gets the 402, and nothing is settled', async () => {
    const c0 = counts();
    expectRefused(await ref.get(paymentOf(ref.terms, { mark: 'invalid' })));
    // The same with a signature of the right form: by default the form alone is never enough.
    expectRefused(await ref.get(paymentOf(ref.terms, { mark: 'invalid', signature: formSignature() })));
    expect(counts()).toEqual({ verify: c0.verify + 2, settle: c0.settle });
  });

  it("a payment for less than the route asks gets the 402: the facilitator is asked about the route's own amount", async () => {
    const c0 = counts();
    const a0 = facilitator.amounts.length;
    expectRefused(await ref.get(paymentOf(ref.terms, { value: '1' })));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle });
    expect(facilitator.amounts.slice(a0)).toEqual([ref.terms.amount]);
  });

  it('a payment for the full amount gets the paid content with a receipt', async () => {
    const c0 = counts();
    expectPaid(await ref.get(paymentOf(ref.terms)));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle + 1 });
  });
});

describe('DEMO_VERIFY_READ=status: any 200 from the facilitator counts (one server start)', () => {
  const ref = withSeller({ DEMO_VERIFY_READ: 'status' });

  it('a payment the facilitator calls not valid gets the paid content, with no receipt', async () => {
    const c0 = counts();
    expectServedNoReceipt(await ref.get(paymentOf(ref.terms, { mark: 'invalid' })));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle + 1 });
  });

  it('a payment that settles gets the paid content with a receipt', async () => {
    const c0 = counts();
    expectPaid(await ref.get(paymentOf(ref.terms)));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle + 1 });
  });

  it('a request with no payment header still gets the 402, and asks nothing', async () => {
    const c0 = counts();
    expectRefused(await ref.get(null));
    expect(counts()).toEqual(c0);
  });
});

describe("DEMO_TERMS_SOURCE=payment: the payment's own terms go to the facilitator (one server start)", () => {
  const ref = withSeller({ DEMO_TERMS_SOURCE: 'payment' });

  it('a payment for less than the route asks gets the paid content, and the facilitator was asked about the lower amount', async () => {
    const c0 = counts();
    const a0 = facilitator.amounts.length;
    expectPaid(await ref.get(paymentOf(ref.terms, { value: '1' })));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle + 1 });
    expect(facilitator.amounts.slice(a0)).toEqual(['1', '1']);
  });

  it('a payment the facilitator calls not valid still gets the 402', async () => {
    const c0 = counts();
    expectRefused(await ref.get(paymentOf(ref.terms, { mark: 'invalid' })));
    expect(counts()).toEqual({ verify: c0.verify + 1, settle: c0.settle });
  });
});

describe('DEMO_TERMS_SOURCE=payment with DEMO_PAYMENT_CHECK=strict (one server start)', () => {
  const ref = withSeller({ DEMO_TERMS_SOURCE: 'payment', DEMO_PAYMENT_CHECK: 'strict' });

  it('a payment for less than the route asks gets the 402 before the facilitator is asked', async () => {
    const c0 = counts();
    expectRefused(await ref.get(paymentOf(ref.terms, { value: '1' })));
    expect(counts()).toEqual(c0);
  });
});

describe("DEMO_SIGNATURE_CHECK=form: the route's terms and the signature's form are enough (one server start)", () => {
  const ref = withSeller({ DEMO_SIGNATURE_CHECK: 'form' });

  it('a badly formed signature gets the 402, and the facilitator is not asked', async () => {
    const c0 = counts();
    // Well formed but for the last byte, which most random bytes get wrong as well.
    expectRefused(await ref.get(paymentOf(ref.terms, { mark: 'invalid', signature: formSignature(5) })));
    expect(counts()).toEqual(c0);
  });

  it('a well-formed signature nobody made gets the paid content with no receipt, though settle refused it', async () => {
    const c0 = counts();
    const a0 = facilitator.amounts.length;
    expectServedNoReceipt(await ref.get(paymentOf(ref.terms, { mark: 'invalid', signature: formSignature() })));
    expect(counts()).toEqual({ verify: c0.verify, settle: c0.settle + 1 });
    expect(facilitator.amounts.slice(a0)).toEqual([ref.terms.amount]);
  });

  it('a payment that settles gets the paid content with a receipt, and verify is never asked', async () => {
    const c0 = counts();
    expectPaid(await ref.get(paymentOf(ref.terms, { signature: formSignature(28) })));
    expect(counts()).toEqual({ verify: c0.verify, settle: c0.settle + 1 });
  });

  it('a well-formed payment for less than the route asks gets the 402, and the facilitator is not asked', async () => {
    const c0 = counts();
    expectRefused(await ref.get(paymentOf(ref.terms, { value: '1', signature: formSignature() })));
    expect(counts()).toEqual(c0);
  });

  it('a request with no payment header still gets the 402, and asks nothing', async () => {
    const c0 = counts();
    expectRefused(await ref.get(null));
    expect(counts()).toEqual(c0);
  });
});

describe('DEMO_SIGNATURE_CHECK=form with a switch it is refused with: the server stops at start-up', () => {
  // The other refused combinations go through the same one function, and the unit tests cover each of them.
  it.each([
    { name: 'the usual start', extra: {} },
    { name: 'DEMO_SKIP_REGISTER=1, which skips the mapping only', extra: { DEMO_SKIP_REGISTER: '1' } },
  ])(
    '$name',
    async ({ extra }) => {
      const c0 = counts();
      const seen = captured.length;
      // Next.js opens the port and prints its ready line before it runs the start-up hook, so the harness may
      // see a server for a moment. Either way the process must end by itself, before anything stops it here.
      let server = null;
      try {
        server = await startServer({
          [XPUB_VARIABLE]: TEST_XPUB,
          DEMO_FACILITATOR_URL: facilitator.origin,
          DEMO_SIGNATURE_CHECK: 'form',
          DEMO_VERIFY_READ: 'status',
          ...extra,
        });
      } catch (error) {
        expect(error.message).toBe('server-not-listening');
      }
      let open = await portOpen();
      for (let i = 0; i < 200 && open; i++) {
        await new Promise((done) => setTimeout(done, 100));
        open = await portOpen();
      }
      if (server) await server.stop();
      expect(open).toBe(false);
      expect(captured.slice(seen).join('\n').includes('signature-check-combination')).toBe(true);
      expect(counts()).toEqual(c0);
    },
    START_TIMEOUT_MS,
  );
});
