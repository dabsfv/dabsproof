// The validator has no checks of its own: its results are core's analyse() results, unchanged.
import { readdirSync } from 'node:fs';
import { analyse, MANIFEST_TEXT, type Manifest, ManifestSchema, REPORT_TEXT } from '@dabsproof/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createPayToManager, FIXKIT_TEXT, validateMapping } from '../src/index.js';
import { payToFor, registerPayTo, resetPayToState } from '../src/next/index.js';
import { allowListed, fixturePath, readFixture } from './helpers.js';

const FIXTURES = readdirSync(new URL('../../../fixtures/manifests/', import.meta.url))
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''));

describe('validateMapping is analyse(), with no checks of its own', () => {
  it('covers every fixture', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(15);
  });
  for (const name of FIXTURES) {
    it(`${name}: results and exit code identical to analyse()`, () => {
      const parsed = ManifestSchema.parse(readFixture(name));
      const fromObject = validateMapping(readFixture(name));
      const fromPath = validateMapping(fixturePath(name));
      const direct = analyse(parsed);
      expect(fromObject.results).toEqual(direct.results);
      expect(fromPath.results).toEqual(direct.results);
      expect(fromObject.exitCode).toBe(direct.exitCode);
      expect(fromObject.decision).toBe(direct.exitCode === 1 ? 'refuse' : 'start');
    });
  }
  it('with earlier mappings, the results are still analyse() with the same history', () => {
    const now = readFixture('stale-reuse');
    const prev = ManifestSchema.parse(readFixture('stale-previous'));
    const v = validateMapping(now, { previous: [prev] });
    expect(v.results).toEqual(analyse(ManifestSchema.parse(now), { previous: [prev] }).results);
  });
});

describe('decisions', () => {
  it('hd-dup-index is refused (the step exit test)', () => {
    const v = validateMapping(readFixture('hd-dup-index'));
    expect(v.decision).toBe('refuse');
    expect(v.text).toContain('X402-03.dup-index');
  });
  it('hd-per-resource starts (the passing fixture); hd exits 1 by design', () => {
    expect(validateMapping(readFixture('hd-per-resource')).decision).toBe('start');
    expect(validateMapping(readFixture('hd')).exitCode).toBe(1);
  });
  it('could not verify starts by default and is refused with strict', () => {
    const m = allowListed('range-unknown');
    expect(validateMapping(m).exitCode).toBe(2);
    expect(validateMapping(m).decision).toBe('start');
    expect(validateMapping(m, { strict: true }).decision).toBe('refuse');
  });
  it('an invalid mapping is refused with the existing invalid-manifest report, naming no value', () => {
    const v = validateMapping({ manifestVersion: 1, routes: [{ route: '/a', price: 'one' }] });
    expect(v.decision).toBe('refuse');
    expect(v.manifest).toBeNull();
    expect(v.text).not.toContain('one');
    expect(validateMapping('/no/such/file.json').decision).toBe('refuse');
  });
  it('the text is the existing terminal report', () => {
    const v = validateMapping(readFixture('hd-per-resource'), { name: 'payto-map.json' });
    expect(v.text).toContain('payto-map.json');
    expect(v.text).toContain('found no problem');
  });
});

