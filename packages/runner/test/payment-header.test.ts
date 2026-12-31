// Building the PAYMENT-SIGNATURE header. The seller's terms come from parseRequiredHeader on a header
// in the demo seller's own shape; the signed payment is a fake with the shape SignedPayment.take()
// gives. The nonce and signature are built at run time from repeated bytes: no key, no real signature
// and no real nonce. Core's inspectPaymentHeader reads the result as the facilitator side would.
import { inspect } from 'node:util';
import { createRunContext, inspectPaymentHeader } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { buildPaymentHeader, MAX_HEADER_CHARS, PAYMENT_HEADER_NAME } from '../src/payment-header.js';
import { parseRequiredHeader } from '../src/terms.js';

const PAYER = `0x${'1'.repeat(40)}`;
const PAYEE = `0x${'2a'.repeat(20)}`;
const TOKEN = `0x${'3'.repeat(40)}`;
// A fake nonce of 32 bytes of 0xab and a fake signature of 65 bytes, both made at run time.
const NONCE = `0x${'ab'.repeat(32)}`;
const SIGNATURE = `0x${'cd'.repeat(64)}1b`;

const sellerEntry = (o: Record<string, unknown> = {}) => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: TOKEN,
  amount: '1000',
  payTo: PAYEE,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
  ...o,
});
/** The seller's accepted entry and resource, through parseRequiredHeader. */
const NO_RESOURCE = Symbol('no resource');
function sellerTerms(entry = sellerEntry(), resource: unknown = { url: 'http://127.0.0.1:4319/api/paid' }) {
  const json = JSON.stringify({ x402Version: 2, ...(resource === NO_RESOURCE ? {} : { resource }), accepts: [entry] });
  const bytes = new TextEncoder().encode(json);
  const r = parseRequiredHeader(btoa(String.fromCharCode(...bytes)));
  if (!r.ok) throw new Error(r.reason);
  const e = r.required.entries[0];
  if (e === undefined) throw new Error('entry');
  return { accepted: e.accepted, resource: r.required.resource };
}
const taken = (o: Record<string, unknown> = {}, sig: unknown = SIGNATURE) => ({
  authorization: {
    from: PAYER,
    to: PAYEE,
    value: '1000',
    validAfter: '0',
    validBefore: '1700000300',
    nonce: NONCE,
    ...o,
  },
  signature: sig,
});
const reasonOf = (r: { ok: boolean; reason?: string }) => (r.ok ? 'ok' : r.reason);
/** The header text, taken once. */
function textOf(r: ReturnType<typeof buildPaymentHeader>): string {
  if (!r.ok) throw new Error(r.reason);
  const v = r.header.take();
  if (typeof v !== 'string') throw new Error('taken');
  return v;
}
const decode = (text: string) =>
  JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)))) as Record<string, unknown>;

