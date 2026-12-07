// The X402-01 verdicts, table by table, from copy summaries made here: no request, no key, no file.
import { OUTCOMES } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import {
  type CopySummary,
  judgeBurst,
  judgeLateReplay,
  LIVE_OUTCOMES,
  LIVE_SETTLEMENT_PATHS,
  type LiveResult,
} from '../src/live-x402-01.js';
import { SETTLEMENT_PATHS } from '../src/pay.js';

const copy = (o: Partial<CopySummary> = {}): CopySummary => ({
  wave: 'first',
  sent: true,
  code: null,
  status: 402,
  paid: false,
  ...o,
});
const delivered = (o: Partial<CopySummary> = {}) => copy({ status: 200, paid: true, ...o });
const refused = (n: number) => Array.from({ length: n }, () => copy());
const failed = (n: number) => Array.from({ length: n }, () => copy({ status: null, code: 'request-failed' }));
const unsent = (n: number) =>
  Array.from({ length: n }, () => copy({ sent: false, status: null, code: 'path-invalid' }));
const later = (o: Partial<CopySummary> = {}) => copy({ wave: 'later', ...o });

const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const shapeOf = (r: LiveResult, subCheckId: string) => {
  expect([r.checkId, r.subCheckId, r.checkVersion, r.verifiedBy]).toEqual(['X402-01', subCheckId, 1, 'run']);
};

describe('X402-01 verdicts: the copied lists', () => {
  it('outcome words equal the registry OUTCOMES; settlement labels equal SETTLEMENT_PATHS', () => {
    expect([...LIVE_OUTCOMES]).toEqual([...OUTCOMES]);
    expect([...LIVE_SETTLEMENT_PATHS]).toEqual([...SETTLEMENT_PATHS]);
  });
});

describe('X402-01.burst', () => {
  it.each([
    {
      name: '1 delivered + 9×402',
      copies: [delivered(), ...refused(9)],
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 10, sent: 10, delivered: 1, refused: 9, unclear: 0 },
    },
    {
      name: '2 delivered + 8×402',
      copies: [delivered(), delivered(), ...refused(8)],
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 10, sent: 10, delivered: 2, refused: 8, unclear: 0 },
    },
    {
      name: '2 delivered + 8 failed',
      copies: [delivered(), delivered(), ...failed(8)],
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 10, sent: 10, delivered: 2, refused: 0, unclear: 8 },
    },
    {
      name: '1 delivered + 8×402 + 1 failed',
      copies: [delivered(), ...refused(8), ...failed(1)],
      outcome: 'could-not-verify',
      note: 'copies-unclear',
      counts: { copies: 10, sent: 10, delivered: 1, refused: 8, unclear: 1 },
    },
    {
      name: '0 delivered, 10×402',
      copies: refused(10),
      outcome: 'could-not-verify',
      note: 'no-delivery',
      counts: { copies: 10, sent: 10, delivered: 0, refused: 10, unclear: 0 },
    },
    {
      name: '10 unsent',
      copies: unsent(10),
      outcome: 'could-not-verify',
      note: 'no-delivery',
      counts: { copies: 10, sent: 0, delivered: 0, refused: 0, unclear: 10 },
    },
    {
      name: '1 delivered + 8×402 + 1 status null',
      copies: [delivered(), ...refused(8), copy({ status: null })],
      outcome: 'could-not-verify',
      note: 'copies-unclear',
      counts: { copies: 10, sent: 10, delivered: 1, refused: 8, unclear: 1 },
    },
    {
      name: '1 delivered + 9×402, later copies ignored',
      copies: [delivered(), ...refused(9), later({ status: 200, paid: true })],
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 10, sent: 10, delivered: 1, refused: 9, unclear: 0 },
    },
  ])('burst $name: $outcome ($note)', ({ copies, outcome, note, counts }) => {
    const r = judgeBurst({ ...BASE, copies });
    shapeOf(r, 'X402-01.burst');
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    expect(r.counts).toEqual(counts);
  });
});

