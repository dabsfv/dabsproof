// Unit tests for lib/x402.js. No server is started. @x402/core is imported by tests only (this file
// and e2e/server.test.mjs), never by app code. Expected payTo values come from evm's source, and
// prices from the app's own mapping.
import { readFileSync } from 'node:fs';
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@x402/core/http';
import { parsePaymentRequired, validatePaymentRequired } from '@x402/core/schemas';
import { describe, expect, it } from 'vitest';
import { createRunContext, inspectPaymentResponse } from '../../../packages/core/src/index.ts';
import { ALLOWED_NETWORKS, BASE_SEPOLIA } from '../../../packages/evm/src/index.ts';
import { expectedAt, shows, TEST_XPRV, TEST_XPUB } from '../e2e/helpers.mjs';
import { MAX_TIMEOUT_SECONDS, paymentRequired, paymentResponse, toBase64Ascii } from '../lib/x402.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const entryFor = (route, tier) => MAPPING.routes.find((r) => r.route === route && r.tier === tier);
const USDC = ALLOWED_NETWORKS[BASE_SEPOLIA].assets[0].address;
const URL_ALPHA = 'http://127.0.0.1:4319/api/alpha?ignored=1';
const make = (over = {}) =>
  paymentRequired({ entry: entryFor('/api/alpha'), payTo: expectedAt(0), url: URL_ALPHA, ...over });
const CODE = /^[a-z][a-z-]{2,40}$/;

/** Every key at any depth of a decoded value. */
const keysOf = (v, out = []) => {
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) out.push(k, ...keysOf(x));
  return out;
};

describe('U1 the package decodes and validates our header', () => {
  it('decodes with @x402/core/http and passes @x402/core/schemas', () => {
    const r = make();
    expect(r.ok).toBe(true);
    const decoded = decodePaymentRequiredHeader(r.headers['PAYMENT-REQUIRED']);
    expect(parsePaymentRequired(decoded).success).toBe(true);
    expect(() => validatePaymentRequired(decoded)).not.toThrow();
  });
  it("our header decodes to the same object as the package's own encoder gives for the same input", () => {
    const r = make();
    const ours = decodePaymentRequiredHeader(r.headers['PAYMENT-REQUIRED']);
    const theirs = decodePaymentRequiredHeader(encodePaymentRequiredHeader(JSON.parse(r.body)));
    expect(ours).toEqual(theirs);
  });
});

describe('U2 the fields', () => {
  it('alpha: version, resource, one exact Base Sepolia USDC entry with the mapping price and given payTo', () => {
    const r = make();
    const d = decodePaymentRequiredHeader(r.headers['PAYMENT-REQUIRED']);
    expect(r.status).toBe(402);
    expect(r.headers['content-type']).toBe('application/json');
    expect(JSON.parse(r.body)).toEqual(d);
    expect(d.x402Version).toBe(2);
    expect(d.resource).toEqual({ url: 'http://127.0.0.1:4319/api/alpha' });
    expect(d.accepts.length).toBe(1);
    const a = d.accepts[0];
    expect(a.scheme).toBe('exact');
    expect(a.network).toBe(BASE_SEPOLIA);
    expect(a.asset).toBe(USDC);
    expect(typeof a.amount).toBe('string');
    expect(a.amount).toBe(entryFor('/api/alpha').price);
    expect(a.payTo).toBe(expectedAt(0));
    expect(a.maxTimeoutSeconds).toBe(MAX_TIMEOUT_SECONDS);
    // What @x402/evm 2.31.0 declares for Base Sepolia USDC; what the token contract returns is not verified.
    expect(a.extra).toEqual({ name: 'USDC', version: '2' });
  });
  it('tiered pro and item 5 take their own price and payTo', () => {
    const pro = paymentRequired({
      entry: entryFor('/api/tiered', 'pro'),
      payTo: expectedAt(4),
      url: 'http://127.0.0.1:4319/api/tiered',
    });
    expect(decodePaymentRequiredHeader(pro.headers['PAYMENT-REQUIRED']).accepts[0].amount).toBe('2000');
    const item = paymentRequired({
      entry: entryFor('/api/item/[id]'),
      payTo: expectedAt(1005),
      url: 'http://127.0.0.1:4319/api/item/5',
    });
    const a = decodePaymentRequiredHeader(item.headers['PAYMENT-REQUIRED']).accepts[0];
    expect(a.payTo).toBe(expectedAt(1005));
    expect(a.amount).toBe(entryFor('/api/item/[id]').price);
  });
});

