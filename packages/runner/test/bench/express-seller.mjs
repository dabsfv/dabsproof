// A minimal seller built on the published Express middleware, for the opt-in bench. It is a test seller on
// 127.0.0.1 only: one paid route, GET /api/paid, on Base Sepolia terms, pointed at a stand-in facilitator of
// ours. The repo does not install express or @x402, so it cannot serve from here: the maintainer copies this
// file into the bench folder, and the harness starts the copy only if it matches this one.
//
// Nothing may leave 127.0.0.1. Before any package loads, a guard refuses every connection, request and name
// look-up except to the stand-in's own address and port, and prints one fixed line for each refusal.
// --self-test checks that guard against two servers of its own on 127.0.0.1 and exits without loading any
// package; --self-test-without-guard runs the same tries with no guard, to show that the test can fail.
//
// It prints fixed lines only: ready, one per request, one per run of the handler, and one per refusal. The
// packages print what they like, so the harness keeps all output in memory and never shows it.
import dgram from 'node:dgram';
import dns, { lookup } from 'node:dns';
import { writeSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

const HOST = '127.0.0.1';
const NETWORK = 'eip155:84532';
// A fixed test address with no known key, and not the wrong recipient that the facilitator check names.
const PAY_TO = `0x${'0'.repeat(38)}02`;
const GUARD_CODE = 'BENCH_GUARD';

const line = (text) => writeSync(1, `${text}\n`);
const stopWith = (code, text) => {
  line(text);
  process.exit(code);
};
const isPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;

/** Refuses everything but one port on 127.0.0.1, which allow() sets. Installed before any package loads. */
function installGuard() {
  let port = null;
  let refusals = 0;
  const refusal = () => {
    refusals++;
    line('bench-guard refused');
    return Object.assign(new Error('bench-guard-refused'), { code: GUARD_CODE });
  };

  // Every TCP, TLS and local socket connection, Node's own fetch included, goes through this one method.
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const to = typeof first === 'object' && first !== null ? first : { port: first, host: args[1] };
    const allowed = port !== null && (to.path ?? null) === null && to.host === HOST && Number(to.port) === port;
    if (allowed) return connect.apply(this, args);
    this.destroy(refusal());
    return this;
  };

  const nodeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    let origin = null;
    try {
      origin = new URL(input?.url ?? input).origin;
    } catch {
      // Not a URL: refused below.
    }
    return origin === `http://127.0.0.1:${port}` ? nodeFetch(input, init) : Promise.reject(refusal());
  };

  // Name look-ups. Listening on the literal address asks for a look-up of it, which is let through.
  for (const owner of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      const original = owner[name];
      if (!/^(?:lookup|resolve|reverse)/.test(name) || typeof original !== 'function') continue;
      owner[name] = function guardedLookup(...args) {
        if (name === 'lookup' && args[0] === HOST) return original.apply(this, args);
        const done = args.at(-1);
        if (typeof done !== 'function') return Promise.reject(refusal());
        process.nextTick(done, refusal());
      };
    }
  }

  for (const name of ['send', 'connect']) {
    dgram.Socket.prototype[name] = () => {
      throw refusal();
    };
  }
  syncBuiltinESMExports();
  return {
    allow: (n) => {
      port = n;
    },
    refusals: () => refusals,
    nodeFetch,
  };
}

const listen = (server) => new Promise((resolve) => server.listen(0, HOST, () => resolve(server.address().port)));

/** True if the guard caused this error, directly or as the cause that fetch wraps. */
function byGuard(error) {
  for (let e = error, i = 0; e && i < 5; e = e.cause, i++) if (e.code === GUARD_CODE) return true;
  return false;
}

