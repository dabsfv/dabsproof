// A second stand-in facilitator, for tests only, with more behaviours than the runner's own: it refuses,
// fails, stalls or garbles on purpose. It is a fake, on the literal 127.0.0.1 only, and says nothing about
// how any real facilitator behaves. Its shapes follow what the published @x402/core 2.31.0 client reads.
//
// One behaviour per stand-in, fixed at the start. A behaviour changes the replies to POST /verify and POST
// /settle only: GET /supported always gives the same good reply, within the request limit. It answers at most
// MAX_REQUESTS requests and never sends a redirect.
//
// It keeps counts and, for each /verify and /settle call, the payment's validBefore if that is a plain
// number string: a public term. It never keeps, prints or logs a body, a header value or a payment. The
// transaction in its replies is a made-up text, one per stand-in, not a real transaction.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export const MAX_REQUESTS = 20;
export const MAX_BODY_BYTES = 1_048_576;
export const MAX_DELAY_MS = 2000;
const DEFAULT_DELAY_MS = 1000;
const HOST = '127.0.0.1';
const NETWORK = 'eip155:84532';
// A local development chain's id: another network than the route's, and only a label here.
const OTHER_NETWORK = 'eip155:31337';
const PLAIN_NUMBER = /^[0-9]{1,78}$/;

// A reply is a status and the text of the body. null means: close the connection without an answer.
const json = (status, value) => ({ status, text: JSON.stringify(value) });
const garbled = () => ({ status: 200, text: 'stand-in reply that is not JSON {' });
const valid = () => json(200, { isValid: true });
const refused = (status) => json(status, { isValid: false, invalidReason: 'stand-in-refused' });
const settled = (transaction) => json(200, { success: true, transaction, network: NETWORK });
const failed = (status) =>
  json(status, { success: false, errorReason: 'stand-in-failed', transaction: '', network: NETWORK });
const pending = (transaction) =>
  json(200, { success: false, errorReason: 'settlement_pending', transaction, network: NETWORK });

// What each behaviour changes; accepts changes nothing. settle is given the stand-in's made-up transaction and the
// number of this /settle call, from 1. slow lists the calls that are answered late, with the same reply.
const CHANGES = {
  accepts: {},
  'refuses-verify': { verify: () => refused(200) },
  'refuses-verify-400': { verify: () => refused(400) },
  'verify-error-500': { verify: () => json(500, { error: 'stand-in-error' }) },
  'fails-settle': { settle: () => failed(200) },
  'fails-settle-400': { settle: () => failed(400) },
  pending: { settle: (transaction) => pending(transaction) },
  'pending-then-settled': { settle: (transaction, call) => (call === 1 ? pending : settled)(transaction) },
  'pending-no-transaction': { settle: () => pending('') },
  slow: { slow: ['verify', 'settle'] },
  'slow-verify': { slow: ['verify'] },
  'slow-settle': { slow: ['settle'] },
  'garbled-verify': { verify: garbled },
  'garbled-settle': { settle: garbled },
  'settles-without-details': {
    settle: () => json(200, { success: true, transaction: '', network: OTHER_NETWORK }),
  },
  'closes-on-verify': { verify: () => null },
};

/** The behaviours' names. */
export const BEHAVIOURS = Object.freeze(Object.keys(CHANGES));

const pathOf = (req) => {
  const p = (req.url ?? '').split('?')[0];
  if (req.method === 'POST' && p === '/verify') return 'verify';
  if (req.method === 'POST' && p === '/settle') return 'settle';
  if (req.method === 'GET' && p === '/supported') return 'supported';
  return 'other';
};

/** The payment's validBefore if it is a plain number string, else null. Nothing else of the body is kept. */
function validBeforeOf(body) {
  try {
    const v = JSON.parse(body.toString('utf8'))?.paymentPayload?.payload?.authorization?.validBefore;
    return typeof v === 'string' && PLAIN_NUMBER.test(v) ? v : null;
  } catch {
    return null;
  }
}

const send = (res, reply, close = false) => {
  res.writeHead(reply.status, { 'content-type': 'application/json', ...(close ? { connection: 'close' } : {}) });
  res.end(reply.text);
};

/**
 * Starts one on 127.0.0.1, on a port the system picks. host must be exactly '127.0.0.1', behaviour one of
 * BEHAVIOURS, and delayMs (used by the slow behaviours only) a whole number from 0 to MAX_DELAY_MS. Answers
 * { ok: false, code } if it did not start, else { ok: true, origin, port, seen, stop }.
 */
export async function startBehaviourStandIn({ host, behaviour, delayMs = DEFAULT_DELAY_MS } = {}) {
  if (host !== HOST) return { ok: false, code: 'host-not-loopback-literal' };
  if (!BEHAVIOURS.includes(behaviour)) return { ok: false, code: 'behaviour-unknown' };
  if (!Number.isInteger(delayMs) || delayMs < 0) return { ok: false, code: 'delay-invalid' };
  if (delayMs > MAX_DELAY_MS) return { ok: false, code: 'delay-too-long' };
  const { verify = valid, settle = settled, slow = [] } = CHANGES[behaviour];
  const transaction = `stand-in-${randomBytes(4).toString('hex')}`;

  const counts = { verify: 0, settle: 0, supported: 0, other: 0, refused: 0 };
  const marks = [];
  const sockets = new Set();
  const timers = new Set();
  let received = 0;

  const replyTo = (path) => {
    if (path === 'verify') return verify();
    if (path === 'settle') return settle(transaction, counts.settle);
    if (path === 'supported') {
      return json(200, { kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }], extensions: [], signers: {} });
    }
    return json(404, { error: 'not-found' });
  };

  const server = createServer((req, res) => {
    received++;
    const overLimit = received > MAX_REQUESTS;
    let chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      // Past either limit nothing is kept: the rest is read and dropped, then the request is refused.
      if (overLimit || size > MAX_BODY_BYTES) chunks = [];
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (overLimit || size > MAX_BODY_BYTES) {
        counts.refused++;
        const reply = overLimit
          ? json(503, { error: 'stand-in-request-limit' })
          : json(413, { error: 'stand-in-body-too-large' });
        send(res, reply, true);
        return;
      }
      const path = pathOf(req);
      counts[path]++;
      if (path === 'verify' || path === 'settle') {
        marks.push({ path: `/${path}`, validBefore: validBeforeOf(Buffer.concat(chunks)) });
      }
      const reply = replyTo(path);
      if (reply === null) {
        req.socket.destroy();
        return;
      }
      if (!slow.includes(path)) {
        send(res, reply);
        return;
      }
      // The only timer. unref() so that it never keeps Node running; stop() clears it.
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!res.destroyed) send(res, reply);
      }, delayMs);
      timer.unref();
      timers.add(timer);
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const port = await new Promise((resolve) => {
    server.once('error', () => resolve(null));
    server.listen(0, HOST, () => resolve(server.address().port));
  });
  if (port === null) return { ok: false, code: 'listen-failed' };

  let stopped = null;
  return {
    ok: true,
    origin: `http://127.0.0.1:${port}`,
    port,
    /** A copy of the counts and the validBefore marks: all that is kept. */
    seen: () => structuredClone({ counts, marks }),
    /** Clears every timer, closes every connection at once and stops listening. */
    stop: () => {
      if (stopped === null) {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        stopped = new Promise((done) => server.close(() => done()));
        for (const socket of sockets) socket.destroy();
      }
      return stopped;
    },
  };
}
