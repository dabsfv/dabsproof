// judgeInvalidSignature, refusedCleanly and notRun on hand-built facts: every verdict branch, the rule
// that a 402 counts only after a paid ordinary payment, and input of the wrong shape. Last, a real result of
// each verdict passes core's live result schema, which checks the sub-check against the registry.
import { LiveCheckResultSchema } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { type BadPaymentFacts, judgeInvalidSignature, notRun, refusedCleanly } from '../src/live-x402-09.js';

const facts = (o: Partial<BadPaymentFacts> = {}): BadPaymentFacts => ({
  unpaidSent: true,
  unpaidStatus: 402,
  sent: true,
  status: 402,
  bodySha256: 'digest-a',
  bodyLength: 2,
  ...o,
});
const judge = (bad: unknown, working: unknown = 'paid') =>
  judgeInvalidSignature({ checkVersion: 1, settlementPath: 'local-facilitator', bad, working });

describe('judgeInvalidSignature: each branch', () => {
  it.each([
    {
      name: 'a clean 402, then a paid ordinary payment',
      bad: facts(),
      working: 'paid',
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'a clean 402, then an ordinary payment not paid',
      bad: facts(),
      working: 'not-paid',
      outcome: 'could-not-verify',
      note: 'working-payment-failed',
    },
    {
      name: 'a clean 402, no ordinary payment made',
      bad: facts(),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'not-run',
    },
    {
      name: 'served with content (found-a-problem)',
      bad: facts({ status: 200, bodyLength: 31 }),
      working: 'not-made',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'served even if the ordinary payment failed',
      bad: facts({ status: 200 }),
      working: 'not-paid',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'a 2xx with no body digest',
      bad: facts({ status: 204, bodySha256: null, bodyLength: null }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 402 with the facilitator-unavailable code',
      bad: facts({ unavailable: true }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'facilitator-unavailable',
    },
    {
      name: 'a 500',
      bad: facts({ status: 500 }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 403',
      bad: facts({ status: 403 }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 400',
      bad: facts({ status: 400 }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a lost reply or timeout',
      bad: facts({ status: null, bodySha256: null, bodyLength: null }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'the bad payment not sent',
      bad: facts({ sent: false, status: null, bodySha256: null, bodyLength: null }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'no 402 without payment',
      bad: facts({ unpaidStatus: 200, sent: false, status: null }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'not-a-paid-route',
    },
    {
      name: 'the request for terms not sent',
      bad: facts({ unpaidSent: false, unpaidStatus: null, sent: false, status: null }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'not-a-paid-route',
    },
  ])('$name: $outcome', ({ bad, working, outcome, note }) => {
    const r = judge(bad, working);
    expect([r.outcome, r.note]).toEqual([outcome, note]);
    expect([r.checkId, r.subCheckId, r.checkVersion, r.verifiedBy, r.settlementPath]).toEqual([
      'X402-09',
      'X402-09.invalid-signature',
      1,
      'run',
      'local-facilitator',
    ]);
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.counts)).toBe(true);
  });

  it('counts the one bad payment: delivered, refused or unclear', () => {
    expect(judge(facts()).counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 });
    expect(judge(facts({ status: 200 })).counts).toEqual({ copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 });
    expect(judge(facts({ status: 500 })).counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 0, unclear: 1 });
    expect(judge(facts({ sent: false, status: null })).counts).toEqual({
      copies: 1,
      sent: 0,
      delivered: 0,
      refused: 0,
      unclear: 1,
    });
  });

  it('keeps every settlement label as given', () => {
    for (const label of ['public-facilitator', 'local-facilitator', 'own-relayer', 'seller-facilitator']) {
      const r = judgeInvalidSignature({ checkVersion: 2, settlementPath: label, bad: facts(), working: 'paid' });
      expect([r.settlementPath, r.checkVersion]).toEqual([label, 2]);
    }
  });
});

describe('judgeInvalidSignature: input of the wrong shape', () => {
  it.each([
    { name: 'not an object', input: null },
    {
      name: 'no check version',
      input: { checkVersion: 0, settlementPath: 'local-facilitator', bad: facts(), working: 'paid' },
    },
    { name: 'an unknown label', input: { checkVersion: 1, settlementPath: 'other', bad: facts(), working: 'paid' } },
    { name: 'no facts', input: { checkVersion: 1, settlementPath: 'local-facilitator', bad: null, working: 'paid' } },
    {
      name: 'an unknown working payment',
      input: { checkVersion: 1, settlementPath: 'local-facilitator', bad: facts(), working: 'yes' },
    },
    {
      name: 'a status out of range',
      input: { checkVersion: 1, settlementPath: 'local-facilitator', bad: facts({ status: 999 }), working: 'paid' },
    },
    {
      name: 'unavailable other than true',
      input: {
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        bad: { ...facts(), unavailable: false },
        working: 'paid',
      },
    },
  ])('$name: could-not-verify, input-invalid, zero counts', ({ input }) => {
    const r = judgeInvalidSignature(input as never);
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'input-invalid']);
    expect(r.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
  });

  it('carries only the valid fields of a refused input', () => {
    const r = judgeInvalidSignature({ checkVersion: 3, settlementPath: 'nope', bad: null, working: null });
    expect([r.checkVersion, r.settlementPath]).toEqual([3, null]);
    const thrower = Object.defineProperty({}, 'checkVersion', {
      get() {
        throw new Error('x');
      },
    });
    expect(judgeInvalidSignature(thrower as never).note).toBe('input-invalid');
  });
});

describe('refusedCleanly and notRun', () => {
  it('refusedCleanly is true only for a sent 402 on a paid route without the outage code', () => {
    expect(refusedCleanly(facts())).toBe(true);
    for (const bad of [
      facts({ unavailable: true }),
      facts({ status: 200 }),
      facts({ status: 500 }),
      facts({ status: null }),
      facts({ sent: false }),
      facts({ unpaidStatus: 200 }),
      null,
      'facts',
    ]) {
      expect(refusedCleanly(bad)).toBe(false);
    }
  });

  it('notRun gives could-not-verify, not-run and zero counts, keeping only valid fields', () => {
    const r = notRun(1, 'local-facilitator');
    expect([r.outcome, r.note, r.checkVersion, r.settlementPath]).toEqual([
      'could-not-verify',
      'not-run',
      1,
      'local-facilitator',
    ]);
    expect(r.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
    expect([notRun('x', 'y').checkVersion, notRun('x', 'y').settlementPath]).toEqual([0, null]);
  });
});

describe("judgeInvalidSignature: results pass core's live result schema", () => {
  it.each([
    { name: 'found-no-problem', bad: facts(), working: 'paid', outcome: 'found-no-problem' },
    {
      name: 'found-a-problem',
      bad: facts({ status: 200, bodyLength: 31 }),
      working: 'not-made',
      outcome: 'found-a-problem',
    },
  ])("a $name result, with the registry's version, is accepted as it is", ({ bad, working, outcome }) => {
    const entry = getCheck('X402-09');
    if (entry === undefined || !('version' in entry)) throw new Error('X402-09 is not in the registry');
    const r = judgeInvalidSignature({ checkVersion: entry.version, settlementPath: 'local-facilitator', bad, working });
    expect(r.outcome).toBe(outcome);
    expect(LiveCheckResultSchema.parse(r)).toEqual(r);
  });
});
