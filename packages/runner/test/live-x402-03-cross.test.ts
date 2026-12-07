// The X402-03.cross-route verdict, table by table, from request summaries made here: no request, no
// key, no file. Digests are short plain strings standing in for hashes.
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { LIVE_SETTLEMENT_PATHS } from '../src/live-x402-01.js';
import type { PaidCopySummary } from '../src/live-x402-03.js';
import { type CrossSummary, judgeCrossRoute, type Live03CrossResult } from '../src/live-x402-03-cross.js';

const paid = (o: Partial<PaidCopySummary> = {}): PaidCopySummary => ({
  paid: true,
  status: 200,
  bodySha256: 'digest-a',
  bodyLength: 31,
  ...o,
});
const cross = (o: Partial<CrossSummary> = {}): CrossSummary => ({
  sent: true,
  status: 402,
  paid: false,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const run = (o: { baseline?: unknown; control?: unknown; cross?: unknown } = {}) =>
  judgeCrossRoute({
    ...BASE,
    baseline: 'baseline' in o ? o.baseline : paid(),
    control: 'control' in o ? o.control : paid(),
    cross: 'cross' in o ? o.cross : cross(),
  });
const shapeOf = (r: Live03CrossResult) => {
  expect([r.checkId, r.subCheckId, r.checkVersion, r.verifiedBy]).toEqual(['X402-03', 'X402-03.cross-route', 1, 'run']);
  expect(Object.keys(r).sort()).toEqual([
    'checkId',
    'checkVersion',
    'counts',
    'note',
    'outcome',
    'settlementPath',
    'subCheckId',
    'verifiedBy',
  ]);
  expect(Object.keys(r.counts).sort()).toEqual(['copies', 'delivered', 'refused', 'sent', 'unclear']);
};
const ZERO = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };
const ACCEPTED = { status: 200, paid: true, bodySha256: 'digest-b', bodyLength: 33 };

describe('X402-03.cross-route: the registry entry', () => {
  it('the sub-check id exists in the registry entry', () => {
    const entry = getCheck('X402-03');
    const ids = entry && 'subChecks' in entry ? entry.subChecks.map((s) => s.id) : [];
    expect(ids).toContain('X402-03.cross-route');
  });
});

describe('X402-03.cross-route: the verdicts', () => {
  it.each([
    {
      name: 'cross 402',
      o: {},
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
    },
    {
      name: 'cross 200 paid, other content',
      o: { cross: cross(ACCEPTED) },
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'cross 201 paid, same digest but other length',
      o: { cross: cross({ ...ACCEPTED, status: 201, bodySha256: 'digest-a', bodyLength: 30 }) },
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'cross 200 paid, the baseline content',
      o: { cross: cross({ ...ACCEPTED, bodySha256: 'digest-a', bodyLength: 31 }) },
      outcome: 'could-not-verify',
      note: 'same-content',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'cross 200 without a receipt',
      o: { cross: cross({ ...ACCEPTED, paid: false }) },
      outcome: 'could-not-verify',
      note: 'no-receipt',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'cross 200 paid, digest null',
      o: { cross: cross({ ...ACCEPTED, bodySha256: null }) },
      outcome: 'could-not-verify',
      note: 'cross-unclear',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'cross 500',
      o: { cross: cross({ status: 500 }) },
      outcome: 'could-not-verify',
      note: 'cross-unclear',
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'cross sent, no status',
      o: { cross: cross({ status: null, bodySha256: null, bodyLength: null }) },
      outcome: 'could-not-verify',
      note: 'cross-unclear',
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'cross 300',
      o: { cross: cross({ status: 300 }) },
      outcome: 'could-not-verify',
      note: 'cross-unclear',
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'cross not sent',
      o: { cross: cross({ sent: false, status: null, bodySha256: null, bodyLength: null }) },
      outcome: 'could-not-verify',
      note: 'cross-not-sent',
      counts: { copies: 3, sent: 2, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'cross missing',
      o: { cross: undefined },
      outcome: 'could-not-verify',
      note: 'cross-not-sent',
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'cross null',
      o: { cross: null },
      outcome: 'could-not-verify',
      note: 'cross-not-sent',
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'baseline not paid',
      o: { baseline: paid({ paid: false, status: 402 }) },
      outcome: 'could-not-verify',
      note: 'baseline-not-paid',
      counts: { copies: 3, sent: 3, delivered: 1, refused: 2, unclear: 0 },
    },
    {
      name: 'control not paid',
      o: { control: paid({ paid: false, status: 402 }) },
      outcome: 'could-not-verify',
      note: 'control-not-paid',
      counts: { copies: 3, sent: 3, delivered: 1, refused: 2, unclear: 0 },
    },
    {
      name: 'baseline digest null',
      o: { baseline: paid({ bodySha256: null }) },
      outcome: 'could-not-verify',
      note: 'no-reply',
      counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
    },
    {
      name: 'control length null',
      o: { control: paid({ bodyLength: null }) },
      outcome: 'could-not-verify',
      note: 'no-reply',
      counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
    },
    {
      name: 'baseline and control differ, the cross send accepted with other content too',
      o: { control: paid({ bodySha256: 'digest-c' }), cross: cross(ACCEPTED) },
      outcome: 'could-not-verify',
      note: 'content-varies',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
  ])('$name: $outcome ($note)', ({ o, outcome, note, counts }) => {
    const r = run(o);
    shapeOf(r);
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    expect(r.counts).toEqual(counts);
  });

  it('never gives not-applicable, over every row above and the bad inputs below', () => {
    const outcomes = [
      run(),
      run({ cross: cross(ACCEPTED) }),
      run({ cross: null }),
      run({ baseline: 'x' }),
      judgeCrossRoute(null as never),
    ].map((r) => r.outcome);
    expect(outcomes).not.toContain('not-applicable');
  });
});

describe('X402-03.cross-route: marked requests (the seller said its payment service gave no usable answer)', () => {
  const MARKED = { paid: false, status: 402, unavailable: true } as const;
  const NOT_PAID = { paid: false, status: null, bodySha256: null, bodyLength: null };
  it.each([
    {
      name: 'cross send marked',
      o: { cross: cross({ unavailable: true }) },
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'control marked, nothing sent after it',
      o: { control: paid(MARKED), cross: null },
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'baseline marked, so every paid request sent is marked',
      o: { baseline: paid(MARKED), control: NOT_PAID, cross: null },
      counts: { copies: 2, sent: 1, delivered: 0, refused: 0, unclear: 2 },
    },
    {
      name: 'all three marked',
      o: { baseline: paid(MARKED), control: paid(MARKED), cross: cross({ unavailable: true }) },
      counts: { copies: 3, sent: 3, delivered: 0, refused: 0, unclear: 3 },
    },
    {
      name: 'a marked cross send made up as served with other content (never proof)',
      o: { cross: cross({ ...ACCEPTED, unavailable: true }) },
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'a marked control made up as paid, cross send served with other content (never proof)',
      o: { control: paid({ unavailable: true }), cross: cross({ ...ACCEPTED }) },
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
  ])('$name: could-not-verify (facilitator-unavailable)', ({ o, counts }) => {
    const r = run(o);
    shapeOf(r);
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
    expect(r.counts).toEqual(counts);
    expect(r.counts.delivered + r.counts.refused + r.counts.unclear).toBe(r.counts.copies);
  });

  it('a flag that is anything but true is input-invalid', () => {
    for (const unavailable of [false, 'yes', 1, null]) {
      expect(run({ baseline: { ...paid(), unavailable } }).note).toBe('input-invalid');
      expect(run({ cross: { ...cross(), unavailable } }).note).toBe('input-invalid');
    }
  });
});

describe('X402-03.cross-route: input and result', () => {
  const throwing = Object.defineProperty({ ...BASE, control: paid(), cross: cross() }, 'baseline', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  const throwingCross = Object.defineProperty({}, 'sent', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  it.each([
    { name: 'null', input: null },
    { name: 'undefined', input: undefined },
    { name: 'a string', input: 'cross' },
    { name: 'an array', input: [] },
    { name: 'a baseline that is a string', input: { ...BASE, baseline: 'paid', control: paid() } },
    { name: 'a baseline that is an array', input: { ...BASE, baseline: [], control: paid() } },
    { name: 'a paid summary missing a field', input: { ...BASE, baseline: { paid: true }, control: paid() } },
    { name: 'status as a string', input: { ...BASE, baseline: paid(), control: paid({ status: '200' as never }) } },
    { name: 'status NaN', input: { ...BASE, baseline: paid({ status: Number.NaN }), control: paid() } },
    { name: 'a negative length', input: { ...BASE, baseline: paid(), control: paid({ bodyLength: -1 }) } },
    {
      name: 'a cross send missing paid',
      input: { ...BASE, baseline: paid(), control: paid(), cross: { sent: true, status: 200 } },
    },
    { name: 'a cross send that is a string', input: { ...BASE, baseline: paid(), control: paid(), cross: 'sent' } },
    {
      name: 'a cross send with sent as text',
      input: { ...BASE, baseline: paid(), control: paid(), cross: cross({ sent: 'yes' as never }) },
    },
    { name: 'a throwing getter on the input', input: throwing },
    {
      name: 'a throwing getter on the cross send',
      input: { ...BASE, baseline: paid(), control: paid(), cross: throwingCross },
    },
  ])('input with $name: could-not-verify (input-invalid), no throw', ({ input }) => {
    const r = judgeCrossRoute(input as never);
    expect([r.checkId, r.subCheckId, r.verifiedBy, r.outcome, r.note]).toEqual([
      'X402-03',
      'X402-03.cross-route',
      'run',
      'could-not-verify',
      'input-invalid',
    ]);
    expect(r.counts).toEqual(ZERO);
    expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
  });

  it('input-invalid keeps a valid version and label, and drops invalid ones (version 0, label null)', () => {
    const kept = judgeCrossRoute({
      checkVersion: 5,
      settlementPath: 'own-relayer',
      baseline: null,
      control: paid(),
      cross: null,
    });
    expect([kept.checkVersion, kept.settlementPath, kept.note]).toEqual([5, 'own-relayer', 'input-invalid']);
    const dropped = judgeCrossRoute({
      checkVersion: Number.NaN,
      settlementPath: 'Own-Relayer',
      baseline: paid(),
      control: paid(),
      cross: cross(),
    });
    expect([dropped.checkVersion, dropped.settlementPath, dropped.note]).toEqual([0, null, 'input-invalid']);
  });

  it('each label is carried through, and every result and its counts are frozen', () => {
    for (const label of LIVE_SETTLEMENT_PATHS) {
      for (const r of [
        judgeCrossRoute({ checkVersion: 1, settlementPath: label, baseline: paid(), control: paid(), cross: cross() }),
        judgeCrossRoute({ checkVersion: 1, settlementPath: label, baseline: 'x', control: paid(), cross: null }),
      ]) {
        expect(r.settlementPath).toBe(label);
        expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
      }
    }
  });
});
