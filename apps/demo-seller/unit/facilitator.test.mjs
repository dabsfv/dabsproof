// Unit tests for lib/facilitator.js and the public path through lib/paid.js. No server is started and
// nothing is sent: every call goes to a fake fetch that records it. The fake payment is made at run time
// from random bytes; it is not a payment. These tests say nothing about the real public facilitator.
import { randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { configuredFacilitator, facilitatorFromBase, PUBLIC_FACILITATOR } from '../lib/facilitator.js';
import { configuredOrigin } from '../lib/origin.js';
import { decidePaid, settleOnly, verifyOnly } from '../lib/paid.js';

const LOCAL = 'http://127.0.0.1:18402';
const requirement = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: `0x${'1'.repeat(40)}`,
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: {},
};
const fakePayload = () => ({ x402Version: 2, payload: { signature: randomBytes(48).toString('base64') } });
const headerOf = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake fetch that answers by path and records every call; nothing leaves the process. */
function fakeFetch(answers) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const path = new URL(url).pathname.split('/').pop();
    return answers[path]();
  };
  return { fn, calls };
}
const approving = () =>
  fakeFetch({
    verify: () => json({ isValid: true }),
    settle: () => json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532' }),
  });
/** A 3xx reply whose headers record every name read, so a test can show Location is never read. */
function redirectReply(read) {
  return { status: 302, headers: { get: (name) => read.push(name) && null }, body: null };
}

describe('configuredFacilitator: off by default, and the loopback path unchanged', () => {
  it('neither setting: facilitator-not-given', () => {
    for (const env of [{}, undefined, null]) {
      expect(configuredFacilitator(env)).toEqual({ ok: false, code: 'facilitator-not-given' });
    }
  });

  it('the loopback setting alone gives exactly what lib/origin.js gives, as the local kind', () => {
    for (const value of [LOCAL, 'http://127.0.0.1:1', 'http://127.0.0.1:65535', '', 'http://localhost:4319', 'x']) {
      const before = configuredOrigin(value);
      const now = configuredFacilitator({ DEMO_FACILITATOR_URL: value });
      expect(now).toEqual(
        before.ok ? { ok: true, base: before.origin, kind: 'local' } : { ok: false, code: 'facilitator-not-given' },
      );
    }
  });

  it('the loopback path keeps working with every other switch, the weakening ones included', () => {
    const env = {
      DEMO_FACILITATOR_URL: LOCAL,
      DEMO_SETTLE_ORDER: 'after',
      DEMO_FACILITATOR_ERROR: 'paid',
      DEMO_MODE: 'weakened',
    };
    expect(configuredFacilitator(env)).toEqual({ ok: true, base: LOCAL, kind: 'local' });
  });
});

