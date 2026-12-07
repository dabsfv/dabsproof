// Records how ten copies of one payment, sent at the same moment, behave on the public path today. This is
// current behaviour, not a statement that it is right. The copies go through lib/paid.js and the shared
// gate in lib/facilitator.js, as a burst does. No server is started and nothing is sent: every call goes to
// a fake fetch. The fake payment is made at run time from random bytes; it is not a payment. How the real
// public facilitator answers a repeated payment is not known, so this says nothing about it.
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MARKED_REASONS, PUBLIC_FACILITATOR, PUBLIC_GATE_KEY, publicGateSnapshot } from '../lib/facilitator.js';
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
 * A fake facilitator for one payment: verify is valid until the payment has settled, the first settle
 * succeeds, and any later settle gets usedReply. Each call takes a short moment. It records every call in
 * order, with the number of the copy that made it and the answer it got.
 */
function onePaymentFacilitator(usedReply) {
  const order = [];
  let settled = false;
  const fetchFor = (copy) => async (url) => {
    await new Promise((r) => setTimeout(r, 5));
    if (url === `${PUBLIC_FACILITATOR}/verify`) {
      order.push(`verify ${copy}: ${settled ? 'not valid' : 'valid'}`);
      return json({ isValid: !settled });
    }
    if (url !== `${PUBLIC_FACILITATOR}/settle`) throw new Error('unexpected-url');
    order.push(`settle ${copy}: ${settled ? 'already used' : 'settled'}`);
    if (settled) return usedReply();
    settled = true;
    return json({ success: true, transaction: 'stand-in-test', network: 'eip155:84532' });
  };
  return { order, fetchFor };
}

beforeEach(() => {
  delete globalThis[PUBLIC_GATE_KEY];
});
afterEach(() => {
  delete globalThis[PUBLIC_GATE_KEY];
});

describe('current behaviour: a burst of ten copies of one payment on the public path', () => {
  it.each([
    {
      name: 'a 200 with success false',
      usedReply: () => json({ success: false, errorReason: 'already_used' }),
      reason: 'settle-not-success',
    },
    { name: 'a 400', usedReply: () => json({ error: 'already_used' }, 400), reason: 'settle-failed' },
  ])(
    'a repeated settle answered with $name: 1 served, 8 refused, 1 marked as an outage',
    async ({ usedReply, reason }) => {
      const f = onePaymentFacilitator(usedReply);
      const headerValue = headerOf();
      const results = await Promise.all(
        Array.from({ length: COPIES }, (_, i) =>
          decidePaid({ headerValue, requirement, facilitatorOrigin: PUBLIC_FACILITATOR, fetch: f.fetchFor(i + 1) }),
        ),
      );
      // The routes answer a marked reason with the 402 that carries facilitator_unavailable, and any other
      // unpaid reason here with the plain 402.
      const marked = results.filter((r) => MARKED_REASONS.includes(r.reason));
      expect({
        served: results.filter((r) => r.paid).length,
        refused: results.filter((r) => !r.paid && !MARKED_REASONS.includes(r.reason)).length,
        marked: marked.length,
      }).toEqual({ served: 1, refused: 8, marked: 1 });
      expect(results.map((r) => r.reason)).toEqual(['paid', reason, ...Array(8).fill('verify-not-valid')]);
      // Copy 2 is verified before copy 1's settle, so it passes; its own settle then comes too late.
      expect(f.order).toEqual([
        'verify 1: valid',
        'verify 2: valid',
        'settle 1: settled',
        'settle 2: already used',
        ...Array.from({ length: 8 }, (_, i) => `verify ${i + 3}: not valid`),
      ]);
      expect(publicGateSnapshot().counts).toEqual({ verify: 10, settle: 2 });
    },
  );
});
