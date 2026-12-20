// Unit tests for lib/paid.js, the test-only fake paid path. No server is started and nothing is
// sent: every test injects its own fetch. The fake payment is made at run time from random bytes; it
// is not a payment. These tests say nothing about real facilitators, buyers or settlement.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deadlinesOf, decidePaid, paymentFingerprint, paymentResourceProblem, RESOURCE_MISMATCH } from '../lib/paid.js';

const ORIGIN = 'http://127.0.0.1:18402';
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
const HEX64 = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/;

/** A fake fetch answering verify and settle in turn, and recording only the URL and options of each call. */
function fakeFetch(verifyReply, settleReply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return url.endsWith('/verify') ? verifyReply() : settleReply();
  };
  return { fn, calls };
}
const run = (headerValue, fetch, extra = {}) =>
  decidePaid({ headerValue, requirement, facilitatorOrigin: ORIGIN, fetch, ...extra });
const valid = () =>
  fakeFetch(
    () => json({ isValid: true }),
    () => json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532' }),
  );

describe('decidePaid (a test-only fake paid path)', () => {
  it('no header gives no-header and sends nothing', async () => {
    const f = valid();
    for (const h of [undefined, null, '']) expect(await run(h, f.fn)).toEqual({ paid: false, reason: 'no-header' });
    expect(f.calls.length).toBe(0);
  });
  it('a non-text or oversized header is refused and sends nothing', async () => {
    const f = valid();
    expect(await run(42, f.fn)).toEqual({ paid: false, reason: 'header-not-text' });
    expect(await run('A'.repeat(8 * 1024 + 4), f.fn)).toEqual({ paid: false, reason: 'header-too-large' });
    expect(f.calls.length).toBe(0);
  });
  it('an undecodable header or a payload that is not an object is refused', async () => {
    const f = valid();
    expect(await run('not base64!', f.fn)).toEqual({ paid: false, reason: 'header-not-base64-json' });
    expect(await run(Buffer.from('not json').toString('base64'), f.fn)).toEqual({
      paid: false,
      reason: 'header-not-base64-json',
    });
    for (const v of [[1, 2], 'text', 7])
      expect(await run(headerOf(v), f.fn)).toEqual({ paid: false, reason: 'payload-not-object' });
    expect(f.calls.length).toBe(0);
  });
  it('a valid verify and a valid settle mean paid, with the expected requests', async () => {
    const f = valid();
    const payload = fakePayload();
    expect(await run(headerOf(payload), f.fn)).toEqual({
      paid: true,
      reason: 'paid',
      settled: { transaction: 'stand-in-test', network: 'eip155:84532' },
    });
    expect(f.calls.map((c) => c.url)).toEqual([`${ORIGIN}/verify`, `${ORIGIN}/settle`]);
    for (const c of f.calls) {
      expect(c.init.method).toBe('POST');
      expect(c.init.redirect).toBe('manual');
      expect(JSON.parse(c.init.body)).toEqual({
        x402Version: 2,
        paymentPayload: payload,
        paymentRequirements: requirement,
      });
    }
  });
  it("paid carries only the settle reply's transaction, network and payer, each only if it is text", async () => {
    const payer = `0x${'3'.repeat(40)}`;
    const f = fakeFetch(
      () => json({ isValid: true, payer }),
      () =>
        json({ success: true, transaction: 'stand-in-tx', network: 'eip155:84532', payer, amount: '1000', extra: 'x' }),
    );
    expect(await run(headerOf(fakePayload()), f.fn)).toEqual({
      paid: true,
      reason: 'paid',
      settled: { transaction: 'stand-in-tx', network: 'eip155:84532', payer },
    });
    const g = fakeFetch(
      () => json({ isValid: true }),
      () => json({ success: true, transaction: 'stand-in-tx', network: 7, payer: null }),
    );
    expect(await run(headerOf(fakePayload()), g.fn)).toEqual({
      paid: true,
      reason: 'paid',
      settled: { transaction: 'stand-in-tx' },
    });
  });
  it('a verify failure, a settle failure and a missing header give no settled values', async () => {
    const results = [
      await run(undefined, valid().fn),
      await run(
        headerOf(fakePayload()),
        fakeFetch(
          () => json({ isValid: false }),
          () => json({ success: true, transaction: 'x' }),
        ).fn,
      ),
      await run(
        headerOf(fakePayload()),
        fakeFetch(
          () => json({ isValid: true }),
          () => json({ success: false, transaction: 'x' }),
        ).fn,
      ),
      await run(
        headerOf(fakePayload()),
        fakeFetch(
          () => json({ isValid: true }),
          () => json({ error: 'x' }, 500),
        ).fn,
      ),
      // success true with no transaction stays unpaid (reply-bad-shape), so no receipt can follow.
      await run(
        headerOf(fakePayload()),
        fakeFetch(
          () => json({ isValid: true }),
          () => json({ success: true }),
        ).fn,
      ),
    ];
    expect(results.map((r) => r.paid)).toEqual([false, false, false, false, false]);
    for (const r of results) expect('settled' in r).toBe(false);
  });
  it('isValid false gives verify-not-valid and settle is never called', async () => {
    const f = fakeFetch(
      () => json({ isValid: false, invalidReason: 'test' }),
      () => json({ success: true, transaction: 'x' }),
    );
    expect(await run(headerOf(fakePayload()), f.fn)).toEqual({ paid: false, reason: 'verify-not-valid' });
    expect(f.calls.length).toBe(1);
  });
  it('a non-200 or redirecting verify gives verify-failed', async () => {
    for (const reply of [
      () => json({ error: 'x' }, 500),
      () => new Response(null, { status: 302, headers: { location: '/x' } }),
    ]) {
      const f = fakeFetch(reply, () => json({ success: true, transaction: 'x' }));
      expect(await run(headerOf(fakePayload()), f.fn)).toEqual({ paid: false, reason: 'verify-failed' });
      expect(f.calls.length).toBe(1);
    }
  });
  it('a non-200 settle, success false, or a bad reply shape are each unpaid', async () => {
    const cases = [
      [() => json({ error: 'x' }, 500), 'settle-failed'],
      [() => json({ success: false, transaction: '' }), 'settle-not-success'],
      [() => json({ success: true }), 'reply-bad-shape'],
      [() => json([1, 2]), 'reply-bad-shape'],
    ];
    for (const [settle, reason] of cases) {
      const f = fakeFetch(() => json({ isValid: true }), settle);
      expect(await run(headerOf(fakePayload()), f.fn)).toEqual({ paid: false, reason });
    }
  });
  it('a thrown error, and a fetch that never answers until aborted, both mean unpaid', async () => {
    const thrown = async () => {
      throw new Error('test');
    };
    expect(await run(headerOf(fakePayload()), thrown)).toEqual({ paid: false, reason: 'verify-failed' });
    const never = (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }),
      );
    const t0 = Date.now();
    expect(await run(headerOf(fakePayload()), never, { timeoutMs: 100 })).toEqual({ paid: false, reason: 'timeout' });
    expect(Date.now() - t0 < 1000).toBe(true);
  });
  it('a facilitator origin other than the literal 127.0.0.1 sends nothing', async () => {
    const f = valid();
    for (const origin of [
      undefined,
      'http://localhost:18402',
      'https://127.0.0.1:18402',
      'http://127.0.0.1:18402/',
      'http://10.0.0.1:18402',
    ]) {
      const r = await decidePaid({
        headerValue: headerOf(fakePayload()),
        requirement,
        facilitatorOrigin: origin,
        fetch: f.fn,
      });
      expect(r).toEqual({ paid: false, reason: 'facilitator-missing' });
    }
    expect(f.calls.length).toBe(0);
    // Without a fetch function nothing can be sent at all.
    expect(await decidePaid({ headerValue: headerOf(fakePayload()), requirement, facilitatorOrigin: ORIGIN })).toEqual({
      paid: false,
      reason: 'facilitator-missing',
    });
  });
  it('no result holds the header value, a 64-hex string or the origin text', async () => {
    const header = headerOf(fakePayload());
    const results = [
      await run(header, valid().fn),
      await run(
        header,
        fakeFetch(
          () => json({ isValid: false }),
          () => json({}),
        ).fn,
      ),
      await decidePaid({
        headerValue: header,
        requirement,
        facilitatorOrigin: 'http://localhost:1',
        fetch: valid().fn,
      }),
    ];
    const text = JSON.stringify(results);
    expect(text.includes(header)).toBe(false);
    expect(HEX64.test(text)).toBe(false);
    expect(text.includes('127.0.0.1') || text.includes('localhost')).toBe(false);
  });
});

