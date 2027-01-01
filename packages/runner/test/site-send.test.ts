// The outside sender, against a real HTTPS server on 127.0.0.1 with a throwaway certificate made in memory.
// The host name is made up and is never looked up. A guard refuses any connection to anywhere else, and
// every test ends by checking what was asked for.
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type AddressInfo, createServer as createTcpServer, type Server, type Socket } from 'node:net';
import { rootCertificates } from 'node:tls';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunBudget, type SendPermit } from '../src/run-budget.js';
import { type SitePayment, sealPayment } from '../src/site-payment.js';
import { isStopStatus, MAX_PAGE_BYTES, type SendVia, type SiteAsk, sendSiteGetVia } from '../src/site-send.js';
import { type LocalHttps, loopbackOnly, startLocalHttps, type Throwaway, throwawayCertificate } from './local-https.js';

const HOST = 'staging.example.com';
const PATH = '/api/paid';
const AGENT = 'made-up-check/1';
const GOOD = throwawayCertificate(HOST);

let asked: string[];
let closers: (() => Promise<void>)[];
beforeEach(() => {
  closers = [];
  asked = loopbackOnly();
});
afterEach(async () => {
  for (const close of closers) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
async function serve(handler: Handler, certificate: Throwaway = GOOD, options = {}): Promise<LocalHttps> {
  const server = await startLocalHttps(certificate, handler, options);
  closers.push(server.close);
  return server;
}
/** A plain TCP server, for a site that does not speak TLS. */
async function serveTcp(onSocket: (socket: Socket) => void): Promise<number> {
  const sockets: Socket[] = [];
  const server: Server = createTcpServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {});
    onSocket(socket);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closers.push(
    () =>
      new Promise((done) => {
        server.close(() => done());
        for (const socket of sockets) socket.destroy();
      }),
  );
  return (server.address() as AddressInfo).port;
}

const newBudget = () => new RunBudget([PATH, '/other'], { requests: 100, burstAllowed: true });
/** One request through a budget, as the gate will make it. */
async function get(port: number, ask: Partial<SiteAsk> = {}, via: Partial<SendVia> = {}, budget = newBudget()) {
  const sent = await budget.send(PATH, (permit) =>
    sendSiteGetVia(
      {
        host: HOST,
        address: '127.0.0.1',
        path: PATH,
        purpose: 'page',
        userAgent: AGENT,
        permit,
        signal: new AbortController().signal,
        ...ask,
      },
      { port, ca: [GOOD.cert], totalMs: 5000, idleMs: 2000, ...via },
    ),
  );
  if (!sent.ok) throw new Error(sent.code);
  return sent.value;
}
const failed = (code: string) => ({ ok: false, code });
const ok: Handler = (_req, res) => void res.end('hello');

describe('one GET to the checked address', () => {
  it('keeps the real host name for the server name and Host, and sends exactly these headers', async () => {
    const server = await serve(ok);
    const reply = await get(server.port);
    expect(reply).toMatchObject({ ok: true, status: 200 });
    expect(reply.ok && Buffer.from(reply.body).toString()).toBe('hello');
    await get(server.port, { purpose: 'proof' });
    const headers = ['Accept-Encoding: identity', 'Accept: */*', 'Connection: close', `Host: ${HOST}`];
    const agent = `User-Agent: ${AGENT}`;
    const same = { method: 'GET', url: PATH, serverName: HOST, resumed: false };
    expect(server.seen).toEqual([
      { ...same, headers: [...headers, agent].sort() },
      { ...same, headers: [...headers, agent, 'Cache-Control: no-cache'].sort() },
    ]);
    // The made-up host was never looked up, and each request had a connection of its own.
    expect([asked, server.connections()]).toEqual([['127.0.0.1', '127.0.0.1'], 2]);
  });
  it('sends nothing if the connected address is not the checked one', async () => {
    // An IP address as the host skips the lookup, so this connects to another address than the one checked.
    const certificate = throwawayCertificate('127.0.0.1');
    const server = await serve(ok, certificate);
    const ask = { host: '127.0.0.1', address: '127.0.0.9' };
    expect(await get(server.port, ask, { ca: [certificate.cert] })).toEqual(failed('site-connection'));
    expect([server.connections(), server.seen]).toEqual([1, []]);
  });
  it('gives back no cookie, and sends none on the next request', async () => {
    const server = await serve((_req, res) => void res.setHeader('Set-Cookie', ['a=1', 'b=2']).end());
    const reply = await get(server.port);
    await get(server.port);
    expect(reply.ok && Object.keys(reply.headers).includes('set-cookie')).toBe(false);
    expect(server.seen.flatMap((s) => s.headers).filter((h) => /cookie/i.test(h))).toEqual([]);
  });
});

describe('certificates', () => {
  it.each<[string, Throwaway]>([
    ['for another host', throwawayCertificate('other.example.com')],
    ['expired', throwawayCertificate(HOST, -3, -1)],
    ['not valid yet', throwawayCertificate(HOST, 1, 3)],
  ])('a certificate that is trusted but %s: no request is sent', async (_name, certificate) => {
    const server = await serve(ok, certificate);
    expect(await get(server.port, {}, { ca: [certificate.cert] })).toEqual(failed('site-certificate'));
    expect([server.connections(), server.seen]).toEqual([1, []]);
  });
  it('a certificate that is not trusted: no request is sent, even if Node is told to allow it', async () => {
    const server = await serve(ok);
    const others = [[throwawayCertificate(HOST).cert], rootCertificates];
    for (const ca of others) expect(await get(server.port, {}, { ca })).toEqual(failed('site-certificate'));
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    for (const ca of others) expect(await get(server.port, {}, { ca })).toEqual(failed('site-certificate'));
    expect([server.connections(), server.seen]).toEqual([4, []]);
  });
  it('old TLS, and a server with no TLS at all, are refused', async () => {
    const old = await serve(ok, GOOD, { minVersion: 'TLSv1', maxVersion: 'TLSv1.1', ciphers: 'DEFAULT@SECLEVEL=0' });
    expect([await get(old.port), old.seen]).toEqual([failed('site-certificate'), []]);
    const received: string[] = [];
    const plain = await serveTcp((socket) => {
      socket.on('data', (d) => {
        received.push(d.toString('latin1'));
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi');
      });
    });
    expect(await get(plain)).toEqual(failed('site-certificate'));
    expect(received.join('').includes(PATH)).toBe(false);
  });
});

describe('replies', () => {
  it.each([301, 302, 303, 304, 307, 308])('a %i is given back, never followed', async (status) => {
    const server = await serve((_req, res) => void res.writeHead(status, { Location: '/elsewhere' }).end());
    expect(await get(server.port)).toMatchObject({ ok: true, status, headers: { location: '/elsewhere' } });
    expect(server.seen.map((s) => s.url)).toEqual([PATH]);
  });
  it('knows which statuses end a run', () => {
    const all = [200, 204, 300, 302, 304, 399, 400, 401, 402, 403, 404, 407, 409, 429, 499, 500, 503, 599];
    expect(all.filter(isStopStatus)).toEqual([300, 302, 304, 399, 401, 407, 429, 500, 503, 599]);
  });
  it('does not read the body of a reply that ends the run, or of a proof that is not a 200', async () => {
    let status = 0;
    // The body never ends, so waiting for it would time out.
    const server = await serve((_req, res) => void res.writeHead(status).write('x'.repeat(5000)));
    for (status of [401, 429, 500]) {
      expect(await get(server.port)).toMatchObject({ ok: true, status, body: new Uint8Array(0) });
    }
    for (status of [403, 404]) {
      const reply = await get(server.port, { purpose: 'proof' });
      expect(reply).toMatchObject({ ok: true, status, body: new Uint8Array(0) });
    }
  });
  it('reads up to 1 MiB for a page and 256 bytes for a proof, and stops at one byte more', async () => {
    let size = 0;
    const server = await serve((_req, res) => void res.end(Buffer.alloc(size, 120)));
    for (const [purpose, max] of [['page', MAX_PAGE_BYTES] as const, ['proof', 256] as const]) {
      size = max;
      const reply = await get(server.port, { purpose });
      expect(reply.ok && reply.body.byteLength).toBe(max);
      size = max + 1;
      expect(await get(server.port, { purpose })).toEqual(failed('site-reply-too-large'));
    }
  });
  it('a compressed reply is not unpacked', async () => {
    const packed = gzipSync('hello');
    const server = await serve((_req, res) => void res.setHeader('Content-Encoding', 'gzip').end(packed));
    const reply = await get(server.port);
    expect(reply).toMatchObject({ ok: true, headers: { 'content-encoding': 'gzip' } });
    expect(reply.ok && Buffer.from(reply.body).equals(packed)).toBe(true);
  });
  it('over-long headers, and a switch to another protocol, are refused', async () => {
    const long = await serve((_req, res) => void res.setHeader('X-Long', 'x'.repeat(17_000)).end());
    expect(await get(long.port)).toEqual(failed('site-connection'));
    const upgrade = await serve((req) => {
      req.socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: made-up\r\nConnection: Upgrade\r\n\r\n');
    });
    expect(await get(upgrade.port)).toEqual(failed('site-connection'));
  });
});

describe('time limits and dropped connections', () => {
  it('a server that never finishes connecting hits the idle limit', async () => {
    const port = await serveTcp(() => {});
    expect(await get(port, {}, { idleMs: 100 })).toEqual(failed('site-timeout'));
  });
  it('the first byte may take longer than the idle limit, but not longer than the total', async () => {
    const slow = await serve((_req, res) => void setTimeout(() => res.end('hello'), 600));
    expect(await get(slow.port, {}, { idleMs: 300 })).toMatchObject({ ok: true, status: 200 });
    const silent = await serve(() => {});
    expect(await get(silent.port, {}, { totalMs: 400 })).toEqual(failed('site-timeout'));
  });
  it('a body that stalls hits the idle limit, and one that drips hits the total', async () => {
    const stalls = await serve((_req, res) => void res.write('x'));
    expect(await get(stalls.port, {}, { idleMs: 300 })).toEqual(failed('site-timeout'));
    const drips = await serve((_req, res) => {
      const timer = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(timer));
    });
    expect(await get(drips.port, {}, { totalMs: 800, idleMs: 600 })).toEqual(failed('site-timeout'));
  });
  it('a connection that drops is not tried again', async () => {
    const early = await serve((req) => void req.socket.destroy());
    const late = await serve((req, res) => {
      res.writeHead(200, { 'Content-Length': '100' });
      res.write('x', () => req.socket.destroy());
    });
    for (const server of [early, late]) {
      expect(await get(server.port)).toEqual(failed('site-connection'));
      expect([server.connections(), server.seen.length]).toEqual([1, 1]);
    }
    const closed = await serve(ok);
    await closed.close();
    expect(await get(closed.port)).toEqual(failed('site-connection'));
  });
});

