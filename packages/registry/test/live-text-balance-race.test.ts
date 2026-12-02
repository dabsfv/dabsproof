// X402-02 version 2: the live sub-check .balance-race has texts of its own, under the live field; the
// entry outcomes, the titles and every other part of X402-02 are unchanged.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COULD_NOT_VERIFY, COVERS_ONLY, checks, getCheck } from '../src/index.js';

const c = getCheck('X402-02');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const sub = (id: string) => entry?.subChecks.find((s) => s.id === id);

// The version 1 texts, copied here so a change to any of them fails this file.
const OLD_OUTCOMES = {
  'found-a-problem': 'Paid content was sent for a payment that did not settle.',
  'found-no-problem': `Paid content was sent only after the payment settled. ${COVERS_ONLY}`,
  'could-not-verify': COULD_NOT_VERIFY,
  'not-applicable': 'This route does not take payments.',
};
const OLD_TITLES = {
  'X402-02.code-order': 'The code sends content only after settlement succeeds',
  'X402-02.balance-race': 'Two fresh payments from a wallet that can pay for only one',
};
const LIVE = {
  'found-a-problem':
    'Content was served for more payments than were settled, when two payments were sent together from a wallet that could pay for only one.',
  'found-no-problem': `Two payments sent together from a wallet that could pay for only one: at most one was served, and it was settled. The two may not have reached your service at the same moment. ${COVERS_ONLY}`,
};

describe('X402-02 version 2: live texts for .balance-race', () => {
  it('reports version 2, with a changelog line for it that names the live texts', () => {
    expect(entry?.version).toBe(2);
    expect(entry?.changelog.at(-1)?.version).toBe(2);
    expect(entry?.changelog.find((l) => l.version === 2)?.change).toContain('.balance-race now has its own texts');
  });

  it('.balance-race has exactly its two live texts, and is still kind live', () => {
    expect(sub('X402-02.balance-race')?.kind).toBe('live');
    expect(sub('X402-02.balance-race')?.live).toEqual(LIVE);
    expect(sub('X402-02.balance-race')?.static).toBeUndefined();
  });

  it('keeps the titles, the entry outcomes, and .code-order with no live texts and no static texts, as before', () => {
    expect(Object.fromEntries((entry?.subChecks ?? []).map((s) => [s.id, s.title]))).toEqual(OLD_TITLES);
    expect(entry?.outcomes).toEqual(OLD_OUTCOMES);
    expect(sub('X402-02.code-order')?.kind).toBe('static');
    expect(sub('X402-02.code-order')?.live).toBeUndefined();
    expect(sub('X402-02.code-order')?.static).toBeUndefined();
  });

  it('no live text equals any entry outcome or any static text in the registry', () => {
    const outcomes = Object.values(entry?.outcomes ?? {});
    const statics = checks.flatMap((e) =>
      e.status === 'active' || e.status === 'experimental'
        ? e.subChecks.flatMap((s) => Object.values(s.static ?? {}))
        : [],
    );
    for (const t of Object.values(LIVE)) {
      expect(outcomes).not.toContain(t);
      expect(statics).not.toContain(t);
    }
  });

  it('the whole X402-02 entry still passes the schema', () => {
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
});
