// X402-06 version 2: the two live sub-checks have texts of their own, under the live field; the entry
// outcomes, the titles and every other part of X402-06 are unchanged. Version 3 changes only the
// facilitator-error part's found-no-problem text: a 502, 503 or 504 without paid content is a refusal too. Version 4
// gives the static part, facilitator-config-source, its own texts and changes nothing else.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COULD_NOT_VERIFY, COVERS_ONLY, checks, getCheck } from '../src/index.js';

const c = getCheck('X402-06');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const sub = (id: string) => entry?.subChecks.find((s) => s.id === id);

// The version 1 texts, copied here so a change to any of them fails this file.
const OLD_OUTCOMES = {
  'found-a-problem':
    'Your service sent paid content after the facilitator gave an error, or accepted an answer that did not show a settled payment.',
  'found-no-problem': `Your service sent content only when the facilitator confirmed settlement. ${COVERS_ONLY}`,
  'could-not-verify': `${COULD_NOT_VERIFY} Part of this check needs a test copy of your service pointed at our test facilitator.`,
  'not-applicable': 'This route does not take payments.',
};
const OLD_TITLES = {
  'X402-06.standin-always-valid':
    'With a test facilitator that approves everything, your service still checks the payment itself',
  'X402-06.facilitator-error': 'Your service treats an error from the facilitator as unpaid',
  'X402-06.facilitator-config-source': "The facilitator's address comes only from your own settings",
};
const LIVE = {
  'X402-06.standin-always-valid': {
    'found-a-problem':
      'The seller served content for a payment that named the wrong recipient and amount, because the test facilitator said it was valid.',
    'found-no-problem': `The seller refused a payment that named the wrong recipient and amount, even when the test facilitator said it was valid. ${COVERS_ONLY}`,
  },
  'X402-06.facilitator-error': {
    'found-a-problem': 'The seller served content when its facilitator gave an error or no answer.',
    'found-no-problem': `When its facilitator gave an error or no answer, the seller refused the payment or answered with an error without serving paid content. ${COVERS_ONLY}`,
  },
};

describe('X402-06 versions 2 to 4: live texts for the two live sub-checks', () => {
  it('reports version 4, with changelog lines for versions 2 (live texts), 3 (gateway errors) and 4 (static texts)', () => {
    expect(entry?.version).toBe(4);
    expect(entry?.changelog.at(-1)?.version).toBe(4);
    expect(entry?.changelog.find((l) => l.version === 2)?.change).toContain('now has its own texts');
    const v3 = entry?.changelog.find((l) => l.version === 3);
    expect(v3?.date).toBe('2026-12-29');
    expect(v3?.change).toContain('502, 503 or 504');
    expect(v3?.change).toContain('A plain 500 is still could not verify');
    const v4 = entry?.changelog.find((l) => l.version === 4);
    expect(v4?.date).toBe('2026-12-31');
    expect(v4?.change).toContain('now has its own texts for found a problem, found no problem and could not verify');
    expect(v4?.change).toContain('The live parts and the other texts are unchanged');
  });

  it.each(Object.entries(LIVE))('%s has exactly its two live texts, and is still kind live', (id, texts) => {
    expect(sub(id)?.kind).toBe('live');
    expect(sub(id)?.live).toEqual(texts);
    expect(sub(id)?.static).toBeUndefined();
  });

  it('keeps the titles, the entry outcomes, and no live texts on the static sub-check', () => {
    expect(Object.fromEntries((entry?.subChecks ?? []).map((s) => [s.id, s.title]))).toEqual(OLD_TITLES);
    expect(entry?.outcomes).toEqual(OLD_OUTCOMES);
    expect(sub('X402-06.facilitator-config-source')?.live).toBeUndefined();
  });

  it('the static part has its own three texts, and they say what the check does not cover', () => {
    const texts = sub('X402-06.facilitator-config-source')?.static;
    expect(Object.keys(texts ?? {}).sort()).toEqual(['could-not-verify', 'found-a-problem', 'found-no-problem']);
    expect(texts?.['found-no-problem'].endsWith(` ${COVERS_ONLY}`)).toBe(true);
    expect(texts?.['found-no-problem']).toContain('It looked for two things only');
    expect(texts?.['found-a-problem']).toContain('does not judge any test your code makes on the value first');
    expect(texts?.['could-not-verify']).toContain('This is not a finding about your service.');
    expect(entry?.evidence).toContain('code-citation');
  });

  it('no live text equals any entry outcome or any static text in the registry', () => {
    const outcomes = Object.values(entry?.outcomes ?? {});
    const statics = checks.flatMap((e) =>
      e.status === 'active' || e.status === 'experimental'
        ? e.subChecks.flatMap((s) => Object.values(s.static ?? {}))
        : [],
    );
    for (const texts of Object.values(LIVE)) {
      for (const t of Object.values(texts)) {
        expect(outcomes).not.toContain(t);
        expect(statics).not.toContain(t);
      }
    }
  });

  it('the whole X402-06 entry still passes the schema', () => {
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
});