describe('permits and cancelling', () => {
  it('opens nothing without a permit, with a made-up one, or with one for another route', async () => {
    const server = await serve(ok);
    for (const permit of [undefined, {}, Object.freeze({ kind: 'send-permit' })]) {
      expect(await get(server.port, { permit: permit as SendPermit })).toEqual(failed('no-permit'));
    }
    expect(await get(server.port, { path: '/other' })).toEqual(failed('no-permit'));
    expect([server.connections(), asked]).toEqual([0, []]);
  });
  it('one permit gives one request', async () => {
    const server = await serve(ok);
    await newBudget().send(PATH, async (permit) => {
      expect(await get(server.port, { permit })).toMatchObject({ ok: true });
      expect(await get(server.port, { permit })).toEqual(failed('no-permit'));
    });
    expect(server.seen.length).toBe(1);
  });
  it('cancelling one request leaves another alone, and both still count', async () => {
    const waiting: ServerResponse[] = [];
    const server = await serve((_req, res) => void waiting.push(res));
    const budget = newBudget();
    const first = new AbortController();
    const one = get(server.port, { signal: first.signal }, {}, budget);
    const two = get(server.port, {}, {}, budget);
    await vi.waitFor(() => expect(waiting.length).toBe(2));
    first.abort();
    expect(await one).toEqual(failed('site-cancelled'));
    for (const res of waiting) res.end('hello');
    expect(await two).toMatchObject({ ok: true, status: 200 });
    expect(budget.sent(PATH)).toBe(2);
  });
  it('a request cancelled before it starts opens nothing', async () => {
    const server = await serve(ok);
    expect(await get(server.port, { signal: AbortSignal.abort() })).toEqual(failed('site-cancelled'));
    expect(server.connections()).toBe(0);
  });
  it('a path or agent that Node refuses gives a code, not an error', async () => {
    const server = await serve(ok);
    expect(await get(server.port, { userAgent: 'a\r\nX-Extra: 1' })).toEqual(failed('site-connection'));
    expect(server.connections()).toBe(0);
  });
});

