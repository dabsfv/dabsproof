// X402-04 version 2: the live parts .paid-headers and .unpaid-after-paid have texts of their own, so each
// row of a report describes only what that part ran. The entry outcomes, which name both, are unchanged
// and are still used for could-not-verify and not-applicable.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COULD_NOT_VERIFY, COVERS_ONLY, getCheck } from '../src/index.js';

const c = getCheck('X402-04');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const sub = (id: string) => entry?.subChecks.find((s) => s.id === id);

// The version 1 entry outcomes, copied here so a change to any of them fails this file.
const OLD_OUTCOMES = {
  'found-a-problem':
    'A paid response could be stored by a shared cache, or was served without payment after a paid request.',
  'found-no-problem': `Paid responses were marked as not to be stored, and were not served again without payment. ${COVERS_ONLY}`,
  'could-not-verify': COULD_NOT_VERIFY,
  'not-applicable': 'This route does not take payments.',
};

describe('X402-04 version 2: live texts for each part', () => {
  it('reports version 2, with a changelog line for it that names both parts', () => {
    expect(entry?.version).toBe(2);
    const line = entry?.changelog.find((l) => l.version === 2);
    expect(line?.change).toContain('.paid-headers and .unpaid-after-paid now have texts of their own');
  });

  it('gives .paid-headers exactly two live texts, about the paid reply only', () => {
    expect(sub('X402-04.paid-headers')?.live).toEqual({
      'found-a-problem':
        'The paid reply did not tell shared caches not to store it: its Cache-Control header was missing, or had none of no-store, private and no-cache.',
      'found-no-problem': `The paid reply's Cache-Control header included no-store or private. ${COVERS_ONLY}`,
    });
    for (const t of Object.values(sub('X402-04.paid-headers')?.live ?? {})) expect(t).not.toMatch(/without payment/);
  });

  it('gives .unpaid-after-paid exactly two live texts, about the later request only', () => {
    expect(sub('X402-04.unpaid-after-paid')?.live).toEqual({
      'found-a-problem':
        'A request without payment, sent after a paid one, got a successful reply with the same body as the paid reply.',
      'found-no-problem': `A request without payment, sent after a paid one, was refused with a request for payment. ${COVERS_ONLY}`,
    });
    for (const t of Object.values(sub('X402-04.unpaid-after-paid')?.live ?? {})) expect(t).not.toMatch(/cache/i);
  });

  it('keeps the entry outcomes word for word, and both parts live kinds', () => {
    expect(entry?.outcomes).toEqual(OLD_OUTCOMES);
    expect([sub('X402-04.paid-headers')?.kind, sub('X402-04.unpaid-after-paid')?.kind]).toEqual(['live', 'live']);
  });

  it('the whole X402-04 entry still passes the schema', () => {
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
});
