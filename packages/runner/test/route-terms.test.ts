// The route's own payment flow and transfer method: terms.ts keeps paymentFlow beside
// assetTransferMethod, under the same rule (text of 1 to 64 characters, else the entry is refused), and
// routeTermsOf picks the two out for the live report's information line, each only when stated. The
// values are kept as given here; the report shows only those on its fixed lists. All inputs are invented.
import { describe, expect, it } from 'vitest';
import { parseRequiredHeader, routeTermsOf } from '../src/terms.js';

const entry = (extra: Record<string, unknown>): Record<string, unknown> => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: `0x${'3'.repeat(40)}`,
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2', ...extra },
});
const header = (extra: Record<string, unknown>) =>
  btoa(
    JSON.stringify({
      x402Version: 2,
      resource: { url: 'http://127.0.0.1:4319/api/paid' },
      accepts: [entry(extra)],
    }),
  );
const termsOf = (extra: Record<string, unknown>) => {
  const r = parseRequiredHeader(header(extra));
  return r.ok ? (r.required.entries[0]?.terms ?? null) : r.reason;
};

describe('terms: the payment flow is kept beside the transfer method', () => {
  it('keeps both as given, and neither when the route states neither', () => {
    const t = termsOf({ paymentFlow: 'upfront', assetTransferMethod: 'eip3009' });
    expect(t).toMatchObject({
      extra: { name: 'USDC', version: '2', paymentFlow: 'upfront', assetTransferMethod: 'eip3009' },
    });
    const none = termsOf({});
    expect(none).toMatchObject({ extra: { name: 'USDC', version: '2' } });
    expect(Object.keys((none as { extra: object }).extra).sort()).toEqual(['name', 'version']);
    // Kept as given, even off the report's lists: the report, not the parser, maps it to other.
    expect(termsOf({ paymentFlow: 'zq-flow' })).toMatchObject({ extra: { paymentFlow: 'zq-flow' } });
  });

  it('refuses the entry for a payment flow that is not text of 1 to 64 characters, as for the transfer method', () => {
    for (const v of ['', 'f'.repeat(65), 1, null, ['upfront'], { flow: 'upfront' }]) {
      expect(termsOf({ paymentFlow: v }), JSON.stringify(v)).toBe('terms-field-invalid');
      expect(termsOf({ assetTransferMethod: v }), JSON.stringify(v)).toBe('terms-field-invalid');
    }
    expect(termsOf({ paymentFlow: 'f'.repeat(64) })).toMatchObject({ extra: { paymentFlow: 'f'.repeat(64) } });
  });
});

describe('routeTermsOf', () => {
  it('gives each stated value, under the report’s names, and nothing that was not stated', () => {
    const both = termsOf({ paymentFlow: 'escrow', assetTransferMethod: 'permit2' });
    const flow = termsOf({ paymentFlow: 'authorization' });
    const method = termsOf({ assetTransferMethod: 'eip3009' });
    const neither = termsOf({});
    if ([both, flow, method, neither].some((t) => typeof t === 'string')) throw new Error('not parsed');
    expect(routeTermsOf(both as never)).toEqual({ paymentFlow: 'escrow', transferMethod: 'permit2' });
    expect(routeTermsOf(flow as never)).toEqual({ paymentFlow: 'authorization' });
    expect(routeTermsOf(method as never)).toEqual({ transferMethod: 'eip3009' });
    expect(routeTermsOf(neither as never)).toEqual({});
    expect(routeTermsOf(null)).toEqual({});
  });
});