describe('a sealed payment', () => {
  // Made-up text as base64: nothing here is signed.
  const VALUE = btoa('{"made-up":"payment"}');
  const seal = (copies = 1, host = HOST, path = PATH): SitePayment => {
    const payment = sealPayment(VALUE, host, path, copies);
    if (payment === null) throw new Error('not sealed');
    return payment;
  };
  const UNPAID = ['Accept-Encoding: identity', 'Accept: */*', 'Connection: close', `Host: ${HOST}`];
  const PAID = [...UNPAID, `User-Agent: ${AGENT}`, `PAYMENT-SIGNATURE: ${VALUE}`].sort();

  it('adds its one header and no other, and the next request has none', async () => {
    const server = await serve(ok);
    expect(await get(server.port, { payment: seal() })).toMatchObject({ ok: true, status: 200 });
    await get(server.port);
    expect(server.seen.map((s) => s.headers)).toEqual([PAID, [...UNPAID, `User-Agent: ${AGENT}`].sort()]);
  });
  it('goes out as many times as it was sealed for, then no connection is opened', async () => {
    const server = await serve(ok);
    const payment = seal(2);
    const replies = [];
    for (let i = 0; i < 3; i++) replies.push(await get(server.port, { payment }));
    expect(replies.map((r) => r.ok)).toEqual([true, true, false]);
    expect([replies[2], server.connections()]).toEqual([failed('no-payment'), 2]);
  });
  it.each<[string, () => unknown]>([
    ['sealed for another host', () => seal(1, 'other.example.com')],
    ['sealed for another path', () => seal(1, HOST, '/other')],
    ['that is a copy', () => ({ ...seal() })],
    ['that is hand-made', () => ({ kind: 'site-payment' })],
    ['that is an object of headers', () => ({ Cookie: 'a=1', 'PAYMENT-SIGNATURE': VALUE })],
    ['that is text', () => VALUE],
    ['that is null', () => null],
  ])('a payment %s: no connection is opened, and it is not sent without one', async (_name, make) => {
    const server = await serve(ok);
    expect(await get(server.port, { payment: make() as SitePayment })).toEqual(failed('no-payment'));
    expect([server.connections(), asked]).toEqual([0, []]);
  });
  it('never goes with a proof request', async () => {
    const server = await serve(ok);
    expect(await get(server.port, { purpose: 'proof', payment: seal() })).toEqual(failed('no-payment'));
    expect(server.connections()).toBe(0);
  });
  it('is not opened without a permit', async () => {
    const server = await serve(ok);
    const payment = seal();
    const permit = Object.freeze({ kind: 'send-permit' }) as SendPermit;
    expect(await get(server.port, { payment, permit })).toEqual(failed('no-permit'));
    // Its one copy is still there.
    expect(await get(server.port, { payment })).toMatchObject({ ok: true });
  });
  it('a caller cannot add a header by any other field', async () => {
    const server = await serve(ok);
    const extra = { headers: { Cookie: 'a=1' }, paid: { 'X-Extra': '1' }, Cookie: 'a=1', auth: 'a:b', method: 'POST' };
    await get(server.port, { ...extra, payment: seal() } as Partial<SiteAsk>);
    await get(server.port, extra as Partial<SiteAsk>);
    expect(server.seen.map((s) => [s.method, s.headers])).toEqual([
      ['GET', PAID],
      ['GET', [...UNPAID, `User-Agent: ${AGENT}`].sort()],
    ]);
  });
  it('does not leave if the certificate or the connected address is wrong', async () => {
    const server = await serve(ok, throwawayCertificate('other.example.com'));
    expect(await get(server.port, { payment: seal() })).toEqual(failed('site-certificate'));
    const certificate = throwawayCertificate('127.0.0.1');
    const elsewhere = await serve(ok, certificate);
    const ask = { host: '127.0.0.1', address: '127.0.0.9', payment: seal(1, '127.0.0.1') };
    expect(await get(elsewhere.port, ask, { ca: [certificate.cert] })).toEqual(failed('site-connection'));
    expect([server.seen, elsewhere.seen]).toEqual([[], []]);
  });
  it('does not follow a redirect', async () => {
    const server = await serve((_req, res) => void res.writeHead(307, { Location: '/elsewhere' }).end());
    expect(await get(server.port, { payment: seal(2) })).toMatchObject({ ok: true, status: 307 });
    expect(server.seen.map((s) => s.url)).toEqual([PATH]);
  });
  it('is never in a failure, and the sender prints nothing', async () => {
    const out: unknown[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((text) => out.push(text) > 0);
    }
    const server = await serve((req) => void req.socket.destroy());
    const results = [await get(server.port, { payment: seal() }), await get(1, { payment: seal() })];
    expect(results).toEqual([failed('site-connection'), failed('site-connection')]);
    expect(out).toEqual([]);
  });
});

