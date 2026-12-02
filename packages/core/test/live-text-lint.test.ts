// The wording lint reads a sub-check's live texts as well as its static ones, so a bad live text is
// caught; a live found-no-problem without the coverage sentence is refused by the registry schema.
import { COVERS_ONLY, getCheck, SubCheckSchema } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { registryText } from '../src/lint/registry-text.js';
import { lintWording } from '../src/lint/wording.js';

const entry = getCheck('X402-03');

describe('live texts in the wording lint', () => {
  it('reads the .query-variants live texts, after the static ones', () => {
    const fields = registryText(entry as NonNullable<typeof entry>).map((p) => p.field);
    expect(fields).toContain('X402-03.query-variants live.found-a-problem');
    expect(fields).toContain('X402-03.query-variants live.found-no-problem');
    expect(fields.indexOf('X402-03.query-variants live.found-a-problem')).toBeGreaterThan(
      fields.indexOf('X402-03.cross-route static.found-a-problem'),
    );
  });

  it('catches a forbidden word in a live text', () => {
    const bad = structuredClone(entry) as NonNullable<typeof entry> & { subChecks: { id: string; live?: object }[] };
    const q = bad.subChecks.find((s) => s.id === 'X402-03.query-variants');
    if (q) q.live = { 'found-a-problem': 'This route is safe.', 'found-no-problem': `x ${COVERS_ONLY}` };
    const found = registryText(bad).flatMap((p) => lintWording(p.text).map((w) => `${p.field}: ${w.rule} ${w.word}`));
    expect(found).toEqual(['X402-03.query-variants live.found-a-problem: forbidden-word safe']);
  });

  it('a live found-no-problem without the coverage sentence is refused before the lint', () => {
    const live = { 'found-a-problem': 'x', 'found-no-problem': 'All good.' };
    expect(SubCheckSchema.safeParse({ id: 'X402-03.query-variants', title: 'x', kind: 'live', live }).success).toBe(
      false,
    );
  });
});