describe('decidePaid deadlines: verify and settle each have their own', () => {
  /** A reply that never comes: it rejects only when the request's own deadline aborts it. */
  const hangs = (_url, init) =>
    new Promise((_resolve, reject) =>
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }),
    );
  const settleReply = () => json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532' });

  it('defaults: verify 1000 ms, settle 8000 ms', () => {
    expect(deadlinesOf()).toEqual({ verifyMs: 1000, settleMs: 8000 });
    expect(deadlinesOf({})).toEqual({ verifyMs: 1000, settleMs: 8000 });
  });
  it('caps: verify 2000 ms, settle 10000 ms; values below a cap are kept', () => {
    expect(deadlinesOf({ timeoutMs: 60_000, settleTimeoutMs: 60_000 })).toEqual({ verifyMs: 2000, settleMs: 10_000 });
    expect(deadlinesOf({ timeoutMs: 1500, settleTimeoutMs: 9000 })).toEqual({ verifyMs: 1500, settleMs: 9000 });
  });
  it('a deadline that is not a positive whole number falls back to its default', () => {
    for (const v of [0, -1, 1.5, '5000', null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(deadlinesOf({ timeoutMs: v, settleTimeoutMs: v }), String(v)).toEqual({ verifyMs: 1000, settleMs: 8000 });
    }
  });
  it('control: a settle that answers inside a short settleTimeoutMs is paid', async () => {
    const slowSettle = async (url) =>
      url.endsWith('/verify')
        ? json({ isValid: true })
        : new Promise((resolve) => setTimeout(() => resolve(settleReply()), 50));
    expect(await run(headerOf(fakePayload()), slowSettle, { settleTimeoutMs: 500 })).toEqual({
      paid: true,
      reason: 'paid',
      settled: { transaction: 'stand-in-test', network: 'eip155:84532' },
    });
  });
  it('a settle with no answer inside settleTimeoutMs is unpaid with reason timeout', async () => {
    const calls = [];
    const settleHangs = async (url, init) => {
      calls.push(url);
      return url.endsWith('/verify') ? json({ isValid: true }) : hangs(url, init);
    };
    const t0 = Date.now();
    expect(await run(headerOf(fakePayload()), settleHangs, { settleTimeoutMs: 100 })).toEqual({
      paid: false,
      reason: 'timeout',
    });
    expect(Date.now() - t0 < 1000).toBe(true);
    expect(calls).toEqual([`${ORIGIN}/verify`, `${ORIGIN}/settle`]);
  });
  it('verify still times out at its own timeoutMs, whatever settleTimeoutMs is; settle is not called', async () => {
    const calls = [];
    const verifyHangs = async (url, init) => {
      calls.push(url);
      return url.endsWith('/verify') ? hangs(url, init) : settleReply();
    };
    const t0 = Date.now();
    expect(await run(headerOf(fakePayload()), verifyHangs, { timeoutMs: 100, settleTimeoutMs: 10_000 })).toEqual({
      paid: false,
      reason: 'timeout',
    });
    expect(Date.now() - t0 < 1000).toBe(true);
    expect(calls).toEqual([`${ORIGIN}/verify`]);
  });
});

