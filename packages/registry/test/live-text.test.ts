// X402-03 version 5: the live check .query-variants has texts of its own, under a live field kept
// apart from the static texts; every other text of X402-03 is unchanged, word for word.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COULD_NOT_VERIFY, COVERS_ONLY, checks, getCheck, SubCheckSchema } from '../src/index.js';

const c = getCheck('X402-03');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const sub = (id: string) => entry?.subChecks.find((s) => s.id === id);

// The version 4 texts, copied here so a change to any of them fails this file.
const OLD_OUTCOMES = {
  'found-a-problem': 'A payment made for one route was accepted by another route.',
  'found-no-problem': `Payments were accepted only on the route they were made for. ${COVERS_ONLY}`,
  'could-not-verify': COULD_NOT_VERIFY,
  'not-applicable':
    'Fewer than two paid routes share the same price and terms, so a payment cannot be moved between them.',
};
const OLD_STATIC: Record<string, Record<string, string>> = {
  'X402-03.cross-route': {
    'found-a-problem':
      'These routes share the same network, asset, price and payment address in your route manifest. On our test shop, that was enough for a payment made for one route to work on another. This report sent no payment, so it has not confirmed this for your service.',
    'found-no-problem': `No two routes in your route manifest share the same network, asset, price and payment address. ${COVERS_ONLY}`,
    'found-no-problem-within-scheme': `No two routes in your route manifest that use the same payment scheme share the same network, asset, price and payment address. ${COVERS_ONLY}`,
    'not-applicable':
      'Fewer than two of the routes checked share the same payment scheme, network, asset and price, so there was nothing to compare.',
  },
  'X402-03.dup-index': {
    'found-a-problem':
      "These routes are given the same address index in your route manifest, so they would be paid to the same address. On our test shop, routes that shared a network, asset, price and payment address accepted each other's payments. This report sent no payment, so it has not confirmed this for your service.",
    'found-no-problem': `No two routes in your route manifest are given the same address index. ${COVERS_ONLY}`,
    'found-no-problem-within-scheme': `No two routes in your route manifest that use the same payment scheme are given the same address index. ${COVERS_ONLY}`,
  },
  'X402-03.dynamic-per-pattern': {
    'found-a-problem':
      'These routes have a part that changes per request, such as [id], but one payment address and price for every value of it. A payment made for one value carries the same terms as a payment for any other value. This matters when the items behind those values are not worth the same. On our test shop, a payment made for one value was accepted for another. This report sent no payment, so it has not confirmed this for your service.',
    'found-no-problem': `Every route in your route manifest with a part that changes per request gives each item its own address. ${COVERS_ONLY}`,
    'not-applicable': 'No route in your route manifest has a part that changes per request.',
  },
  'X402-03.tiers': {
    'found-a-problem':
      "These tiers of one route share the same payment scheme, network, asset, price and payment address in your route manifest. On our test shop, routes that shared these terms accepted each other's payments. Two tiers at the same price were not tested. This report sent no payment, so it has not confirmed this for your tiers.",
    'found-no-problem': `No two tiers of one route in your route manifest share the same payment scheme, network, asset, price and payment address. ${COVERS_ONLY}`,
    'not-applicable': 'No route in your route manifest has tiers.',
  },
  'X402-03.stale-mapping': {
    'found-a-problem':
      'An address index or payment address that your earlier manifest gave to one route is now given to a different route with the same payment scheme, network, asset and price. A payment made earlier for the old route carries the same recipient and amount as a payment for the new one. This report sent no payment, so it has not confirmed what your service does with it.',
    'found-no-problem': `No address index or payment address that your earlier manifest gave to one route is now given to a different route with the same payment scheme, network, asset and price. ${COVERS_ONLY}`,
    'not-applicable': 'No earlier manifest was given, so there was no history to compare with.',
    'could-not-verify': 'An earlier manifest could not be read, so the mapping history could not be compared.',
  },
  'X402-03.index-range-overlap': {
    'found-a-problem':
      "These routes are given address ranges in your route manifest that overlap, or a range that includes an index given to another route, so at least one address index is used twice. On our test shop, routes that shared a network, asset, price and payment address accepted each other's payments. This report sent no payment, so it has not confirmed this for your service.",
    'found-no-problem': `No two address ranges in your route manifest overlap, and no range includes an index given to another route. ${COVERS_ONLY}`,
    'found-no-problem-within-scheme': `No two address ranges in your route manifest that use the same payment scheme overlap, and no range includes an index given to another route that uses the same payment scheme. ${COVERS_ONLY}`,
    'could-not-verify':
      'At least one route gives each item its own address but does not say which item ids it uses, so its address range could not be compared.',
    'not-applicable':
      'No route in your route manifest gives each item its own address, so there were no ranges to compare.',
  },
};
const OLD_TITLES: Record<string, string> = {
  'X402-03.cross-route': 'A payment made for one route is accepted by another',
  'X402-03.dup-index': 'Two routes are given the same address index',
  'X402-03.dynamic-per-pattern': 'Every page of a dynamic route shares one payment address',
  'X402-03.query-variants': 'A payment for one query string is accepted for another',
  'X402-03.tiers': 'Different price tiers share a payment address',
  'X402-03.stale-mapping': 'The route-to-address list is out of date with the routes',
  'X402-03.unassigned-address': 'A paid route has no payment address of its own',
  'X402-03.index-range-overlap': 'Two ranges of address indexes overlap',
  'X402-03.shared-payout': 'Several routes pay to one address',
};

