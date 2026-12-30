// The test-only switch DEMO_HEADER_MIX for the payment header check (X402-05), end to end: `next start` on
// 127.0.0.1:4319, once per case below, with DEMO_FACILITATOR_URL pointing at a small fake facilitator on
// 127.0.0.1 (port 0, in this test only; the pattern of header-switch.test.mjs). The fake approves and
// settles anything and keeps, for each call, only the mark the test put in the fake payment and how many
// payments the call's body held, so the test can tell which of two payments the seller passed on, and
// that no call carried both. Two payment-signature lines are sent through the harness's sendLines
// (node:http), so the server gets a true duplicate. The fake payments are base64 of JSON texts made at run
// time from random bytes; they are not payments, and nothing here signs, verifies or settles anything. The
// public facilitator is never selected here: that case is in unit/header-mix-switch.test.mjs, where fetch
// is faked.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** For each call the fake was asked, in order: path:mark, and the number of payments its body held. */
const facilitator = { marks: [], counts: [], origin: '', close: async () => {} };
const TRANSACTION = 'header-mix-test-transaction';

async function startFacilitator() {
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (chunk) => parts.push(chunk));
    req.on('end', () => {
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url !== '/verify' && req.url !== '/settle') return json(404, { error: 'not-found' });
      const text = Buffer.concat(parts).toString('utf8');
      let mark = null;
      try {
        mark = JSON.parse(text)?.paymentPayload?.payload?.mark ?? null;
      } catch {
        // Not JSON: the mark stays null.
      }
      facilitator.marks.push(`${req.url.slice(1)}:${mark}`);
      facilitator.counts.push(text.split('"mark":').length - 1);
      return req.url === '/verify'
        ? json(200, { isValid: true })
        : json(200, { success: true, transaction: TRANSACTION, network: 'eip155:84532' });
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

/** A stand-in payment made at run time from random bytes, naming the route's terms and resource, with a mark. */
function paymentOf(required, mark) {
  const terms = required.accepts[0];
  const authorization = {
    from: `0x${randomBytes(20).toString('hex')}`,
    to: terms.payTo,
    value: terms.amount,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
    nonce: `0x${randomBytes(32).toString('hex')}`,
  };
  const payload = { signature: `0x${randomBytes(65).toString('hex')}`, authorization, mark };
  const body = { x402Version: 2, resource: required.resource, payload, accepted: terms };
  return Buffer.from(JSON.stringify(body)).toString('base64');
}

const ROUTES = {
  paid: { route: 'paid', path: '/api/paid' },
  beta: { route: 'beta', path: '/api/beta' },
  query: { route: 'query', path: '/api/query?item=1' },
};

const expectRefused = (r) => {
  expect(r.status).toBe(402);
  expect(r.headers['cache-control']).toBe('no-store');
  expect(typeof r.headers['payment-required']).toBe('string');
  expect(r.headers['payment-response']).toBeUndefined();
};

/** The mixed delivery: the fixed body, private, no-store, and no receipt. */
const expectMixed = (r) => {
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ content: 'demo-paid-content' });
  expect(r.headers['cache-control']).toBe('private, no-store');
  expect(r.headers['payment-response']).toBeUndefined();
};

beforeAll(async () => {
  await startFacilitator();
});
afterAll(async () => {
  await facilitator.close();
  expect(await portOpen()).toBe(false);
});

/** One server start with these extra settings; required is read from each route's first 402. */
function withSeller(extra) {
  const ref = { seller: null, required: {} };
  beforeAll(async () => {
    ref.seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: facilitator.origin, ...extra });
    for (const { route, path } of Object.values(ROUTES)) {
      const first = await ref.seller.get(route, path);
      expectRefused(first);
      ref.required[route] = first.body;
    }
  });
  afterAll(async () => {
    if (ref.seller) {
      const stopped = await ref.seller.stop();
      expect(stopped.processesLeft).toBe(false);
    }
  });
  /** One request with these headers, through sendLines; the marks and payment counts the fake saw for it. */
  ref.ask = async (name, headers) => {
    const m0 = facilitator.marks.length;
    const reply = await ref.seller.getLines(ROUTES[name].route, ROUTES[name].path, headers);
    return { reply, marks: facilitator.marks.slice(m0), counts: facilitator.counts.slice(m0) };
  };
  ref.pay = (name, mark) => paymentOf(ref.required[ROUTES[name].route], mark);
  return ref;
}