describe('paymentResourceProblem (for a route bound to its query)', () => {
  const EXPECTED = 'http://127.0.0.1:4319/api/query?a=1';
  const withResource = (resource) => headerOf({ ...fakePayload(), resource });

  it('the same url, exactly, gives null', () => {
    expect(paymentResourceProblem(withResource({ url: EXPECTED }), EXPECTED)).toBeNull();
    // Other resource fields are not compared.
    expect(paymentResourceProblem(withResource({ url: EXPECTED, description: 'd' }), EXPECTED)).toBeNull();
  });

  it('another query, no query, another path, another origin or any other spelling is a mismatch', () => {
    for (const url of [
      'http://127.0.0.1:4319/api/query?a=2',
      'http://127.0.0.1:4319/api/query',
      'http://127.0.0.1:4319/api/query?',
      'http://127.0.0.1:4319/api/query?a=1&b=2',
      'http://127.0.0.1:4319/api/query?A=1',
      'http://127.0.0.1:4319/api/query?a=1#part',
      'http://127.0.0.1:4319/api/paid?a=1',
      'http://127.0.0.1:4320/api/query?a=1',
      'http://[::1]:4319/api/query?a=1',
      `${EXPECTED} `,
      ` ${EXPECTED}`,
      '',
    ]) {
      expect(paymentResourceProblem(withResource({ url }), EXPECTED), url).toBe(RESOURCE_MISMATCH);
    }
  });

  it('a missing or malformed resource is a mismatch', () => {
    expect(paymentResourceProblem(headerOf(fakePayload()), EXPECTED)).toBe(RESOURCE_MISMATCH);
    for (const resource of [null, EXPECTED, [EXPECTED], 7, true, {}, { url: null }, { url: 7 }, { url: [EXPECTED] }]) {
      expect(paymentResourceProblem(withResource(resource), EXPECTED)).toBe(RESOURCE_MISMATCH);
    }
  });

  it('a payment that cannot be decoded is a mismatch, and nothing throws', () => {
    const tooLarge = headerOf({ ...fakePayload(), resource: { url: EXPECTED }, pad: 'x'.repeat(9000) });
    for (const headerValue of [
      undefined,
      null,
      '',
      7,
      {},
      'not base64!',
      'YQ',
      headerOf([1, 2]),
      headerOf('text'),
      tooLarge,
    ]) {
      expect(paymentResourceProblem(headerValue, EXPECTED)).toBe(RESOURCE_MISMATCH);
    }
  });

  it('an expected url that is not text, or is empty, is a mismatch even for an equal resource', () => {
    for (const expected of [undefined, null, '', 7, { url: EXPECTED }, new URL(EXPECTED)]) {
      expect(paymentResourceProblem(withResource({ url: expected }), expected)).toBe(RESOURCE_MISMATCH);
    }
  });

  it('the result is only null or the one fixed code: nothing from the payment or the query comes back', () => {
    const secretish = 'a=1&note=c0ffee';
    const header = withResource({ url: `http://127.0.0.1:4319/api/query?${secretish}` });
    const r = paymentResourceProblem(header, EXPECTED);
    expect(r).toBe('resource-mismatch');
    expect(RESOURCE_MISMATCH).toBe('resource-mismatch');
    expect(String(r).includes('c0ffee') || String(r).includes('a=1')).toBe(false);
  });
});

