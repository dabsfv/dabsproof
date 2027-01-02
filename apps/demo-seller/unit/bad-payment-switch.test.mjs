// Unit tests for the two test-only switches of the bad-payment check (X402-09): DEMO_VERIFY_READ=status
// and DEMO_TERMS_SOURCE=payment. No server is started and nothing is sent: every call into lib/paid.js
// gets its own fake fetch, and the route test replaces the global fetch with one that records calls. The
// fix kit's manager is replaced by one that gives a made-up address and the app's own mapping, so no key
// and no other setting is read. The fake payments are made at run time from random bytes; they are not
// payments. These tests say nothing about real facilitators, buyers or settlement.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@dabsproof/fixkit/next', () => ({
  getPayToManager: () => ({ payToFor: () => PAY_TO, validation: { manifest: MAPPING } }),
}));

import { GET as paidGet } from '../app/api/paid/route.js';
import { configuredFacilitator, PUBLIC_FACILITATOR, PUBLIC_GATE_KEY } from '../lib/facilitator.js';
import {
  demoMode,
  facilitatorErrorIsPaid,
  ignoreQueryBinding,
  READ_STATUS,
  serveRepeatPayment,
  serveUnpaidAfterPaid,
  settleAfterServing,
  sharedPayTo,
  signatureFormOnly,
  strictPaymentCheck,
  TERMS_FROM_PAYMENT,
  termsFromPayment,
  verifyReadsStatusOnly,
} from '../lib/mode.js';
import { decidePaid, PAID_ON_STATUS, settleOnly, verifyOnly } from '../lib/paid.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const LOCAL = 'http://127.0.0.1:18402';
const requirement = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: `0x${'1'.repeat(40)}`,
  amount: '1000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: {},
};
/** The payment's own terms: the route's, with a lower amount. */
const accepted = { ...requirement, amount: '1' };
const payloadOf = (extra = {}) => ({
  x402Version: 2,
  payload: { signature: randomBytes(65).toString('hex') },
  ...extra,
});
const headerOf = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = () => {
  throw new Error('stand-in');
};

/** A fake fetch answering verify and settle, recording each call's URL and body text. */
function fakeFetch(verifyReply, settleReply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: init.body });
    return url.endsWith('/verify') ? verifyReply() : settleReply();
  };
  return { fn, calls };
}
const approving = () =>
  fakeFetch(
    () => json({ isValid: true }),
    () => json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532' }),
  );
const run = (headerValue, fetch, extra = {}) =>
  decidePaid({ headerValue, requirement, facilitatorOrigin: LOCAL, fetch, ...extra });
const sentRequirements = (call) => JSON.parse(call.body).paymentRequirements;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete globalThis[PUBLIC_GATE_KEY];
});

describe.each([
  { fn: verifyReadsStatusOnly, variable: 'DEMO_VERIFY_READ', word: 'status', constant: READ_STATUS },
  { fn: termsFromPayment, variable: 'DEMO_TERMS_SOURCE', word: 'payment', constant: TERMS_FROM_PAYMENT },
])('$variable', ({ fn, variable, word, constant }) => {
  it.each([
    { name: 'the exact word', value: word, on: true },
    { name: 'a capital letter', value: `${word[0].toUpperCase()}${word.slice(1)}`, on: false },
    { name: 'all capitals', value: word.toUpperCase(), on: false },
    { name: 'a leading space', value: ` ${word}`, on: false },
    { name: 'a trailing space', value: `${word} `, on: false },
    { name: 'empty', value: '', on: false },
    { name: 'unset', value: undefined, on: false },
    { name: 'one', value: '1', on: false },
    { name: 'true', value: 'true', on: false },
    { name: 'on', value: 'on', on: false },
    { name: 'off', value: 'off', on: false },
    { name: 'the other switch word', value: word === 'status' ? 'payment' : 'status', on: false },
  ])('$name gives $on', ({ value, on }) => {
    expect(fn(value === undefined ? {} : { [variable]: value })).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(constant).toBe(word);
    const others = Object.fromEntries(
      [
        'DEMO_MODE',
        'DEMO_PAYTO',
        'DEMO_PAYMENT_CHECK',
        'DEMO_FACILITATOR_ERROR',
        'DEMO_SETTLE_ORDER',
        'DEMO_UNPAID_AFTER_PAID',
        'DEMO_QUERY_BINDING',
        'DEMO_REPEAT_PAYMENT',
        'DEMO_VERIFY_READ',
        'DEMO_TERMS_SOURCE',
        'DEMO_SIGNATURE_CHECK',
        'DEMO_SETTLED_COPIES',
      ]
        .filter((name) => name !== variable)
        .map((name) => [name, word]),
    );
    expect(fn(others)).toBe(false);
    const only = { [variable]: word };
    expect([
      demoMode(only),
      sharedPayTo(only),
      strictPaymentCheck(only),
      facilitatorErrorIsPaid(only),
      settleAfterServing(only),
      serveUnpaidAfterPaid(only),
      ignoreQueryBinding(only),
      serveRepeatPayment(only),
      fn === verifyReadsStatusOnly ? termsFromPayment(only) : verifyReadsStatusOnly(only),
      signatureFormOnly(only),
    ]).toEqual(['default', false, false, false, false, false, false, false, false, false]);
  });
});

