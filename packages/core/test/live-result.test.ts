// The live result type and its fixed sentences. The result shapes below are copied by hand from the
// runner's six live modules (core cannot import the runner); nothing here runs a check or sends anything.
import { describe, expect, it } from 'vitest';
import { lintWording } from '../src/lint/wording.js';
import { LIVE_REPORT_TEXT, reportSentences, SETTLEMENT_PATH_TEXT } from '../src/report/text.js';
import { LIVE_NOTE_CODES, LIVE_NOTE_TEXT, LIVE_SETTLEMENT_LABELS, LiveCheckResultSchema } from '../src/results/live.js';

const counts = (copies: number, sent: number, delivered: number, refused: number, unclear: number) => ({
  copies,
  sent,
  delivered,
  refused,
  unclear,
});
const result = (o: Record<string, unknown>) => ({
  checkId: 'X402-02',
  checkVersion: 2,
  subCheckId: 'X402-02.balance-race',
  outcome: 'found-no-problem',
  verifiedBy: 'run',
  settlementPath: 'local-facilitator',
  counts: counts(2, 2, 1, 1, 0),
  note: null,
  ...o,
});

// One sample per live module, as its judge returns it.
const SAMPLES = [
  {
    module: 'X402-01 burst',
    r: result({
      checkId: 'X402-01',
      checkVersion: 1,
      subCheckId: 'X402-01.burst',
      counts: counts(10, 10, 1, 9, 0),
    }),
  },
  {
    module: 'X402-02 balance race',
    r: result({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) }),
  },
  {
    module: 'X402-03 query variants',
    r: result({
      checkId: 'X402-03',
      checkVersion: 6,
      subCheckId: 'X402-03.query-variants',
      outcome: 'could-not-verify',
      counts: counts(3, 3, 3, 0, 0),
      note: 'query-ignored',
    }),
  },
  {
    module: 'X402-03 cross-route',
    r: result({
      checkId: 'X402-03',
      checkVersion: 6,
      subCheckId: 'X402-03.cross-route',
      counts: counts(3, 3, 2, 1, 0),
    }),
  },
  {
    module: 'X402-04 cache',
    r: result({
      checkId: 'X402-04',
      checkVersion: 1,
      subCheckId: 'X402-04.paid-headers',
      outcome: 'could-not-verify',
      counts: counts(1, 1, 1, 0, 0),
      note: 'cache-needs-review',
    }),
  },
  {
    module: 'X402-06 facilitator',
    r: result({
      checkId: 'X402-06',
      checkVersion: 2,
      subCheckId: 'X402-06.standin-always-valid',
      outcome: 'found-a-problem',
      counts: counts(1, 1, 1, 0, 0),
    }),
  },
  {
    module: 'any module, refused before sending',
    r: result({
      checkVersion: 0,
      outcome: 'could-not-verify',
      settlementPath: null,
      counts: counts(0, 0, 0, 0, 0),
      note: 'input-invalid',
    }),
  },
];

const ok = (r: unknown) => LiveCheckResultSchema.safeParse(r).success;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe('LiveCheckResultSchema', () => {
  it.each(SAMPLES)('accepts a result from $module', ({ r }) => {
    expect(ok(r)).toBe(true);
  });

  it.each([
    { name: 'a static sub-check (X402-02.code-order)', r: result({ subCheckId: 'X402-02.code-order' }) },
    { name: 'a sub-check of another check', r: result({ subCheckId: 'X402-03.cross-route' }) },
    { name: 'a sub-check that does not exist', r: result({ subCheckId: 'X402-02.other' }) },
    { name: 'a check with no live sub-checks (X402-08, retired)', r: result({ checkId: 'X402-08' }) },
    { name: 'an unknown note', r: result({ outcome: 'could-not-verify', note: 'something-else' }) },
    { name: 'an extra field', r: { ...result({}), body: 'x' } },
    { name: 'extra fields in counts', r: result({ counts: { ...counts(2, 2, 1, 1, 0), digest: 'x' } }) },
    { name: 'verifiedBy not run', r: result({ verifiedBy: 'config' }) },
    { name: 'a label that is not one of the four', r: result({ settlementPath: 'mainnet' }) },
    {
      name: 'a missing label with a note other than input-invalid (not-run)',
      r: result({ outcome: 'could-not-verify', settlementPath: null, note: 'not-run' }),
    },
    { name: 'a missing label with no note', r: result({ settlementPath: null }) },
    { name: 'version 0 on a finished run', r: result({ checkVersion: 0 }) },
    { name: 'a note on a found result', r: result({ note: 'reply-unclear' }) },
    {
      name: 'the note result-unreadable, which only the report gives',
      r: result({ outcome: 'could-not-verify', note: 'result-unreadable' }),
    },
    { name: 'counts that do not add up', r: result({ counts: counts(2, 2, 2, 1, 0) }) },
    { name: 'more sent than copies', r: result({ counts: counts(1, 2, 1, 0, 0) }) },
  ])('refuses $name', ({ r }) => {
    expect(ok(r)).toBe(false);
  });

  it('allows version 0 only with input-invalid or not-run', () => {
    const stopped = result({
      checkVersion: 0,
      outcome: 'could-not-verify',
      note: 'not-run',
      counts: counts(0, 0, 0, 0, 0),
    });
    expect(ok(stopped)).toBe(true);
  });
});

