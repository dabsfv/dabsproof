// sendLines against a bare listener on 127.0.0.1 (port 0, in this test only) that keeps, for each request
// it gets, only the raw header lines it was sent and answers as each test asks. Two values for one header
// must arrive as two lines, in order; every refused URL, header list, timeout or budget must be refused
// with a code before any request reaches the listener. No payment is made: the header values are
// made-up text.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { LINES_HOST, MAX_LINES_BODY_BYTES, type SendLinesInput, sendLines } from '../src/send-lines.js';

const ROUTE = '/lines';
let port = 0;
let seen: { path: string; raw: string[] }[] = [];
let answer: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.writeHead(204).end();
let close: () => Promise<void> = async () => {};

beforeAll(async () => {
  const server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', raw: [...req.rawHeaders] });
    answer(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
});
afterAll(async () => {
  await close();
});
beforeEach(() => {
  seen = [];
  answer = (_req, res) => res.writeHead(204).end();
});

const origin = () => `http://127.0.0.1:${port}`;
const budget = () => new RequestBudget({ requestsPerRoute: 4, burst: 1 });
const send = (o: Partial<SendLinesInput> = {}) =>
  sendLines({ origin: origin(), path: ROUTE, headers: {}, budget: budget(), route: ROUTE, ...o });
/** The values of one header, in the order its lines arrived. */
const linesOf = (raw: string[], name: string) =>
  raw.flatMap((v, i) => (i % 2 === 1 && raw[i - 1]?.toLowerCase() === name ? [v] : []));

describe('sendLines: what arrives', () => {
  it('a list of two values arrives as two lines of that header, in order, and one value as one line', async () => {
    const r = await send({ headers: { 'payment-signature': ['first-value', 'second-value'], 'x-other': 'one' } });
    expect(r.ok).toBe(true);
    expect(seen.length).toBe(1);
    expect(linesOf(seen[0]?.raw ?? [], 'payment-signature')).toEqual(['first-value', 'second-value']);
    expect(linesOf(seen[0]?.raw ?? [], 'x-other')).toEqual(['one']);
    expect(seen[0]?.path).toBe(ROUTE);
  });

  it('the order of the list is kept', async () => {
    await send({ headers: { 'payment-signature': ['b-value', 'a-value', 'c-value'] } });
    expect(linesOf(seen[0]?.raw ?? [], 'payment-signature')).toEqual(['b-value', 'a-value', 'c-value']);
  });

  it('only a GET, to the path given, with no host header of the caller', async () => {
    let method = '';
    answer = (req, res) => {
      method = req.method ?? '';
      res.writeHead(204).end();
    };
    await send({ path: '/lines?item=1' });
    expect(method).toBe('GET');
    expect(seen[0]?.path).toBe('/lines?item=1');
    expect(linesOf(seen[0]?.raw ?? [], 'host')).toEqual([`127.0.0.1:${port}`]);
  });

  it('resolves to the status, the reply headers and only the digest and length of the body', async () => {
    const text = '{"content":"made-up"}';
    answer = (_req, res) => res.writeHead(200, { 'content-type': 'application/json', 'x-twice': ['a', 'b'] }).end(text);
    const r = await send();
    expect(r).toEqual({
      ok: true,
      status: 200,
      headers: expect.objectContaining({ 'content-type': 'application/json', 'x-twice': 'a, b' }),
      bodySha256: createHash('sha256').update(text).digest('hex'),
      bodyLength: Buffer.byteLength(text),
    });
    expect(Object.keys(r).sort()).toEqual(['bodyLength', 'bodySha256', 'headers', 'ok', 'status']);
    expect(JSON.stringify(r).includes('made-up')).toBe(false);
  });

  it('takes one slot of the caller budget under the route, and releases it', async () => {
    const b = budget();
    await send({ budget: b });
    expect(b.sent(ROUTE)).toBe(1);
    const again = b.begin(ROUTE);
    expect(again.ok).toBe(true);
  });
});

describe('sendLines: refused before anything is sent', () => {
  it.each([
    { name: 'https', url: () => `https://127.0.0.1:${port}` },
    { name: 'localhost', url: () => `http://localhost:${port}` },
    { name: '[::1]', url: () => `http://[::1]:${port}` },
    { name: 'another loopback address', url: () => `http://127.0.0.2:${port}` },
    { name: 'a short loopback form', url: () => `http://127.1:${port}` },
    { name: 'a host name', url: () => `http://example.invalid:${port}` },
    { name: 'a user name and password', url: () => `http://user:pw@127.0.0.1:${port}` },
    { name: 'a user name only', url: () => `http://user@127.0.0.1:${port}` },
    { name: 'no port', url: () => 'http://127.0.0.1' },
    { name: 'a path in the origin', url: () => `http://127.0.0.1:${port}/lines` },
    { name: 'upper-case scheme', url: () => `HTTP://127.0.0.1:${port}` },
    { name: 'not text', url: () => 7 },
    { name: 'a URL object', url: () => new URL(`http://127.0.0.1:${port}`) },
  ])('$name: target-not-allowed, no request, no slot', async ({ url }) => {
    const b = budget();
    expect(await send({ origin: url(), budget: b })).toEqual({ ok: false, code: 'target-not-allowed' });
    expect(seen).toEqual([]);
    expect(b.sent()).toBe(0);
  });

  it.each([
    { name: 'no leading slash', path: 'lines' },
    { name: 'a double slash', path: '//lines' },
    { name: 'an @', path: '/a@b' },
    { name: 'a space', path: '/a b' },
    { name: 'a hash', path: '/a#b' },
    { name: 'not text', path: 1 },
  ])('a path with $name: path-invalid, no request', async ({ path }) => {
    expect(await send({ path })).toEqual({ ok: false, code: 'path-invalid' });
    expect(seen).toEqual([]);
  });

  it.each([
    { name: 'a line break in a value', headers: { 'x-a': 'one\r\nx-b: two' } },
    { name: 'a line break in a list item', headers: { 'x-a': ['one', 'two\nthree'] } },
    { name: 'an upper-case name', headers: { 'X-A': 'one' } },
    { name: 'a host header', headers: { host: 'example.invalid' } },
    { name: 'an empty list', headers: { 'x-a': [] } },
    { name: 'a number', headers: { 'x-a': 1 } },
    { name: 'a list with a number', headers: { 'x-a': ['one', 2] } },
    { name: 'a name with a space', headers: { 'x a': 'one' } },
    { name: 'not an object', headers: 'x-a: one' },
    { name: 'a list', headers: [['x-a', 'one']] },
    { name: 'null', headers: null },
  ])('headers with $name: header-invalid, no request', async ({ headers }) => {
    expect(await send({ headers })).toEqual({ ok: false, code: 'header-invalid' });
    expect(seen).toEqual([]);
  });

  it.each([0, -1, 1.5, 30_001, '50'])('a timeout of %j: timeout-invalid, no request', async (timeoutMs) => {
    expect(await send({ timeoutMs })).toEqual({ ok: false, code: 'timeout-invalid' });
    expect(seen).toEqual([]);
  });

  it('no budget: budget-invalid; a used-up budget: route-request-limit; no request either way', async () => {
    expect(await send({ budget: null })).toEqual({ ok: false, code: 'budget-invalid' });
    expect(await send({ route: 7 })).toEqual({ ok: false, code: 'budget-invalid' });
    const b = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
    expect(b.begin(ROUTE).ok).toBe(true);
    expect(await send({ budget: b })).toEqual({ ok: false, code: 'route-request-limit' });
    expect(seen).toEqual([]);
  });
});

describe('sendLines: replies it does not take', () => {
  it('a redirect on the same host is not followed', async () => {
    answer = (_req, res) => res.writeHead(302, { location: '/elsewhere' }).end();
    expect(await send()).toEqual({ ok: false, code: 'redirect-not-followed' });
    expect(seen.length).toBe(1);
  });

  it('a redirect to another host is not followed', async () => {
    answer = (_req, res) => res.writeHead(301, { location: 'http://example.invalid/' }).end();
    expect(await send()).toEqual({ ok: false, code: 'redirect-off-host' });
    expect(seen.length).toBe(1);
  });

  it('a 3xx with no location is an ordinary reply', async () => {
    answer = (_req, res) => res.writeHead(304).end();
    const r = await send();
    expect(r.ok && r.status).toBe(304);
  });

  it('a body past the cap: body-too-large, nothing kept', async () => {
    answer = (_req, res) => {
      res.writeHead(200);
      res.end(Buffer.alloc(MAX_LINES_BODY_BYTES + 1, 0x61));
    };
    expect(await send()).toEqual({ ok: false, code: 'body-too-large' });
  });

  it('a server that never answers: request-failed after the timeout', async () => {
    answer = () => {
      // Never answers.
    };
    expect(await send({ timeoutMs: 50 })).toEqual({ ok: false, code: 'request-failed' });
  });

  it('a closed port: request-failed', async () => {
    const other = createServer();
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const closedPort = (other.address() as AddressInfo).port;
    await new Promise<void>((r) => other.close(() => r()));
    expect(await send({ origin: `http://127.0.0.1:${closedPort}` })).toEqual({ ok: false, code: 'request-failed' });
  });

  it('never rejects, whatever the input', async () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error('stand-in');
        },
      },
    );
    for (const v of [null, undefined, 7, throwing, { origin: throwing }]) {
      const r = await sendLines(v as unknown as SendLinesInput);
      expect(r.ok).toBe(false);
    }
    expect(seen).toEqual([]);
  });

  it('the one host is the literal 127.0.0.1', () => {
    expect(LINES_HOST).toBe('127.0.0.1');
  });
});
