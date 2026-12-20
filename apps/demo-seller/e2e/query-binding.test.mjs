// The demo route bound to its query, /api/query, end to end: `next start` on 127.0.0.1:4319, three times
// in turn (bound, the default, twice; and DEMO_QUERY_BINDING=ignore), with DEMO_FACILITATOR_URL pointing at
// a small fake facilitator on 127.0.0.1 (port 0, in this test only; copied from unpaid-replay.test.mjs)
// whose verify and settle always succeed. The route works with the query as the seller receives it: the
// framework may rewrite the query on the way in, so these tests never assume the seller receives it as it
// was sent. Instead each query form is checked as a round trip: a payment stating exactly the URL the 402
// names is served, and a payment stating the 402's URL for one form, sent to another form, gets the 402
// with the facilitator not asked. What the seller received for each form is printed, one line each, as an
// observation; it is not asserted. With the switch, a payment made for one query is accepted at another
// and served the content for the query it was sent to. A last part calls the route's GET in this process,
// with the global fetch replaced by a fake that records and refuses every call, to show that the public
// facilitator setting gives 503 and calls nothing. The fake payments are base64 of JSON texts made at run
// time; they are not payments, and nothing here signs, verifies or settles anything.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@dabsproof/fixkit/next', () => ({
  getPayToManager: () => ({ payToFor: () => PAY_TO, validation: { manifest: MAPPING } }),
}));

import { GET as queryGet } from '../app/api/query/route.js';
import { PUBLIC_FACILITATOR } from '../lib/facilitator.js';
import { portOpen, startServer } from './harness.mjs';
import { expectedAt, TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const ORIGIN = 'http://127.0.0.1:4319';
const ROUTE_URL = `${ORIGIN}/api/query`;

/** The query forms the round trip covers, as sent. */
const FORMS = ['', '?a=1', '?a=2', '?z=1&a=1', '?b=x%20y&a=2', '?a=%C3%A9', '?'];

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
        return json(200, { success: true, transaction: 'query-test-transaction', network: 'eip155:84532' });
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

/** A fake payment stating it was made for url; with no url, it states no resource. */
const fakePayment = (url) =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      payload: { note: randomBytes(12).toString('hex') },
      ...(url === undefined ? {} : { resource: { url } }),
    }),
  ).toString('base64');
const paying = (url) => ({ 'payment-signature': fakePayment(url) });

/** What the route serves for a URL it named: the fixed text and the first 8 hex characters of its query's SHA-256. */
const contentFor = (namedUrl) =>
  `demo-query-content-${createHash('sha256').update(new URL(namedUrl).search, 'utf8').digest('hex').slice(0, 8)}`;

/** The plain 402 of /api/query (no-store, no receipt, this route's terms at index 5); returns the URL it names. */
const refusedUrl = (r) => {
  expect(r.status).toBe(402);
  expect(r.headers['cache-control']).toBe('no-store');
  expect(r.headers['payment-response']).toBeUndefined();
  const required = JSON.parse(atob(r.headers['payment-required']));
  const [accepted] = required.accepts;
  expect([accepted.payTo, accepted.amount]).toEqual([expectedAt(5), '1000']);
  const named = required.resource.url;
  expect(typeof named === 'string' && new URL(named).origin + new URL(named).pathname).toBe(ROUTE_URL);
  return named;
};

/** A paid 200 for the URL the 402 named: its own content, private, no-store, and a receipt from the fake settle. */
const expectPaid = (r, namedUrl) => {
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ content: contentFor(namedUrl) });
  expect(r.headers['cache-control']).toBe('private, no-store');
  const receipt = JSON.parse(atob(r.headers['payment-response']));
  expect(receipt).toEqual({ success: true, transaction: 'query-test-transaction', network: 'eip155:84532' });
};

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

