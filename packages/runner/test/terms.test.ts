// Turning a PAYMENT-REQUIRED value into checked data. Fixtures are built at run time in the demo
// seller's own shape (apps/demo-seller/lib/x402.js): x402Version 2, a resource holding only url, and
// one accepts entry with scheme, network, asset, amount, payTo, maxTimeoutSeconds 300 and extra with
// name and version. Addresses are made-up repeats; no key, signature or nonce.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { MAX_ACCEPTS, MAX_ENTRY_BYTES, MAX_HEADER_CHARS, parseRequiredHeader } from '../src/terms.js';

const TOKEN = `0x${'3'.repeat(40)}`;
const PAYEE = `0x${'2'.repeat(40)}`;
const entry = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  scheme: 'exact',
  network: 'eip155:84532',
  asset: TOKEN,
  amount: '1000',
  payTo: PAYEE,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
  ...o,
});
const body = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  x402Version: 2,
  resource: { url: 'http://127.0.0.1:4319/api/paid' },
  accepts: [entry()],
  ...o,
});
/** Base64 of the JSON text, through its UTF-8 bytes. */
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const header = (o: unknown) => b64(new TextEncoder().encode(JSON.stringify(o)));
const reasonOf = (r: { ok: boolean; reason?: string }) => (r.ok ? 'ok' : r.reason);
const parse = (o: unknown, opts?: { expectedPath?: unknown }) => parseRequiredHeader(header(o), opts);
/** A JSON text of exactly n bytes, padded through a top-level key that is ignored. */
const exactBytes = (n: number) => {
  const base = JSON.stringify({ ...body(), pad: '' });
  return `${base.slice(0, -2)}${'x'.repeat(n - base.length)}"}`;
};

