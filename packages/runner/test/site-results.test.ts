// The outside results collector, on runs made by hand. Each run is typed with the real return type of its run
// module (type imports only), so a renamed or retyped field breaks the typecheck. No run module is called and
// nothing is sent. The report is built with core's own buildLiveReportDocument.
import { buildLiveReportDocument, type LiveCheckResult, renderMarkdown } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import type { LiveOutcome } from '../src/live-x402-01.js';
import type { Live04Note, Live04Result } from '../src/live-x402-04.js';
import { collectSiteResults, type SiteResults } from '../src/site-results.js';
import type { SiteReplayRun } from '../src/site-x402-01-run.js';
import type { SiteRouteRun } from '../src/site-x402-03-run.js';
import type { SiteCacheRun } from '../src/site-x402-04-run.js';

const LABEL = 'seller-facilitator' as const;
const SETTLEMENT_LINE = 'Settlement path: Through the facilitator your service uses.';
const LEFT_OUT_HEADING = 'Left out (could not verify)';
const RAN_INSTEAD = 'The other part of this check ran instead of this one';
const BURST = 'X402-01.burst';
const LATE = 'X402-01.late-replay';
type Note = LiveCheckResult['note'];
type Counts = LiveCheckResult['counts'];
const counts = (copies: number, sent: number, delivered: number, refused: number, unclear: number): Counts => ({
  copies,
  sent,
  delivered,
  refused,
  unclear,
});
const NONE = counts(0, 0, 0, 0, 0);

function row(
  checkId: string,
  checkVersion: number,
  subCheckId: string,
  outcome: LiveOutcome,
  note: Note,
  c: Counts = NONE,
): LiveCheckResult {
  return { checkId, checkVersion, subCheckId, outcome, verifiedBy: 'run', settlementPath: LABEL, counts: c, note };
}

/** X402-01's run: one row for the part that ran, and its payments. */
const replay = (
  sub: typeof BURST | typeof LATE,
  outcome: LiveOutcome,
  note: Note,
  signed: number,
  c: Counts = NONE,
): SiteReplayRun => ({
  result: row('X402-01', note === 'input-invalid' ? 0 : 1, sub, outcome, note, c),
  values: Array.from({ length: signed }, () => '1000'),
  signed,
  reason: null,
});

/** X402-03's run: the cross-route row, the query row that never runs outside, and the payments. */
const route = (outcome: LiveOutcome, note: Note, signed: number, c: Counts = NONE): SiteRouteRun => ({
  crossRoute: row('X402-03', 6, 'X402-03.cross-route', outcome, note, c),
  queryVariants: row('X402-03', 6, 'X402-03.query-variants', 'could-not-verify', 'outside-no-query'),
  values: Array.from({ length: signed }, () => '1000'),
  signed,
  reason: null,
});

const cacheRow = (sub: Live04Result['subCheckId'], outcome: LiveOutcome, note: Live04Note | null): Live04Result => {
  const delivered = outcome === 'found-no-problem' || outcome === 'found-a-problem' ? 1 : 0;
  return {
    checkId: 'X402-04',
    checkVersion: 1,
    subCheckId: sub,
    outcome,
    verifiedBy: 'run',
    settlementPath: LABEL,
    counts: counts(1, 1, delivered, 0, 1 - delivered),
    note,
  };
};
type CacheVerdict = readonly [LiveOutcome, Live04Note | null];
/** X402-04's run: the two rows, and its one payment. */
const cache = (paid: CacheVerdict, after: CacheVerdict): SiteCacheRun => ({
  paidHeaders: cacheRow('X402-04.paid-headers', ...paid),
  unpaidAfterPaid: cacheRow('X402-04.unpaid-after-paid', ...after),
  value: '1000',
  signed: true,
  reason: null,
});

const rowsOf = (r: SiteResults, checkId: string) =>
  r.results.filter((x) => x.checkId === checkId).map((x) => [x.subCheckId, x.outcome, x.note]);
const report = (r: SiteResults) => renderMarkdown(buildLiveReportDocument('Test', 'staging.example.com', r.results));

