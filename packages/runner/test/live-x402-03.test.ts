// The X402-03.query-variants verdict, table by table, from request summaries made here: no request,
// no key, no file. Digests are short plain strings standing in for hashes.
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { LIVE_SETTLEMENT_PATHS } from '../src/live-x402-01.js';
import {
  judgeQueryVariant,
  type Live03Result,
  type PaidCopySummary,
  type VariantSummary,
} from '../src/live-x402-03.js';

const paid = (o: Partial<PaidCopySummary> = {}): PaidCopySummary => ({
  paid: true,
  status: 200,
  bodySha256: 'digest-a',
  bodyLength: 31,
  ...o,
});
const variant = (o: Partial<VariantSummary> = {}): VariantSummary => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const run = (o: { baseline?: unknown; control?: unknown; variant?: unknown } = {}) =>
  judgeQueryVariant({
    ...BASE,
    baseline: 'baseline' in o ? o.baseline : paid(),
    control: 'control' in o ? o.control : paid(),
    variant: 'variant' in o ? o.variant : variant(),
  });
const shapeOf = (r: Live03Result) => {
  expect([r.checkId, r.subCheckId, r.checkVersion, r.verifiedBy]).toEqual([
    'X402-03',
    'X402-03.query-variants',
    1,
    'run',
  ]);
};
const ZERO = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

describe('X402-03.query-variants: the registry entry', () => {
  it('the sub-check id exists in the registry entry, as a live sub-check', () => {
    const entry = getCheck('X402-03');
    const sub = entry && 'subChecks' in entry ? entry.subChecks.find((s) => s.id === 'X402-03.query-variants') : null;
    expect(sub?.kind).toBe('live');
  });
});

describe('X402-03.query-variants: the verdicts', () => {
  it.each([
    {
      name: 'variant 402',
      o: {},
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
    },
    {
      name: 'variant 200, same digest',
      o: { variant: variant({ status: 200, bodySha256: 'digest-a', bodyLength: 31 }) },
      outcome: 'could-not-verify',
      note: 'query-ignored',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'variant 200, different digest',
      o: { variant: variant({ status: 200, bodySha256: 'digest-b', bodyLength: 31 }) },
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'variant 200, same digest, different length',
      o: { variant: variant({ status: 200, bodySha256: 'digest-a', bodyLength: 30 }) },
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'variant 200, digest null',
      o: { variant: variant({ status: 200, bodySha256: null, bodyLength: 31 }) },
      outcome: 'could-not-verify',
      note: 'variant-unclear',
      counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
    },
    {
      name: 'variant 500',
      o: { variant: variant({ status: 500 }) },
      outcome: 'could-not-verify',
      note: 'variant-unclear',
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'variant not sent',
      o: { variant: variant({ sent: false, status: null, bodySha256: null, bodyLength: null }) },
      outcome: 'could-not-verify',
      note: 'variant-not-sent',
      counts: { copies: 3, sent: 2, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'variant missing',
      o: { variant: undefined },
      outcome: 'could-not-verify',
      note: 'variant-not-sent',
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'variant null',
      o: { variant: null },
      outcome: 'could-not-verify',
      note: 'variant-not-sent',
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
      name: 'baseline and control differ, variant differs too',
      o: {
        control: paid({ bodySha256: 'digest-c' }),
        variant: variant({ status: 200, bodySha256: 'digest-b', bodyLength: 31 }),
      },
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
});

describe('X402-03.query-variants: marked requests (the seller said its payment service gave no usable answer)', () => {
  const MARKED = { paid: false, status: 402, unavailable: true } as const;
  const NOT_PAID = { paid: false, status: null, bodySha256: null, bodyLength: null };
  it.each([
    {
      name: 'variant marked',
      o: { variant: variant({ unavailable: true }) },
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'control marked, nothing sent after it',
      o: { control: paid(MARKED), variant: null },
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'baseline marked, so every paid request sent is marked',
      o: { baseline: paid(MARKED), control: NOT_PAID, variant: null },
      counts: { copies: 2, sent: 1, delivered: 0, refused: 0, unclear: 2 },
    },
    {
      name: 'all three marked',
      o: { baseline: paid(MARKED), control: paid(MARKED), variant: variant({ unavailable: true }) },
      counts: { copies: 3, sent: 3, delivered: 0, refused: 0, unclear: 3 },
    },
    {
      name: 'a marked variant made up as served with other content (never proof)',
      o: { variant: variant({ status: 200, bodySha256: 'digest-b', unavailable: true }) },
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'a marked control made up as paid, variant served with other content (never proof)',
      o: { control: paid({ unavailable: true }), variant: variant({ status: 200, bodySha256: 'digest-b' }) },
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
      expect(run({ variant: { ...variant(), unavailable } }).note).toBe('input-invalid');
    }
  });
});

describe('X402-03.query-variants: input and result', () => {
  const throwing = Object.defineProperty({ ...BASE, control: paid(), variant: variant() }, 'baseline', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  it.each([
    { name: 'not an object', input: null },
    { name: 'a paid summary missing a field', input: { ...BASE, baseline: { paid: true }, control: paid() } },
    { name: 'status as a string', input: { ...BASE, baseline: paid(), control: paid({ status: '200' as never }) } },
    { name: 'a throwing getter', input: throwing },
    { name: 'a wrong-shaped variant', input: { ...BASE, baseline: paid(), control: paid(), variant: { sent: 'yes' } } },
  ])('input with $name: could-not-verify (input-invalid), no throw', ({ input }) => {
    const r = judgeQueryVariant(input as never);
    expect([r.checkId, r.subCheckId, r.verifiedBy, r.outcome, r.note]).toEqual([
      'X402-03',
      'X402-03.query-variants',
      'run',
      'could-not-verify',
      'input-invalid',
    ]);
    expect(r.counts).toEqual(ZERO);
  });

  it('input-invalid keeps a valid version and label, and drops invalid ones (version 0, label null)', () => {
    const kept = judgeQueryVariant({
      checkVersion: 5,
      settlementPath: 'own-relayer',
      baseline: null,
      control: paid(),
      variant: null,
    });
    expect([kept.checkVersion, kept.settlementPath, kept.note]).toEqual([5, 'own-relayer', 'input-invalid']);
    const dropped = judgeQueryVariant({
      checkVersion: 0,
      settlementPath: 'Own-Relayer',
      baseline: paid(),
      control: paid(),
      variant: variant(),
    });
    expect([dropped.checkVersion, dropped.settlementPath, dropped.note]).toEqual([0, null, 'input-invalid']);
  });

  it('each label is carried through, and every result and its counts are frozen', () => {
    for (const label of LIVE_SETTLEMENT_PATHS) {
      for (const r of [
        judgeQueryVariant({
          checkVersion: 1,
          settlementPath: label,
          baseline: paid(),
          control: paid(),
          variant: variant(),
        }),
        judgeQueryVariant({ checkVersion: 1, settlementPath: label, baseline: 'x', control: paid(), variant: null }),
      ]) {
        expect(r.settlementPath).toBe(label);
        expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
      }
    }
  });
});