describe('configuredFacilitator: the one public address', () => {
  it('the constant is that address, and the exact value selects it as the public kind', () => {
    expect(PUBLIC_FACILITATOR).toBe('https://x402.org/facilitator');
    expect(configuredFacilitator({ DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR })).toEqual({
      ok: true,
      base: 'https://x402.org/facilitator',
      kind: 'public',
    });
  });

  it.each([
    ['empty', ''],
    ['www.', 'https://www.x402.org/facilitator'],
    ['a trailing slash', 'https://x402.org/facilitator/'],
    ['http', 'http://x402.org/facilitator'],
    ['port 443 written out', 'https://x402.org:443/facilitator'],
    ['another port', 'https://x402.org:8443/facilitator'],
    ['a user and password', 'https://user:pass@x402.org/facilitator'],
    ['a user', 'https://user@x402.org/facilitator'],
    ['a query', 'https://x402.org/facilitator?a=1'],
    ['a fragment', 'https://x402.org/facilitator#x'],
    ['capitals', 'HTTPS://X402.ORG/FACILITATOR'],
    ['a capital in the path', 'https://x402.org/Facilitator'],
    ['a leading space', ' https://x402.org/facilitator'],
    ['a trailing space', 'https://x402.org/facilitator '],
    ['a trailing new line', 'https://x402.org/facilitator\n'],
    ['the host only', 'https://x402.org'],
    ['the host and a slash', 'https://x402.org/'],
    ['no scheme', 'x402.org/facilitator'],
    ['a trailing dot on the host', 'https://x402.org./facilitator'],
    ['a longer path', 'https://x402.org/facilitator/verify'],
    ['another host', 'https://example.invalid/facilitator'],
    ['a loopback address', 'http://127.0.0.1:4319'],
  ])('%s: facilitator-not-given, and the value is not echoed', (_name, value) => {
    const r = configuredFacilitator({ DEMO_PUBLIC_FACILITATOR: value });
    expect(r).toEqual({ ok: false, code: 'facilitator-not-given' });
    if (value !== '') expect(JSON.stringify(r).includes(value)).toBe(false);
  });

  it('the address is never taken from the environment: no other setting can change it', () => {
    const other = 'https://example.invalid/facilitator';
    const env = { DEMO_PUBLIC_FACILITATOR: other, PUBLIC_FACILITATOR: other, DEMO_PUBLIC_FACILITATOR_URL: other };
    expect(configuredFacilitator(env)).toEqual({ ok: false, code: 'facilitator-not-given' });
    expect(configuredFacilitator({ ...env, DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR }).base).toBe(
      PUBLIC_FACILITATOR,
    );
  });

  it('both settings at once: facilitator-ambiguous, whatever their values', () => {
    for (const local of [LOCAL, '', 'x']) {
      for (const pub of [PUBLIC_FACILITATOR, '', 'x']) {
        expect(configuredFacilitator({ DEMO_FACILITATOR_URL: local, DEMO_PUBLIC_FACILITATOR: pub })).toEqual({
          ok: false,
          code: 'facilitator-ambiguous',
        });
      }
    }
  });

  it('with DEMO_SETTLE_ORDER=after or DEMO_FACILITATOR_ERROR=paid: public-facilitator-weakened', () => {
    const pub = { DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR };
    for (const extra of [
      { DEMO_SETTLE_ORDER: 'after' },
      { DEMO_FACILITATOR_ERROR: 'paid' },
      { DEMO_SETTLE_ORDER: 'after', DEMO_FACILITATOR_ERROR: 'paid' },
    ]) {
      expect(configuredFacilitator({ ...pub, ...extra })).toEqual({ ok: false, code: 'public-facilitator-weakened' });
    }
  });

  it('DEMO_MODE, DEMO_PAYTO and DEMO_PAYMENT_CHECK stay allowed, and near misses of the weakening values do not count', () => {
    const env = {
      DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR,
      DEMO_MODE: 'weakened',
      DEMO_PAYTO: 'shared',
      DEMO_PAYMENT_CHECK: 'strict',
      DEMO_SETTLE_ORDER: 'After',
      DEMO_FACILITATOR_ERROR: 'paid ',
    };
    expect(configuredFacilitator(env)).toEqual({ ok: true, base: PUBLIC_FACILITATOR, kind: 'public' });
  });
});

describe('facilitatorFromBase: the same rule for a base already in hand', () => {
  it('the public constant is the public kind, a loopback origin the local kind, anything else refused', () => {
    expect(facilitatorFromBase(PUBLIC_FACILITATOR)).toEqual({ ok: true, base: PUBLIC_FACILITATOR, kind: 'public' });
    expect(facilitatorFromBase(LOCAL)).toEqual({ ok: true, base: LOCAL, kind: 'local' });
    for (const v of [undefined, null, '', `${PUBLIC_FACILITATOR}/`, 'https://www.x402.org/facilitator', 7]) {
      expect(facilitatorFromBase(v)).toEqual({ ok: false, code: 'facilitator-not-given' });
    }
  });
});

