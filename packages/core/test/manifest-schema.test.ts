// Step 1.1 schema rules, in both directions.
import { describe, expect, it } from 'vitest';
import { analyse, describeIssues, MANIFEST_TEXT, ManifestSchema } from '../src/index.js';
import { fake } from './fixtures.js';

const base = { route: '/api/a', price: '1000', asset: fake(1), network: 'eip155:84532' };
const parse = (routes: unknown[], extra: object = {}) =>
  ManifestSchema.safeParse({ manifestVersion: 1, routes, ...extra });
const ok = (routes: unknown[], extra?: object) => parse(routes, extra).success;
const lines = (routes: unknown[], extra?: object) => {
  const r = parse(routes, extra);
  return r.success ? [] : describeIssues(r.error.issues);
};

describe('scheme and tier', () => {
  it('accepts exact and upto, and nothing else', () => {
    expect(ok([{ ...base, address: fake(10), scheme: 'exact' }])).toBe(true);
    expect(ok([{ ...base, address: fake(10), scheme: 'upto' }])).toBe(true);
    expect(ok([{ ...base, address: fake(10), scheme: 'deferred' }])).toBe(false);
    expect(lines([{ ...base, address: fake(10), scheme: 'deferred' }])).toEqual([
      `routes.0.scheme: ${MANIFEST_TEXT.scheme}`,
    ]);
  });
  it('accepts tier labels of letters, numbers and hyphens only', () => {
    expect(ok([{ ...base, address: fake(10), tier: 'pro-2' }])).toBe(true);
    expect(ok([{ ...base, address: fake(10), tier: 'pro tier' }])).toBe(false);
  });
});

describe('who gets paid', () => {
  it('needs exactly one of address, index or perResource', () => {
    expect(ok([{ ...base }])).toBe(false);
    expect(ok([{ ...base, address: fake(10), index: 1 }])).toBe(false);
    expect(ok([{ ...base, route: '/api/i/[id]', index: 1, perResource: { baseIndex: 5 } }])).toBe(false);
    expect(ok([{ ...base, route: '/api/i/[id]', perResource: { baseIndex: 5 } }])).toBe(true);
  });
  it('allows perResource only on a route with a [param] part', () => {
    expect(ok([{ ...base, perResource: { baseIndex: 5 } }])).toBe(false);
    expect(lines([{ ...base, perResource: { baseIndex: 5 } }])).toContain(
      `routes.0.perResource: ${MANIFEST_TEXT.perResourceDynamic}`,
    );
  });
});

describe('uniqueness', () => {
  it('allows one route several times when tier, scheme, network or asset differ', () => {
    expect(
      ok([
        { ...base, address: fake(10), tier: 'basic' },
        { ...base, address: fake(10), tier: 'pro' },
        { ...base, address: fake(10), scheme: 'upto' },
        { ...base, address: fake(10), asset: fake(2) },
      ]),
    ).toBe(true);
  });
  it('refuses the same route twice with the same tier, scheme, network and asset', () => {
    expect(
      ok([
        { ...base, address: fake(10) },
        { ...base, address: fake(11), scheme: 'exact' },
      ]),
    ).toBe(false);
  });
});

describe('leading zeros', () => {
  // The static checks compare prices and networks as text, so one value must have one spelling.
  const a = { ...base, address: fake(10) };
  const b = { ...a, route: '/api/b' };
  it('refuses a price with a leading zero, and says which value to correct', () => {
    expect(lines([a, { ...b, price: '01000' }])).toEqual([`routes.1.price: ${MANIFEST_TEXT.priceLeadingZero}`]);
    expect(lines([{ ...a, price: '00' }])).toEqual([`routes.0.price: ${MANIFEST_TEXT.priceLeadingZero}`]);
  });
  it('still accepts a price of "0", and zeros that do not lead', () => {
    for (const price of ['0', '10', '1000']) expect(ok([{ ...a, price }]), price).toBe(true);
  });
  it('refuses an eip155 chain number with a leading zero, and says which value to correct', () => {
    expect(lines([a, { ...b, network: 'eip155:084532' }])).toEqual([
      `routes.1.network: ${MANIFEST_TEXT.networkLeadingZero}`,
    ]);
    for (const network of ['eip155:84532', 'eip155:10', 'eip155:0'])
      expect(ok([{ ...a, network }]), network).toBe(true);
  });
  it('leaves other values and other network namespaces with the message they had', () => {
    for (const price of ['', '-1', '1.5', '0x10', '01.5', '$0.001'])
      expect(lines([{ ...a, price }]), price).toEqual([`routes.0.price: ${MANIFEST_TEXT.price}`]);
    for (const network of ['solana:mainnet', 'solana:01', 'cosmos:0123', 'eip155:', 'eip155:0x1'])
      expect(lines([{ ...a, network }]), network).toEqual([`routes.0.network: ${MANIFEST_TEXT.network}`]);
  });
  it('control: two routes at one address, both priced "1000", are still found a problem', () => {
    const report = analyse(ManifestSchema.parse({ manifestVersion: 1, routes: [a, b] }));
    expect(report.results.find((r) => r.subCheckId === 'X402-03.cross-route')?.outcome).toBe('found-a-problem');
  });
});