describe('a changing part of a route not written in square brackets', () => {
  // The checks did not count these as changing, so the fix kit started and gave one address for every item.
  const terms = { price: '1000', asset: allowListed('hd').routes[0]?.asset, network: 'eip155:84532' };
  const mapping = (route: string, end = '10') =>
    ({
      manifestVersion: 1,
      routes: [{ ...terms, route, address: `0x${'0'.repeat(38)}${end}` }],
    }) as unknown as Manifest;
  const issue = `routes.0.route: ${MANIFEST_TEXT.routeParam}`;
  afterEach(() => resetPayToState());

  for (const route of ['/a/:id', '/a/*', '/v1/x:run', '/a/{id}']) {
    it(`${route} in the mapping: refuses to start and gives out no address`, () => {
      const v = validateMapping(mapping(route));
      expect([v.exitCode, v.decision, v.manifest]).toEqual([1, 'refuse', null]);
      expect(v.text).toContain(issue);
      expect(() => createPayToManager({ mapping: mapping(route) })).toThrow(FIXKIT_TEXT.mappingRefused);
      const lines: string[] = [];
      const options = { mapping: mapping(route), env: { NEXT_RUNTIME: 'nodejs' }, log: (l: string) => lines.push(l) };
      expect(registerPayTo(options)).toEqual({ status: 'refused', code: 'mapping-refused' });
      expect(lines.join('\n')).toContain(issue);
      expect(() => payToFor({ route }, options)).toThrow(FIXKIT_TEXT.fallbackRefused);
    });

    it(`${route} in an earlier manifest: could not verify, and refuses to start`, () => {
      // No address has moved, so only the way the route is written can refuse this.
      const now = mapping('/new', '20');
      const previous = [mapping(route)];
      const v = validateMapping(now, { previous });
      expect([v.exitCode, v.decision]).toEqual([2, 'refuse']);
      expect(v.results.find((r) => r.subCheckId === 'X402-03.stale-mapping')?.outcome).toBe('could-not-verify');
      expect(v.text).toContain(`previous-1.json: ${MANIFEST_TEXT.wrongFormat} ${issue}`);
      expect(() => createPayToManager({ mapping: now, previous })).toThrow(FIXKIT_TEXT.mappingRefused);
    });
  }

  it('control: in square brackets, one address for every item is still found a problem and refused', () => {
    for (const route of ['/a/[id]', '/a/[...path]']) {
      const v = validateMapping(mapping(route));
      expect(v.results.find((r) => r.subCheckId === 'X402-03.dynamic-per-pattern')?.outcome).toBe('found-a-problem');
      expect([v.exitCode, v.decision]).toEqual([1, 'refuse']);
    }
  });
});

