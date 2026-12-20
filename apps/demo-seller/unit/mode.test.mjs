// The test-only mode switch, and what it does to the reply headers at the source. No server is
// started and nothing is sent. The environment is passed in, so process.env is never changed here.
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { describe, expect, it } from 'vitest';
import {
  demoMode,
  facilitatorErrorIsPaid,
  IGNORE_QUERY,
  ignoreQueryBinding,
  SERVE_REPEAT,
  SERVE_UNPAID,
  serveRepeatPayment,
  serveUnpaidAfterPaid,
  settleAfterServing,
  sharedPayTo,
  strictPaymentCheck,
  WEAKENED,
} from '../lib/mode.js';
import { paidHeaders, paymentRequired } from '../lib/x402.js';

const entry = {
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  price: '1000',
};
const payTo = `0x${'2'.repeat(40)}`;
const url = 'http://127.0.0.1:4319/api/paid';

describe('demoMode', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_MODE: 'weakened' }, mode: 'weakened' },
    { name: 'a capital letter', env: { DEMO_MODE: 'Weakened' }, mode: 'default' },
    { name: 'a leading space', env: { DEMO_MODE: ' weakened' }, mode: 'default' },
    { name: 'a trailing space', env: { DEMO_MODE: 'weakened ' }, mode: 'default' },
    { name: 'empty', env: { DEMO_MODE: '' }, mode: 'default' },
    { name: 'unset', env: {}, mode: 'default' },
    { name: 'one', env: { DEMO_MODE: '1' }, mode: 'default' },
    { name: 'true', env: { DEMO_MODE: 'true' }, mode: 'default' },
    { name: 'default', env: { DEMO_MODE: 'default' }, mode: 'default' },
  ])('$name gives $mode', ({ env, mode }) => {
    expect(demoMode(env)).toBe(mode);
  });

  it('names the one value', () => {
    expect(WEAKENED).toBe('weakened');
  });
});

describe('serveUnpaidAfterPaid', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_UNPAID_AFTER_PAID: 'serve' }, on: true },
    { name: 'a capital letter', env: { DEMO_UNPAID_AFTER_PAID: 'Serve' }, on: false },
    { name: 'a leading space', env: { DEMO_UNPAID_AFTER_PAID: ' serve' }, on: false },
    { name: 'a trailing space', env: { DEMO_UNPAID_AFTER_PAID: 'serve ' }, on: false },
    { name: 'empty', env: { DEMO_UNPAID_AFTER_PAID: '' }, on: false },
    { name: 'unset', env: {}, on: false },
    { name: 'one', env: { DEMO_UNPAID_AFTER_PAID: '1' }, on: false },
    { name: 'true', env: { DEMO_UNPAID_AFTER_PAID: 'true' }, on: false },
    { name: 'served', env: { DEMO_UNPAID_AFTER_PAID: 'served' }, on: false },
  ])('$name gives $on', ({ env, on }) => {
    expect(serveUnpaidAfterPaid(env)).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(SERVE_UNPAID).toBe('serve');
    const others = {
      DEMO_MODE: 'serve',
      DEMO_PAYTO: 'serve',
      DEMO_PAYMENT_CHECK: 'serve',
      DEMO_FACILITATOR_ERROR: 'serve',
      DEMO_SETTLE_ORDER: 'serve',
    };
    expect(serveUnpaidAfterPaid(others)).toBe(false);
    const only = { DEMO_UNPAID_AFTER_PAID: 'serve' };
    expect([
      demoMode(only),
      sharedPayTo(only),
      strictPaymentCheck(only),
      facilitatorErrorIsPaid(only),
      settleAfterServing(only),
    ]).toEqual(['default', false, false, false, false]);
  });
});

describe('ignoreQueryBinding', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_QUERY_BINDING: 'ignore' }, on: true },
    { name: 'a capital letter', env: { DEMO_QUERY_BINDING: 'Ignore' }, on: false },
    { name: 'all capitals', env: { DEMO_QUERY_BINDING: 'IGNORE' }, on: false },
    { name: 'a leading space', env: { DEMO_QUERY_BINDING: ' ignore' }, on: false },
    { name: 'a trailing space', env: { DEMO_QUERY_BINDING: 'ignore ' }, on: false },
    { name: 'empty', env: { DEMO_QUERY_BINDING: '' }, on: false },
    { name: 'unset', env: {}, on: false },
    { name: 'one', env: { DEMO_QUERY_BINDING: '1' }, on: false },
    { name: 'true', env: { DEMO_QUERY_BINDING: 'true' }, on: false },
    { name: 'ignored', env: { DEMO_QUERY_BINDING: 'ignored' }, on: false },
    { name: 'off', env: { DEMO_QUERY_BINDING: 'off' }, on: false },
  ])('$name gives $on', ({ env, on }) => {
    expect(ignoreQueryBinding(env)).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(IGNORE_QUERY).toBe('ignore');
    const others = {
      DEMO_MODE: 'ignore',
      DEMO_PAYTO: 'ignore',
      DEMO_PAYMENT_CHECK: 'ignore',
      DEMO_FACILITATOR_ERROR: 'ignore',
      DEMO_SETTLE_ORDER: 'ignore',
      DEMO_UNPAID_AFTER_PAID: 'ignore',
    };
    expect(ignoreQueryBinding(others)).toBe(false);
    const only = { DEMO_QUERY_BINDING: 'ignore' };
    expect([
      demoMode(only),
      sharedPayTo(only),
      strictPaymentCheck(only),
      facilitatorErrorIsPaid(only),
      settleAfterServing(only),
      serveUnpaidAfterPaid(only),
    ]).toEqual(['default', false, false, false, false, false]);
  });
});

