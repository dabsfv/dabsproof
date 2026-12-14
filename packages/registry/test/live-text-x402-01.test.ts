// X402-01 version 2: the live parts .burst and .late-replay have texts of their own, so each row of a
// report describes only what that part ran: the burst only copies sent together, the late replay only a
// copy sent later. The entry outcomes, which name both, are unchanged and are still used for
// could-not-verify and not-applicable.
import { describe, expect, it } from 'vitest';
import { CheckSchema, COULD_NOT_VERIFY, COVERS_ONLY, getCheck } from '../src/index.js';

const c = getCheck('X402-01');
const entry = c?.status === 'experimental' || c?.status === 'active' ? c : undefined;
const sub = (id: string) => entry?.subChecks.find((s) => s.id === id);

// The version 1 entry outcomes, copied here so a change to any of them fails this file.
const OLD_OUTCOMES = {
  'found-a-problem': 'One payment unlocked the paid content more than once.',
  'found-no-problem': `Each payment unlocked the paid content once, including when copies arrived together or later. ${COVERS_ONLY}`,
  'could-not-verify': COULD_NOT_VERIFY,
  'not-applicable': 'This route does not take payments.',
};

describe('X402-01 version 2: live texts for each part', () => {
  it('reports version 2, with a changelog line for it that names both parts', () => {
    expect(entry?.version).toBe(2);
    const line = entry?.changelog.find((l) => l.version === 2);
    expect(line?.change).toContain('.burst and .late-replay now have texts of their own');
  });

  it('gives .burst exactly two live texts, about copies sent together only', () => {
    expect(sub('X402-01.burst')?.live).toEqual({
      'found-a-problem': 'More than one copy of one payment, sent together, got a successful reply.',
      'found-no-problem': `Of the copies of one payment sent together, one got a successful reply and every other copy was refused with a request for payment. ${COVERS_ONLY}`,
    });
    for (const t of Object.values(sub('X402-01.burst')?.live ?? {})) expect(t).not.toMatch(/later/i);
  });

  it('gives .late-replay exactly two live texts, about a copy sent later only', () => {
    expect(sub('X402-01.late-replay')?.live).toEqual({
      'found-a-problem':
        "A payment that the seller's receipt said had settled was sent again later and got a successful reply.",
      'found-no-problem': `A payment that the seller's receipt said had settled was sent again later and was refused with a request for payment. ${COVERS_ONLY}`,
    });
    for (const t of Object.values(sub('X402-01.late-replay')?.live ?? {})) expect(t).not.toMatch(/together|burst/i);
  });

  it('keeps the entry outcomes word for word, and both parts live kinds', () => {
    expect(entry?.outcomes).toEqual(OLD_OUTCOMES);
    expect([sub('X402-01.burst')?.kind, sub('X402-01.late-replay')?.kind]).toEqual(['live', 'live']);
  });

  it('the whole X402-01 entry still passes the schema', () => {
    expect(CheckSchema.safeParse(entry).success).toBe(true);
  });
});
