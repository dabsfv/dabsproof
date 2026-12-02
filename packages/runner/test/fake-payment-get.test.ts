// fakePaymentGet against a fake seller on 127.0.0.1 (port 0, in this test only) that answers the request
// without payment and the one with the fake payment as each test chooses, and keeps what it received so
// the test can look at the fake. The fake is unsigned base64 JSON made by the helper; no key is used.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { createRunContext } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { FAKE_AMOUNT, FAKE_RECIPIENT, fakePaymentGet } from '../src/fake-payment-get.js';

const ROUTE = '/api/paid';
const TERMS = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');
const PAID_TEXT = '{"content":"demo-paid-content"}';

type Unpaid = 'terms' | 'ok' | 'no-terms' | 'bad-terms';
type Fake = 'refuse' | 'serve' | 'reset';
interface Seller {
  port: number;
  log: [string, 'none' | 'fake'][];
  fakes: string[];
  close: () => Promise<void>;
}

async function startSeller(unpaid: Unpaid, fake: Fake): Promise<Seller> {
  const s: Seller = { port: 0, log: [], fakes: [], close: async () => {} };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.log.push([req.url ?? '/', 'none']);
      if (unpaid === 'ok') return res.writeHead(200, { 'content-type': 'application/json' }).end(PAID_TEXT);
      const required = { x402Version: 2, resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` }, accepts: [TERMS] };
      const head: Record<string, string> = { 'content-type': 'application/json' };
      if (unpaid === 'terms') head['PAYMENT-REQUIRED'] = b64(required);
      if (unpaid === 'bad-terms') head['PAYMENT-REQUIRED'] = b64({ x402Version: 2, accepts: [{ scheme: 'exact' }] });
      return res.writeHead(402, head).end(JSON.stringify(required));
    }
    s.log.push([req.url ?? '/', 'fake']);
    s.fakes.push(header);
    if (fake === 'reset') return req.socket.destroy();
    if (fake === 'refuse') return res.writeHead(402).end('{}');
    return res.writeHead(200, { 'content-type': 'application/json' }).end(PAID_TEXT);
  };
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.port = (server.address() as AddressInfo).port;
  s.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return s;
}

async function withSeller(
  unpaid: Unpaid,
  fake: Fake,
  fn: (s: Seller, input: Parameters<typeof fakePaymentGet>[0], budget: RequestBudget) => Promise<void>,
) {
  const seller = await startSeller(unpaid, fake);
  try {
    const budget = new RequestBudget({ requestsPerRoute: 8, burst: 1 });
    await fn(
      seller,
      {
        target: { origin: `http://127.0.0.1:${seller.port}` },
        budget,
        route: ROUTE,
        path: ROUTE,
        ctx: createRunContext(),
      },
      budget,
    );
  } finally {
    await seller.close();
  }
}
const FIELDS = ['bodyLength', 'bodySha256', 'sent', 'status', 'unpaidSent', 'unpaidStatus'];