describe('the seller on 127.0.0.1 with a fake facilitator', () => {
  beforeAll(async () => {
    await startFacilitator();
  });
  afterAll(async () => {
    await facilitator.close();
    expect(await portOpen()).toBe(false);
  });

  describe('bound, the default: the round trip for each query form (one server start)', () => {
    const ref = withSeller({});
    /** The URL the 402 named for each form, as the seller received it. */
    const named = new Map();

    it('a payment stating exactly the URL the 402 names is served, for every form', async () => {
      for (const [i, q] of FORMS.entries()) {
        const url = refusedUrl(await ref.seller.get('query', `/api/query${q}`));
        named.set(q, url);
        expectPaid(await ref.seller.get('query', `/api/query${q}`, paying(url)), url);
        // An observation only, not asserted: the query the seller received for this form.
        const received = new URL(url).search;
        const sent = q === '?' ? '' : q;
        console.log(
          `query form ${i + 1}: sent "${q}", the seller received "${received}"${received === sent ? ' (unchanged)' : ' (rewritten)'}`,
        );
      }
    });

    it("a payment stating the 402's URL for one form, sent to another form, gets the 402; the facilitator is not asked", async () => {
      const before = facilitator.calls;
      for (const [madeAt, sentTo] of [
        ['?a=1', '?a=2'],
        ['?b=x%20y&a=2', '?a=2'],
      ]) {
        expect(named.get(madeAt)).not.toBe(named.get(sentTo));
        refusedUrl(await ref.seller.get('query', `/api/query${sentTo}`, paying(named.get(madeAt))));
      }
      expect(facilitator.calls).toBe(before);
    });
  });

  describe('bound, the default: content and other refusals (one server start)', () => {
    const ref = withSeller({});

    it('the content is the same on a repeat at one query and differs at another, and echoes nothing', async () => {
      const at1 = refusedUrl(await ref.seller.get('query', '/api/query?a=1'));
      const at2 = refusedUrl(await ref.seller.get('query', '/api/query?a=2'));
      const first = await ref.seller.get('query', '/api/query?a=1', paying(at1));
      expectPaid(first, at1);
      const again = await ref.seller.get('query', '/api/query?a=1', paying(at1));
      expectPaid(again, at1);
      const other = await ref.seller.get('query', '/api/query?a=2', paying(at2));
      expectPaid(other, at2);
      expect(again.body.content).toBe(first.body.content);
      expect(other.body.content).not.toBe(first.body.content);
      expect(first.body.content).toMatch(/^demo-query-content-[0-9a-f]{8}$/);
    });

    it('a payment with no resource, or one for another path, gets the 402, and the facilitator is not asked', async () => {
      const before = facilitator.calls;
      refusedUrl(await ref.seller.get('query', '/api/query?a=1', paying()));
      refusedUrl(await ref.seller.get('query', '/api/query?a=1', paying(`${ORIGIN}/api/paid?a=1`)));
      expect(facilitator.calls).toBe(before);
    });
  });

  describe('DEMO_QUERY_BINDING=ignore (one server start)', () => {
    const ref = withSeller({ DEMO_QUERY_BINDING: 'ignore' });

    it("a payment stating the 402's URL for ?a=1, sent to ?a=2, is served the content for ?a=2", async () => {
      const at1 = refusedUrl(await ref.seller.get('query', '/api/query?a=1'));
      const at2 = refusedUrl(await ref.seller.get('query', '/api/query?a=2'));
      const before = facilitator.calls;
      const r = await ref.seller.get('query', '/api/query?a=2', paying(at1));
      expectPaid(r, at2);
      expect(r.body.content).not.toBe(contentFor(at1));
      // Verify and settle were both asked.
      expect(facilitator.calls).toBe(before + 2);
    });
  });
});

describe('the public facilitator setting (the route called in this process; nothing is sent)', () => {
  const AT = `${ROUTE_URL}?a=1`;
  let calls = [];

  beforeEach(() => {
    calls = [];
    // The fake fetch is in place before any facilitator setting is set, and stays until all are gone.
    vi.stubGlobal('fetch', async (url) => {
      calls.push(String(url));
      throw new Error('no-network-in-this-test');
    });
    for (const name of ['DEMO_FACILITATOR_URL', 'DEMO_QUERY_BINDING', 'DEMO_SETTLE_ORDER', 'DEMO_FACILITATOR_ERROR']) {
      vi.stubEnv(name, undefined);
    }
    vi.stubEnv('DEMO_ORIGIN', ORIGIN);
    vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('gives 503 with facilitator-not-given and calls nothing, for a matching payment and with the switch on', async () => {
    for (const binding of [undefined, 'ignore']) {
      vi.stubEnv('DEMO_QUERY_BINDING', binding);
      const r = await queryGet(new Request(AT, { headers: paying(AT) }));
      expect([r.status, await r.text(), r.headers.has('payment-required')]).toEqual([
        503,
        '{"refused":"facilitator-not-given"}',
        false,
      ]);
    }
    expect(calls).toEqual([]);
  });

  it('with no payment header it still gives the 402 and calls nothing', async () => {
    const r = await queryGet(new Request(AT));
    expect(r.status).toBe(402);
    expect(calls).toEqual([]);
  });
});