describe('X402-03 version 5', () => {
  it('reports version 5, with a changelog line for it', () => {
    expect(entry?.version).toBe(6);
    expect(entry?.changelog.at(-1)?.version).toBe(6);
    expect(entry?.changelog.find((l) => l.version === 5)?.change).toContain('.query-variants now has its own texts');
  });

  it('gives .query-variants its own live texts, and no static ones', () => {
    const q = sub('X402-03.query-variants');
    expect(q?.kind).toBe('live');
    expect(q?.static).toBeUndefined();
    expect(q?.live).toEqual({
      'found-a-problem':
        'A payment made for one query string was accepted for another, and different content was served.',
      'found-no-problem': `A payment made for one query string was refused for another. ${COVERS_ONLY}`,
    });
  });

  it('leaves the entry outcomes, so could-not-verify and not-applicable fall back to them unchanged', () => {
    expect(entry?.outcomes).toEqual(OLD_OUTCOMES);
    expect(entry?.outcomes['could-not-verify']).toBe(COULD_NOT_VERIFY);
  });

  it('keeps every other sub-check, its title and its static texts word for word', () => {
    expect(Object.fromEntries((entry?.subChecks ?? []).map((s) => [s.id, s.title]))).toEqual(OLD_TITLES);
    for (const s of entry?.subChecks ?? []) {
      if (s.id === 'X402-03.query-variants') continue;
      expect(s.static, s.id).toEqual(OLD_STATIC[s.id]);
      if (s.id !== 'X402-03.cross-route') expect(s.live, s.id).toBeUndefined();
    }
  });
});

describe('live texts across the registry', () => {
  const full = checks.flatMap((e) => (e.status === 'active' || e.status === 'experimental' ? e.subChecks : []));

  it('appear only on .query-variants, and only on live or both sub-checks', () => {
    expect(full.filter((s) => s.live !== undefined).map((s) => s.id)).toEqual([
      'X402-01.burst',
      'X402-01.late-replay',
      'X402-02.balance-race',
      'X402-03.cross-route',
      'X402-03.query-variants',
      'X402-04.paid-headers',
      'X402-04.unpaid-after-paid',
      'X402-05.duplicate-header',
      'X402-05.legacy-header',
      'X402-06.standin-always-valid',
      'X402-06.facilitator-error',
      'X402-09.invalid-signature',
      'X402-09.own-terms',
    ]);
    for (const s of full) if (s.live) expect(['live', 'both']).toContain(s.kind);
  });

  it('never repeat a static text, so a static sentence cannot stand in for a live result', () => {
    const statics = new Set(full.flatMap((s) => Object.values(s.static ?? {})));
    for (const s of full) for (const t of Object.values(s.live ?? {})) expect(statics.has(t as string)).toBe(false);
  });
});

describe('the schema refuses a live text', () => {
  const ok = {
    id: 'X402-03.query-variants',
    title: 'x',
    kind: 'live',
    live: { 'found-a-problem': 'x', 'found-no-problem': `x ${COVERS_ONLY}` },
  };
  it('accepts the plain shape, and the whole X402-03 entry', () => {
    expect(SubCheckSchema.safeParse(ok).success).toBe(true);
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
  it.each([
    { name: 'on a static sub-check', v: { ...ok, kind: 'static' } },
    {
      name: 'found-no-problem without the coverage sentence',
      v: { ...ok, live: { ...ok.live, 'found-no-problem': 'x' } },
    },
    { name: 'found-a-problem missing', v: { ...ok, live: { 'found-no-problem': `x ${COVERS_ONLY}` } } },
    { name: 'an outcome that is not one of the four', v: { ...ok, live: { ...ok.live, pass: 'x' } } },
    { name: 'an empty text', v: { ...ok, live: { ...ok.live, 'could-not-verify': '' } } },
  ])('$name', ({ v }) => {
    expect(SubCheckSchema.safeParse(v).success).toBe(false);
  });
});
