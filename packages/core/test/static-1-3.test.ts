// Step 1.3 static sub-checks, in both directions, with range edges and the 2^31 limit.
import { describe, expect, it } from 'vitest';
import {
  analyse,
  buildStaticReportDocument,
  loadManifest,
  MANIFEST_TEXT,
  MAX_INDEX,
  type Manifest,
  type ManifestRoute,
  ManifestSchema,
  REPORT_TEXT,
  renderHtml,
  renderJson,
  renderMarkdown,
  renderTerminal,
} from '../src/index.js';
import { fake, fixturePath } from './fixtures.js';

const load = (name: string): Manifest => {
  const r = loadManifest(fixturePath(name));
  if (!r.ok) throw new Error(`${name} did not load`);
  return r.manifest;
};
const r = (route: string, extra: Partial<ManifestRoute>): ManifestRoute =>
  ({ route, price: '1000', asset: fake(1), network: 'eip155:84532', ...extra }) as ManifestRoute;
const m = (...routes: ManifestRoute[]): Manifest => ({ manifestVersion: 1, routes });
const sub = (x: Manifest, id: string, previous: Manifest[] = [], previousUnreadable = 0) => {
  const res = analyse(x, { previous, previousUnreadable }).results.find((s) => s.subCheckId === `X402-03.${id}`);
  if (!res) throw new Error(`no ${id} result`);
  return res;
};
const per = (route: string, baseIndex: number, firstId?: number, lastId?: number) =>
  r(route, {
    perResource: firstId === undefined ? { baseIndex } : { baseIndex, firstId, lastId: lastId as number },
  });

describe('.dup-index compares within one scheme, network and asset, and ignores price', () => {
  it('finds a repeated index at different prices', () => {
    expect(sub(m(r('/a', { index: 3 }), r('/b', { index: 3, price: '9' })), 'dup-index').outcome).toBe(
      'found-a-problem',
    );
  });
  it('does not compare across assets, networks or schemes', () => {
    expect(sub(m(r('/a', { index: 3 }), r('/b', { index: 3, asset: fake(2) })), 'dup-index').outcome).toBe(
      'found-no-problem',
    );
    expect(sub(m(r('/a', { index: 3 }), r('/b', { index: 3, network: 'eip155:8453' })), 'dup-index').outcome).toBe(
      'found-no-problem',
    );
    expect(sub(m(r('/a', { index: 3 }), r('/b', { index: 3, scheme: 'upto' })), 'dup-index').outcome).toBe(
      'found-no-problem',
    );
  });
});

describe('.index-range-overlap', () => {
  it('finds both kinds of overlap in range-overlap.json', () => {
    const res = sub(load('range-overlap'), 'index-range-overlap');
    expect(res.outcome).toBe('found-a-problem');
    expect(res.groups.map((g) => g.routes.map((x) => x.route).sort())).toEqual([
      ['/api/alpha', '/api/item/[id]'],
      ['/api/item/[id]', '/api/other/[id]'],
    ]);
  });
  it('range edges: the index just past a range does not overlap; the last index in it does', () => {
    // Items 1 to 10 at base 1000 use indexes 1001 to 1010.
    expect(sub(m(per('/i/[id]', 1000, 1, 10), r('/a', { index: 1011 })), 'index-range-overlap').outcome).toBe(
      'found-no-problem',
    );
    expect(sub(m(per('/i/[id]', 1000, 1, 10), r('/a', { index: 1010 })), 'index-range-overlap').outcome).toBe(
      'found-a-problem',
    );
    expect(sub(m(per('/i/[id]', 1000, 1, 10), r('/a', { index: 1000 })), 'index-range-overlap').outcome).toBe(
      'found-no-problem',
    );
    expect(sub(m(per('/i/[id]', 1000, 1, 10), per('/j/[id]', 1010, 0, 5)), 'index-range-overlap').outcome).toBe(
      'found-a-problem',
    );
    expect(sub(m(per('/i/[id]', 1000, 1, 10), per('/j/[id]', 1010, 1, 5)), 'index-range-overlap').outcome).toBe(
      'found-no-problem',
    );
  });
  it('compares within one scheme, network and asset, and ignores price', () => {
    expect(sub(m(per('/i/[id]', 0, 1, 10), r('/a', { index: 5, price: '9' })), 'index-range-overlap').outcome).toBe(
      'found-a-problem',
    );
    expect(sub(m(per('/i/[id]', 0, 1, 10), r('/a', { index: 5, asset: fake(2) })), 'index-range-overlap').outcome).toBe(
      'found-no-problem',
    );
  });
  it('could not verify when a per-item route gives no ids (exit 2); not applicable without per-item routes', () => {
    expect(sub(load('range-unknown'), 'index-range-overlap').outcome).toBe('could-not-verify');
    expect(analyse(load('range-unknown')).exitCode).toBe(2);
    expect(sub(m(r('/a', { index: 1 })), 'index-range-overlap').outcome).toBe('not-applicable');
  });
  it('still reports an overlap it can see even when another range is unknown', () => {
    const x = m(per('/i/[id]', 0, 1, 10), r('/a', { index: 5 }), per('/u/[id]', 500));
    expect(sub(x, 'index-range-overlap').outcome).toBe('found-a-problem');
  });
});