describe('the changing part of a route', () => {
  // The static checks count only [id] as changing, so one address for every item was missed in any other spelling.
  const at = (route: string) => ({ ...base, route, address: fake(10) });
  const perPattern = (route: string) =>
    analyse(ManifestSchema.parse({ manifestVersion: 1, routes: [at(route)] })).results.find(
      (r) => r.subCheckId === 'X402-03.dynamic-per-pattern',
    )?.outcome;
  const refused = ['/a/:id', '/a/*', '/v1/x:run', '/a/{id}', '/a/{id', '/a/id}', '/:id/b', '/a*b', '/a/:_x', '/a/:été'];
  it('says how to write it', () => {
    expect(MANIFEST_TEXT.routeParam).toBe(
      'write a part that changes in square brackets, for example /api/item/[id], or /api/files/[...path] for several parts',
    );
  });
  for (const route of refused) {
    it(`refuses ${route}, and says which route to correct`, () => {
      expect(lines([at('/ok'), at(route)])).toEqual([`routes.1.route: ${MANIFEST_TEXT.routeParam}`]);
    });
  }
  it('refuses them beside a part in square brackets, and inside one', () => {
    for (const route of ['/a/[id]/:x', '/a/[id]/*', '/a/[id:int]', '/a/[{id}]'])
      expect(lines([at(route)]), route).toEqual([`routes.0.route: ${MANIFEST_TEXT.routeParam}`]);
  });
  it('refuses them in notExported too', () => {
    expect(lines([], { notExported: [{ route: '/a/:id', reason: 'price-function' }] })).toEqual([
      `notExported.0.route: ${MANIFEST_TEXT.routeParam}`,
    ]);
  });
  it('refuses them on a per-item route', () => {
    expect(lines([{ ...base, route: '/a/:id', perResource: { baseIndex: 5 } }])).toContain(
      `routes.0.route: ${MANIFEST_TEXT.routeParam}`,
    );
  });
  it('still accepts square brackets, and still finds one address for every item', () => {
    for (const route of ['/a/[id]', '/a/[...path]', '/a/[[...path]]', '/a/[id]/b'])
      expect(perPattern(route), route).toBe('found-a-problem');
  });
  it('still accepts a fixed route, and a colon that starts no name', () => {
    for (const route of ['/', '/a', '/a/b.json', '/at/12:30', '/a/b:', '/a:/b'])
      expect(perPattern(route), route).toBe('not-applicable');
  });
  it('leaves a value that is not a path with the message it had, once', () => {
    for (const route of ['', 'a/:id', '/a b/:id', '/a`/*', 'GET /a/{id}', '/a/:id\n'])
      expect(lines([at(route)]), route).toEqual([`routes.0.route: ${MANIFEST_TEXT.route}`]);
  });
});

describe('notExported', () => {
  it('takes only the fixed reason codes', () => {
    expect(ok([], { notExported: [{ route: '/api/x', reason: 'price-function' }] })).toBe(true);
    expect(ok([], { notExported: [{ route: '/api/x', reason: 'it was $5' }] })).toBe(false);
  });
  it('refuses a manifest with no routes and nothing in notExported', () => {
    expect(lines([])).toEqual([`routes: ${MANIFEST_TEXT.emptyManifest}`]);
  });
});

describe('messages a seller sees', () => {
  it('never name an unknown field, and never show a value', () => {
    const secretName = `0x${'ab'.repeat(32)}`;
    const out = lines([{ ...base, address: fake(10), [secretName]: 'zq-hidden-value' }]).join('\n');
    expect(out).toBe(`routes.0: ${MANIFEST_TEXT.unknownField}`);
  });
  it("replace zod's own messages with linted ones", () => {
    expect(lines([{ ...base, address: fake(10), index: 'one' }])).toEqual([
      `routes.0.index: ${MANIFEST_TEXT.fieldInvalid}`,
    ]);
  });
});
