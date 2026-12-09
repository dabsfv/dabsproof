// How closely together the ten copies of a burst reach a seller, on 127.0.0.1. The copies go through the gate's
// own sendPayment, started the same way the payment step starts them (one Promise.all over one map; a pin in
// isolation.test.ts holds that line), twenty times, each time on a newly opened site. No payment is signed: the
// sealed value is made-up base64 text, and the seller refuses every copy with a 402. For each copy the seller
// keeps one thing, the moment it arrived: no header, no body, no address and no path.
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type GateParts, openSiteWith, sendPayment } from '../src/site-gate.js';
import { sealPayment } from '../src/site-payment.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { loopbackOnly, throwawayCertificate } from './local-https.js';
import { BURST, HOST, NOW, PAID, PROOF_PATH, signedFiles } from './site-files.js';

const RUNS = 20;
const COPIES = 10;
/** Our rule: over this, the sender would need to open every connection first and then release the copies together. */
const RULE_MS = 25;
/** Generous, so that a busy test machine does not fail CI. The rule above is read from the printed numbers. */
const BOUND_MS = 1000;
const CERTIFICATE = throwawayCertificate(HOST);
/** Made-up sealed text with a marker in it: no signature and no payment. */
const MARKER = 'ZqBurstMarker';
const FAKE = Buffer.from(MARKER).toString('base64');

let asked: string[];
beforeEach(() => {
  asked = loopbackOnly();
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

/** A seller that answers the proof file, refuses every other request with a 402, and keeps only arrival times. */
async function seller() {
  const state = { line: '' };
  const arrivals: number[] = [];
  const server = createServer(CERTIFICATE, (req, res) => {
    if (req.url === PROOF_PATH) return void res.end(state.line);
    arrivals.push(performance.now());
    res.writeHead(402).end();
  });
  server.on('tlsClientError', () => {});
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const close = () =>
    new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  return { state, arrivals, port, close };
}

const partsFor = (port: number): GateParts => {
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  return {
    now: () => NOW,
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: async () => ['8.8.8.8'],
      resolve6: none,
      resolveTxt: none,
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: () => ({}),
    startupFlags: () => [],
    send: (ask) =>
      sendSiteGetVia({ ...ask, address: '127.0.0.1' }, { port, ca: [CERTIFICATE.cert], totalMs: 5000, idleMs: 2000 }),
  };
};

/** One burst on a newly opened site: the gap in milliseconds between the first and the last arrival. */
async function burstOnce(s: Awaited<ReturnType<typeof seller>>): Promise<number> {
  const files = signedFiles('file', { checks: ['X402-01'], ...BURST });
  s.state.line = `${files.line}\n`;
  const opened = await openSiteWith(files.file, files.signature, partsFor(s.port));
  if (!opened.ok) throw new Error(opened.code);
  const payment = sealPayment(FAKE, HOST, '/api/paid', COPIES);
  if (payment === null) throw new Error('not-sealed');
  const from = s.arrivals.length;
  // The same expression the payment step uses.
  const replies = await Promise.all(Array.from({ length: COPIES }, () => sendPayment(opened.target, PAID, payment)));
  expect(replies.map((r) => (r.ok ? r.status : r.code))).toEqual(Array(COPIES).fill(402));
  const times = s.arrivals.slice(from);
  expect(times.length).toBe(COPIES);
  return Math.max(...times) - Math.min(...times);
}

/** True only for a list of plain numbers that holds none of the given texts. */
const holdsOnlyTimes = (log: readonly unknown[], texts: readonly string[]) => {
  const shown = JSON.stringify(log);
  return log.every((t) => typeof t === 'number' && Number.isFinite(t)) && texts.every((t) => !shown.includes(t));
};

describe('burst timing on 127.0.0.1', () => {
  it('twenty bursts of ten copies: the worst and the median gap between the first and the last arrival', async () => {
    const s = await seller();
    try {
      const gaps: number[] = [];
      for (let i = 0; i < RUNS; i += 1) gaps.push(await burstOnce(s));
      const sorted = [...gaps].sort((a, b) => a - b);
      const worst = sorted[RUNS - 1] ?? Number.POSITIVE_INFINITY;
      const median = ((sorted[RUNS / 2 - 1] ?? 0) + (sorted[RUNS / 2] ?? 0)) / 2;
      // One line, two numbers, so that the rule can be read off a quiet machine.
      console.log(
        `burst arrival gap over ${RUNS} runs: worst ${worst.toFixed(1)} ms, median ${median.toFixed(1)} ms, rule ${RULE_MS} ms`,
      );
      expect([gaps.length, s.arrivals.length]).toEqual([RUNS, RUNS * COPIES]);
      expect(worst).toBeLessThan(BOUND_MS);
    } finally {
      await s.close();
    }
  }, 60_000);

  it('the arrival log keeps only times: no header, body, path or sealed value', async () => {
    const s = await seller();
    try {
      await burstOnce(s);
      const texts = [MARKER, FAKE, '/api/paid', PROOF_PATH, HOST, 'payment', 'user-agent'];
      expect(holdsOnlyTimes(s.arrivals, texts)).toBe(true);
      // The check itself is strict: a log that kept a header, a path or the sealed value would fail it.
      expect(holdsOnlyTimes([...s.arrivals, { 'payment-signature': FAKE }], texts)).toBe(false);
      expect(holdsOnlyTimes([...s.arrivals, '/api/paid'], texts)).toBe(false);
      expect(holdsOnlyTimes([...s.arrivals, FAKE], texts)).toBe(false);
    } finally {
      await s.close();
    }
  });
});