describe('U3 what must never appear', () => {
  it('no xpub, xprv, key, signature, nonce, authorization or payload in the header, its decoding or the body', () => {
    const r = make();
    const decoded = decodePaymentRequiredHeader(r.headers['PAYMENT-REQUIRED']);
    const all = [r.headers['PAYMENT-REQUIRED'], r.body, JSON.stringify(decoded)].join('\n');
    expect(shows(all, TEST_XPUB)).toBe(false);
    expect(shows(all, TEST_XPRV)).toBe(false);
    expect(/(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(all)).toBe(false);
    const keys = keysOf(decoded).map((k) => k.toLowerCase());
    for (const k of ['signature', 'nonce', 'authorization', 'payload', 'xpub', 'xprv', 'key']) {
      expect(keys.includes(k)).toBe(false);
    }
  });
});

describe('U4 the same input gives the same header', () => {
  it('twice', () => {
    expect(make().headers['PAYMENT-REQUIRED']).toBe(make().headers['PAYMENT-REQUIRED']);
  });
});

describe('U5 refusals carry codes only', () => {
  const alpha = entryFor('/api/alpha');
  const cases = [
    [{ entry: { ...alpha, network: 'eip155:8453' } }, 'unsupported-network'],
    [{ entry: { ...alpha, asset: `0x${'1'.repeat(40)}` } }, 'unsupported-asset'],
    [{ entry: { ...alpha, scheme: 'upto' } }, 'unsupported-scheme'],
    [{ entry: { ...alpha, price: '1.5' } }, 'bad-amount'],
    [{ payTo: 'not-an-address' }, 'bad-pay-to'],
    [{ url: 'not a url' }, 'bad-url'],
    [{ url: 'ftp://127.0.0.1/api/alpha' }, 'bad-url'],
  ];
  for (const [over, code] of cases) {
    it(`${code} (${Object.keys(over)[0]})`, () => {
      const r = make(over);
      expect(r).toEqual({ ok: false, code });
      expect(CODE.test(r.code)).toBe(true);
    });
  }
  it('non-ASCII text is refused by the encoder (by reasoning, not tested, unreachable through the checks above)', () => {
    expect(toBase64Ascii('café')).toBe(null);
    expect(toBase64Ascii('plain')).toBe(btoa('plain'));
  });
  it("lib/x402.js's table address equals evm's allow-listed Base Sepolia USDC", () => {
    expect(
      paymentRequired({ entry: { ...alpha, asset: USDC.toLowerCase() }, payTo: expectedAt(0), url: URL_ALPHA }).ok,
    ).toBe(true);
  });
});

describe('U6 the settlement receipt (PAYMENT-RESPONSE)', () => {
  // A fake transaction hash of 32 bytes of 0xab and a made-up payer, both built at run time.
  const TX_HASH = `0x${'ab'.repeat(32)}`;
  const PAYER = `0x${'3'.repeat(40)}`;
  const decode = (v) => JSON.parse(atob(v));

  it("is standard base64 of ASCII JSON with success true and the facilitator's own values", () => {
    const v = paymentResponse({ transaction: TX_HASH, network: BASE_SEPOLIA, payer: PAYER });
    expect(typeof v).toBe('string');
    expect(/^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length % 4 === 0).toBe(true);
    expect(decode(v)).toEqual({ success: true, transaction: TX_HASH, network: BASE_SEPOLIA, payer: PAYER });
    expect(Object.keys(decode(v))).toEqual(['success', 'transaction', 'network', 'payer']);
  });

  it("core's decoder reads it as decoded true and success true, keeping the transaction hash", () => {
    const v = paymentResponse({ transaction: TX_HASH, network: BASE_SEPOLIA, payer: PAYER });
    const o = inspectPaymentResponse(createRunContext(), 'PAYMENT-RESPONSE', v);
    expect([o.decoded, o.success, o.network, o.transactionHash]).toEqual([true, true, BASE_SEPOLIA, TX_HASH]);
    expect(JSON.stringify(o).includes(PAYER)).toBe(false);
  });

  it('a value the facilitator did not return, or one that is not plain text, is left out: no transaction is made up', () => {
    expect(decode(paymentResponse({ network: BASE_SEPOLIA }))).toEqual({ success: true, network: BASE_SEPOLIA });
    expect(decode(paymentResponse({}))).toEqual({ success: true });
    for (const bad of [7, null, '', 'has space', 'café', 'x'.repeat(257)]) {
      expect(decode(paymentResponse({ transaction: bad, network: BASE_SEPOLIA }))).toEqual({
        success: true,
        network: BASE_SEPOLIA,
      });
    }
    const o = inspectPaymentResponse(createRunContext(), 'PAYMENT-RESPONSE', paymentResponse({}));
    expect([o.decoded, o.success, 'transactionHash' in o]).toEqual([true, true, false]);
  });

  it('nothing that is not an object gives a receipt', () => {
    for (const v of [undefined, null, 'tx', 7, [TX_HASH]]) expect(paymentResponse(v)).toBeNull();
  });
});

describe('U7 keepQuery: the query in resource.url only when asked for', () => {
  const ORIGIN = 'http://127.0.0.1:4319';
  const QUERIES = ['', '?a=1', '?a=2&b=x%20y', '?', '?a=1#part'];
  const PAY_TO = expectedAt(2);
  const at = (entry, path, over = {}) => paymentRequired({ entry, payTo: PAY_TO, url: `${ORIGIN}${path}`, ...over });
  const pathOf = (entry) => entry.route.replace('[id]', '5');

  it('the default for /api/paid is byte for byte what it was, with or without a query', () => {
    const entry = entryFor('/api/paid');
    const body = JSON.stringify({
      x402Version: 2,
      resource: { url: `${ORIGIN}/api/paid` },
      accepts: [
        {
          scheme: 'exact',
          network: BASE_SEPOLIA,
          asset: USDC,
          amount: '1000',
          payTo: PAY_TO,
          maxTimeoutSeconds: 300,
          extra: { name: 'USDC', version: '2' },
        },
      ],
    });
    for (const q of QUERIES) {
      expect(at(entry, `/api/paid${q}`)).toEqual({
        ok: true,
        status: 402,
        headers: { 'content-type': 'application/json', 'PAYMENT-REQUIRED': btoa(body), 'Cache-Control': 'no-store' },
        body,
      });
    }
  });

  it('every route in the manifest: left out, or any value but true, gives the same reply as no query at all', () => {
    for (const entry of MAPPING.routes) {
      const plain = at(entry, pathOf(entry));
      expect(plain.ok).toBe(true);
      expect(JSON.parse(plain.body).resource).toEqual({ url: `${ORIGIN}${pathOf(entry)}` });
      for (const q of QUERIES) {
        for (const keepQuery of [undefined, false, 'true', 1, {}, null]) {
          expect(at(entry, `${pathOf(entry)}${q}`, { keepQuery })).toEqual(plain);
        }
      }
    }
  });

  it('exactly true keeps the query as the URL parser gives it; everything else in the reply is unchanged', () => {
    const entry = entryFor('/api/paid');
    const cases = [
      ['', ''],
      ['?a=1', '?a=1'],
      ['?a=2&b=x%20y', '?a=2&b=x%20y'],
      ['?', ''],
      ['?a=1#part', '?a=1'],
      ['?a=é', '?a=%C3%A9'],
    ];
    const plain = JSON.parse(at(entry, '/api/paid').body);
    for (const [q, kept] of cases) {
      const r = at(entry, `/api/paid${q}`, { keepQuery: true });
      expect(r.ok).toBe(true);
      const d = decodePaymentRequiredHeader(r.headers['PAYMENT-REQUIRED']);
      expect(JSON.parse(r.body)).toEqual(d);
      expect(d.resource).toEqual({ url: `${ORIGIN}/api/paid${kept}` });
      expect({ ...d, resource: plain.resource }).toEqual(plain);
      expect(parsePaymentRequired(d).success).toBe(true);
      expect(() => validatePaymentRequired(d)).not.toThrow();
    }
  });
});