describe('DEMO_HEADER_MIX=split (one server start)', () => {
  const ref = withSeller({ DEMO_HEADER_MIX: 'split' });

  it('two payment-signature lines: verify a, settle b, one delivery; each call carries one payment', async () => {
    const { reply, marks, counts } = await ref.ask('paid', {
      'payment-signature': [ref.pay('paid', 'a'), ref.pay('paid', 'b')],
    });
    expectMixed(reply);
    expect(marks).toEqual(['verify:a', 'settle:b']);
    expect(counts).toEqual([1, 1]);
  });

  it('payment-signature with x-payment: verify a, settle b, one delivery; each call carries one payment', async () => {
    const { reply, marks, counts } = await ref.ask('paid', {
      'payment-signature': ref.pay('paid', 'a'),
      'x-payment': ref.pay('paid', 'b'),
    });
    expectMixed(reply);
    expect(marks).toEqual(['verify:a', 'settle:b']);
    expect(counts).toEqual([1, 1]);
  });

  it('one payment is paid as usual, with a receipt', async () => {
    const { reply, marks } = await ref.ask('paid', { 'payment-signature': ref.pay('paid', 'a') });
    expect(reply.status).toBe(200);
    expect(JSON.parse(atob(reply.headers['payment-response'])).transaction).toBe(TRANSACTION);
    expect(marks).toEqual(['verify:a', 'settle:a']);
  });

  it.each(['beta', 'query'])(
    '/api/%s is unchanged: two payments get the 402 with no call; one is paid',
    async (name) => {
      for (const headers of [
        { 'payment-signature': [ref.pay(name, 'a'), ref.pay(name, 'b')] },
        { 'payment-signature': ref.pay(name, 'a'), 'x-payment': ref.pay(name, 'b') },
      ]) {
        const { reply, marks } = await ref.ask(name, headers);
        expectRefused(reply);
        expect(marks).toEqual([]);
      }
      const { reply, marks } = await ref.ask(name, { 'payment-signature': ref.pay(name, 'a') });
      expect(reply.status).toBe(200);
      expect(typeof reply.headers['payment-response']).toBe('string');
      expect(marks).toEqual(['verify:a', 'settle:a']);
    },
  );
});

describe('DEMO_HEADER_MIX=both (one server start)', () => {
  const ref = withSeller({ DEMO_HEADER_MIX: 'both' });

  it.each([
    { name: 'two payment-signature lines', two: (p) => ({ 'payment-signature': [p('a'), p('b')] }) },
    { name: 'payment-signature with x-payment', two: (p) => ({ 'payment-signature': p('a'), 'x-payment': p('b') }) },
  ])('$name: verify a and b, settle a and b, one delivery; each call carries one payment', async ({ two }) => {
    const { reply, marks, counts } = await ref.ask(
      'paid',
      two((m) => ref.pay('paid', m)),
    );
    expectMixed(reply);
    expect(marks).toEqual(['verify:a', 'verify:b', 'settle:a', 'settle:b']);
    expect(counts).toEqual([1, 1, 1, 1]);
  });

  it.each(['beta', 'query'])('/api/%s is unchanged: two payments get the 402 with no call', async (name) => {
    const { reply, marks } = await ref.ask(name, {
      'payment-signature': ref.pay(name, 'a'),
      'x-payment': ref.pay(name, 'b'),
    });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });
});

describe.each([
  { name: 'Split', value: 'Split' },
  { name: '1', value: '1' },
])('DEMO_HEADER_MIX=$name, a near miss: off (one server start)', ({ value }) => {
  const ref = withSeller({ DEMO_HEADER_MIX: value });

  it('two payment-signature lines, and both header names, get the 402 with no call; one payment is paid', async () => {
    for (const headers of [
      { 'payment-signature': [ref.pay('paid', 'a'), ref.pay('paid', 'b')] },
      { 'payment-signature': ref.pay('paid', 'a'), 'x-payment': ref.pay('paid', 'b') },
    ]) {
      const { reply, marks } = await ref.ask('paid', headers);
      expectRefused(reply);
      expect(marks).toEqual([]);
    }
    const { reply, marks } = await ref.ask('paid', { 'payment-signature': ref.pay('paid', 'a') });
    expect(reply.status).toBe(200);
    expect(marks).toEqual(['verify:a', 'settle:a']);
  });
});
