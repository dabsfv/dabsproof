// Tests for the bench's stand-in facilitator, a fake for tests only. Every request goes to a stand-in on
// 127.0.0.1, on a port the system picks; each one is stopped after its test. The payments here are plain
// objects made in the test: nothing is signed and nothing is a payment. These tests show what the stand-in
// sends, and say nothing about how any seller, client or real facilitator behaves.
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BEHAVIOURS,
  MAX_BODY_BYTES,
  MAX_DELAY_MS,
  MAX_REQUESTS,
  startBehaviourStandIn,
} from './bench/behaviour-standin.mjs';

const HOST = '127.0.0.1';
const REFUSED_HOSTS = ['localhost', '0.0.0.0', '127.0.0.2', '::1', '::', ' 127.0.0.1', '', 2130706433, null, undefined];

const running = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of running.splice(0)) await s.stop();
});
async function start(behaviour, options = {}) {
  const s = await startBehaviourStandIn({ host: HOST, behaviour, ...options });
  if (!s.ok) throw new Error(s.code);
  running.push(s);
  return s;
}

const request = (authorization = {}) => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, payload: { authorization } },
  paymentRequirements: { scheme: 'exact', network: 'eip155:84532' },
});
const post = (s, path, body = request(), headers = {}) =>
  fetch(`${s.origin}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const supported = (s) => fetch(`${s.origin}/supported`, { redirect: 'manual' });
/** The reply as sent: status and body text; or 'closed' if the connection ended without one. */
const wire = async (reply) => {
  try {
    const r = await reply;
    return { status: r.status, text: await r.text() };
  } catch {
    return 'closed';
  }
};
const TX = '(made-up transaction)';
/** As wire, with the body read as JSON and the stand-in's own made-up transaction replaced by TX. */
const wireJson = async (reply) => {
  const { status, text } = await wire(reply);
  const body = JSON.parse(text);
  if (/^stand-in-[0-9a-f]{8}$/.test(body.transaction)) body.transaction = TX;
  return [status, body];
};

const NETWORK = 'eip155:84532';
const VALID = [200, { isValid: true }];
const SETTLED = [200, { success: true, transaction: TX, network: NETWORK }];
const REFUSED = { isValid: false, invalidReason: 'stand-in-refused' };
const FAILED = { success: false, errorReason: 'stand-in-failed', transaction: '', network: NETWORK };
const PENDING = { success: false, errorReason: 'settlement_pending', transaction: TX, network: NETWORK };

// Each behaviour's reply to one /verify, then to two /settle calls. The number is its row in the bench plan.
const JSON_REPLIES = [
  { row: '1', name: 'accepts', verify: VALID, settle: [SETTLED, SETTLED] },
  { row: '2a', name: 'refuses-verify', verify: [200, REFUSED], settle: [SETTLED, SETTLED] },
  { row: '2b', name: 'refuses-verify-400', verify: [400, REFUSED], settle: [SETTLED, SETTLED] },
  { row: '2c', name: 'verify-error-500', verify: [500, { error: 'stand-in-error' }], settle: [SETTLED, SETTLED] },
  { row: '3a', name: 'fails-settle', verify: VALID, settle: [200, 200].map((s) => [s, FAILED]) },
  { row: '3b', name: 'fails-settle-400', verify: VALID, settle: [400, 400].map((s) => [s, FAILED]) },
  { row: '4a', name: 'pending', verify: VALID, settle: [200, 200].map((s) => [s, PENDING]) },
  { row: '4b', name: 'pending-then-settled', verify: VALID, settle: [[200, PENDING], SETTLED] },
  {
    row: '4c',
    name: 'pending-no-transaction',
    verify: VALID,
    settle: [200, 200].map((s) => [s, { ...PENDING, transaction: '' }]),
  },
  { row: '5a', name: 'slow', verify: VALID, settle: [SETTLED, SETTLED] },
  { row: '5b', name: 'slow-verify', verify: VALID, settle: [SETTLED, SETTLED] },
  { row: '5c', name: 'slow-settle', verify: VALID, settle: [SETTLED, SETTLED] },
  {
    row: '6c',
    name: 'settles-without-details',
    verify: VALID,
    settle: [200, 200].map((s) => [s, { success: true, transaction: '', network: 'eip155:31337' }]),
  },
];
const OTHER_REPLIES = ['garbled-verify', 'garbled-settle', 'closes-on-verify'];

describe('the bench stand-in (a fake for tests only): each behaviour on the wire', () => {
  it('has exactly the behaviours tested here', () => {
    expect([...BEHAVIOURS].sort()).toEqual([...JSON_REPLIES.map((b) => b.name), ...OTHER_REPLIES].sort());
  });

  it.each(JSON_REPLIES)('$row $name', async ({ name, verify, settle }) => {
    const s = await start(name, { delayMs: 20 });
    expect(await wireJson(post(s, '/verify'))).toEqual(verify);
    expect([await wireJson(post(s, '/settle')), await wireJson(post(s, '/settle'))]).toEqual(settle);
    expect(s.seen().counts).toEqual({ verify: 1, settle: 2, supported: 0, other: 0, refused: 0 });
  });

  it.each([
    { row: '6a', name: 'garbled-verify', garbled: '/verify', good: '/settle', reply: SETTLED },
    { row: '6b', name: 'garbled-settle', garbled: '/settle', good: '/verify', reply: VALID },
  ])('$row $name: a 200 whose body is not JSON, on that call only', async ({ name, garbled, good, reply }) => {
    const s = await start(name);
    const { status, text } = await wire(post(s, garbled));
    expect(status).toBe(200);
    expect(text.length > 0).toBe(true);
    expect(() => JSON.parse(text)).toThrow();
    expect(await wireJson(post(s, good))).toEqual(reply);
  });

  it('7c closes-on-verify: the connection ends with no reply, and only on /verify', async () => {
    const s = await start('closes-on-verify');
    expect(await wire(post(s, '/verify'))).toBe('closed');
    expect(await wireJson(post(s, '/settle'))).toEqual(SETTLED);
    expect(s.seen().counts).toMatchObject({ verify: 1, settle: 1 });
  });

  it.each(BEHAVIOURS)('%s: /supported gives the same good reply, at once, and nothing is a redirect', async (name) => {
    const s = await start(name, { delayMs: MAX_DELAY_MS });
    const t0 = Date.now();
    const reply = await supported(s);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({
      kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }],
      extensions: [],
      signers: {},
    });
    expect(Date.now() - t0 < 1000).toBe(true);
    const quick = await start(name, { delayMs: 0 });
    for (const path of ['/verify', '/settle', '/elsewhere']) {
      const r = await post(quick, path).catch(() => null);
      if (r === null) continue;
      expect(r.status >= 300 && r.status < 400).toBe(false);
      expect(r.headers.has('location')).toBe(false);
    }
  });

  it.each([
    { name: 'slow', late: ['/verify', '/settle'], prompt: [] },
    { name: 'slow-verify', late: ['/verify'], prompt: ['/settle'] },
    { name: 'slow-settle', late: ['/settle'], prompt: ['/verify'] },
  ])('$name: waits for the delay on $late only', async ({ name, late, prompt }) => {
    const delays = vi.spyOn(globalThis, 'setTimeout');
    const s = await start(name, { delayMs: 237 });
    const waits = () => delays.mock.calls.filter(([, ms]) => ms === 237).length;
    for (const path of prompt) {
      expect((await post(s, path)).status).toBe(200);
      expect(waits()).toBe(0);
    }
    for (const [i, path] of late.entries()) {
      const t0 = performance.now();
      expect((await post(s, path)).status).toBe(200);
      // A timer may fire up to a millisecond or so early by this clock.
      expect(performance.now() - t0 >= 230).toBe(true);
      expect(waits()).toBe(i + 1);
    }
  });

  it('gives one made-up transaction per stand-in, and another stand-in gives another', async () => {
    const txOf = async (s) => (await (await post(s, '/settle')).json()).transaction;
    const [a, b] = [await start('pending-then-settled'), await start('accepts')];
    const first = await txOf(a);
    expect(await txOf(a)).toBe(first);
    expect(await txOf(b)).not.toBe(first);
  });
});

describe('the bench stand-in: hosts, options and limits', () => {
  it('starts on the literal 127.0.0.1 only', async () => {
    for (const host of REFUSED_HOSTS) {
      expect(await startBehaviourStandIn({ host, behaviour: 'accepts' })).toEqual({
        ok: false,
        code: 'host-not-loopback-literal',
      });
    }
    expect(await startBehaviourStandIn()).toEqual({ ok: false, code: 'host-not-loopback-literal' });
    const [a, b] = [await start('accepts'), await start('accepts')];
    expect(a.origin).toBe(`http://127.0.0.1:${a.port}`);
    expect(a.port > 0 && b.port > 0 && a.port !== b.port).toBe(true);
  });

  it('refuses an unknown behaviour and a delay that is not a whole number from 0 to 2000', async () => {
    const at = (o) => startBehaviourStandIn({ host: HOST, behaviour: 'slow', ...o });
    for (const behaviour of ['approve-everything', 'toString', '', 7, undefined]) {
      expect(await at({ behaviour })).toEqual({ ok: false, code: 'behaviour-unknown' });
    }
    for (const delayMs of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '20', null]) {
      expect(await at({ delayMs })).toEqual({ ok: false, code: 'delay-invalid' });
    }
    expect(MAX_DELAY_MS).toBe(2000);
    expect(await at({ delayMs: 2001 })).toEqual({ ok: false, code: 'delay-too-long' });
  });

  it('answers 20 requests of any kind, then refuses the rest', async () => {
    expect(MAX_REQUESTS).toBe(20);
    const s = await start('accepts');
    for (let i = 0; i < 17; i++) expect((await supported(s)).status).toBe(200);
    expect((await post(s, '/verify')).status).toBe(200);
    expect((await post(s, '/settle')).status).toBe(200);
    expect((await post(s, '/elsewhere')).status).toBe(404);
    for (const r of [await supported(s), await post(s, '/verify'), await post(s, '/settle')]) {
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: 'stand-in-request-limit' });
    }
    expect(s.seen().counts).toEqual({ verify: 1, settle: 1, supported: 17, other: 1, refused: 3 });
    expect(s.seen().marks.length).toBe(2);
  });

  it('takes a body of 1 MiB and refuses one a byte longer, keeping nothing of it', async () => {
    expect(MAX_BODY_BYTES).toBe(1024 * 1024);
    const s = await start('accepts');
    const text = JSON.stringify(request({ validBefore: '1000' }));
    expect((await post(s, '/verify', text.padEnd(MAX_BODY_BYTES))).status).toBe(200);
    const r = await post(s, '/verify', text.padEnd(MAX_BODY_BYTES + 1));
    expect(r.status).toBe(413);
    expect(r.headers.get('connection')).toBe('close');
    expect(await r.json()).toEqual({ error: 'stand-in-body-too-large' });
    expect(s.seen()).toEqual({
      counts: { verify: 1, settle: 0, supported: 0, other: 0, refused: 1 },
      marks: [{ path: '/verify', validBefore: '1000' }],
    });
  });

  it('answers 404 to any other path or method', async () => {
    const s = await start('accepts');
    for (const r of [await post(s, '/supported'), await fetch(`${s.origin}/verify`), await fetch(`${s.origin}/`)]) {
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: 'not-found' });
    }
    expect(s.seen().counts).toMatchObject({ verify: 0, supported: 0, other: 3 });
  });
});