describe('terms: good headers', () => {
  it("reads the demo seller's paid-route shape into typed terms, the accepted entry and the resource", () => {
    const r = parse(body());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.required.version).toBe(2);
    expect(r.required.resource).toEqual({ url: 'http://127.0.0.1:4319/api/paid' });
    expect(r.required.entries.length).toBe(1);
    expect(r.required.entries[0]?.terms).toEqual(entry());
    expect(r.required.entries[0]?.accepted).toEqual(entry());
    expect(Object.isFrozen(r) && Object.isFrozen(r.required) && Object.isFrozen(r.required.entries)).toBe(true);
    expect(Object.isFrozen(r.required.entries[0]?.terms.extra)).toBe(true);
  });

  it("reads the tiered route's shape: one entry for the tier asked, its own price", () => {
    const tiered = body({
      resource: { url: 'http://127.0.0.1:4319/api/tiered' },
      accepts: [entry({ amount: '2000' })],
    });
    const r = parse(tiered, { expectedPath: '/api/tiered' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.required.entries.map((e) => e.terms.amount)).toEqual(['2000']);
  });

  it('a header with no resource gives resource null; extra is optional', () => {
    const { resource: _r, ...noResource } = body();
    const { extra: _e, ...noExtra } = entry();
    const r = parse({ ...noResource, accepts: [noExtra] }, { expectedPath: '/api/paid' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.required.resource).toBeNull();
    expect('extra' in (r.required.entries[0]?.terms ?? {})).toBe(false);
  });

  it('accepted is deep-equal to the seller entry but its own frozen copy; terms do not share it', () => {
    const seller = entry({ note: { deep: [1, 'two'] } });
    const r = parse(body({ accepts: [seller] }));
    if (!r.ok) throw new Error(r.reason);
    const e = r.required.entries[0];
    if (e === undefined) throw new Error('entry');
    expect(e.accepted).toEqual(seller);
    expect(e.accepted).not.toBe(seller);
    expect(e.accepted).not.toBe(e.terms);
    const accepted = e.accepted as Record<string, Record<string, unknown>>;
    expect(accepted.extra).not.toBe(e.terms.extra);
    expect(() => {
      (accepted.extra as Record<string, unknown>).name = 'changed';
    }).toThrow(TypeError);
    expect(() => {
      (accepted as Record<string, unknown>).amount = '9';
    }).toThrow(TypeError);
    expect(e.terms.extra?.name).toBe('USDC');
    expect(e.terms.amount).toBe('1000');
  });

  it('unknown keys are kept in accepted and dropped from terms', () => {
    const r = parse(
      body({ accepts: [entry({ mimeType: 'application/json', extra: { name: 'USDC', version: '2', x: 1 } })] }),
    );
    if (!r.ok) throw new Error(r.reason);
    const e = r.required.entries[0];
    if (e === undefined) throw new Error('entry');
    const accepted = e.accepted as Record<string, Record<string, unknown>>;
    expect(accepted.mimeType).toBe('application/json');
    expect(accepted.extra?.x).toBe(1);
    expect(Object.keys(e.terms).sort()).toEqual(
      ['amount', 'asset', 'extra', 'maxTimeoutSeconds', 'network', 'payTo', 'scheme'].sort(),
    );
    expect(e.terms.extra).toEqual({ name: 'USDC', version: '2' });
  });

  it('a resource keeps only url, description and mimeType', () => {
    const r = parse(
      body({ resource: { url: 'http://127.0.0.1:4319/api/paid', description: 'd', mimeType: 'm', x: 'y' } }),
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.required.resource).toEqual({ url: 'http://127.0.0.1:4319/api/paid', description: 'd', mimeType: 'm' });
  });

  it.each<[string, Record<string, string>]>([
    ['both missing', {}],
    ['both empty', { description: '', mimeType: '' }],
    ['description missing, mimeType set', { mimeType: 'm' }],
    ['description empty, mimeType set', { description: '', mimeType: 'm' }],
    ['mimeType missing, description set', { description: 'd' }],
    ['mimeType empty, description set', { description: 'd', mimeType: '' }],
    ['description missing, mimeType empty', { mimeType: '' }],
    ['description empty, mimeType missing', { description: '' }],
    ['both of 512 characters', { description: 'd'.repeat(512), mimeType: 'm'.repeat(512) }],
  ])('a resource with %s is kept as sent, and the path rule still holds', (_name, texts) => {
    const resource = { url: 'http://127.0.0.1:4319/api/paid', ...texts };
    const r = parse(body({ resource }), { expectedPath: '/api/paid' });
    if (!r.ok) throw new Error(r.reason);
    // Strict, so that a missing field may not come back as undefined.
    expect(r.required.resource).toStrictEqual(resource);
    expect(Object.isFrozen(r.required.resource)).toBe(true);
    expect(reasonOf(parse(body({ resource }), { expectedPath: '/api/alpha' }))).toBe('terms-resource-invalid');
    expect(reasonOf(parse(body({ resource: { ...resource, url: '' } })))).toBe('terms-resource-invalid');
    expect(reasonOf(parse(body({ resource: { ...resource, url: 'u'.repeat(513) } })))).toBe('terms-resource-invalid');
  });
});

describe('terms: terms-header-invalid', () => {
  it('not a string, empty, or over 16384 characters; exactly 16384 passes', () => {
    for (const v of [undefined, null, 42, {}, [], ''])
      expect(reasonOf(parseRequiredHeader(v))).toBe('terms-header-invalid');
    // 12288 bytes of JSON encode to exactly 16384 characters with no padding.
    const atCap = b64(new TextEncoder().encode(exactBytes(12288)));
    expect(atCap.length).toBe(MAX_HEADER_CHARS);
    expect(reasonOf(parseRequiredHeader(atCap))).toBe('ok');
    // 16385 characters cannot be valid base64; 16388 (12291 bytes) is valid base64 and is refused
    // only for its length.
    const over = b64(new TextEncoder().encode(exactBytes(12291)));
    expect(over.length).toBe(MAX_HEADER_CHARS + 4);
    expect(reasonOf(parseRequiredHeader(over))).toBe('terms-header-invalid');
    expect(reasonOf(parseRequiredHeader(`${atCap}A`))).toBe('terms-header-invalid');
  });

  it('non-base64 characters, URL-safe base64, white space and wrong padding', () => {
    const good = header(body());
    for (const bad of [
      `${good.slice(0, 8)}*${good.slice(9)}`,
      ` ${good}`,
      `${good}\n`,
      `${good.slice(0, 4)} ${good.slice(5)}`,
    ]) {
      expect(reasonOf(parseRequiredHeader(bad))).toBe('terms-header-invalid');
    }
    // A header holding + or / (found by padding the description until one appears), made URL-safe.
    let withPlus = good;
    for (let i = 0; i < 200 && !/[+/]/.test(withPlus); i++) {
      withPlus = header(
        body({ resource: { url: 'http://127.0.0.1:4319/api/paid', description: `${'?'.repeat(i)}>` } }),
      );
    }
    expect(/[+/]/.test(withPlus)).toBe(true);
    expect(reasonOf(parseRequiredHeader(withPlus))).toBe('ok');
    expect(reasonOf(parseRequiredHeader(withPlus.replaceAll('+', '-').replaceAll('/', '_')))).toBe(
      'terms-header-invalid',
    );
    // Padding: one byte over a multiple of three ends in ==.
    const padded = b64(new TextEncoder().encode(exactBytes(400)));
    expect(padded.endsWith('==')).toBe(true);
    expect(reasonOf(parseRequiredHeader(padded))).toBe('ok');
    expect(reasonOf(parseRequiredHeader(padded.slice(0, -2)))).toBe('terms-header-invalid');
    expect(reasonOf(parseRequiredHeader(padded.slice(0, -1)))).toBe('terms-header-invalid');
    expect(reasonOf(parseRequiredHeader(`${padded}==`))).toBe('terms-header-invalid');
    // Non-canonical: the unused bits before == are set, which a lenient decoder would ignore.
    const last = padded.at(-3) ?? 'A';
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const bumped = ALPHABET[ALPHABET.indexOf(last) + 1] ?? 'B';
    expect(reasonOf(parseRequiredHeader(`${padded.slice(0, -3)}${bumped}==`))).toBe('terms-header-invalid');
  });

  it('bytes that are not UTF-8, text that is not JSON, and JSON that is not a plain object', () => {
    const bytes = new TextEncoder().encode(JSON.stringify(body()));
    const broken = Uint8Array.from([...bytes.subarray(0, 10), 0xff, ...bytes.subarray(10)]);
    expect(reasonOf(parseRequiredHeader(b64(broken)))).toBe('terms-header-invalid');
    expect(reasonOf(parseRequiredHeader(b64(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes]))))).toBe(
      'terms-header-invalid',
    );
    for (const text of ['not json', '[1,2]', '"text"', 'null', '7']) {
      expect(reasonOf(parseRequiredHeader(btoa(text)))).toBe('terms-header-invalid');
    }
  });

  it('nesting of 6 levels passes and 7 fails', () => {
    // Top object 1, accepts 2, entry 3, then the chain under an unknown key.
    const six = entry({ deep: { a: { b: {} } } });
    const seven = entry({ deep: { a: { b: { c: {} } } } });
    expect(reasonOf(parse(body({ accepts: [six] })))).toBe('ok');
    expect(reasonOf(parse(body({ accepts: [seven] })))).toBe('terms-header-invalid');
    expect(reasonOf(parse(body({ z: [[[[[[]]]]]] })))).toBe('terms-header-invalid');
    expect(reasonOf(parse(body({ z: [[[[[]]]]] })))).toBe('ok');
  });

  it('a __proto__ key at any depth', () => {
    const text = JSON.stringify(body());
    const top = text.replace('{"x402Version"', '{"__proto__":{"x":1},"x402Version"');
    const deep = text.replace('"extra":{', '"extra":{"__proto__":{},');
    for (const t of [top, deep]) expect(reasonOf(parseRequiredHeader(btoa(t)))).toBe('terms-header-invalid');
  });
});

