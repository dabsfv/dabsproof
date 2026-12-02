// The test-only switch for the settlement check, and the separate verify and settle helpers it uses.
// No server is started and nothing is sent: every test passes its own environment and its own fetch.
// The fake payment is made at run time from random bytes; it is not a payment.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  demoMode,
  facilitatorErrorIsPaid,
  SETTLE_AFTER,
  SETTLE_DELAY_MS,
  settleAfterServing,
  sharedPayTo,
  strictPaymentCheck,
} from '../lib/mode.js';
import { settleOnly, verifyOnly } from '../lib/paid.js';

const ORIGIN = 'http://127.0.0.1:18402';
const requirement = { scheme: 'exact', network: 'eip155:84532', amount: '1000', payTo: `0x${'2'.repeat(40)}` };
const header = () =>
  Buffer.from(JSON.stringify({ x402Version: 2, payload: { note: randomBytes(12).toString('hex') } })).toString(
    'base64',
  );
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** A fake fetch that answers by path and records only which path was asked. */
function fakeFetch(answers) {
  const paths = [];
  const fn = async (url) => {
    const path = new URL(url).pathname;
    paths.push(path);
    return answers[path]();
  };
  return { fn, paths };
}
const options = (fetch, h = header()) => ({ headerValue: h, requirement, facilitatorOrigin: ORIGIN, fetch });

describe('settleAfterServing', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_SETTLE_ORDER: 'after' }, on: true },
    { name: 'a capital letter', env: { DEMO_SETTLE_ORDER: 'After' }, on: false },
    { name: 'a leading space', env: { DEMO_SETTLE_ORDER: ' after' }, on: false },
    { name: 'a trailing space', env: { DEMO_SETTLE_ORDER: 'after ' }, on: false },
    { name: 'empty', env: { DEMO_SETTLE_ORDER: '' }, on: false },
    { name: 'unset', env: {}, on: false },
    { name: 'before', env: { DEMO_SETTLE_ORDER: 'before' }, on: false },
    { name: 'true', env: { DEMO_SETTLE_ORDER: 'true' }, on: false },
  ])('$name gives $on', ({ env, on }) => {
    expect(settleAfterServing(env)).toBe(on);
  });

  it('names the value and the test-only delay, and reads only its own variable', () => {
    expect([SETTLE_AFTER, SETTLE_DELAY_MS]).toEqual(['after', 2000]);
    const others = {
      DEMO_MODE: 'after',
      DEMO_PAYTO: 'after',
      DEMO_PAYMENT_CHECK: 'after',
      DEMO_FACILITATOR_ERROR: 'after',
    };
    expect(settleAfterServing(others)).toBe(false);
    const only = { DEMO_SETTLE_ORDER: 'after' };
    expect([demoMode(only), sharedPayTo(only), strictPaymentCheck(only), facilitatorErrorIsPaid(only)]).toEqual([
      'default',
      false,
      false,
      false,
    ]);
  });
});

describe('verifyOnly and settleOnly', () => {
  it('verifyOnly: a valid verify gives valid, and settle is never asked', async () => {
    const f = fakeFetch({ '/verify': () => json({ isValid: true }), '/settle': () => json({ success: true }) });
    expect(await verifyOnly(options(f.fn))).toEqual({ valid: true });
    expect(f.paths).toEqual(['/verify']);
  });

  it('verifyOnly: not valid, an error, or no header give not valid with a reason', async () => {
    const invalid = fakeFetch({ '/verify': () => json({ isValid: false }) });
    expect(await verifyOnly(options(invalid.fn))).toEqual({ valid: false, reason: 'verify-not-valid' });
    const error = fakeFetch({ '/verify': () => json({ error: 'x' }, 500) });
    expect(await verifyOnly(options(error.fn))).toEqual({ valid: false, reason: 'verify-failed' });
    const none = fakeFetch({ '/verify': () => json({ isValid: true }) });
    expect(await verifyOnly(options(none.fn, null))).toEqual({ valid: false, reason: 'not-sent' });
    expect(none.paths).toEqual([]);
  });

  it('settleOnly: asks /settle once; a 500, a thrown fetch or a bad reply never throw', async () => {
    const ok = fakeFetch({ '/settle': () => json({ success: true, transaction: 't' }) });
    expect(await settleOnly(options(ok.fn))).toEqual({ settled: true });
    expect(ok.paths).toEqual(['/settle']);
    const failing = fakeFetch({ '/settle': () => json({ error: 'x' }, 500) });
    expect(await settleOnly(options(failing.fn))).toEqual({ settled: false });
    const throwing = async () => {
      throw new Error('down');
    };
    expect(await settleOnly(options(throwing))).toEqual({ settled: false });
    const bad = fakeFetch({ '/settle': () => new Response('not json', { status: 200 }) });
    expect(await settleOnly(options(bad.fn))).toEqual({ settled: false });
  });

  it('neither result holds the payment header', async () => {
    const h = header();
    const f = fakeFetch({ '/verify': () => json({ isValid: true }), '/settle': () => json({ success: true }) });
    const text = JSON.stringify([await verifyOnly(options(f.fn, h)), await settleOnly(options(f.fn, h))]);
    expect(text.includes(h)).toBe(false);
  });
});