describe('the time a request that carries a payment may take', () => {
  const seal = (): SitePayment => {
    const payment = sealPayment(btoa('{"made-up":"payment"}'), HOST, PATH, 1);
    if (payment === null) throw new Error('not sealed');
    return payment;
  };

  it('has a total of its own: a reply too slow for an unpaid request still comes back', async () => {
    const slow = await serve((_req, res) => void setTimeout(() => res.end('hello'), 700));
    const via = { totalMs: 300, paidTotalMs: 4000 };
    expect(await get(slow.port, {}, via)).toEqual(failed('site-timeout'));
    expect(await get(slow.port, { payment: seal() }, via)).toMatchObject({ ok: true, status: 200 });
  });
  it('stops at that total', async () => {
    const silent = await serve(() => {});
    const from = performance.now();
    expect(await get(silent.port, { payment: seal() }, { totalMs: 100, paidTotalMs: 600 })).toEqual(
      failed('site-timeout'),
    );
    expect(performance.now() - from).toBeGreaterThan(500);
  });
  it('is not cut off by the idle limit, in the middle of a body or while connecting', async () => {
    const pauses = await serve((_req, res) => {
      res.write('hel');
      setTimeout(() => res.end('lo'), 700);
    });
    const via = { idleMs: 200, paidTotalMs: 4000 };
    expect(await get(pauses.port, {}, via)).toEqual(failed('site-timeout'));
    const reply = await get(pauses.port, { payment: seal() }, via);
    expect(reply.ok && Buffer.from(reply.body).toString()).toBe('hello');
    const port = await serveTcp(() => {});
    const from = performance.now();
    expect(await get(port, { payment: seal() }, { idleMs: 100, paidTotalMs: 600 })).toEqual(failed('site-timeout'));
    expect(performance.now() - from).toBeGreaterThan(500);
  });
});

describe('a real request', () => {
  it('uses port 443, Node’s built-in certificates, 30 seconds in all and 10 idle, or 60 in all with a payment', () => {
    const source = readFileSync(new URL('../src/site-send.ts', import.meta.url), 'utf8');
    const live = source.match(/^const LIVE: SendVia = Object\.freeze\(\{([^}]*)\}\);$/m)?.[1] ?? '';
    expect(live.split(',').map((part) => part.trim())).toEqual([
      'port: 443',
      'ca: rootCertificates',
      'totalMs: 30_000',
      'paidTotalMs: 60_000',
      'idleMs: 10_000',
      '',
    ]);
    expect(source).toContain(
      'export const sendSiteGet = (ask: SiteAsk): Promise<SiteSendResult> => sendSiteGetVia(ask, LIVE);',
    );
  });
});
