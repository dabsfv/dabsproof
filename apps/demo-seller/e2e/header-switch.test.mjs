// The shared reading of the payment header and its two test-only switches for the payment header check
// (X402-05), end to end: `next start` on 127.0.0.1:4319, once per case below, with DEMO_FACILITATOR_URL
// pointing at a small fake facilitator on 127.0.0.1 (port 0, in this test only; the pattern of
// bad-payment.test.mjs). The fake approves and settles anything and keeps, for each call, only the mark
// the test put in the fake payment, so the test can tell which of two payments the seller passed on. Two
// payment-signature lines are sent through the harness's sendLines (node:http), so the server gets a true
// duplicate, not a value the test joined by hand; the first test shows on a bare listener that the lines
// really arrive as two. The fake payments are base64 of JSON texts made at run time from random bytes;
// they are not payments, and nothing here signs, verifies or settles anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, sendLines, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

/** The marks of the payments the fake was asked about, verify and settle alike, in order. */
const facilitator = { marks: [], origin: '', close: async () => {} };
const TRANSACTION = 'header-switch-test-transaction';

const markOf = (text) => {
  try {
    return JSON.parse(text)?.paymentPayload?.payload?.mark ?? null;
  } catch {
    return null;
  }
};

async function startFacilitator() {
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (chunk) => parts.push(chunk));
    req.on('end', () => {
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.url !== '/verify' && req.url !== '/settle') return json(404, { error: 'not-found' });
      facilitator.marks.push(`${req.url.slice(1)}:${markOf(Buffer.concat(parts).toString('utf8'))}`);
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

/** A stand-in payment made at run time from random bytes, naming the route's terms, with a mark. */
function paymentOf(terms, mark) {
  const authorization = {
    from: `0x${randomBytes(20).toString('hex')}`,
    to: terms.payTo,
    value: terms.amount,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
    nonce: `0x${randomBytes(32).toString('hex')}`,
  };
  const payload = { signature: `0x${randomBytes(65).toString('hex')}`, authorization, mark };
  return Buffer.from(JSON.stringify({ x402Version: 2, payload, accepted: terms })).toString('base64');
}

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
  expect(JSON.parse(atob(r.headers['payment-response'])).transaction).toBe(TRANSACTION);
};

beforeAll(async () => {
  await startFacilitator();
});
afterAll(async () => {
  await facilitator.close();
  expect(await portOpen()).toBe(false);
});

describe('sendLines, the harness method that sends a header as separate lines', () => {
  it('two values for one name arrive as two lines, in order, and Node joins them with a comma and a space', async () => {
    const seen = [];
    const listener = createServer((req, res) => {
      seen.push({ raw: req.rawHeaders, joined: req.headers['payment-signature'] });
      res.writeHead(204).end();
    });
    await new Promise((r) => listener.listen(0, '127.0.0.1', r));
    try {
      const res = await sendLines(`http://127.0.0.1:${listener.address().port}/x?y=1`, {
        'payment-signature': ['first-line', 'second-line'],
        'x-other': 'one',
      });
      expect(res.status).toBe(204);
      expect(seen.length).toBe(1);
      const lines = [];
      for (let i = 0; i < seen[0].raw.length; i += 2) {
        if (seen[0].raw[i].toLowerCase() === 'payment-signature') lines.push(seen[0].raw[i + 1]);
      }
      expect(lines).toEqual(['first-line', 'second-line']);
      expect(seen[0].joined).toBe('first-line, second-line');
    } finally {
      listener.closeAllConnections();
      await new Promise((r) => listener.close(() => r()));
    }
  });

  it('refuses any URL that is not http://127.0.0.1, before anything is sent', async () => {
    let reached = 0;
    const listener = createServer((_req, res) => {
      reached += 1;
      res.writeHead(204).end();
    });
    await new Promise((r) => listener.listen(0, '127.0.0.1', r));
    const port = listener.address().port;
    try {
      for (const url of [
        `http://localhost:${port}/`,
        `http://[::1]:${port}/`,
        `https://127.0.0.1:${port}/`,
        `http://user:pw@127.0.0.1:${port}/`,
        `http://127.0.0.1:${port}@example.test/`,
        `http://127.0.0.1.example.test:${port}/`,
        `http://example.test:${port}/`,
        'not a url',
      ]) {
        await expect(sendLines(url, { 'payment-signature': ['a', 'b'] }), url).rejects.toThrow('host-not-allowed');
      }
      expect(reached).toBe(0);
    } finally {
      listener.closeAllConnections();
      await new Promise((r) => listener.close(() => r()));
    }
  });
});