describe('payment header: building', () => {
  it('round trip: the decoded header holds exactly the payment, the resource and the accepted entry', () => {
    const { accepted, resource } = sellerTerms();
    const text = textOf(buildPaymentHeader({ taken: taken(), accepted, resource }));
    expect(/^[A-Za-z0-9+/]+={0,2}$/.test(text) && text.length % 4 === 0).toBe(true);
    const d = decode(text);
    expect(Object.keys(d)).toEqual(['x402Version', 'payload', 'resource', 'accepted']);
    expect(d).toEqual({
      x402Version: 2,
      payload: { authorization: taken().authorization, signature: SIGNATURE },
      resource: { url: 'http://127.0.0.1:4319/api/paid' },
      accepted: sellerEntry(),
    });
  });

  it("core's inspectPaymentHeader reads it as a version 2 EIP-3009 payment with the same fingerprint", () => {
    const { accepted, resource } = sellerTerms();
    const r = buildPaymentHeader({ taken: taken(), accepted, resource });
    if (!r.ok) throw new Error(r.reason);
    expect(r.header.name).toBe(PAYMENT_HEADER_NAME);
    const text = textOf(r);
    const ctx = createRunContext();
    const o = inspectPaymentHeader(ctx, r.header.name, text);
    expect([o.decoded, o.noFingerprintReason, o.headerName, o.length]).toEqual([
      true,
      null,
      'payment-signature',
      text.length,
    ]);
    expect(o.terms).toEqual({
      scheme: 'exact',
      network: 'eip155:84532',
      asset: TOKEN,
      amount: '1000',
      payTo: PAYEE,
      validAfter: '0',
      validBefore: '1700000300',
      resource: expect.anything(),
    });
    expect(o.fingerprint).toBe(ctx.fingerprint(PAYER, NONCE, '1700000300'));
  });

  it('a null resource leaves the key out', () => {
    const { accepted, resource } = sellerTerms(sellerEntry(), NO_RESOURCE);
    expect(resource).toBeNull();
    const d = decode(textOf(buildPaymentHeader({ taken: taken(), accepted, resource })));
    expect('resource' in d).toBe(false);
    expect(Object.keys(d)).toEqual(['x402Version', 'payload', 'accepted']);
  });

  it.each([
    ['missing', {}],
    ['empty', { description: '', mimeType: '' }],
  ])('a resource whose description and mimeType are %s is copied back unchanged', (_name, texts) => {
    const sent = { url: 'http://127.0.0.1:4319/api/paid', ...texts };
    const { accepted, resource } = sellerTerms(sellerEntry(), sent);
    const d = decode(textOf(buildPaymentHeader({ taken: taken(), accepted, resource })));
    expect(d.resource).toStrictEqual(sent);
  });

  it('non-ASCII text in the accepted entry round-trips through UTF-8', () => {
    const { accepted, resource } = sellerTerms(sellerEntry({ note: 'café — ☕ 支払い' }));
    const d = decode(textOf(buildPaymentHeader({ taken: taken(), accepted, resource })));
    expect((d.accepted as Record<string, unknown>).note).toBe('café — ☕ 支払い');
  });

  it('an upper-case payee in the accepted entry still matches', () => {
    const { accepted, resource } = sellerTerms(sellerEntry({ payTo: `0x${'2A'.repeat(20)}` }));
    expect(reasonOf(buildPaymentHeader({ taken: taken(), accepted, resource }))).toBe('ok');
  });

  it('take gives the header once, then already-taken', () => {
    const { accepted, resource } = sellerTerms();
    const r = buildPaymentHeader({ taken: taken(), accepted, resource });
    if (!r.ok) throw new Error(r.reason);
    expect(typeof r.header.take()).toBe('string');
    expect(r.header.take()).toEqual({ ok: false, reason: 'already-taken' });
    expect(r.header.take()).toEqual({ ok: false, reason: 'already-taken' });
  });

  it('the result and the header are frozen', () => {
    const { accepted, resource } = sellerTerms();
    const r = buildPaymentHeader({ taken: taken(), accepted, resource });
    if (!r.ok) throw new Error(r.reason);
    expect(Object.isFrozen(r) && Object.isFrozen(r.header)).toBe(true);
    expect(() => {
      (r.header as unknown as Record<string, unknown>).extra = 1;
    }).toThrow(TypeError);
    const bad = buildPaymentHeader({ taken: null, accepted, resource });
    expect(Object.isFrozen(bad)).toBe(true);
  });
});

