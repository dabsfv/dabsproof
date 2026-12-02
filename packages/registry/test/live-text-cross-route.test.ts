// X402-03 version 6: the live part of .cross-route has texts of its own, under the live field kept apart
// from its static texts; its static texts, the entry outcomes and every other sub-check are unchanged.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COULD_NOT_VERIFY, COVERS_ONLY, getCheck } from '../src/index.js';

const c = getCheck('X402-03');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const cross = entry?.subChecks.find((s) => s.id === 'X402-03.cross-route');

// The version 5 static texts of .cross-route, copied here so a change to any of them fails this file.
const OLD_CROSS_STATIC = {
  'found-a-problem':
    'These routes share the same network, asset, price and payment address in your route manifest. On our test shop, that was enough for a payment made for one route to work on another. This report sent no payment, so it has not confirmed this for your service.',
  'found-no-problem': `No two routes in your route manifest share the same network, asset, price and payment address. ${COVERS_ONLY}`,
  'found-no-problem-within-scheme': `No two routes in your route manifest that use the same payment scheme share the same network, asset, price and payment address. ${COVERS_ONLY}`,
  'not-applicable':
    'Fewer than two of the routes checked share the same payment scheme, network, asset and price, so there was nothing to compare.',
};

describe('X402-03 version 6: .cross-route live texts', () => {
  it('reports version 6, with a changelog line for it that names .cross-route', () => {
    expect(entry?.version).toBe(6);
    const line = entry?.changelog.find((l) => l.version === 6);
    expect(line?.change).toContain('.cross-route now has its own texts');
  });

  it('gives .cross-route exactly the two live texts, and keeps it a both sub-check', () => {
    expect(cross?.kind).toBe('both');
    expect(cross?.live).toEqual({
      'found-a-problem':
        "A payment made for one route was accepted by another route, and that route's content was served.",
      'found-no-problem': `A payment made for one route was refused by another route. ${COVERS_ONLY}`,
    });
  });

  it('keeps the .cross-route static texts word for word', () => {
    expect(cross?.static).toEqual(OLD_CROSS_STATIC);
  });

  it('differs from the entry outcomes, which stay unchanged, so could-not-verify still falls back to the shared sentence', () => {
    expect(entry?.outcomes['found-a-problem']).toBe('A payment made for one route was accepted by another route.');
    expect(entry?.outcomes['could-not-verify']).toBe(COULD_NOT_VERIFY);
    for (const t of Object.values(cross?.live ?? {})) {
      expect(Object.values(entry?.outcomes ?? {})).not.toContain(t);
      expect(Object.values(cross?.static ?? {})).not.toContain(t);
    }
  });

  it('the whole X402-03 entry still passes the schema', () => {
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
});
