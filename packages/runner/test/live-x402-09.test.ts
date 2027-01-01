// judgeInvalidSignature, refusedCleanly, gotSuccess and notRun on hand-built facts: every verdict branch, the
// rule that a 402 counts only after a paid ordinary payment, the rule that a 2xx is a problem only when it
// matches the paid reply to that payment (version 4), the rule that a 402 which matches it is not a clear
// refusal, and input of the wrong shape. Last, a real result of each verdict passes core's live result schema,
// which checks the sub-check against the registry.
import { LiveCheckResultSchema } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import {
  type BadPaymentFacts,
  gotSuccess,
  judgeInvalidSignature,
  notRun,
  type PaidReply,
  refusedCleanly,
} from '../src/live-x402-09.js';

const facts = (o: Partial<BadPaymentFacts> = {}): BadPaymentFacts => ({
  unpaidSent: true,
  unpaidStatus: 402,
  sent: true,
  status: 402,
  bodySha256: 'digest-a',
  bodyLength: 2,
  ...o,
});
/** The paid reply to the ordinary payment, a 2xx with that same body, and a 200 with an error in its body. */
const PAID: PaidReply = { bodySha256: 'digest-p', bodyLength: 31 };
const SERVED = { status: 200, ...PAID };
const ERROR_200 = { status: 200, bodySha256: 'digest-e', bodyLength: 24 };
const EMPTY_200 = { status: 200, bodySha256: 'digest-empty', bodyLength: 0 };
const judge = (bad: unknown, working: unknown = 'paid', paidReply: unknown = working === 'paid' ? PAID : null) =>
  judgeInvalidSignature({ checkVersion: 1, settlementPath: 'local-facilitator', bad, working, paidReply });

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
      name: 'a 200 with the paid content (found-a-problem)',
      bad: facts(SERVED),
      working: 'paid',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'a 206 with the paid content (found-a-problem)',
      bad: facts({ ...SERVED, status: 206 }),
      working: 'paid',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'a 200 with an error body, then a paid ordinary payment',
      bad: facts(ERROR_200),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'success-not-matched',
    },
    {
      name: 'a 200 with the digest of the paid content but another length',
      bad: facts({ ...SERVED, bodyLength: 30 }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'success-not-matched',
    },
    {
      name: 'a 200 with the length of the paid content but another digest',
      bad: facts({ ...SERVED, bodySha256: 'digest-e' }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'success-not-matched',
    },
    {
      name: 'a 200 with content, then an ordinary payment not paid',
      bad: facts(SERVED),
      working: 'not-paid',
      outcome: 'could-not-verify',
      note: 'success-not-matched',
    },
    {
      name: 'a 200 with content, then a pending ordinary payment',
      bad: facts(SERVED),
      working: 'pending',
      outcome: 'could-not-verify',
      note: 'settlement-pending',
    },
    {
      name: 'a 200 with content, no ordinary payment made',
      bad: facts(SERVED),
      working: 'not-made',
      outcome: 'could-not-verify',
      note: 'not-run',
    },
    {
      name: 'an empty 200, then a paid ordinary payment',
      bad: facts(EMPTY_200),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 204 with no body digest, then a paid ordinary payment',
      bad: facts({ status: 204, bodySha256: null, bodyLength: null }),
      working: 'paid',
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 204 with no body digest, no ordinary payment made',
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

  it('an empty reply never matches, even if the paid reply was empty too', () => {
    const r = judge(facts(EMPTY_200), 'paid', { bodySha256: 'digest-empty', bodyLength: 0 });
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'reply-unclear']);
  });

  it('a 402 with the same body as the paid reply is not a clear refusal: refusal-not-clear', () => {
    const r = judge(facts({ ...SERVED, status: 402 }));
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'refusal-not-clear']);
    expect(r.counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 });
    // The outage code is still named first.
    const outage = judge(facts({ ...SERVED, status: 402, unavailable: true }));
    expect([outage.outcome, outage.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
  });

  it('a 402 whose body differs in digest or length, or is empty, is still a refusal', () => {
    for (const o of [{ bodyLength: 30 }, { bodySha256: 'digest-e' }]) {
      const r = judge(facts({ ...SERVED, status: 402, ...o }));
      expect([r.outcome, r.note], JSON.stringify(o)).toEqual(['found-no-problem', null]);
    }
    const empty = judge(facts({ ...EMPTY_200, status: 402 }), 'paid', { bodySha256: 'digest-empty', bodyLength: 0 });
    expect([empty.outcome, empty.note]).toEqual(['found-no-problem', null]);
  });

  it.each([
    { working: 'not-paid', note200: 'success-not-matched', note402: 'working-payment-failed' },
    { working: 'not-made', note200: 'not-run', note402: 'not-run' },
    { working: 'pending', note200: 'settlement-pending', note402: 'settlement-pending' },
  ])(
    'a body that matches the reply given beside an ordinary payment that was $working never counts as the paid reply',
    ({ working, note200, note402 }) => {
      const served = judge(facts(SERVED), working, PAID);
      expect([served.outcome, served.note]).toEqual(['could-not-verify', note200]);
      const refused = judge(facts({ ...SERVED, status: 402 }), working, PAID);
      expect([refused.outcome, refused.note]).toEqual(['could-not-verify', note402]);
    },
  );

  it('a paid ordinary payment whose reply is not known never matches: success-not-matched', () => {
    for (const paidReply of [null, undefined, { bodySha256: null, bodyLength: null }]) {
      const r = judgeInvalidSignature({
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        bad: facts(SERVED),
        working: 'paid',
        paidReply,
      });
      expect([r.outcome, r.note]).toEqual(['could-not-verify', 'success-not-matched']);
    }
  });

  it('a receipt on the reply is not part of the facts, so it changes nothing', () => {
    const r = judge({ ...facts(ERROR_200), receipt: true });
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'success-not-matched']);
    const refused = judge({ ...facts(), receipt: true });
    expect([refused.outcome, refused.note]).toEqual(['found-no-problem', null]);
  });

  it('counts the one bad payment: delivered, refused or unclear', () => {
    expect(judge(facts()).counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 });
    expect(judge(facts({ status: 200 })).counts).toEqual({ copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 });
    // A 2xx with content counts as answered with content, matched or not; an empty one is unclear.
    expect(judge(facts(ERROR_200)).counts).toEqual({ copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 });
    expect(judge(facts(EMPTY_200)).counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 0, unclear: 1 });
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
      name: 'a paid reply that is not an object',
      input: {
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        bad: facts(),
        working: 'paid',
        paidReply: 'digest-p',
      },
    },
    {
      name: 'a paid reply with a negative length',
      input: {
        checkVersion: 1,
        settlementPath: 'local-facilitator',
        bad: facts(),
        working: 'paid',
        paidReply: { bodySha256: 'digest-p', bodyLength: -1 },
      },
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

describe('refusedCleanly, gotSuccess and notRun', () => {
  it('gotSuccess is true only for a sent 2xx on a paid route, with or without content', () => {
    for (const bad of [facts(SERVED), facts(ERROR_200), facts(EMPTY_200), facts({ status: 204, bodySha256: null })]) {
      expect(gotSuccess(bad)).toBe(true);
    }
    for (const bad of [
      facts(),
      facts({ status: 302 }),
      facts({ status: 500 }),
      facts({ status: null }),
      facts({ ...SERVED, sent: false }),
      facts({ ...SERVED, unpaidStatus: 200 }),
      null,
      'facts',
    ]) {
      expect(gotSuccess(bad)).toBe(false);
    }
  });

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
    { name: 'found-a-problem', bad: facts(SERVED), working: 'paid', outcome: 'found-a-problem' },
    { name: 'success-not-matched', bad: facts(ERROR_200), working: 'paid', outcome: 'could-not-verify' },
    {
      name: 'refusal-not-clear',
      bad: facts({ ...SERVED, status: 402 }),
      working: 'paid',
      outcome: 'could-not-verify',
    },
  ])("a $name result, with the registry's version, is accepted as it is", ({ bad, working, outcome }) => {
    const entry = getCheck('X402-09');
    if (entry === undefined || !('version' in entry)) throw new Error('X402-09 is not in the registry');
    const r = judgeInvalidSignature({
      checkVersion: entry.version,
      settlementPath: 'local-facilitator',
      bad,
      working,
      paidReply: PAID,
    });
    expect(r.outcome).toBe(outcome);
    expect(LiveCheckResultSchema.parse(r)).toEqual(r);
  });
});