describe('terms: the other refusals', () => {
  it('x402Version other than 2 is terms-version-unsupported', () => {
    for (const v of [1, 3, '2', 2.5, null, undefined]) {
      expect(reasonOf(parse(body({ x402Version: v })))).toBe('terms-version-unsupported');
    }
  });

  it('accepts not an array, empty, over 20, or holding a non-object is terms-accepts-invalid; 20 pass', () => {
    for (const accepts of [undefined, {}, 'x', [], [entry(), null], [entry(), [1]], [7]]) {
      expect(reasonOf(parse(body({ accepts })))).toBe('terms-accepts-invalid');
    }
    const many = (n: number) => Array.from({ length: n }, (_, i) => entry({ amount: String(1000 + i) }));
    expect(reasonOf(parse(body({ accepts: many(MAX_ACCEPTS) })))).toBe('ok');
    expect(reasonOf(parse(body({ accepts: many(MAX_ACCEPTS + 1) })))).toBe('terms-accepts-invalid');
  });

  it('a missing, mistyped or too-long kept field is terms-field-invalid', () => {
    const bad: Record<string, unknown>[] = [
      { scheme: undefined },
      { network: 1 },
      { asset: '' },
      { amount: 1000 },
      { payTo: 'p'.repeat(129) },
      { maxTimeoutSeconds: '300' },
      { maxTimeoutSeconds: 1.5 },
      { maxTimeoutSeconds: 2 ** 53 },
      { extra: null },
      { extra: 'USDC' },
      { extra: ['USDC'] },
      { extra: { name: 1 } },
      { extra: { version: 'v'.repeat(65) } },
      { extra: { assetTransferMethod: '' } },
    ];
    for (const o of bad) {
      const e = entry(o);
      for (const [k, v] of Object.entries(o)) if (v === undefined) delete e[k];
      expect(reasonOf(parse(body({ accepts: [e] }))), JSON.stringify(o)).toBe('terms-field-invalid');
    }
    expect(reasonOf(parse(body({ accepts: [entry({ payTo: 'p'.repeat(128) })] })))).toBe('ok');
  });

  it('a missing field in the second entry refuses the whole header', () => {
    const { payTo: _p, ...second } = entry({ amount: '2000' });
    expect(parse(body({ accepts: [entry(), second] }))).toEqual({ ok: false, reason: 'terms-field-invalid' });
  });

  it('an entry of exactly 2048 bytes passes and one of 2049 fails', () => {
    const sized = (n: number) => {
      const e = entry({ pad: '' });
      const pad = 'y'.repeat(n - JSON.stringify(e).length);
      return entry({ pad });
    };
    expect(JSON.stringify(sized(MAX_ENTRY_BYTES)).length).toBe(MAX_ENTRY_BYTES);
    expect(reasonOf(parse(body({ accepts: [sized(MAX_ENTRY_BYTES)] })))).toBe('ok');
    expect(reasonOf(parse(body({ accepts: [sized(MAX_ENTRY_BYTES + 1)] })))).toBe('terms-field-invalid');
  });

  it('a malformed resource is terms-resource-invalid', () => {
    for (const resource of [
      null,
      'url',
      [],
      { url: 7 },
      { url: '' },
      { description: 'd'.repeat(513) },
      { mimeType: {} },
    ]) {
      expect(reasonOf(parse(body({ resource }))), JSON.stringify(resource)).toBe('terms-resource-invalid');
    }
    expect(reasonOf(parse(body({ resource: { url: 'not a url' } }), { expectedPath: '/api/paid' }))).toBe(
      'terms-resource-invalid',
    );
    expect(reasonOf(parse(body(), { expectedPath: 7 }))).toBe('terms-resource-invalid');
  });

  it.each(['description', 'mimeType'])('a %s that is not text of at most 512 characters is refused', (field) => {
    const other = field === 'description' ? 'mimeType' : 'description';
    for (const value of [null, 7, 0, false, {}, [], ['d'], 'd'.repeat(513)]) {
      // The other field missing, then empty.
      for (const rest of [{}, { [other]: '' }]) {
        const resource = { url: 'http://127.0.0.1:4319/api/paid', ...rest, [field]: value };
        expect(reasonOf(parse(body({ resource }))), JSON.stringify(resource)).toBe('terms-resource-invalid');
      }
    }
  });

  it('a path that differs is terms-resource-invalid; a host that differs is not', () => {
    expect(reasonOf(parse(body(), { expectedPath: '/api/paid' }))).toBe('ok');
    expect(reasonOf(parse(body(), { expectedPath: '/api/alpha' }))).toBe('terms-resource-invalid');
    expect(reasonOf(parse(body(), { expectedPath: '/api/paid/' }))).toBe('terms-resource-invalid');
    const other = body({ resource: { url: 'http://localhost:3000/api/paid' } });
    expect(reasonOf(parse(other, { expectedPath: '/api/paid' }))).toBe('ok');
    // Without expectedPath the URL is only bounded, not compared.
    expect(reasonOf(parse(body({ resource: { url: 'http://127.0.0.1:4319/elsewhere' } })))).toBe('ok');
  });
});

describe('terms: results', () => {
  it('never throws, and no refusal holds input text', () => {
    const MARK = 'zzmarkerzz';
    const inputs: unknown[] = [
      header(body({ x402Version: MARK })),
      header(body({ accepts: MARK })),
      header(body({ accepts: [entry({ payTo: MARK.repeat(20) })] })),
      header(body({ resource: { url: 1, description: MARK } })),
      header({ [MARK]: 1 }),
      btoa(MARK),
      `${MARK}=`,
      {
        get length() {
          throw new Error(MARK);
        },
      },
    ];
    const hostile = {
      get expectedPath() {
        throw new Error(MARK);
      },
    };
    const results = inputs.map((v) => parseRequiredHeader(v));
    results.push(parseRequiredHeader(header(body()), hostile));
    for (const r of results) {
      expect(r.ok).toBe(false);
      const text = [JSON.stringify(r), String(r), inspect(r)].join(' ');
      expect(text.includes(MARK)).toBe(false);
      expect(Object.keys(r)).toEqual(['ok', 'reason']);
      expect(Object.isFrozen(r)).toBe(true);
    }
  });
});