describe('X402-01.late-replay', () => {
  it.each([
    {
      name: 'later 402',
      copies: [delivered(), later()],
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
    },
    {
      name: 'later 200',
      copies: [delivered(), later({ status: 200, paid: true })],
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'first not paid',
      copies: [copy({ status: 200, paid: false, code: 'no-settlement-receipt' }), later()],
      outcome: 'could-not-verify',
      note: 'first-not-paid',
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
    },
    {
      name: 'later skipped',
      copies: [delivered(), later({ sent: false, status: null, code: 'later-skipped' })],
      outcome: 'could-not-verify',
      note: 'later-not-sent',
      counts: { copies: 2, sent: 1, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'later missing',
      copies: [delivered()],
      outcome: 'could-not-verify',
      note: 'later-not-sent',
      counts: { copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 },
    },
    {
      name: 'later 500',
      copies: [delivered(), later({ status: 500, code: 'unexpected-status' })],
      outcome: 'could-not-verify',
      note: 'later-unclear',
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
  ])('late replay $name: $outcome ($note)', ({ copies, outcome, note, counts }) => {
    const r = judgeLateReplay({ ...BASE, copies });
    shapeOf(r, 'X402-01.late-replay');
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    expect(r.counts).toEqual(counts);
  });
});

describe('X402-01: marked copies (the seller said its payment service gave no usable answer)', () => {
  const marked = (o: Partial<CopySummary> = {}) => copy({ unavailable: true, ...o });
  const OUTAGE = ['could-not-verify', 'facilitator-unavailable'];
  it.each([
    {
      name: 'burst, 1 delivered + 8×402 + 1 marked',
      judge: judgeBurst,
      copies: [delivered(), ...refused(8), marked()],
      want: OUTAGE,
      counts: { copies: 10, sent: 10, delivered: 1, refused: 8, unclear: 1 },
    },
    {
      name: 'burst, all 10 marked',
      judge: judgeBurst,
      copies: Array.from({ length: 10 }, () => marked()),
      want: OUTAGE,
      counts: { copies: 10, sent: 10, delivered: 0, refused: 0, unclear: 10 },
    },
    {
      name: 'burst, 1 delivered + 1 marked + 8 failed (the note replaces copies-unclear)',
      judge: judgeBurst,
      copies: [delivered(), marked(), ...failed(8)],
      want: OUTAGE,
      counts: { copies: 10, sent: 10, delivered: 1, refused: 0, unclear: 9 },
    },
    {
      name: 'burst, 2 delivered + 8 marked',
      judge: judgeBurst,
      copies: [delivered(), delivered(), ...Array.from({ length: 8 }, () => marked())],
      want: ['found-a-problem', null],
      counts: { copies: 10, sent: 10, delivered: 2, refused: 0, unclear: 8 },
    },
    {
      name: 'burst, 1 delivered + a marked copy made up as a 200 (never proof)',
      judge: judgeBurst,
      copies: [delivered(), marked({ status: 200, paid: true })],
      want: OUTAGE,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'late replay, later marked',
      judge: judgeLateReplay,
      copies: [delivered(), later({ unavailable: true })],
      want: OUTAGE,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'late replay, the only paid copy sent is marked, later skipped',
      judge: judgeLateReplay,
      copies: [marked(), later({ sent: false, status: null, code: 'later-skipped' })],
      want: OUTAGE,
      counts: { copies: 2, sent: 1, delivered: 0, refused: 0, unclear: 2 },
    },
    {
      name: 'late replay, one later marked and the next served',
      judge: judgeLateReplay,
      copies: [delivered(), later({ unavailable: true }), later({ status: 200, paid: true })],
      want: ['found-a-problem', null],
      counts: { copies: 3, sent: 3, delivered: 2, refused: 0, unclear: 1 },
    },
    {
      name: 'late replay, a marked first copy made up as paid (never proof)',
      judge: judgeLateReplay,
      copies: [marked({ status: 200, paid: true }), later({ status: 200, paid: true })],
      want: OUTAGE,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
  ])('$name: $want', ({ judge, copies, want, counts }) => {
    const r = judge({ ...BASE, copies });
    expect([r.outcome, r.note]).toEqual(want);
    expect(r.counts).toEqual(counts);
    expect(r.counts.delivered + r.counts.refused + r.counts.unclear).toBe(r.counts.copies);
  });

  it('a flag that is anything but true is input-invalid', () => {
    for (const unavailable of [false, 'yes', 1, null]) {
      const copies = [delivered(), { ...later(), unavailable }];
      expect([judgeBurst({ ...BASE, copies }).note, judgeLateReplay({ ...BASE, copies }).note]).toEqual([
        'input-invalid',
        'input-invalid',
      ]);
    }
  });
});

describe('X402-01 verdicts: input and result', () => {
  const throwing = Object.defineProperty({ ...BASE }, 'copies', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  it.each([
    { name: 'copies not an array', input: { ...BASE, copies: 'x' } },
    { name: 'a copy missing a field', input: { ...BASE, copies: [{ wave: 'first', sent: true, status: 200 }] } },
    { name: 'status as a string', input: { ...BASE, copies: [copy({ status: '200' as never })] } },
    { name: 'not an object', input: null },
    { name: 'a getter that throws', input: throwing },
  ])('input with $name: could-not-verify (input-invalid), no throw', ({ input }) => {
    for (const [judge, sub] of [
      [judgeBurst, 'X402-01.burst'],
      [judgeLateReplay, 'X402-01.late-replay'],
    ] as const) {
      const r = judge(input as never);
      expect([r.checkId, r.subCheckId, r.verifiedBy, r.outcome, r.note]).toEqual([
        'X402-01',
        sub,
        'run',
        'could-not-verify',
        'input-invalid',
      ]);
      expect(r.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
    }
  });

  it('input-invalid keeps a valid version and label, and drops invalid ones (version 0, label null)', () => {
    const kept = judgeBurst({ checkVersion: 3, settlementPath: 'own-relayer', copies: 'x' });
    expect([kept.checkVersion, kept.settlementPath]).toEqual([3, 'own-relayer']);
    const dropped = judgeBurst({ checkVersion: 0, settlementPath: 'Own-Relayer', copies: [] });
    expect([dropped.checkVersion, dropped.settlementPath, dropped.note]).toEqual([0, null, 'input-invalid']);
  });

  it('each label is carried through, and every result and its counts are frozen', () => {
    for (const label of LIVE_SETTLEMENT_PATHS) {
      for (const r of [
        judgeBurst({ checkVersion: 1, settlementPath: label, copies: [delivered(), ...refused(9)] }),
        judgeLateReplay({ checkVersion: 1, settlementPath: label, copies: [delivered(), later()] }),
        judgeBurst({ checkVersion: 1, settlementPath: label, copies: 'x' }),
      ]) {
        expect(r.settlementPath).toBe(label);
        expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
      }
    }
  });
});