describe('the 2^31 limit', () => {
  const ok = (routes: unknown[]) => ManifestSchema.safeParse({ manifestVersion: 1, routes }).success;
  it('accepts an index of 2^31 - 1 and refuses 2^31', () => {
    expect(ok([r('/a', { index: MAX_INDEX })])).toBe(true);
    expect(ok([r('/a', { index: MAX_INDEX + 1 })])).toBe(false);
  });
  it('accepts a range ending at 2^31 - 1 and refuses one ending past it', () => {
    expect(ok([per('/i/[id]', MAX_INDEX - 10, 0, 10)])).toBe(true);
    expect(ok([per('/i/[id]', MAX_INDEX - 10, 0, 11)])).toBe(false);
    const res = ManifestSchema.safeParse({ manifestVersion: 1, routes: [per('/i/[id]', MAX_INDEX - 10, 0, 11)] });
    expect(res.success ? '' : res.error.issues.map((i) => i.message).join()).toContain(MANIFEST_TEXT.rangeLimit);
  });
  it('needs both firstId and lastId, in order', () => {
    expect(ok([r('/i/[id]', { perResource: { baseIndex: 0, firstId: 1 } })])).toBe(false);
    expect(ok([per('/i/[id]', 0, 5, 4)])).toBe(false);
  });
});

describe('.dynamic-per-pattern', () => {
  it('is a problem when a [param] route has one fixed address or index', () => {
    expect(sub(load('hd'), 'dynamic-per-pattern').outcome).toBe('found-a-problem');
    expect(sub(m(r('/i/[id]', { address: fake(10) })), 'dynamic-per-pattern').outcome).toBe('found-a-problem');
  });
  it('finds no problem when every [param] route is per item, and is not applicable without one', () => {
    expect(sub(load('dynamic-per-item'), 'dynamic-per-pattern').outcome).toBe('found-no-problem');
    expect(sub(m(r('/a', { index: 0 })), 'dynamic-per-pattern').outcome).toBe('not-applicable');
  });
});

describe('.tiers', () => {
  it('finds two tiers of one route with the same terms and payee, not the third at another price', () => {
    const res = sub(load('tiers-same-terms'), 'tiers');
    expect(res.outcome).toBe('found-a-problem');
    expect(res.groups[0]?.routes.map((x) => x.tier)).toEqual(['basic', 'gold']);
  });
  it('finds no problem for tiers at different prices; not applicable without tiers', () => {
    expect(sub(load('tiers'), 'tiers').outcome).toBe('found-no-problem');
    expect(sub(m(r('/a', { index: 0 })), 'tiers').outcome).toBe('not-applicable');
  });
  it('.cross-route still finds a tier of one route against a different route with the same terms', () => {
    const x = m(
      r('/t', { tier: 'basic', address: fake(10) }),
      r('/t', { tier: 'pro', price: '2000', address: fake(10) }),
      r('/other', { address: fake(10) }),
    );
    const res = sub(x, 'cross-route');
    expect(res.outcome).toBe('found-a-problem');
    expect(res.groups[0]?.routes.map((g) => [g.route, g.tier])).toEqual([
      ['/other', undefined],
      ['/t', 'basic'],
    ]);
  });
});