describe('the public path through lib/paid.js, with a fake fetch only', () => {
  it('exactly two calls, to /verify and /settle, POST with redirect manual and one header', async () => {
    const f = approving();
    const payload = fakePayload();
    const r = await decidePaid({
      headerValue: headerOf(payload),
      requirement,
      facilitatorOrigin: PUBLIC_FACILITATOR,
      fetch: f.fn,
    });
    expect(r).toEqual({
      paid: true,
      reason: 'paid',
      settled: { transaction: 'stand-in-test', network: 'eip155:84532' },
    });
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://x402.org/facilitator/verify',
      'https://x402.org/facilitator/settle',
    ]);
    for (const c of f.calls) {
      expect([c.init.method, c.init.redirect]).toEqual(['POST', 'manual']);
      expect(c.init.headers).toEqual({ 'content-type': 'application/json' });
      const body = JSON.parse(c.init.body);
      expect(Object.keys(body).sort()).toEqual(['paymentPayload', 'paymentRequirements', 'x402Version']);
      expect(body).toEqual({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirement });
    }
  });

  it('no path, home folder or environment text in any URL, header or body', async () => {
    const f = approving();
    await decidePaid({
      headerValue: headerOf(fakePayload()),
      requirement,
      facilitatorOrigin: PUBLIC_FACILITATOR,
      fetch: f.fn,
    });
    const sent = f.calls.map((c) => `${c.url}\n${JSON.stringify(c.init.headers)}\n${c.init.body}`).join('\n');
    const local = [homedir(), tmpdir(), process.cwd(), '/Users/', '/home/', 'DEMO_', 'file:'];
    expect(local.filter((t) => t !== '' && sent.includes(t))).toEqual([]);
    const envValues = Object.values(process.env).filter((v) => typeof v === 'string' && v.length >= 8);
    expect(envValues.filter((v) => sent.includes(v)).length).toBe(0);
  });

  it('a 3xx from verify is verify-failed, is never followed, and its Location is never read', async () => {
    const read = [];
    const f = fakeFetch({ verify: () => redirectReply(read), settle: () => json({ success: true, transaction: 't' }) });
    const r = await decidePaid({
      headerValue: headerOf(fakePayload()),
      requirement,
      facilitatorOrigin: PUBLIC_FACILITATOR,
      fetch: f.fn,
    });
    expect(r).toEqual({ paid: false, reason: 'verify-failed' });
    expect([f.calls.length, read]).toEqual([1, []]);
  });

  it('a 3xx from settle is settle-failed, is never followed, and its Location is never read', async () => {
    const read = [];
    const f = fakeFetch({ verify: () => json({ isValid: true }), settle: () => redirectReply(read) });
    const r = await decidePaid({
      headerValue: headerOf(fakePayload()),
      requirement,
      facilitatorOrigin: PUBLIC_FACILITATOR,
      fetch: f.fn,
    });
    expect(r).toEqual({ paid: false, reason: 'settle-failed' });
    expect([f.calls.map((c) => c.url), read]).toEqual([
      ['https://x402.org/facilitator/verify', 'https://x402.org/facilitator/settle'],
      [],
    ]);
  });

  it('verifyOnly and settleOnly use the same two URLs, and a near-miss base sends nothing', async () => {
    const f = approving();
    const options = {
      headerValue: headerOf(fakePayload()),
      requirement,
      facilitatorOrigin: PUBLIC_FACILITATOR,
      fetch: f.fn,
    };
    expect(await verifyOnly(options)).toEqual({ valid: true });
    expect(await settleOnly(options)).toEqual({ settled: true });
    expect(f.calls.map((c) => c.url)).toEqual([
      'https://x402.org/facilitator/verify',
      'https://x402.org/facilitator/settle',
    ]);
    const g = approving();
    const near = { ...options, facilitatorOrigin: `${PUBLIC_FACILITATOR}/`, fetch: g.fn };
    expect(await decidePaid(near)).toEqual({ paid: false, reason: 'facilitator-missing' });
    expect(await verifyOnly(near)).toEqual({ valid: false, reason: 'not-sent' });
    expect(await settleOnly(near)).toEqual({ settled: false });
    expect(g.calls.length).toBe(0);
  });
});