describe('the bench stand-in: what it keeps', () => {
  it('keeps the validBefore of each /verify and /settle call in order, or null if it is not a plain number', async () => {
    const s = await start('fails-settle');
    await post(s, '/verify', request({ validBefore: '1000' }));
    await post(s, '/settle', request({ validBefore: '2000' }));
    await post(s, '/elsewhere', request({ validBefore: '3000' }));
    for (const validBefore of [undefined, 1000, '', '-1', '0x10', ' 100', '9'.repeat(79), ['1000']]) {
      await post(s, '/verify', request({ validBefore }));
    }
    for (const body of ['not json {', 'null', '[]', '{"paymentPayload":null}']) await post(s, '/verify', body);
    const { marks } = s.seen();
    expect(marks.slice(0, 2)).toEqual([
      { path: '/verify', validBefore: '1000' },
      { path: '/settle', validBefore: '2000' },
    ]);
    expect(marks.slice(2)).toEqual(Array(12).fill({ path: '/verify', validBefore: null }));
  });

  it('hands out copies, so a caller cannot change what is kept', async () => {
    const s = await start('accepts');
    await post(s, '/verify');
    const copy = s.seen();
    copy.counts.verify = 9;
    copy.marks.length = 0;
    expect(s.seen().counts.verify).toBe(1);
    expect(s.seen().marks.length).toBe(1);
  });

  it.each(BEHAVIOURS)('%s: no part of a payment or a header value is kept, sent back or printed', async (name) => {
    const printed = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        printed.push(String(chunk));
        return true;
      });
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        printed.push(args.map(String).join(' '));
      });
    }
    const mark = `CANARY-${randomBytes(6).toString('hex')}`;
    const body = request({ from: `${mark}-payer`, nonce: `${mark}-nonce`, validBefore: `${mark}-time` });
    body.paymentPayload.payload.signature = `${mark}-signature`;
    const s = await start(name, { delayMs: 0 });
    const sent = [];
    for (const path of ['/verify', '/settle', `/${mark}`]) {
      const r = await post(s, path, body, { 'payment-signature': `${mark}-header` }).catch(() => null);
      if (r !== null) sent.push(await r.text(), JSON.stringify([...r.headers]));
    }
    const kept = JSON.stringify(s.seen());
    vi.restoreAllMocks();
    expect(Object.keys(s.seen()).sort()).toEqual(['counts', 'marks']);
    expect([kept, ...sent, ...printed].some((t) => t.includes('CANARY'))).toBe(false);
  });
});

