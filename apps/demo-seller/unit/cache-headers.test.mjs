// Cache-Control on the demo seller's replies, at the source: the shared 402 builder and the paid
// reply's headers. No server is started and nothing is sent.
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { describe, expect, it } from 'vitest';
import { PAID_CACHE_CONTROL, paidHeaders, paymentRequired, REFUSED_CACHE_CONTROL } from '../lib/x402.js';

const entry = {
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  price: '1000',
};
const payTo = `0x${'2'.repeat(40)}`;
const url = 'http://127.0.0.1:4319/api/paid';

describe('Cache-Control at the source', () => {
  it('the values: paid "private, no-store"; refused "no-store"', () => {
    expect([PAID_CACHE_CONTROL, REFUSED_CACHE_CONTROL]).toEqual(['private, no-store', 'no-store']);
  });

  it('every 402 from paymentRequired: Cache-Control no-store, and its other two headers unchanged', () => {
    const r = paymentRequired({ entry, payTo, url });
    expect(r.ok).toBe(true);
    expect(Object.keys(r.headers).sort()).toEqual(['Cache-Control', 'PAYMENT-REQUIRED', 'content-type']);
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(r.headers['content-type']).toBe('application/json');
    const d = decodePaymentRequiredHeader(r.headers['PAYMENT-REQUIRED']);
    expect(d.resource).toEqual({ url });
    expect(d.accepts[0]).toMatchObject({ payTo, amount: '1000' });
    expect([r.status, JSON.parse(r.body)]).toEqual([402, d]);
  });

  it('paidHeaders with a receipt: exactly Cache-Control "private, no-store" and the receipt', () => {
    expect(paidHeaders('cmVjZWlwdA==')).toEqual({
      'Cache-Control': 'private, no-store',
      'PAYMENT-RESPONSE': 'cmVjZWlwdA==',
    });
  });

  it('paidHeaders without a receipt: Cache-Control only', () => {
    expect(paidHeaders(null)).toEqual({ 'Cache-Control': 'private, no-store' });
  });
});