describe('.stale-mapping', () => {
  const prev = load('stale-previous');
  it('finds an earlier route\x27s index now on a different route with the same terms', () => {
    const res = sub(load('stale-reuse'), 'stale-mapping', [prev]);
    expect(res.outcome).toBe('found-a-problem');
    expect(res.groups[0]?.routes[0]).toMatchObject({ route: '/api/beta', index: 0, earlierRoute: '/api/alpha' });
  });
  it('a reuse at a different price is information only, not a problem', () => {
    const now = m(r('/api/alpha', { index: 5 }), r('/api/beta', { index: 0, price: '2000' }));
    expect(sub(now, 'stale-mapping', [prev]).outcome).toBe('found-no-problem');
    expect(analyse(now, { previous: [prev] }).history.reusedOtherTerms).toHaveLength(1);
  });
  it('a moved route with its old index left unused is found no problem, and listed as moved', () => {
    const a = analyse(load('hd-moved'), { previous: [load('hd')] });
    expect(a.results.find((x) => x.subCheckId === 'X402-03.stale-mapping')?.outcome).toBe('found-no-problem');
    expect(a.history.moved.map((x) => [x.now.route, x.earlier.index, x.now.index])).toEqual([['/api/alpha', 0, 5]]);
  });
  it('a reused address is found too, not only a reused index', () => {
    const before = m(r('/a', { address: fake(10) }));
    expect(sub(m(r('/b', { address: fake(10) })), 'stale-mapping', [before]).outcome).toBe('found-a-problem');
  });
  it('not applicable without an earlier manifest; could not verify if one was unreadable (exit 2 unless a problem)', () => {
    expect(sub(load('stale-reuse'), 'stale-mapping').outcome).toBe('not-applicable');
    expect(sub(load('stale-reuse'), 'stale-mapping', [], 1).outcome).toBe('could-not-verify');
    expect(analyse(load('stale-reuse'), { previousUnreadable: 1 }).exitCode).toBe(2);
  });
});