describe('serveRepeatPayment', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_REPEAT_PAYMENT: 'serve' }, on: true },
    { name: 'a capital letter', env: { DEMO_REPEAT_PAYMENT: 'Serve' }, on: false },
    { name: 'all capitals', env: { DEMO_REPEAT_PAYMENT: 'SERVE' }, on: false },
    { name: 'a leading space', env: { DEMO_REPEAT_PAYMENT: ' serve' }, on: false },
    { name: 'a trailing space', env: { DEMO_REPEAT_PAYMENT: 'serve ' }, on: false },
    { name: 'empty', env: { DEMO_REPEAT_PAYMENT: '' }, on: false },
    { name: 'unset', env: {}, on: false },
    { name: 'one', env: { DEMO_REPEAT_PAYMENT: '1' }, on: false },
    { name: 'true', env: { DEMO_REPEAT_PAYMENT: 'true' }, on: false },
    { name: 'served', env: { DEMO_REPEAT_PAYMENT: 'served' }, on: false },
    { name: 'repeat', env: { DEMO_REPEAT_PAYMENT: 'repeat' }, on: false },
    { name: 'off', env: { DEMO_REPEAT_PAYMENT: 'off' }, on: false },
  ])('$name gives $on', ({ env, on }) => {
    expect(serveRepeatPayment(env)).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(SERVE_REPEAT).toBe('serve');
    const others = {
      DEMO_MODE: 'serve',
      DEMO_PAYTO: 'serve',
      DEMO_PAYMENT_CHECK: 'serve',
      DEMO_FACILITATOR_ERROR: 'serve',
      DEMO_SETTLE_ORDER: 'serve',
      DEMO_UNPAID_AFTER_PAID: 'serve',
      DEMO_QUERY_BINDING: 'serve',
    };
    expect(serveRepeatPayment(others)).toBe(false);
    const only = { DEMO_REPEAT_PAYMENT: 'serve' };
    expect([
      demoMode(only),
      sharedPayTo(only),
      strictPaymentCheck(only),
      facilitatorErrorIsPaid(only),
      settleAfterServing(only),
      serveUnpaidAfterPaid(only),
      ignoreQueryBinding(only),
    ]).toEqual(['default', false, false, false, false, false, false]);
  });
});

describe('reply headers in the weakened mode', () => {
  it('a 402 has no Cache-Control at all; PAYMENT-REQUIRED, content-type, status and body are as in the default', () => {
    const weak = paymentRequired({ entry, payTo, url, mode: 'weakened' });
    const usual = paymentRequired({ entry, payTo, url });
    expect(weak.ok && usual.ok).toBe(true);
    expect(Object.keys(weak.headers).sort()).toEqual(['PAYMENT-REQUIRED', 'content-type']);
    expect(Object.keys(weak.headers).some((k) => k.toLowerCase() === 'cache-control')).toBe(false);
    expect(weak.headers['PAYMENT-REQUIRED']).toBe(usual.headers['PAYMENT-REQUIRED']);
    expect(weak.headers['content-type']).toBe('application/json');
    expect([weak.status, weak.body]).toEqual([usual.status, usual.body]);
    expect(decodePaymentRequiredHeader(weak.headers['PAYMENT-REQUIRED']).resource).toEqual({ url });
  });

  it('the paid headers have no Cache-Control at all, and keep the receipt when there is one', () => {
    expect(paidHeaders('cmVjZWlwdA==', 'weakened')).toEqual({ 'PAYMENT-RESPONSE': 'cmVjZWlwdA==' });
    expect(paidHeaders(null, 'weakened')).toEqual({});
  });

  it('the default, and any mode other than weakened, is exactly as before', () => {
    for (const mode of [undefined, 'default', 'Weakened', '']) {
      const r = paymentRequired({ entry, payTo, url, mode });
      expect(Object.keys(r.headers)).toEqual(['content-type', 'PAYMENT-REQUIRED', 'Cache-Control']);
      expect(r.headers['Cache-Control']).toBe('no-store');
      expect(paidHeaders('cmVjZWlwdA==', mode)).toEqual({
        'Cache-Control': 'private, no-store',
        'PAYMENT-RESPONSE': 'cmVjZWlwdA==',
      });
      expect(paidHeaders(null, mode)).toEqual({ 'Cache-Control': 'private, no-store' });
    }
  });
});