describe('X402-01, the late replay', () => {
  it.each([
    ['found no problem', 'found-no-problem', null, 2],
    ['found a problem', 'found-a-problem', null, 1],
    ['first not paid', 'could-not-verify', 'first-not-paid', 1],
    ['working payment failed', 'could-not-verify', 'working-payment-failed', 2],
  ] as const)('%s: a judged late replay gives the burst row other-part-ran', (_name, outcome, note, signed) => {
    const r = collectSiteResults({ replay: { run: replay(LATE, outcome, note, signed), burst: false } });
    expect(rowsOf(r, 'X402-01')).toEqual([
      [LATE, outcome, note],
      [BURST, 'could-not-verify', 'other-part-ran'],
    ]);
    const text = report(r);
    expect(text).toContain(`${BURST}: ${LEFT_OUT_HEADING}`);
    expect(text).toContain(RAN_INSTEAD);
    expect(text).toContain(SETTLEMENT_LINE);
  });
  it('refused at the gate (not-run): the burst row is left-out, and the report never says "ran instead"', () => {
    const r = collectSiteResults({ replay: { run: replay(LATE, 'could-not-verify', 'not-run', 0), burst: false } });
    expect(rowsOf(r, 'X402-01')).toEqual([
      [LATE, 'could-not-verify', 'not-run'],
      [BURST, 'could-not-verify', 'left-out'],
    ]);
    const text = report(r);
    expect(text).toContain(`${BURST}: ${LEFT_OUT_HEADING}`);
    expect(text.includes('ran instead')).toBe(false);
  });
  it('refused before anything was sent (input-invalid): the burst row is left-out too', () => {
    const r = collectSiteResults({
      replay: { run: replay(LATE, 'could-not-verify', 'input-invalid', 0), burst: false },
    });
    expect(rowsOf(r, 'X402-01')).toEqual([
      [LATE, 'could-not-verify', 'input-invalid'],
      [BURST, 'could-not-verify', 'left-out'],
    ]);
    expect(report(r).includes('ran instead')).toBe(false);
  });
});

describe('X402-01, the burst', () => {
  it.each([
    ['found no problem', 'found-no-problem', null, 2, counts(10, 10, 1, 9, 0)],
    ['found a problem', 'found-a-problem', null, 1, counts(10, 10, 2, 8, 0)],
    ['copies unclear', 'could-not-verify', 'copies-unclear', 1, counts(10, 10, 1, 7, 2)],
  ] as const)('%s: a judged burst gives the late-replay row other-part-ran', (_name, outcome, note, signed, c) => {
    const r = collectSiteResults({ replay: { run: replay(BURST, outcome, note, signed, c), burst: true } });
    expect(rowsOf(r, 'X402-01')).toEqual([
      [BURST, outcome, note],
      [LATE, 'could-not-verify', 'other-part-ran'],
    ]);
    expect(report(r)).toContain(`${LATE}: ${LEFT_OUT_HEADING}`);
  });
  it('a burst refused with plan-burst: the burst row is not-run, the late-replay row left-out', () => {
    const r = collectSiteResults({ replay: { run: replay(BURST, 'could-not-verify', 'not-run', 0), burst: true } });
    expect(rowsOf(r, 'X402-01')).toEqual([
      [BURST, 'could-not-verify', 'not-run'],
      [LATE, 'could-not-verify', 'left-out'],
    ]);
    expect(report(r).includes('ran instead')).toBe(false);
  });
});

describe('X402-03', () => {
  it.each([
    ['found no problem', 'found-no-problem', null, 4],
    ['found a problem', 'found-a-problem', null, 3],
    ['working payment failed', 'could-not-verify', 'working-payment-failed', 4],
    ['not applicable', 'not-applicable', null, 0],
  ] as const)('%s, and the query part is left out', (_name, outcome, note, signed) => {
    const r = collectSiteResults({ route: route(outcome, note, signed) });
    expect(rowsOf(r, 'X402-03')).toEqual([
      ['X402-03.cross-route', outcome, note],
      ['X402-03.query-variants', 'could-not-verify', 'outside-no-query'],
    ]);
    const text = report(r);
    expect(text).toContain(`X402-03.query-variants: ${LEFT_OUT_HEADING}`);
    expect(text).toContain(SETTLEMENT_LINE);
  });
});

describe('X402-04', () => {
  it.each([
    ['found no problem', ['found-no-problem', null], ['found-no-problem', null]],
    ['found a problem', ['found-a-problem', null], ['found-no-problem', null]],
    ['could not verify', ['could-not-verify', 'cache-needs-review'], ['found-no-problem', null]],
  ] as const)('%s', (_name, paid, after) => {
    const r = collectSiteResults({ cache: cache(paid, after) });
    expect(rowsOf(r, 'X402-04')).toEqual([
      ['X402-04.paid-headers', ...paid],
      ['X402-04.unpaid-after-paid', ...after],
    ]);
    expect(report(r)).toContain(SETTLEMENT_LINE);
  });
});

describe('checks that were not run', () => {
  it('each gets a left-out row for every live part, from the registry', () => {
    const r = collectSiteResults({});
    expect(r.results.map((x) => [x.subCheckId, x.note, x.checkVersion])).toEqual([
      [BURST, 'left-out', 1],
      [LATE, 'left-out', 1],
      ['X402-03.cross-route', 'left-out', 6],
      ['X402-03.query-variants', 'left-out', 6],
      ['X402-04.paid-headers', 'left-out', 1],
      ['X402-04.unpaid-after-paid', 'left-out', 1],
    ]);
    expect([r.unreadable, r.payments]).toEqual([0, { count: 0, spent: '0' }]);
  });
});

