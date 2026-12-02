// The two test-only switches for the facilitator check, and the strict comparison at the source. No
// server is started and nothing is sent. The environment is passed in, so process.env is never changed.
import { describe, expect, it } from 'vitest';
import {
  demoMode,
  ERROR_IS_PAID,
  facilitatorErrorIsPaid,
  STRICT,
  sharedPayTo,
  strictPaymentCheck,
} from '../lib/mode.js';
import { FACILITATOR_ERROR_REASONS, paymentMatchesTerms } from '../lib/paid.js';

describe('strictPaymentCheck', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_PAYMENT_CHECK: 'strict' }, on: true },
    { name: 'a capital letter', env: { DEMO_PAYMENT_CHECK: 'Strict' }, on: false },
    { name: 'a leading space', env: { DEMO_PAYMENT_CHECK: ' strict' }, on: false },
    { name: 'a trailing space', env: { DEMO_PAYMENT_CHECK: 'strict ' }, on: false },
    { name: 'empty', env: { DEMO_PAYMENT_CHECK: '' }, on: false },
    { name: 'unset', env: {}, on: false },
    { name: 'true', env: { DEMO_PAYMENT_CHECK: 'true' }, on: false },
  ])('$name gives $on', ({ env, on }) => {
    expect(strictPaymentCheck(env)).toBe(on);
  });
});

describe('facilitatorErrorIsPaid', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_FACILITATOR_ERROR: 'paid' }, on: true },
    { name: 'a capital letter', env: { DEMO_FACILITATOR_ERROR: 'Paid' }, on: false },
    { name: 'a leading space', env: { DEMO_FACILITATOR_ERROR: ' paid' }, on: false },
    { name: 'a trailing space', env: { DEMO_FACILITATOR_ERROR: 'paid ' }, on: false },
    { name: 'empty', env: { DEMO_FACILITATOR_ERROR: '' }, on: false },
    { name: 'unset', env: {}, on: false },
    { name: 'one', env: { DEMO_FACILITATOR_ERROR: '1' }, on: false },
  ])('$name gives $on', ({ env, on }) => {
    expect(facilitatorErrorIsPaid(env)).toBe(on);
  });
});

describe('the four switches are independent', () => {
  it('names the two new values, and each switch reads only its own variable', () => {
    expect([STRICT, ERROR_IS_PAID]).toEqual(['strict', 'paid']);
    const all = {
      DEMO_MODE: 'weakened',
      DEMO_PAYTO: 'shared',
      DEMO_PAYMENT_CHECK: 'strict',
      DEMO_FACILITATOR_ERROR: 'paid',
    };
    expect([demoMode(all), sharedPayTo(all), strictPaymentCheck(all), facilitatorErrorIsPaid(all)]).toEqual([
      'weakened',
      true,
      true,
      true,
    ]);
    const swapped = {
      DEMO_MODE: 'strict',
      DEMO_PAYTO: 'paid',
      DEMO_PAYMENT_CHECK: 'shared',
      DEMO_FACILITATOR_ERROR: 'weakened',
    };
    expect([
      demoMode(swapped),
      sharedPayTo(swapped),
      strictPaymentCheck(swapped),
      facilitatorErrorIsPaid(swapped),
    ]).toEqual(['default', false, false, false]);
  });
});

describe('paymentMatchesTerms and the error reasons', () => {
  const requirement = {
    scheme: 'exact',
    network: 'eip155:84532',
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    amount: '1000',
    payTo: `0x${'2'.repeat(40)}`,
  };
  const header = (o = {}) =>
    Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepted: { network: requirement.network, asset: requirement.asset.toLowerCase(), ...(o.accepted ?? {}) },
        payload: {
          authorization: { to: requirement.payTo.toUpperCase().replace('0X', '0x'), value: '1000', ...(o.auth ?? {}) },
        },
      }),
    ).toString('base64');

  it('a payment naming the route terms matches, with addresses in any letter case', () => {
    expect(paymentMatchesTerms(header(), requirement)).toBe(true);
  });

  it.each([
    { name: 'another recipient', h: header({ auth: { to: `0x${'3'.repeat(40)}` } }) },
    { name: 'another amount', h: header({ auth: { value: '1' } }) },
    { name: 'another network', h: header({ accepted: { network: 'eip155:8453' } }) },
    { name: 'another asset', h: header({ accepted: { asset: `0x${'4'.repeat(40)}` } }) },
    {
      name: 'no authorisation',
      h: Buffer.from(JSON.stringify({ x402Version: 2, payload: { note: 'x' } })).toString('base64'),
    },
    { name: 'a header that is not base64 JSON', h: 'not base64!' },
    { name: 'no header', h: null },
  ])('$name does not match', ({ h }) => {
    expect(paymentMatchesTerms(h, requirement)).toBe(false);
  });

  it('the error reasons are the facilitator failures only, not its clear answers', () => {
    expect([...FACILITATOR_ERROR_REASONS]).toEqual(['verify-failed', 'settle-failed', 'timeout', 'reply-bad-shape']);
    for (const answer of ['verify-not-valid', 'settle-not-success', 'facilitator-missing', 'no-header']) {
      expect(FACILITATOR_ERROR_REASONS).not.toContain(answer);
    }
    expect(Object.isFrozen(FACILITATOR_ERROR_REASONS)).toBe(true);
  });
});