describe('the bench stand-in: stop', () => {
  it('ends a held request at once, clears its timer, and stops listening', async () => {
    const made = vi.spyOn(globalThis, 'setTimeout');
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    const s = await start('slow-verify', { delayMs: 1999 });
    const held = wire(post(s, '/verify'));
    await vi.waitFor(() => expect(s.seen().counts.verify).toBe(1));
    const timers = made.mock.results.filter((_, i) => made.mock.calls[i][1] === 1999).map((r) => r.value);
    expect(timers.length).toBe(1);
    const t0 = Date.now();
    await s.stop();
    expect(await held).toBe('closed');
    expect(Date.now() - t0 < 1000).toBe(true);
    expect(cleared.mock.calls.some(([t]) => t === timers[0])).toBe(true);
    expect(await wire(supported(s))).toBe('closed');
  });

  it('can be called twice, and the counts can still be read', async () => {
    const s = await start('accepts');
    await supported(s);
    await Promise.all([s.stop(), s.stop()]);
    await s.stop();
    expect(s.seen().counts.supported).toBe(1);
  });

  it('a client that gives up on a slow reply leaves the stand-in working', async () => {
    const s = await start('slow-settle', { delayMs: 100 });
    const cut = fetch(`${s.origin}/settle`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(30) });
    expect(await wire(cut)).toBe('closed');
    await new Promise((done) => setTimeout(done, 150));
    expect((await post(s, '/verify')).status).toBe(200);
  });
});