describe('earlier manifests are checked against the same schema as a manifest file', () => {
  // One address moved from /old to /new. "previous" is typed, but a seller's own JSON is not checked by types.
  const usdc = allowListed('hd').routes[0]?.asset;
  const moved = { price: '1000', asset: usdc, network: 'eip155:84532', address: `0x${'0'.repeat(38)}10` };
  const now = { manifestVersion: 1, routes: [{ ...moved, route: '/new' }] };
  const earlier = (over: Record<string, unknown> = {}) =>
    ({ manifestVersion: 1, routes: [{ ...moved, route: '/old', ...over }] }) as unknown as Manifest;
  const stale = (v: ReturnType<typeof validateMapping>) =>
    v.results.find((r) => r.subCheckId === 'X402-03.stale-mapping')?.outcome;
  afterEach(() => resetPayToState());

  it('"1000": the moved address is found a problem and refused, as before', () => {
    const v = validateMapping(now, { previous: [earlier()] });
    expect([stale(v), v.exitCode, v.decision]).toEqual(['found-a-problem', 1, 'refuse']);
    expect(v.text).toContain('previous-1.json');
    expect(v.text).not.toContain(REPORT_TEXT.previousUnreadableHeading);
  });

  const leadingZeros: [string, Record<string, unknown>, string][] = [
    ['a price of "01000"', { price: '01000' }, `routes.0.price: ${MANIFEST_TEXT.priceLeadingZero}`],
    [
      'a network of "eip155:084532"',
      { network: 'eip155:084532' },
      `routes.0.network: ${MANIFEST_TEXT.networkLeadingZero}`,
    ],
  ];
  for (const [name, over, issue] of leadingZeros) {
    it(`${name}: could not verify and refused, naming the manifest, route and field`, () => {
      const v = validateMapping(now, { previous: [earlier(over)] });
      expect([stale(v), v.exitCode, v.decision]).toEqual(['could-not-verify', 2, 'refuse']);
      expect(v.text).toContain(REPORT_TEXT.previousUnreadableHeading);
      expect(v.text).toContain(`previous-1.json: ${MANIFEST_TEXT.wrongFormat} ${issue}`);
    });
  }

  it('any other schema failure is refused too, and no value from it is shown', () => {
    const cases: [unknown, string][] = [
      [earlier({ price: 'zq-price' }), `routes.0.price: ${MANIFEST_TEXT.price}`],
      [earlier({ address: undefined }), `routes.0: ${MANIFEST_TEXT.payee}`],
      [earlier({ 'zq-field': 1 }), `routes.0: ${MANIFEST_TEXT.unknownField}`],
      [{ manifestVersion: 1 }, `routes: ${MANIFEST_TEXT.fieldInvalid}`],
      [null, `${MANIFEST_TEXT.topLevel}: ${MANIFEST_TEXT.fieldInvalid}`],
      ['zq-path.json', `${MANIFEST_TEXT.topLevel}: ${MANIFEST_TEXT.fieldInvalid}`],
    ];
    for (const [bad, issue] of cases) {
      const v = validateMapping(now, { previous: [bad as Manifest] });
      expect([stale(v), v.decision], issue).toEqual(['could-not-verify', 'refuse']);
      expect(v.text).toContain(`previous-1.json: ${MANIFEST_TEXT.wrongFormat} ${issue}`);
      expect(v.text).not.toContain('zq-');
    }
  });

  it('names each earlier manifest by its place in the list, and every field to correct', () => {
    const twoRoutes = {
      manifestVersion: 1,
      routes: [
        { ...moved, route: '/a' },
        { ...moved, route: '/b', price: '01', network: 'eip155:01' },
      ],
    } as unknown as Manifest;
    const v = validateMapping(now, { previous: [earlier({ price: '00' }), earlier({ route: '/new' }), twoRoutes] });
    expect(v.decision).toBe('refuse');
    expect(v.report?.previousCompared).toBe(1);
    expect(v.text).toContain(
      `previous-1.json: ${MANIFEST_TEXT.wrongFormat} routes.0.price: ${MANIFEST_TEXT.priceLeadingZero}`,
    );
    expect(v.text).toContain(
      `previous-3.json: ${MANIFEST_TEXT.wrongFormat} routes.1.price: ${MANIFEST_TEXT.priceLeadingZero}; routes.1.network: ${MANIFEST_TEXT.networkLeadingZero}`,
    );
    expect(v.text).not.toContain('previous-2.json:');
  });

  it('a problem in the mapping itself is still found, with exit code 1', () => {
    const v = validateMapping(readFixture('hd-dup-index'), { previous: [earlier({ price: '01000' })] });
    expect([v.exitCode, v.decision]).toEqual([1, 'refuse']);
    expect(v.text).toContain('X402-03.dup-index');
  });

  it('a valid earlier manifest with nothing moved still starts, with strict or without', () => {
    for (const strict of [false, true]) {
      const v = validateMapping(now, { previous: [earlier({ route: '/new' })], strict });
      expect([stale(v), v.exitCode, v.decision]).toEqual(['found-no-problem', 0, 'start']);
    }
  });

  it('the manager and the start-up helper give out no address, and the report is written', () => {
    const previous = [earlier({ price: '01000' })];
    expect(() => createPayToManager({ mapping: now, previous })).toThrow(FIXKIT_TEXT.mappingRefused);
    const lines: string[] = [];
    const options = { mapping: now, previous, env: { NEXT_RUNTIME: 'nodejs' }, log: (l: string) => lines.push(l) };
    expect(registerPayTo(options)).toEqual({ status: 'refused', code: 'mapping-refused' });
    expect(lines.join('\n')).toContain(`previous-1.json: ${MANIFEST_TEXT.wrongFormat} routes.0.price:`);
    expect(() => payToFor({ route: '/new' }, options)).toThrow(FIXKIT_TEXT.fallbackRefused);
  });
});