describe('the note code left-out', () => {
  const leftOut = (o: Record<string, unknown> = {}) =>
    result({ outcome: 'could-not-verify', counts: counts(0, 0, 0, 0, 0), note: 'left-out', ...o });

  it('is accepted with could-not-verify and every count 0', () => {
    expect(ok(leftOut())).toBe(true);
  });

  it.each(['found-a-problem', 'found-no-problem', 'not-applicable'])('is refused with the outcome %s', (outcome) => {
    expect(ok(leftOut({ outcome }))).toBe(false);
  });

  it('has exactly its fixed sentence', () => {
    expect(LIVE_NOTE_TEXT['left-out']).toBe(
      'This check was left out of this run, so this report says nothing about it. This is not a finding about your service.',
    );
  });

  it('is one of core’s 40 note codes', () => {
    expect(LIVE_NOTE_CODES.length).toBe(40);
    expect(LIVE_NOTE_CODES.includes('left-out')).toBe(true);
  });
});

describe('the note codes for outside sites', () => {
  it.each([
    [
      'outside-no-query',
      'This part cannot run on an outside site, so this report says nothing about it. This is not a finding about your service.',
    ],
    [
      'working-payment-failed',
      'An ordinary payment made afterwards was not accepted and settled, so a refusal could not be told apart from an outage. This is not a finding about your service.',
    ],
    [
      'other-part-ran',
      'The other part of this check ran instead of this one, so this report says nothing about it. This is not a finding about your service.',
    ],
  ] as const)('%s has exactly its fixed sentence, and is accepted with could-not-verify only', (note, sentence) => {
    expect(LIVE_NOTE_TEXT[note]).toBe(sentence);
    expect(ok(result({ outcome: 'could-not-verify', note }))).toBe(true);
    for (const outcome of ['found-a-problem', 'found-no-problem', 'not-applicable']) {
      expect(ok(result({ outcome, note })), outcome).toBe(false);
    }
  });
});

describe('the note code served-without-settlement', () => {
  const note = 'served-without-settlement';

  it('has exactly its fixed sentence', () => {
    expect(LIVE_NOTE_TEXT[note]).toBe(
      'Content came back, but our test facilitator settled no payment for that request, so this check cannot judge it. This is not a finding about your service.',
    );
  });

  it('is accepted with could-not-verify only, on an X402-05 live part', () => {
    const r = (outcome: string) =>
      result({
        checkId: 'X402-05',
        checkVersion: 2,
        subCheckId: 'X402-05.legacy-header',
        outcome,
        counts: counts(1, 1, 1, 0, 0),
        note,
      });
    expect(ok(r('could-not-verify'))).toBe(true);
    for (const outcome of ['found-a-problem', 'found-no-problem', 'not-applicable']) {
      expect(ok(r(outcome)), outcome).toBe(false);
    }
  });
});

describe('the note code facilitator-unavailable', () => {
  const note = 'facilitator-unavailable';

  it('has exactly its fixed sentence', () => {
    expect(LIVE_NOTE_TEXT[note]).toBe(
      'The seller said its payment service gave no usable answer, so a refusal could not be told apart from an outage. This is not a finding about your service.',
    );
  });

  it('is accepted with could-not-verify only', () => {
    expect(ok(result({ outcome: 'could-not-verify', counts: counts(10, 10, 1, 8, 1), note }))).toBe(true);
    for (const outcome of ['found-a-problem', 'found-no-problem', 'not-applicable']) {
      expect(ok(result({ outcome, note })), outcome).toBe(false);
    }
  });
});