describe('the bundle section', () => {
  it('all three checks: rows by check with each version, and seven payments', () => {
    const r = collectSiteResults({
      replay: { run: replay(LATE, 'found-no-problem', null, 2), burst: false },
      route: route('found-no-problem', null, 4),
      cache: cache(['found-no-problem', null], ['found-no-problem', null]),
    });
    expect(Object.keys(r).sort()).toEqual(['checks', 'payments', 'results', 'unreadable']);
    expect(r.checks.map((c) => [c.id, c.version, c.rows.length])).toEqual([
      ['X402-01', 1, 2],
      ['X402-03', 6, 2],
      ['X402-04', 1, 2],
    ]);
    expect([r.unreadable, r.payments]).toEqual([0, { count: 7, spent: '7000' }]);
    expect(r.results.every((x) => x.settlementPath === LABEL)).toBe(true);
    expect([Object.isFrozen(r), Object.isFrozen(r.results), Object.isFrozen(r.checks[0])]).toEqual([true, true, true]);
    expect(r.results.every((x) => Object.isFrozen(x) && Object.isFrozen(x.counts))).toBe(true);
  });
  it('the payment count of each real-typed run equals its signed field', () => {
    const one = replay(BURST, 'found-no-problem', null, 2, counts(10, 10, 1, 9, 0));
    const two = route('found-a-problem', null, 3);
    const three = cache(['found-no-problem', null], ['found-no-problem', null]);
    expect(collectSiteResults({ replay: { run: one, burst: true } }).payments?.count).toBe(one.signed);
    expect(collectSiteResults({ route: two }).payments?.count).toBe(two.signed);
    expect(collectSiteResults({ cache: three }).payments?.count).toBe(three.signed ? 1 : 0);
    expect(collectSiteResults({ cache: { ...three, signed: false, value: null } }).payments).toEqual({
      count: 0,
      spent: '0',
    });
  });
  it.each([
    [
      'X402-01 over its two',
      { replay: { run: { ...replay(LATE, 'found-no-problem', null, 2), signed: 3 }, burst: false } },
    ],
    ['X402-03 over its four', { route: { ...route('found-no-problem', null, 4), signed: 5 } }],
    ['a negative count', { route: { ...route('found-no-problem', null, 4), signed: -1 } }],
    [
      'X402-04 signed not true or false',
      { cache: { ...cache(['found-no-problem', null], ['found-no-problem', null]), signed: 1 as unknown as boolean } },
    ],
    ['a price that is not digits', { route: { ...route('found-no-problem', null, 1), values: ['1e3'] } }],
    [
      'a price of the wrong kind',
      { cache: { ...cache(['found-no-problem', null], ['found-no-problem', null]), value: 'abc' } },
    ],
  ])('payments are not known with %s', (_name, runs) => {
    expect(collectSiteResults(runs).payments).toBeNull();
  });
});

describe('nothing but fixed fields reaches the output', () => {
  const MARKER = 'ZqLeakMarker';
  const late = replay(LATE, 'found-no-problem', null, 2);
  const withRow = (result: unknown): SiteReplayRun => ({ ...late, result: result as LiveCheckResult });
  it.each([
    ['a header in an extra field', { ...late.result, headers: { 'payment-signature': MARKER } }],
    ['a body in an extra field', { ...late.result, body: MARKER }],
    ['a payment header in an extra field', { ...late.result, paymentHeader: MARKER }],
    ['header text in the note', { ...late.result, note: MARKER }],
    ['header text in the sub-check id', { ...late.result, subCheckId: `${LATE} ${MARKER}` }],
    ['another settlement label', { ...late.result, settlementPath: 'local-facilitator' }],
    ['a row from another check', cacheRow('X402-04.paid-headers', 'found-no-problem', null)],
  ])('%s: counted as unreadable, and its text is nowhere in the output', (_name, bad) => {
    const r = collectSiteResults({ replay: { run: withRow(bad), burst: false } });
    expect(r.unreadable).toBe(1);
    // With the part that ran unreadable, neither part counts as run.
    expect(rowsOf(r, 'X402-01')).toEqual([[BURST, 'could-not-verify', 'left-out']]);
    const shown = JSON.stringify(r);
    expect([shown.includes(MARKER), shown.includes('local-facilitator')]).toEqual([false, false]);
    expect(report(r).includes(MARKER)).toBe(false);
  });
});
