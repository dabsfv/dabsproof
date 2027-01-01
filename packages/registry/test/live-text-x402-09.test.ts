// X402-09 version 2: the own-terms part is added, and each of the two parts has its own live texts. The
// invalid-signature part is unchanged: its live texts are the version 1 entry outcomes, word for word, and
// its title is the same. The entry outcomes now cover both bad payments.
// Version 3: the invalid-signature part sends a well-formed signature that names the test wallet as payer.
// Every text, title and budget pinned here is as it was in version 2; only the version and changelog differ.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COVERS_ONLY, checks, getCheck } from '../src/index.js';

const c = getCheck('X402-09');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const sub = (id: string) => entry?.subChecks.find((s) => s.id === id);

// The version 1 entry outcomes for found a problem and found no problem, copied here so that a change to
// the invalid-signature part's texts fails this file.
const V1_OUTCOMES = {
  'found-a-problem': 'The seller returned the paid content for a payment whose signature was not valid.',
  'found-no-problem': `The seller refused one payment whose signature was not valid, and then took one ordinary payment. ${COVERS_ONLY}`,
};
const TITLES = {
  'X402-09.invalid-signature': 'A payment whose signature is not valid is refused',
  'X402-09.own-terms': 'A payment for less than the route asks is refused',
};
const OWN_TERMS = {
  'found-a-problem':
    'The seller returned the paid content for a correctly signed payment for less than the route asks.',
  'found-no-problem': `The seller refused one correctly signed payment for less than the route asks, and then took one ordinary payment. ${COVERS_ONLY}`,
};

describe('X402-09 version 2: the own-terms part', () => {
  it('reports version 3, and keeps the version 2 changelog line that adds the own-terms part', () => {
    expect(entry?.version).toBe(3);
    expect(entry?.changelog.map((l) => [l.version, l.date])).toEqual([
      [1, '2026-12-20'],
      [2, '2026-12-21'],
      [3, '2027-01-01'],
    ]);
    const change = entry?.changelog.find((l) => l.version === 2)?.change ?? '';
    expect(change).toContain('Adds the own-terms part');
    expect(change).toContain('The invalid-signature part is unchanged');
    expect(change.endsWith('The entry title now names both parts.')).toBe(true);
  });

  it('the version 3 changelog line says what the bad payment now is, and what is unchanged', () => {
    const change = entry?.changelog.find((l) => l.version === 3)?.change ?? '';
    expect(change).toContain('names the test wallet as its payer');
    expect(change).toContain('a signature with the right form that no one made');
    expect(change).toContain('copies the terms the ordinary payment would choose, not the first ones listed');
    expect(change).toContain('Both parts now name the same wallet, so one can affect the other.');
    expect(change.endsWith('The own-terms payment, the budget and the result texts are unchanged.')).toBe(true);
  });

  it('has the two live parts, in order, with their titles, under an entry title that names both', () => {
    expect(entry?.title).toBe('A payment with a bad signature, or for too little, is refused');
    expect(Object.fromEntries((entry?.subChecks ?? []).map((s) => [s.id, s.title]))).toEqual(TITLES);
    expect(entry?.subChecks.map((s) => s.kind)).toEqual(['live', 'live']);
    expect(entry?.kind).toBe('live');
  });

  it('keeps the invalid-signature texts word for word, and gives the own-terms part its own', () => {
    expect(sub('X402-09.invalid-signature')?.live).toEqual(V1_OUTCOMES);
    expect(sub('X402-09.own-terms')?.live).toEqual(OWN_TERMS);
    for (const s of entry?.subChecks ?? []) expect(s.static, s.id).toBeUndefined();
  });

  it('budgets 6 requests one at a time and 2 payments on one route, still a draft', () => {
    expect(entry?.budget).toEqual({ draft: true, requestsPerRoute: 6, burst: 0, routes: 1, payments: 2 });
  });

  it('never says that money was lost', () => {
    const text = JSON.stringify(entry);
    expect(text).not.toMatch(/\blos[et]\b|\blosing\b|\bloss\b/i);
  });

  it('no live text equals any entry outcome or any static text in the registry', () => {
    const outcomes = Object.values(entry?.outcomes ?? {});
    const statics = checks.flatMap((e) =>
      e.status === 'active' || e.status === 'experimental'
        ? e.subChecks.flatMap((s) => Object.values(s.static ?? {}))
        : [],
    );
    for (const s of entry?.subChecks ?? []) {
      for (const t of Object.values(s.live ?? {})) {
        expect(outcomes).not.toContain(t);
        expect(statics).not.toContain(t);
      }
    }
  });

  it('the whole X402-09 entry still passes the schema', () => {
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
});