describe('configuredFacilitator with the two switches', () => {
  const pub = { DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR };

  it('either switch with the public address: public-facilitator-weakened, the fixed code only', () => {
    for (const extra of [
      { DEMO_VERIFY_READ: 'status' },
      { DEMO_TERMS_SOURCE: 'payment' },
      { DEMO_VERIFY_READ: 'status', DEMO_TERMS_SOURCE: 'payment' },
    ]) {
      expect(configuredFacilitator({ ...pub, ...extra })).toEqual({ ok: false, code: 'public-facilitator-weakened' });
    }
  });

  it('near misses of the two values do not count, so the public address stays allowed', () => {
    for (const extra of [
      { DEMO_VERIFY_READ: 'Status' },
      { DEMO_VERIFY_READ: 'status ' },
      { DEMO_TERMS_SOURCE: 'Payment' },
      { DEMO_TERMS_SOURCE: '' },
    ]) {
      expect(configuredFacilitator({ ...pub, ...extra })).toEqual({
        ok: true,
        base: PUBLIC_FACILITATOR,
        kind: 'public',
      });
    }
  });

  it('the loopback path keeps working with both switches on', () => {
    const env = { DEMO_FACILITATOR_URL: LOCAL, DEMO_VERIFY_READ: 'status', DEMO_TERMS_SOURCE: 'payment' };
    expect(configuredFacilitator(env)).toEqual({ ok: true, base: LOCAL, kind: 'local' });
  });
});

describe('lib/paid.js with both options off: exactly as before', () => {
  it('every option value other than true gives the same result and the same request bodies, byte for byte', async () => {
    const payload = payloadOf({ accepted });
    const header = headerOf(payload);
    const base = approving();
    const usual = await run(header, base.fn);
    expect(usual.paid).toBe(true);
    const expected = JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirement });
    expect(base.calls.map((c) => c.body)).toEqual([expected, expected]);
    for (const extra of [
      { statusOnly: false, paymentTerms: false },
      { statusOnly: undefined, paymentTerms: undefined },
      { statusOnly: 'true', paymentTerms: 1 },
      { statusOnly: 'status', paymentTerms: 'payment' },
    ]) {
      const f = approving();
      expect(await run(header, f.fn, extra)).toEqual(usual);
      expect(f.calls).toEqual(base.calls);
    }
  });

  it('a payment with no accepted entry is still sent with the route terms', async () => {
    const f = approving();
    expect((await run(headerOf(payloadOf()), f.fn)).paid).toBe(true);
    expect(f.calls.map(sentRequirements)).toEqual([requirement, requirement]);
  });
});