describe('payment header: refusals', () => {
  it('a malformed signed payment or seller entry is header-input-invalid', () => {
    const { accepted, resource } = sellerTerms();
    const cases: [unknown, unknown, unknown][] = [
      [null, accepted, resource],
      [{ ok: false, reason: 'already-sent' }, accepted, resource],
      [taken({ from: '0x12' }), accepted, resource],
      [taken({ to: 'not an address' }), accepted, resource],
      [taken({ value: '01000' }), accepted, resource],
      [taken({ validAfter: '-1' }), accepted, resource],
      [taken({ validBefore: 1700000300 }), accepted, resource],
      [taken({ nonce: NONCE.slice(0, -1) }), accepted, resource],
      [taken({ nonce: NONCE.slice(2) }), accepted, resource],
      [taken({}, SIGNATURE.slice(0, -2)), accepted, resource],
      [taken({}, `${SIGNATURE}00`), accepted, resource],
      [taken({}, SIGNATURE.slice(2)), accepted, resource],
      [{ authorization: taken().authorization }, accepted, resource],
      [taken(), null, resource],
      [taken(), [accepted], resource],
      [taken(), { amount: '1000' }, resource],
      [taken(), accepted, undefined],
      [taken(), accepted, 'http://127.0.0.1:4319/api/paid'],
    ];
    for (const [t, a, res] of cases) {
      expect(buildPaymentHeader({ taken: t, accepted: a, resource: res }), JSON.stringify(t)).toEqual({
        ok: false,
        reason: 'header-input-invalid',
      });
    }
    const hostile = {
      get authorization() {
        throw new Error(NONCE);
      },
    };
    expect(buildPaymentHeader({ taken: hostile, accepted, resource })).toEqual({
      ok: false,
      reason: 'header-input-invalid',
    });
  });

  it('a payee or amount that differs from the accepted entry is header-terms-mismatch', () => {
    const { accepted, resource } = sellerTerms();
    for (const o of [{ to: `0x${'4'.repeat(40)}` }, { value: '1001' }, { value: '100' }]) {
      expect(reasonOf(buildPaymentHeader({ taken: taken(o), accepted, resource }))).toBe('header-terms-mismatch');
    }
  });

  it('a header of exactly 8192 characters passes and the next size up is header-too-large', () => {
    // Padded through an unknown key in the seller's entry; 6144 bytes of JSON give 8192 characters.
    const sized = (padLength: number) => {
      const accepted = { ...sellerEntry(), pad: 'p'.repeat(padLength) };
      return buildPaymentHeader({ taken: taken(), accepted, resource: null });
    };
    const base = JSON.stringify({
      x402Version: 2,
      payload: taken(),
      accepted: { ...sellerEntry(), pad: '' },
    }).length;
    const fit = 6144 - base;
    const atCap = sized(fit);
    expect(textOf(atCap).length).toBe(MAX_HEADER_CHARS);
    expect(textOf(sized(fit - 3)).length).toBe(MAX_HEADER_CHARS - 4);
    expect(sized(fit + 1)).toEqual({ ok: false, reason: 'header-too-large' });
  });
});

describe('payment header: what can be seen', () => {
  it('no printed form of the object or result holds the signature, the nonce or the header', () => {
    const { accepted, resource } = sellerTerms();
    const r = buildPaymentHeader({ taken: taken(), accepted, resource });
    if (!r.ok) throw new Error(r.reason);
    const h = r.header;
    const forms = [
      String(h),
      JSON.stringify(h),
      inspect(h),
      `${h}`,
      JSON.stringify(r),
      inspect(r, { depth: 9 }),
      String(Object.keys(h)),
    ];
    expect(forms.slice(0, 4)).toEqual(['[PaymentHeader]', '"[PaymentHeader]"', '[PaymentHeader]', '[PaymentHeader]']);
    const text = textOf(r);
    const all = forms.join('\n');
    for (const c of [SIGNATURE, SIGNATURE.slice(2), NONCE, NONCE.slice(2), text, text.slice(0, 24)]) {
      expect(all.includes(c)).toBe(false);
    }
  });

  it('no refusal holds the nonce, the signature or any input text', () => {
    const { accepted, resource } = sellerTerms();
    const results = [
      buildPaymentHeader({ taken: taken({ nonce: `${NONCE}zz` }), accepted, resource }),
      buildPaymentHeader({ taken: taken({ to: `0x${'4'.repeat(40)}` }), accepted, resource }),
      buildPaymentHeader({ taken: taken(), accepted: { ...sellerEntry(), pad: 'p'.repeat(9000) }, resource }),
      buildPaymentHeader({ taken: taken({}, `${SIGNATURE}x`), accepted, resource }),
    ];
    expect(results.map(reasonOf)).toEqual([
      'header-input-invalid',
      'header-terms-mismatch',
      'header-too-large',
      'header-input-invalid',
    ]);
    const text = results.flatMap((x) => [JSON.stringify(x), String(x), inspect(x)]).join('\n');
    for (const c of [SIGNATURE.slice(2), NONCE.slice(2), PAYEE, 'pppp']) expect(text.includes(c)).toBe(false);
    for (const x of results) expect(Object.keys(x)).toEqual(['ok', 'reason']);
  });
});
