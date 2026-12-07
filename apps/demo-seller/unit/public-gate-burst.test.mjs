// Payments sent at the same moment on the public path: a valid verify is followed by its own settle, before
// any other waiting call. They go through lib/paid.js and the shared gate in lib/facilitator.js, as a burst
// does. No server is started and nothing is sent: every call goes to a fake fetch. The fake payments are made
// at run time from random bytes; they are not payments. The seller keeps no record of used payments: what
// these tests show comes from the order of the calls and the fake's answers. How the real public facilitator
// answers a repeated settle is not known, so this says nothing about it.
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MARKED_REASONS,
  PUBLIC_FACILITATOR,
  PUBLIC_GATE_KEY,
  PUBLIC_MAX_SETTLE,
  publicGateSnapshot,
  publicSlot,
} from '../lib/facilitator.js';
import { decidePaid } from '../lib/paid.js';

const COPIES = 10;
const requirement = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: `0x${'1'.repeat(40)}`,
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: {},
};
const headerOf = () =>
  Buffer.from(JSON.stringify({ x402Version: 2, payload: { signature: randomBytes(48).toString('base64') } })).toString(
    'base64',
  );
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * A fake facilitator for one payment: verify is valid until the payment has settled (or always, with
 * staleVerify), the first settle succeeds, and any later settle gets usedReply. Each call takes a short
 * moment. Every call is added to order, with the number of the copy that made it and the answer it got.
 */
function onePaymentFacilitator({
  order = [],
  staleVerify = false,
  usedReply = () => json({ success: false, errorReason: 'already_used' }),
} = {}) {
  let settled = false;
  const fetchFor = (copy) => async (url) => {
    await new Promise((r) => setTimeout(r, 5));
    if (url === `${PUBLIC_FACILITATOR}/verify`) {
      const isValid = staleVerify || !settled;
      order.push(`verify ${copy}: ${isValid ? 'valid' : 'not valid'}`);
      return json({ isValid });
    }
    if (url !== `${PUBLIC_FACILITATOR}/settle`) throw new Error('unexpected-url');
    order.push(`settle ${copy}: ${settled ? 'already used' : 'settled'}`);
    if (settled) return usedReply();
    settled = true;
    return json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532' });
  };
  return { order, fetchFor };
}
const pay = (headerValue, fetch) =>
  decidePaid({ headerValue, requirement, facilitatorOrigin: PUBLIC_FACILITATOR, fetch });
const isMarked = (r) => MARKED_REASONS.includes(r.reason);
/** Nothing in flight and nothing waiting: every slot was freed. */
const idleWith = (counts) => ({ inFlight: false, verifyWaiting: 0, settleWaiting: 0, counts });

beforeEach(() => {
  delete globalThis[PUBLIC_GATE_KEY];
});
afterEach(() => {
  delete globalThis[PUBLIC_GATE_KEY];
});

describe('a settle follows its own verify on the public path', () => {
  it('a burst of ten copies of one payment: 1 served, 9 refused, none marked as an outage', async () => {
    const f = onePaymentFacilitator();
    const headerValue = headerOf();
    const results = await Promise.all(Array.from({ length: COPIES }, (_, i) => pay(headerValue, f.fetchFor(i + 1))));
    // The routes answer a marked reason with the 402 that carries facilitator_unavailable, and any other
    // unpaid reason here with the plain 402.
    expect({
      served: results.filter((r) => r.paid).length,
      refused: results.filter((r) => !r.paid && !isMarked(r)).length,
      marked: results.filter(isMarked).length,
    }).toEqual({ served: 1, refused: 9, marked: 0 });
    expect(results.map((r) => r.reason)).toEqual(['paid', ...Array(9).fill('verify-not-valid')]);
    // Copy 1 settles before copy 2 is verified, so every later copy is refused at verify.
    expect(f.order).toEqual([
      'verify 1: valid',
      'settle 1: settled',
      ...Array.from({ length: 9 }, (_, i) => `verify ${i + 2}: not valid`),
    ]);
    expect(publicGateSnapshot()).toEqual(idleWith({ verify: 10, settle: 1 }));
  });

  it('two different payments at once go verify, settle, verify, settle, and both are paid', async () => {
    const order = [];
    const [a, b] = [onePaymentFacilitator({ order }), onePaymentFacilitator({ order })];
    const results = await Promise.all([pay(headerOf(), a.fetchFor(1)), pay(headerOf(), b.fetchFor(2))]);
    expect(results.map((r) => r.reason)).toEqual(['paid', 'paid']);
    expect(order).toEqual(['verify 1: valid', 'settle 1: settled', 'verify 2: valid', 'settle 2: settled']);
    expect(publicGateSnapshot()).toEqual(idleWith({ verify: 2, settle: 2 }));
  });

  it('the settle cap reached after a valid verify: no settle is sent, and the slot is freed for the next caller', async () => {
    for (let i = 0; i < PUBLIC_MAX_SETTLE; i++) (await publicSlot('settle')).release();
    const order = [];
    const [a, b] = [onePaymentFacilitator({ order }), onePaymentFacilitator({ order })];
    const results = await Promise.all([pay(headerOf(), a.fetchFor(1)), pay(headerOf(), b.fetchFor(2))]);
    expect(results.map((r) => r.reason)).toEqual(['facilitator-cap-reached', 'facilitator-cap-reached']);
    expect(order).toEqual(['verify 1: valid', 'verify 2: valid']);
    expect(publicGateSnapshot()).toEqual(idleWith({ verify: 2, settle: PUBLIC_MAX_SETTLE }));
  });

  it('a verify that wrongly still says valid after the settle: that copy’s settle fails, and it is still marked', async () => {
    for (const [usedReply, reason] of [
      [() => json({ success: false, errorReason: 'already_used' }), 'settle-not-success'],
      [() => json({ error: 'already_used' }, 400), 'settle-failed'],
    ]) {
      delete globalThis[PUBLIC_GATE_KEY];
      const f = onePaymentFacilitator({ staleVerify: true, usedReply });
      const headerValue = headerOf();
      const results = await Promise.all([pay(headerValue, f.fetchFor(1)), pay(headerValue, f.fetchFor(2))]);
      expect(results.map((r) => r.reason)).toEqual(['paid', reason]);
      expect(results.map(isMarked)).toEqual([false, true]);
      expect(f.order).toEqual(['verify 1: valid', 'settle 1: settled', 'verify 2: valid', 'settle 2: already used']);
      expect(publicGateSnapshot()).toEqual(idleWith({ verify: 2, settle: 2 }));
    }
  });
});