describe('lib/paid.js statusOnly (DEMO_VERIFY_READ=status)', () => {
  const header = headerOf(payloadOf());
  const settledOk = () => json({ success: true, transaction: 'stand-in-test' });
  /** settled: what the option's result carries for a receipt, or null when it must carry nothing. */
  const cases = [
    {
      name: 'verify and settle both give a clear yes',
      verify: () => json({ isValid: true }),
      settle: () =>
        json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532', payer: PAY_TO, other: 'x' }),
      usual: 'paid',
      status: PAID_ON_STATUS,
      settled: { transaction: 'stand-in-test', network: 'eip155:84532', payer: PAY_TO },
    },
    {
      name: 'verify says isValid false',
      verify: () => json({ isValid: false }),
      settle: () => json({ success: false }),
      usual: 'verify-not-valid',
      status: PAID_ON_STATUS,
      settled: null,
    },
    {
      name: 'verify answers 200 with no JSON',
      verify: () => new Response('not json'),
      settle: settledOk,
      usual: 'reply-bad-shape',
      status: PAID_ON_STATUS,
      settled: { transaction: 'stand-in-test' },
    },
    {
      name: 'settle says success false',
      verify: () => json({ isValid: true }),
      settle: () => json({ success: false }),
      usual: 'settle-not-success',
      status: PAID_ON_STATUS,
      settled: null,
    },
    {
      name: 'settle says success false and names a transaction',
      verify: () => json({ isValid: true }),
      settle: () => json({ success: false, transaction: 'stand-in-test' }),
      usual: 'settle-not-success',
      status: PAID_ON_STATUS,
      settled: null,
    },
    {
      name: 'settle answers 200 with no JSON',
      verify: () => json({ isValid: true }),
      settle: () => new Response('not json'),
      usual: 'reply-bad-shape',
      status: PAID_ON_STATUS,
      settled: null,
    },
    {
      name: 'settle names no transaction',
      verify: () => json({ isValid: true }),
      settle: () => json({ success: true }),
      usual: 'reply-bad-shape',
      status: PAID_ON_STATUS,
      settled: null,
    },
    {
      name: 'verify answers 500',
      verify: () => json({}, 500),
      settle: settledOk,
      usual: 'verify-failed',
      status: 'verify-failed',
      settled: null,
    },
    {
      name: 'verify throws',
      verify: throws,
      settle: settledOk,
      usual: 'verify-failed',
      status: 'verify-failed',
      settled: null,
    },
    {
      name: 'settle answers 500 after a 200 from verify',
      verify: () => json({ isValid: false }),
      settle: () => json({}, 500),
      usual: 'verify-not-valid',
      status: 'settle-failed',
      settled: null,
    },
  ];

  it.each(cases)('$name: default $usual, with the option $status', async (row) => {
    const { verify, settle, usual, status, settled } = row;
    const a = fakeFetch(verify, settle);
    expect((await run(header, a.fn)).reason).toBe(usual);
    const b = fakeFetch(verify, settle);
    const weak = await run(header, b.fn, { statusOnly: true });
    expect(weak.reason).toBe(status);
    expect(weak.paid).toBe(status === PAID_ON_STATUS);
    // Only a settle reply that really says it succeeded gives a settled; without one no receipt can be made.
    expect('settled' in weak).toBe(settled !== null);
    if (settled !== null) expect(weak.settled).toEqual(settled);
  });

  it('verifyOnly and settleOnly: any 200 counts with the option, and only a clear yes without it', async () => {
    const no = () =>
      fakeFetch(
        () => json({ isValid: false }),
        () => json({ success: false }),
      );
    const options = (fetch, extra = {}) => ({
      headerValue: header,
      requirement,
      facilitatorOrigin: LOCAL,
      fetch,
      ...extra,
    });
    expect(await verifyOnly(options(no().fn))).toEqual({ valid: false, reason: 'verify-not-valid' });
    expect(await verifyOnly(options(no().fn, { statusOnly: true }))).toEqual({ valid: true });
    expect(await settleOnly(options(no().fn))).toEqual({ settled: false });
    expect(await settleOnly(options(no().fn, { statusOnly: true }))).toEqual({ settled: true });
    const failing = () =>
      fakeFetch(
        () => json({}, 500),
        () => json({}, 500),
      );
    expect(await verifyOnly(options(failing().fn, { statusOnly: true }))).toEqual({
      valid: false,
      reason: 'verify-failed',
    });
    expect(await settleOnly(options(failing().fn, { statusOnly: true }))).toEqual({ settled: false });
  });
});