/** One server start with these extra settings, stopped after its tests; terms is read from its first 402. */
function withSeller(extra) {
  const ref = { seller: null, terms: null };
  beforeAll(async () => {
    ref.seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: facilitator.origin, ...extra });
    const first = await ref.seller.get('paid', '/api/paid');
    expectRefused(first);
    ref.terms = first.body.accepts[0];
  });
  afterAll(async () => {
    if (ref.seller) {
      const stopped = await ref.seller.stop();
      expect(stopped.processesLeft).toBe(false);
    }
  });
  /** One request to /api/paid with these headers, through sendLines; the marks the fake saw for it. */
  ref.ask = async (headers) => {
    const m0 = facilitator.marks.length;
    const reply = await ref.seller.getLines('paid', '/api/paid', headers);
    return { reply, marks: facilitator.marks.slice(m0) };
  };
  return ref;
}

describe.each([
  { name: 'unset', extra: {} },
  { name: 'near misses (First, Ignore)', extra: { DEMO_DUPLICATE_HEADER: 'First', DEMO_LEGACY_HEADER: 'Ignore' } },
])('$name: the default (one server start)', ({ extra }) => {
  const ref = withSeller(extra);

  it('two payment-signature lines get the 402, and the facilitator is not asked', async () => {
    const { reply, marks } = await ref.ask({
      'payment-signature': [paymentOf(ref.terms, 'a'), paymentOf(ref.terms, 'b')],
    });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });

  it('payment-signature with x-payment gets the 402, and the facilitator is not asked', async () => {
    const { reply, marks } = await ref.ask({ 'payment-signature': paymentOf(ref.terms, 'a'), 'x-payment': 'anything' });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });

  it('x-payment alone gets the 402, and the facilitator is not asked', async () => {
    const { reply, marks } = await ref.ask({ 'x-payment': paymentOf(ref.terms, 'a') });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });

  it('one payment-signature line is paid, so the refusals above were about the headers', async () => {
    const { reply, marks } = await ref.ask({ 'payment-signature': paymentOf(ref.terms, 'a') });
    expectPaid(reply);
    expect(marks).toEqual(['verify:a', 'settle:a']);
  });
});

describe('DEMO_DUPLICATE_HEADER=first (one server start)', () => {
  const ref = withSeller({ DEMO_DUPLICATE_HEADER: 'first' });

  it('two payment-signature lines are paid, with the first line: the server saw both, joined', async () => {
    const { reply, marks } = await ref.ask({
      'payment-signature': [paymentOf(ref.terms, 'a'), paymentOf(ref.terms, 'b')],
    });
    expectPaid(reply);
    expect(marks).toEqual(['verify:a', 'settle:a']);
  });

  it('a first line that is not a payment gets the 402, though the second line is one, and nothing is asked', async () => {
    const { reply, marks } = await ref.ask({ 'payment-signature': ['not-a-payment', paymentOf(ref.terms, 'b')] });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });

  it('payment-signature with x-payment still gets the 402, and nothing is asked', async () => {
    const { reply, marks } = await ref.ask({ 'payment-signature': paymentOf(ref.terms, 'a'), 'x-payment': 'anything' });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });
});

describe('DEMO_LEGACY_HEADER=ignore (one server start)', () => {
  const ref = withSeller({ DEMO_LEGACY_HEADER: 'ignore' });

  it('payment-signature with x-payment is paid, with the payment-signature payment', async () => {
    const { reply, marks } = await ref.ask({
      'payment-signature': paymentOf(ref.terms, 'a'),
      'x-payment': paymentOf(ref.terms, 'b'),
    });
    expectPaid(reply);
    expect(marks).toEqual(['verify:a', 'settle:a']);
  });

  it('two payment-signature lines still get the 402, and nothing is asked', async () => {
    const { reply, marks } = await ref.ask({
      'payment-signature': [paymentOf(ref.terms, 'a'), paymentOf(ref.terms, 'b')],
    });
    expectRefused(reply);
    expect(marks).toEqual([]);
  });
});