describe('paymentFingerprint (for the repeat-payment switch)', () => {
  const SALT = randomBytes(32).toString('hex');
  const DIGEST = /^[0-9a-f]{64}$/;
  /** A stand-in authorization made at run time from random bytes; it is not a payment. */
  const authOf = (over = {}) => ({
    from: `0x${randomBytes(20).toString('hex')}`,
    to: requirement.payTo,
    value: '1000',
    validAfter: '0',
    validBefore: '1900000000',
    nonce: `0x${randomBytes(32).toString('hex')}`,
    ...over,
  });
  const headerWith = (authorization) =>
    headerOf({ x402Version: 2, payload: { signature: randomBytes(65).toString('hex'), authorization } });

  it('the same payer, nonce, validBefore and salt give the same digest, whatever else differs', () => {
    const auth = authOf();
    const first = paymentFingerprint(headerWith(auth), SALT);
    expect(first).toMatch(DIGEST);
    // Another signature, recipient, amount or start time: still the same payment for this purpose.
    expect(paymentFingerprint(headerWith({ ...auth }), SALT)).toBe(first);
    expect(
      paymentFingerprint(headerWith({ ...auth, to: `0x${'4'.repeat(40)}`, value: '2', validAfter: '1' }), SALT),
    ).toBe(first);
  });

  it('a change to the payer, the nonce, validBefore or the salt gives another digest', () => {
    const auth = authOf();
    const base = paymentFingerprint(headerWith(auth), SALT);
    const changed = [
      paymentFingerprint(headerWith({ ...auth, from: `0x${randomBytes(20).toString('hex')}` }), SALT),
      paymentFingerprint(headerWith({ ...auth, nonce: `0x${randomBytes(32).toString('hex')}` }), SALT),
      paymentFingerprint(headerWith({ ...auth, validBefore: '1900000001' }), SALT),
      paymentFingerprint(headerWith(auth), randomBytes(32).toString('hex')),
    ];
    for (const d of changed) expect(d).toMatch(DIGEST);
    expect(new Set([base, ...changed]).size).toBe(5);
  });

  it('a header it cannot read gives null, and nothing throws', () => {
    const tooLarge = headerOf({ x402Version: 2, payload: { authorization: authOf() }, pad: 'x'.repeat(9000) });
    for (const headerValue of [
      undefined,
      null,
      '',
      7,
      {},
      'not base64!',
      'YQ',
      headerOf([1, 2]),
      headerOf('text'),
      headerOf(fakePayload()),
      headerOf({ x402Version: 2, payload: 'text' }),
      headerOf({ x402Version: 2, payload: [authOf()] }),
      headerOf({ x402Version: 2, authorization: authOf() }),
      tooLarge,
    ]) {
      expect(paymentFingerprint(headerValue, SALT)).toBeNull();
    }
  });

  it('a missing or malformed payer, nonce, validBefore or authorization gives null', () => {
    for (const authorization of [null, 'text', 7, [authOf()]]) {
      expect(paymentFingerprint(headerWith(authorization), SALT)).toBeNull();
    }
    for (const over of [
      { from: undefined },
      { from: '' },
      { from: 7 },
      { from: null },
      { nonce: undefined },
      { nonce: '' },
      { nonce: 7 },
      { nonce: ['0x1'] },
      { validBefore: undefined },
      { validBefore: '' },
      { validBefore: null },
      { validBefore: 1.5 },
      { validBefore: {} },
    ]) {
      expect(paymentFingerprint(headerWith(authOf(over)), SALT), JSON.stringify(over)).toBeNull();
    }
  });

  it('a salt that is not text, or is empty, gives null', () => {
    const header = headerWith(authOf());
    for (const salt of [undefined, null, '', 7, {}, Buffer.from(SALT, 'hex')]) {
      expect(paymentFingerprint(header, salt)).toBeNull();
    }
  });

  it('the result holds nothing from the payment: only a digest comes back', () => {
    const auth = authOf();
    const header = headerWith(auth);
    const r = paymentFingerprint(header, SALT);
    expect(r).toMatch(DIGEST);
    for (const part of [auth.from.slice(2, 18), auth.nonce.slice(2, 18), auth.validBefore, SALT.slice(0, 16)]) {
      expect(r.includes(part.toLowerCase()), part).toBe(false);
    }
    expect(r.includes(header.slice(0, 16))).toBe(false);
  });
});