describe('.shared-payout is an information line, never a finding', () => {
  const MIXED_CASE = `0x${'ab'.repeat(20)}`;
  /** The routes of each line, with the tier where there is one. */
  const lines = (...routes: ManifestRoute[]) =>
    analyse(m(...routes)).sharedPayout.map((g) => g.map((x) => (x.tier ? `${x.route} ${x.tier}` : x.route)));
  const a = r('/a', { address: fake(10) });

  it.each([
    { differs: 'price', extra: { price: '2000' } },
    { differs: 'asset', extra: { asset: fake(2) } },
    { differs: 'network', extra: { network: 'eip155:8453' } },
    { differs: 'scheme', extra: { scheme: 'upto' as const } },
  ])('listed: two routes with one address and a different $differs', ({ extra }) => {
    expect(lines(r('/b', { address: fake(10), ...extra }), a)).toEqual([['/a', '/b']]);
  });
  it('listed: one address written in different letter case', () => {
    const upper = `0x${'AB'.repeat(20)}`;
    expect(lines(r('/a', { address: MIXED_CASE }), r('/b', { address: upper, price: '2000' }))).toEqual([['/a', '/b']]);
  });
  it('not listed: different addresses, or an asset that differs only in letter case', () => {
    expect(lines(a, r('/b', { address: fake(11), price: '2000' }))).toEqual([]);
    const asset = { address: fake(10), asset: MIXED_CASE };
    expect(lines(r('/a', asset), r('/b', { ...asset, asset: `0x${'AB'.repeat(20)}` }))).toEqual([]);
  });
  it('not listed: the same terms throughout, which .cross-route reports in full', () => {
    expect(sub(m(a, r('/b', { address: fake(10) })), 'cross-route').outcome).toBe('found-a-problem');
    expect(lines(a, r('/b', { address: fake(10) }))).toEqual([]);
    for (const name of ['shared', 'mainnet']) expect(analyse(load(name)).sharedPayout, name).toEqual([]);
  });
  it('not listed: tiers of one route alone; listed once another route shares the address on other terms', () => {
    const basic = r('/t', { tier: 'basic', address: fake(10) });
    const pro = r('/t', { tier: 'pro', price: '2000', address: fake(10) });
    expect(lines(pro, basic)).toEqual([]);
    expect(analyse(load('tiers-same-terms')).sharedPayout).toEqual([]);
    expect(lines(pro, basic, a)).toEqual([['/a', '/t basic', '/t pro']]);
  });
  it('a group that mixes same-terms and different-terms routes: one line with all of them, and the finding stays', () => {
    const x = [r('/c', { address: fake(10), price: '2000' }), r('/b', { address: fake(10) }), a];
    expect(lines(...x)).toEqual([['/a', '/b', '/c']]);
    const cross = sub(m(...x), 'cross-route');
    expect(cross.outcome).toBe('found-a-problem');
    expect(cross.groups.map((g) => g.routes.map((y) => y.route))).toEqual([['/a', '/b']]);
  });
  it('one line for each address', () => {
    const other = [r('/c', { address: fake(11) }), r('/d', { address: fake(11), price: '3' })];
    expect(lines(a, ...other, r('/b', { address: fake(10), price: '2' }))).toEqual([
      ['/a', '/b'],
      ['/c', '/d'],
    ]);
  });
  it('not listed: address indexes and ranges, even next to a written-out address', () => {
    expect(lines(r('/a', { index: 3 }), r('/b', { index: 3, price: '2000' }))).toEqual([]);
    expect(lines(per('/i/[id]', 0, 1, 10), { ...per('/j/[id]', 0, 1, 10), price: '2000' })).toEqual([]);
    expect(lines(a, r('/b', { index: 3, price: '2000' }), per('/i/[id]', 0, 1, 10))).toEqual([]);
  });
  it('changes no result, no overall outcome and no exit code', () => {
    const at = (address: string) => analyse(m(a, r('/b', { price: '2000', address }), r('/c', { address: fake(12) })));
    const [shared, apart] = [at(fake(10)), at(fake(11))];
    expect([shared.sharedPayout.length, apart.sharedPayout.length]).toEqual([1, 0]);
    expect(shared.results).toEqual(apart.results);
    expect([shared.overall, shared.exitCode]).toEqual(['found-no-problem', 0]);
    expect(shared.results.map((x) => x.subCheckId)).not.toContain('X402-03.shared-payout');
    expect(new Set(shared.results.map((x) => x.checkVersion))).toEqual(new Set([6]));
  });
  it('is shown in all four formats with its routes, and only when there is something to list', () => {
    const doc = (price: string) => {
      const x = m(a, r('/t', { tier: 'pro', address: fake(10), price }));
      return buildStaticReportDocument('Product', 'x.json', analyse(x));
    };
    const [listed, not] = [doc('2000'), doc('1000')];
    for (const render of [renderTerminal, renderMarkdown, renderJson, renderHtml]) {
      expect(render(listed).split(REPORT_TEXT.sharedPayout)).toHaveLength(2);
      expect(render(not)).not.toContain(REPORT_TEXT.sharedPayout);
    }
    const json = JSON.parse(renderJson(listed));
    expect(json.formatVersion).toBe(4);
    expect(json.information).toEqual([
      { text: REPORT_TEXT.sharedPayout, items: ['/a (0x0000…0010)', '/t (tier pro, 0x0000…0010)'] },
    ]);
    expect(renderTerminal(listed)).toContain('- /t (tier pro, 0x0000…0010)');
    expect(renderMarkdown(listed)).toContain('- `/t` (tier pro, `0x0000…0010`)');
    expect(renderHtml(listed)).toContain('<li><code>/t</code> (tier pro, <code>0x0000…0010</code>)</li>');
  });
});