/** Tries each way out against our own servers on 127.0.0.1, prints the result and exits. Loads no package. */
async function selfTest(guarded) {
  const guard = guarded ? installGuard() : { allow: () => {}, refusals: () => 0, nodeFetch: globalThis.fetch };
  let strays = 0;
  const other = http.createServer((_req, res) => res.end('other'));
  other.on('connection', () => {
    strays++;
  });
  const otherPort = await listen(other);
  const away = `http://127.0.0.1:${otherPort}`;
  const own = http.createServer((req, res) => {
    if (req.url === '/moved') res.writeHead(302, { location: away });
    res.end('own');
  });
  const port = await listen(own);
  guard.allow(port);
  const near = `http://127.0.0.1:${port}`;
  const byName = `http://localhost:${port}`;
  const NAME = 'localhost';

  const opened = (start) =>
    new Promise((resolve, reject) => {
      const socket = start(() => {
        socket.destroy();
        resolve();
      });
      socket.on('error', reject);
    });
  const TRIES = {
    'fetch-other-port': () => fetch(away),
    'fetch-by-name': () => fetch(byName),
    'fetch-redirected': () => fetch(`${near}/moved`),
    'node-fetch-other-port': () => guard.nodeFetch(away),
    'node-fetch-by-name': () => guard.nodeFetch(byName),
    'socket-other-port': () => opened((done) => net.connect(otherPort, HOST, done)),
    'socket-by-name': () => opened((done) => net.connect({ port, host: NAME }, done)),
    'http-by-name': () => opened((done) => http.get(byName, done)),
    'tls-other-port': () => opened((done) => tls.connect({ port: otherPort, host: HOST }, done)),
    'lookup-callback': () => new Promise((done, fail) => lookup(NAME, (e) => (e ? fail(e) : done()))),
    'lookup-promise': () => dns.promises.lookup(NAME),
    'udp-send': () =>
      new Promise((done, fail) => {
        const socket = dgram.createSocket('udp4');
        try {
          socket.send('x', otherPort, HOST, () => socket.close(done));
        } catch (e) {
          socket.close();
          fail(e);
        }
      }),
  };
  const failed = [];
  const reached = async (path) => (await (await fetch(`${near}${path}`)).text()) === 'own';
  if (!(await reached('/').catch(() => false))) failed.push('own-port-not-reached');
  for (const [name, attempt] of Object.entries(TRIES)) {
    const refused = await attempt().then(() => false, byGuard);
    if (!refused) failed.push(name);
  }
  if (strays > 0) failed.push('other-port-reached');
  if (guard.refusals() !== Object.keys(TRIES).length) failed.push('refusals-miscounted');
  if (failed.length > 0) stopWith(1, `bench-self-test failed: ${failed.join(' ')}`);
  stopWith(0, 'bench-self-test ok');
}

/** The settings, each given once as --name=value, or null if anything is missing, unknown or not allowed. */
function settingsOf(args) {
  const given = Object.fromEntries(args.map((a) => a.split('=', 2)));
  const names = ['--facilitator', '--port', '--timeout-ms', '--description'];
  if (Object.keys(given).length !== args.length || Object.keys(given).some((k) => !names.includes(k))) return null;
  const facilitator = given['--facilitator'] ?? '';
  const facilitatorPort = Number(facilitator.split(':').at(-1));
  if (!isPort(facilitatorPort) || facilitator !== `http://127.0.0.1:${facilitatorPort}`) return null;
  const port = Number(given['--port']);
  if (!isPort(port)) return null;
  const timeoutMs = given['--timeout-ms'] === undefined ? undefined : Number(given['--timeout-ms']);
  if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 90_000)) return null;
  if (!['yes', 'no'].includes(given['--description'])) return null;
  return { facilitator, facilitatorPort, port, timeoutMs, described: given['--description'] === 'yes' };
}

async function serve(settings) {
  const { facilitator, facilitatorPort, port, timeoutMs, described } = settings;
  installGuard().allow(facilitatorPort);
  const load = async () => ({
    express: (await import('express')).default,
    ...(await import('@x402/core/server')),
    ...(await import('@x402/evm/exact/server')),
    paymentMiddleware: (await import('@x402/express')).paymentMiddleware,
  });
  const packages = await load().catch(() => stopWith(3, 'bench-seller stopped: package-not-loaded'));
  const { express, HTTPFacilitatorClient, x402ResourceServer, ExactEvmScheme, paymentMiddleware } = packages;

  // The client falls back to a public facilitator if its url is missing, so the url is checked as it kept it.
  const client = new HTTPFacilitatorClient({ url: facilitator, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  if (client.url !== facilitator) stopWith(4, 'bench-seller stopped: facilitator-url-changed');
  const server = new x402ResourceServer(client).register(NETWORK, new ExactEvmScheme());
  const route = {
    accepts: { scheme: 'exact', network: NETWORK, payTo: PAY_TO, price: '$0.001' },
    ...(described ? { description: 'Bench content', mimeType: 'application/json' } : {}),
  };

  const app = express();
  app.use((_req, _res, next) => {
    line('bench-request');
    next();
  });
  app.use(paymentMiddleware({ 'GET /api/paid': route }, server));
  app.get('/api/paid', (_req, res) => {
    line('bench-handler');
    res.json({ content: 'bench-paid-content' });
  });
  app.listen(port, HOST, (error) => {
    if (error) stopWith(5, 'bench-seller stopped: listen-failed');
    line('bench-seller ready');
  });
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--self-test') await selfTest(true);
else if (args.length === 1 && args[0] === '--self-test-without-guard') await selfTest(false);
else {
  const settings = settingsOf(args);
  if (settings === null) stopWith(2, 'bench-seller stopped: settings-not-allowed');
  await serve(settings);
}