describe('lib/paid.js paymentTerms (DEMO_TERMS_SOURCE=payment)', () => {
  it("off, the route's terms are sent; on, the payment's own accepted entry, for verify and settle alike", async () => {
    const payload = payloadOf({ accepted });
    const header = headerOf(payload);
    const a = approving();
    await run(header, a.fn);
    expect(a.calls.map(sentRequirements)).toEqual([requirement, requirement]);
    const b = approving();
    expect((await run(header, b.fn, { paymentTerms: true })).paid).toBe(true);
    expect(b.calls.map(sentRequirements)).toEqual([accepted, accepted]);
    expect(b.calls.map((c) => JSON.parse(c.body).paymentPayload)).toEqual([payload, payload]);
  });

  it('on, a payment with no accepted object gives accepted-missing and sends nothing', async () => {
    for (const extra of [{}, { accepted: null }, { accepted: [accepted] }, { accepted: 'terms' }]) {
      const f = approving();
      expect(await run(headerOf(payloadOf(extra)), f.fn, { paymentTerms: true })).toEqual({
        paid: false,
        reason: 'accepted-missing',
      });
      expect(f.calls).toEqual([]);
    }
  });

  it('verifyOnly and settleOnly send the same body, and nothing when there is no accepted entry', async () => {
    const header = headerOf(payloadOf({ accepted }));
    const f = approving();
    const options = { headerValue: header, requirement, facilitatorOrigin: LOCAL, fetch: f.fn, paymentTerms: true };
    expect(await verifyOnly(options)).toEqual({ valid: true });
    expect(await settleOnly(options)).toEqual({ settled: true });
    expect(f.calls.map(sentRequirements)).toEqual([accepted, accepted]);
    const g = approving();
    const missing = { ...options, headerValue: headerOf(payloadOf()), fetch: g.fn };
    expect(await verifyOnly(missing)).toEqual({ valid: false, reason: 'not-sent' });
    expect(await settleOnly(missing)).toEqual({ settled: false });
    expect(g.calls).toEqual([]);
  });
});

describe('the public facilitator never gets either weakened behaviour', () => {
  it('lib/paid.js refuses either option with the public kind and sends nothing', async () => {
    const header = headerOf(payloadOf({ accepted }));
    for (const extra of [{ statusOnly: true }, { paymentTerms: true }]) {
      const f = approving();
      const options = {
        headerValue: header,
        requirement,
        facilitatorOrigin: PUBLIC_FACILITATOR,
        fetch: f.fn,
        ...extra,
      };
      expect(await decidePaid(options)).toEqual({ paid: false, reason: 'public-facilitator-weakened' });
      expect(await verifyOnly(options)).toEqual({ valid: false, reason: 'not-sent' });
      expect(await settleOnly(options)).toEqual({ settled: false });
      expect(f.calls).toEqual([]);
    }
  });

  it.each([{ DEMO_VERIFY_READ: 'status' }, { DEMO_TERMS_SOURCE: 'payment' }])(
    '/api/paid with the public setting and %o: 503 with the fixed code, and no call',
    async (extra) => {
      const calls = [];
      vi.stubGlobal('fetch', async (url) => {
        calls.push(String(url));
        throw new Error('stand-in');
      });
      for (const name of [
        'DEMO_MODE',
        'DEMO_PAYTO',
        'DEMO_PAYMENT_CHECK',
        'DEMO_FACILITATOR_ERROR',
        'DEMO_SETTLE_ORDER',
        'DEMO_UNPAID_AFTER_PAID',
        'DEMO_QUERY_BINDING',
        'DEMO_REPEAT_PAYMENT',
        'DEMO_VERIFY_READ',
        'DEMO_TERMS_SOURCE',
        'DEMO_SIGNATURE_CHECK',
        'DEMO_SETTLED_COPIES',
        'DEMO_FACILITATOR_URL',
      ]) {
        vi.stubEnv(name, undefined);
      }
      vi.stubEnv('DEMO_ORIGIN', 'http://127.0.0.1:4319');
      vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
      for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
      const res = await paidGet(
        new Request('http://127.0.0.1:4319/api/paid', {
          headers: { 'payment-signature': headerOf(payloadOf({ accepted })) },
        }),
      );
      expect([res.status, await res.text(), res.headers.has('payment-required')]).toEqual([
        503,
        '{"refused":"public-facilitator-weakened"}',
        false,
      ]);
      expect(calls).toEqual([]);
    },
  );
});
