// unpaidGet on its own, against a fake seller on 127.0.0.1 (port 0, in this test only) that answers
// each request by its place in a sequence of modes. Digests are worked out here from the text the fake
// sends, at run time; no 64-hex value is written in this file.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { createRunContext } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { replyFacts, unpaidGet } from '../src/unpaid-get.js';

const ROUTE = '/api/paid';
const TEXT = '{"content":"demo-paid-content"}';
const SECRET = 'cache-secret-value-123';

type Mode = 'refuse' | 'ok' | 'long' | 'secret' | 'reset';
interface Seller {
  port: number;
  hits: number;
  headers: Record<string, unknown>[];
  close: () => Promise<void>;
}

// fake seller begins
async function startSeller(sequence: readonly Mode[]): Promise<Seller> {
  const s: Seller = { port: 0, hits: 0, headers: [], close: async () => {} };
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const mode = sequence[s.hits] ?? sequence.at(-1) ?? 'refuse';
    s.hits += 1;
    s.headers.push({ ...req.headers });
    if (mode === 'reset') return req.socket.destroy();
    if (mode === 'refuse') return res.writeHead(402, { 'Cache-Control': 'no-store' }).end('{}');
    const cache =
      mode === 'long'
        ? `private, ${'max-age=1, '.repeat(30)}no-store`
        : mode === 'secret'
          ? `private, ${SECRET}`
          : 'private, no-store';
    return res.writeHead(200, { 'content-type': 'application/json', 'Cache-Control': cache }).end(TEXT);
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
// fake seller ends

async function withSeller(sequence: readonly Mode[], fn: (s: Seller) => Promise<void>) {
  const seller = await startSeller(sequence);
  try {
    await fn(seller);
  } finally {
    await seller.close();
  }
}
const inputFor = (s: Seller, o: Record<string, unknown> = {}) => ({
  target: { origin: `http://127.0.0.1:${s.port}` },
  budget: new RequestBudget({ requestsPerRoute: 6, burst: 1 }),
  route: ROUTE,
  path: ROUTE,
  ctx: createRunContext(),
  ...o,
});
const KEYS = ['sent', 'status', 'cacheControl', 'cacheUnreadable', 'bodySha256', 'bodyLength'];

describe('unpaidGet', () => {
  it('a 402 reply: sent, status 402, its Cache-Control kept', async () => {
    await withSeller(['refuse'], async (s) => {
      const r = await unpaidGet(inputFor(s));
      expect(r).toMatchObject({ sent: true, status: 402, cacheControl: 'no-store', cacheUnreadable: false });
      expect(r.bodyLength).toBe(2);
      expect(s.hits).toBe(1);
    });
  });

  it('a 200 reply: the digest and length of the text sent, worked out here; Cache-Control kept', async () => {
    await withSeller(['ok'], async (s) => {
      const r = await unpaidGet(inputFor(s));
      const digest = createHash('sha256').update(TEXT).digest('hex');
      expect(r).toEqual({
        sent: true,
        status: 200,
        cacheControl: 'private, no-store',
        cacheUnreadable: false,
        bodySha256: digest,
        bodyLength: TEXT.length,
      });
    });
  });

  it('a Cache-Control value over the kept length: cacheUnreadable true, value null', async () => {
    await withSeller(['long'], async (s) => {
      const r = await unpaidGet(inputFor(s));
      expect([r.status, r.cacheControl, r.cacheUnreadable]).toEqual([200, null, true]);
    });
  });

  it('a Cache-Control value holding a registered secret: cacheUnreadable true, value null', async () => {
    await withSeller(['secret'], async (s) => {
      const ctx = createRunContext();
      expect(ctx.registerSecret(SECRET)).toBe(true);
      const r = await unpaidGet(inputFor(s, { ctx }));
      expect([r.status, r.cacheControl, r.cacheUnreadable]).toEqual([200, null, true]);
    });
  });

  it('a refused send (route budget used up): sent false, nothing reaches the seller', async () => {
    await withSeller(['ok'], async (s) => {
      const budget = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
      const used = budget.begin(ROUTE);
      if (used.ok) used.release();
      const r = await unpaidGet(inputFor(s, { budget }));
      expect(r).toEqual({
        sent: false,
        status: null,
        cacheControl: null,
        cacheUnreadable: false,
        bodySha256: null,
        bodyLength: null,
      });
      expect(s.hits).toBe(0);
    });
  });

  it('a failed send (connection reset): sent true, status null, nothing else', async () => {
    await withSeller(['reset'], async (s) => {
      const r = await unpaidGet(inputFor(s));
      expect([r.sent, r.status, r.cacheControl, r.bodySha256]).toEqual([true, null, null, null]);
      expect(s.hits).toBe(1);
    });
  });

  it.each([
    { name: 'a non-loopback target', o: { target: { origin: 'http://localhost:1' } } },
    { name: 'no context', o: { ctx: null } },
    { name: 'no budget', o: { budget: {} } },
    { name: 'a route without a slash', o: { route: 'api/paid' } },
  ])('input with $name: sent false, nothing reaches the seller', async ({ o }) => {
    await withSeller(['ok'], async (s) => {
      const r = await unpaidGet(inputFor(s, o));
      expect([r.sent, r.status]).toEqual([false, null]);
      expect(s.hits).toBe(0);
    });
  });

  it('no payment header and no header of ours is sent; the result has only the six facts and no bytes', async () => {
    await withSeller(['ok'], async (s) => {
      const r = await unpaidGet(inputFor(s));
      const [sentHeaders] = s.headers;
      const names = Object.keys(sentHeaders ?? {});
      expect(names.some((n) => n.startsWith('payment') || n.startsWith('x-'))).toBe(false);
      expect(Object.keys(r)).toEqual(KEYS);
      expect(Object.values(r).some((v) => v instanceof Uint8Array)).toBe(false);
      const text = `${JSON.stringify(r)} ${inspect(r)}`;
      expect(text.includes('demo-paid-content')).toBe(false);
      expect(Object.isFrozen(r)).toBe(true);
    });
  });

  it('replyFacts(null) gives no facts', () => {
    expect(replyFacts(null)).toEqual({
      status: null,
      cacheControl: null,
      cacheUnreadable: false,
      bodySha256: null,
      bodyLength: null,
    });
  });
});
