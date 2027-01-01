// judgeOwnTerms, underpaymentRefusedCleanly and notRun for the own-terms part on hand-built facts: every
// verdict branch, the rule that a 402 counts only after a paid ordinary payment, the counts, and input of
// the wrong shape. Last, a real result of each verdict passes core's live result schema, which checks the
// sub-check against the registry: version 2 of X402-09 names the own-terms part.
import { LiveCheckResultSchema } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import {
  judgeInvalidSignature,
  judgeOwnTerms,
  notRun,
  type UnderpaymentFacts,
  underpaymentRefusedCleanly,
} from '../src/live-x402-09.js';

const facts = (o: Partial<UnderpaymentFacts> = {}): UnderpaymentFacts => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-a',
  bodyLength: 2,
  ...o,
});
const judge = (under: unknown, working: unknown = 'paid') =>
  judgeOwnTerms({ checkVersion: 1, settlementPath: 'local-facilitator', under, working });

describe('judgeOwnTerms: each branch', () => {
  it.each([
    {
      name: 'a clean 402, then a paid ordinary payment',
      under: facts(),
      working: 'paid',
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'a clean 402, then an ordinary payment not paid',
      under: facts(),
      working: 'not-paid',
      outcome: 'could-not-verify',
      note: 'working-payment-failed',
    },
    {
      name: 'a clean 402, no ordinary payment made',
      under: facts(),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'not-run',
    },
    {
      name: 'served with content and no receipt (found-a-problem)',
      under: facts({ status: 200, bodyLength: 31 }),
      working: 'not-made',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'served with content, even if the ordinary payment was paid',
      under: facts({ status: 200 }),
      working: 'paid',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'served with content, even if the ordinary payment failed',
      under: facts({ status: 206 }),
      working: 'not-paid',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'a 2xx with no body digest',
      under: facts({ status: 204, bodySha256: null, bodyLength: null }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 402 with the facilitator-unavailable code',
      under: facts({ unavailable: true }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'facilitator-unavailable',
    },
    {
      name: 'not sent (refused by the payment step before anything was made)',
      under: facts({ sent: false, status: null, bodySha256: null, bodyLength: null }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'payment-not-sent',
    },
    {
      name: 'not sent, with no ordinary payment',
      under: facts({ sent: false, status: null, bodySha256: null, bodyLength: null }),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'payment-not-sent',
    },
    {
      name: 'sent with no reply (a timeout or reset)',
      under: facts({ status: null, bodySha256: null, bodyLength: null }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 500',
      under: facts({ status: 500 }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 302',
      under: facts({ status: 302 }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 403',
      under: facts({ status: 403 }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 400',
      under: facts({ status: 400 }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
  ])('$name: $outcome, $note', ({ under, working, outcome, note }) => {
    const r = judge(under, working);
    expect([r.outcome, r.note]).toEqual([outcome, note]);
    expect([r.checkId, r.checkVersion, r.subCheckId, r.verifiedBy, r.settlementPath]).toEqual([
      'X402-09',
      1,
      'X402-09.own-terms',
      'run',
      'local-facilitator',
    ]);
    expect(Object.isFrozen(r)).toBe(true);
  });

  it('counts the one lower payment: delivered, refused or unclear, always one copy', () => {
    expect(judge(facts({ status: 200 })).counts).toEqual({ copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 });
    expect(judge(facts()).counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 });
    expect(judge(facts({ unavailable: true })).counts).toEqual({
      copies: 1,
      sent: 1,
      delivered: 0,
      refused: 1,
      unclear: 0,
    });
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
      const r = judgeOwnTerms({ checkVersion: 3, settlementPath: label, under: facts(), working: 'paid' });
      expect([r.settlementPath, r.checkVersion, r.outcome]).toEqual([label, 3, 'found-no-problem']);
    }
  });

  it('the invalid-signature part is unchanged: its sub-check and verdict for the same facts', () => {
    const bad = { unpaidSent: true, unpaidStatus: 402, ...facts() };
    const r = judgeInvalidSignature({ checkVersion: 1, settlementPath: 'local-facilitator', bad, working: 'paid' });
    expect([r.subCheckId, r.outcome, r.note]).toEqual(['X402-09.invalid-signature', 'found-no-problem', null]);
  });
});

describe('judgeOwnTerms: input of the wrong shape', () => {
  it.each([
    { name: 'no input', input: null },
    { name: 'an array', input: [] },
    {
      name: 'a version of 0',
      input: { checkVersion: 0, settlementPath: 'local-facilitator', under: facts(), working: 'paid' },
    },
    {
      name: 'a version as text',
      input: { checkVersion: '1', settlementPath: 'local-facilitator', under: facts(), working: 'paid' },
    },
    { name: 'an unknown label', input: { checkVersion: 1, settlementPath: 'other', under: facts(), working: 'paid' } },
    { name: 'no facts', input: { checkVersion: 1, settlementPath: 'local-facilitator', under: null, working: 'paid' } },
    {
      name: 'sent as text',
      input: {
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        under: facts({ sent: 'yes' as never }),
        working: 'paid',
      },
    },
    {
      name: 'a status out of range',
      input: { checkVersion: 1, settlementPath: 'local-facilitator', under: facts({ status: 99 }), working: 'paid' },
    },
    {
      name: 'a negative length',
      input: {
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        under: facts({ bodyLength: -1 }),
        working: 'paid',
      },
    },
    {
      name: 'unavailable false',
      input: {
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        under: facts({ unavailable: false as never }),
        working: 'paid',
      },
    },
    {
      name: 'an unknown ordinary payment outcome',
      input: { checkVersion: 1, settlementPath: 'local-facilitator', under: facts(), working: 'maybe' },
    },
  ])('$name: could-not-verify, input-invalid, zero counts', ({ input }) => {
    const r = judgeOwnTerms(input as never);
    expect([r.outcome, r.note, r.subCheckId]).toEqual(['could-not-verify', 'input-invalid', 'X402-09.own-terms']);
    expect(r.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
  });

  it('a getter that throws: input-invalid, never a throw', () => {
    const input = {
      checkVersion: 1,
      settlementPath: 'local-facilitator',
      working: 'paid',
      get under(): unknown {
        throw new Error('no');
      },
    };
    expect(judgeOwnTerms(input).note).toBe('input-invalid');
  });

  it('carries only the valid fields of a refused input', () => {
    const a = judgeOwnTerms({ checkVersion: 2, settlementPath: 'own-relayer', under: null, working: 'paid' });
    expect([a.checkVersion, a.settlementPath]).toEqual([2, 'own-relayer']);
    const b = judgeOwnTerms({ checkVersion: -1, settlementPath: 'x', under: facts(), working: 'paid' });
    expect([b.checkVersion, b.settlementPath]).toEqual([0, null]);
  });
});

describe('underpaymentRefusedCleanly and notRun for the own-terms part', () => {
  it('underpaymentRefusedCleanly is true only for a sent 402 without the outage code', () => {
    expect(underpaymentRefusedCleanly(facts())).toBe(true);
    expect(underpaymentRefusedCleanly(facts({ unavailable: true }))).toBe(false);
    expect(underpaymentRefusedCleanly(facts({ status: 200 }))).toBe(false);
    expect(underpaymentRefusedCleanly(facts({ status: 500 }))).toBe(false);
    expect(underpaymentRefusedCleanly(facts({ sent: false }))).toBe(false);
    expect(underpaymentRefusedCleanly(facts({ status: null }))).toBe(false);
    expect(underpaymentRefusedCleanly(null)).toBe(false);
    expect(underpaymentRefusedCleanly({ sent: true, status: 402 })).toBe(false);
  });

  it('notRun names the own-terms part only when asked, and the invalid-signature part otherwise', () => {
    const own = notRun(1, 'local-facilitator', 'X402-09.own-terms');
    expect([own.subCheckId, own.outcome, own.note, own.checkVersion]).toEqual([
      'X402-09.own-terms',
      'could-not-verify',
      'not-run',
      1,
    ]);
    expect(own.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
    expect(notRun(1, 'local-facilitator').subCheckId).toBe('X402-09.invalid-signature');
    expect(notRun(1, 'local-facilitator', 'other' as never).subCheckId).toBe('X402-09.invalid-signature');
    const bad = notRun(0, 'x', 'X402-09.own-terms');
    expect([bad.checkVersion, bad.settlementPath, bad.subCheckId]).toEqual([0, null, 'X402-09.own-terms']);
  });
});

describe("judgeOwnTerms: results pass core's live result schema", () => {
  it.each([
    { name: 'found-no-problem', under: facts(), working: 'paid', outcome: 'found-no-problem' },
    {
      name: 'found-a-problem',
      under: facts({ status: 200, bodyLength: 31 }),
      working: 'paid',
      outcome: 'found-a-problem',
    },
  ])("a $name result, with the registry's version, is accepted as it is", ({ under, working, outcome }) => {
    const entry = getCheck('X402-09');
    if (entry === undefined || !('version' in entry)) throw new Error('X402-09 is not in the registry');
    const r = judgeOwnTerms({ checkVersion: entry.version, settlementPath: 'local-facilitator', under, working });
    expect([r.outcome, r.subCheckId, r.checkVersion]).toEqual([outcome, 'X402-09.own-terms', entry.version]);
    expect(LiveCheckResultSchema.parse(r)).toEqual(r);
  });
});