describe('fakePaymentGet', () => {
  it('a 402 with terms, then a 402 to the fake: both sent, both statuses, the 402 body digest', async () => {
    await withSeller('terms', 'refuse', async (seller, input) => {
      const r = await fakePaymentGet(input);
      expect(r).toEqual({
        unpaidSent: true,
        unpaidStatus: 402,
        sent: true,
        status: 402,
        bodySha256: createHash('sha256').update('{}').digest('hex'),
        bodyLength: 2,
      });
      expect(seller.log).toEqual([
        [ROUTE, 'none'],
        [ROUTE, 'fake'],
      ]);
    });
  });

  it('the fake is served: 200, with the digest and length of the paid body', async () => {
    await withSeller('terms', 'serve', async (_seller, input) => {
      const r = await fakePaymentGet(input);
      expect([r.status, r.bodySha256, r.bodyLength]).toEqual([
        200,
        createHash('sha256').update(PAID_TEXT).digest('hex'),
        PAID_TEXT.length,
      ]);
    });
  });

  it('the fake the seller sees is unsigned, names the wrong recipient and amount, and carries the terms network and asset', async () => {
    await withSeller('terms', 'refuse', async (seller, input) => {
      await fakePaymentGet(input);
      expect(seller.fakes.length).toBe(1);
      const fake = JSON.parse(Buffer.from(seller.fakes[0] as string, 'base64').toString('utf8'));
      expect(fake).toEqual({
        x402Version: 2,
        accepted: {
          scheme: 'exact',
          network: TERMS.network,
          asset: TERMS.asset,
          amount: '1',
          payTo: FAKE_RECIPIENT,
          maxTimeoutSeconds: 300,
        },
        payload: { authorization: { to: FAKE_RECIPIENT, value: '1' } },
      });
      expect([FAKE_AMOUNT, FAKE_RECIPIENT]).toEqual(['1', `0x${'0'.repeat(38)}01`]);
      expect(JSON.stringify(fake)).not.toMatch(/signature|nonce|from/);
    });
  });

  it.each([
    { name: 'not a 402', unpaid: 'ok' as Unpaid, status: 200 },
    { name: 'a 402 with no terms', unpaid: 'no-terms' as Unpaid, status: 402 },
    { name: 'a 402 with terms of the wrong shape', unpaid: 'bad-terms' as Unpaid, status: 402 },
  ])('the request without payment gets $name: the fake is not sent', async ({ unpaid, status }) => {
    await withSeller(unpaid, 'serve', async (seller, input) => {
      const r = await fakePaymentGet(input);
      expect(r).toEqual({
        unpaidSent: true,
        unpaidStatus: status,
        sent: false,
        status: null,
        bodySha256: null,
        bodyLength: null,
      });
      expect(seller.log).toEqual([[ROUTE, 'none']]);
    });
  });

  it('both requests are counted under the route in the budget', async () => {
    await withSeller('terms', 'refuse', async (_seller, input) => {
      const budget = new RequestBudget({ requestsPerRoute: 2, burst: 1 });
      await fakePaymentGet({ ...input, budget });
      expect(budget.begin(ROUTE).ok).toBe(false);
      expect(budget.begin('/api/other').ok).toBe(true);
    });
  });

  it('no slot left for the second request: the fake is not sent', async () => {
    await withSeller('terms', 'serve', async (seller, input) => {
      const budget = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
      const r = await fakePaymentGet({ ...input, budget });
      expect([r.unpaidSent, r.unpaidStatus, r.sent, r.status]).toEqual([true, 402, false, null]);
      expect(seller.log).toEqual([[ROUTE, 'none']]);
    });
  });

  it('the seller drops the connection on the fake: sent, with no status', async () => {
    await withSeller('terms', 'reset', async (_seller, input) => {
      const r = await fakePaymentGet(input);
      expect([r.unpaidStatus, r.sent, r.status, r.bodySha256]).toEqual([402, true, null, null]);
    });
  });

  it('bad input sends nothing; results hold only the fixed fields, frozen, and never the fake header', async () => {
    const none = await fakePaymentGet({
      target: { origin: 'http://localhost:1' },
      budget: null,
      route: ROUTE,
      path: ROUTE,
      ctx: null,
    });
    expect(none).toEqual({
      unpaidSent: false,
      unpaidStatus: null,
      sent: false,
      status: null,
      bodySha256: null,
      bodyLength: null,
    });
    await withSeller('terms', 'serve', async (seller, input) => {
      const errors: string[] = [];
      let r: unknown;
      try {
        r = await fakePaymentGet(input);
      } catch (e) {
        errors.push(String(e));
      }
      expect(errors).toEqual([]);
      expect(Object.keys(r as object).sort()).toEqual(FIELDS);
      expect(Object.isFrozen(r)).toBe(true);
      const header = seller.fakes[0] as string;
      for (const text of [JSON.stringify(r), String(r), inspect(r, { depth: 6 })])
        expect(text.includes(header)).toBe(false);
    });
  });
});