describe.each([
  {
    note: 'success-not-matched',
    sentence:
      'The success reply to a bad payment could not be matched to the paid reply, so this check cannot judge it. This is not a finding about your service.',
    given: counts(1, 1, 1, 0, 0),
  },
  {
    note: 'refusal-not-clear',
    sentence:
      'The refusal of a bad payment came with the paid reply or a success receipt, so this check cannot judge it. This is not a finding about your service.',
    given: counts(1, 1, 0, 1, 0),
  },
] as const)('the note code $note', ({ note, sentence, given }) => {
  it('has exactly its fixed sentence', () => {
    expect(LIVE_NOTE_TEXT[note]).toBe(sentence);
  });

  it('is accepted with could-not-verify only, on both X402-09 parts', () => {
    for (const subCheckId of ['X402-09.invalid-signature', 'X402-09.own-terms']) {
      const r = (outcome: string) =>
        result({ checkId: 'X402-09', checkVersion: 4, subCheckId, outcome, counts: given, note });
      expect(ok(r('could-not-verify')), subCheckId).toBe(true);
      for (const outcome of ['found-a-problem', 'found-no-problem', 'not-applicable']) {
        expect(ok(r(outcome)), `${subCheckId} ${outcome}`).toBe(false);
      }
    }
  });
});

describe('the fixed sentences', () => {
  it('every note code has exactly one sentence, and there are no others', () => {
    expect(Object.keys(LIVE_NOTE_TEXT).sort()).toEqual([...LIVE_NOTE_CODES].sort());
    expect(new Set(LIVE_NOTE_CODES).size).toBe(LIVE_NOTE_CODES.length);
  });

  it('each note sentence: plain, under 30 words, no digits, passes the lint, and says it is not a finding', () => {
    for (const [code, s] of Object.entries(LIVE_NOTE_TEXT)) {
      expect(lintWording(s), code).toEqual([]);
      expect(words(s) < 30, `${code}: ${words(s)} words`).toBe(true);
      expect(/\d/.test(s), code).toBe(false);
      expect(s.includes('not a finding about your service'), code).toBe(true);
      expect(/found a problem|\bproblem\b|\bfault\b|\bmistake\b/i.test(s), code).toBe(false);
    }
  });

  it('each of the four labels has a one-line description that passes the lint', () => {
    expect(Object.keys(SETTLEMENT_PATH_TEXT).sort()).toEqual([...LIVE_SETTLEMENT_LABELS].sort());
    for (const s of Object.values(SETTLEMENT_PATH_TEXT)) {
      expect(lintWording(s), s).toEqual([]);
      expect(s.includes('\n')).toBe(false);
      expect(/\d/.test(s)).toBe(false);
    }
  });

  it('the live report text is exactly these lines, and the wording lint reads all of it', () => {
    expect(LIVE_REPORT_TEXT).toEqual({
      fromLiveRun: 'From a live run.',
      settlementPathLabel: 'Settlement path:',
      settlementPathNotGiven: 'Settlement path: not given, because the run was refused before anything was sent.',
      liveReportTitle: 'live check report',
      serviceLabel: 'Service checked:',
      countsLabel: 'Payment requests in this result:',
      countMade: 'made',
      countSent: 'sent',
      countDelivered: 'answered with content',
      countRefused: 'refused with a request for payment',
      countUnclear: 'unclear',
      testCopy: 'This check was run against a test copy of a seller, pointed at our test facilitator.',
      unreadableHeading: 'Results that could not be read',
      leftOutLabel: 'Left out (could not verify)',
      noneRun: 'No live checks produced a result, so this report cannot say anything about your service.',
      requestsCountedLabel: "Payment requests counted against the checks' budgets:",
      requestsCountedUpperBound: 'This is an upper bound on the requests that were sent.',
      coverage:
        'This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.',
    });
    const all = reportSentences();
    for (const s of [
      ...Object.values(LIVE_REPORT_TEXT),
      ...Object.values(SETTLEMENT_PATH_TEXT),
      ...Object.values(LIVE_NOTE_TEXT),
    ]) {
      expect(all).toContain(s);
      expect(lintWording(s), s).toEqual([]);
    }
  });
});
