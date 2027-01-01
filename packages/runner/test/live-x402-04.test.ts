// The X402-04 verdicts, table by table, from request summaries made here: no request, no key, no file.
// Digests are short plain strings standing in for hashes.
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { LIVE_SETTLEMENT_PATHS } from '../src/live-x402-01.js';
import {
  cacheDirectives,
  cacheKind,
  judgePaidHeaders,
  judgeUnpaidAfterPaid,
  type Live04Result,
  type PaidSummary,
  parseCacheControl,
  type UnpaidSummary,
} from '../src/live-x402-04.js';

const paid = (o: Partial<PaidSummary> = {}): PaidSummary => ({
  paid: true,
  status: 200,
  cacheControl: 'private, no-store',
  bodySha256: 'digest-a',
  bodyLength: 31,
  ...o,
});
const unpaid = (o: Partial<UnpaidSummary> = {}): UnpaidSummary => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-b',
  bodyLength: 2,
  ...o,
});
const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const shapeOf = (r: Live04Result, subCheckId: string) => {
  expect([r.checkId, r.subCheckId, r.checkVersion, r.verifiedBy]).toEqual(['X402-04', subCheckId, 1, 'run']);
};
const ZERO = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

describe('X402-04 verdicts: the registry entry', () => {
  it('the two sub-check ids exist in the registry entry', () => {
    const entry = getCheck('X402-04');
    const ids = entry && 'subChecks' in entry ? entry.subChecks.map((s) => s.id) : [];
    expect(ids).toEqual(['X402-04.paid-headers', 'X402-04.unpaid-after-paid']);
  });
});

describe('X402-04.paid-headers', () => {
  const ONE_OK = { copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 };
  it.each([
    { name: 'no-store', cache: 'no-store', outcome: 'found-no-problem', note: null },
    { name: 'private', cache: 'private', outcome: 'found-no-problem', note: null },
    { name: '"Private, No-Store" (case)', cache: 'Private, No-Store', outcome: 'found-no-problem', note: null },
    { name: '"max-age=0, no-store"', cache: 'max-age=0, no-store', outcome: 'found-no-problem', note: null },
    { name: 'absent', cache: null, outcome: 'found-a-problem', note: null },
    { name: 'empty', cache: '', outcome: 'found-a-problem', note: null },
    { name: '"public, max-age=60"', cache: 'public, max-age=60', outcome: 'found-a-problem', note: null },
    { name: '"no-cache" alone', cache: 'no-cache', outcome: 'could-not-verify', note: 'cache-needs-review' },
    { name: '"no-cache, no-store"', cache: 'no-cache, no-store', outcome: 'found-no-problem', note: null },
    // Version 3: only a plain no-store or a plain private counts, and quoted arguments are read properly.
    { name: '"public, no-store"', cache: 'public, no-store', outcome: 'found-no-problem', note: null },
    {
      name: '"no-store, public, max-age=3600"',
      cache: 'no-store, public, max-age=3600',
      outcome: 'found-no-problem',
      note: null,
    },
    { name: '"private" on its own', cache: 'private', outcome: 'found-no-problem', note: null },
    { name: 'private="x-field" (qualified)', cache: 'private="x-field"', outcome: 'found-a-problem', note: null },
    { name: 'private=x-field (unquoted)', cache: 'private=x-field', outcome: 'found-a-problem', note: null },
    {
      name: 'private="a, b", max-age=60 (comma in quotes)',
      cache: 'private="a, b", max-age=60',
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'private="x-field", no-store',
      cache: 'private="x-field", no-store',
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'no-store="x" (an argument: needs review)',
      cache: 'no-store="x"',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'public, no-store=x (an argument: needs review)',
      cache: 'public, no-store=x',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'no-store="x", no-store (a plain no-store wins)',
      cache: 'no-store="x", no-store',
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'no-store="x", private (a plain private wins)',
      cache: 'no-store="x", private',
      outcome: 'found-no-problem',
      note: null,
    },
    {
      name: 'private="x-field", no-cache',
      cache: 'private="x-field", no-cache',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'no-cache="x" (qualified)',
      cache: 'no-cache="x"',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'no-cache="a, private, b" (private only inside quotes)',
      cache: 'no-cache="a, private, b"',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'public, no-cache="x, no-store, y" (no-store only inside quotes)',
      cache: 'public, no-cache="x, no-store, y"',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'an escaped quote keeps the quoted string open',
      cache: 'no-cache="a\\", no-store"',
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
    },
    {
      name: 'an unclosed quote hides the rest',
      cache: 'public, x="a, no-store',
      outcome: 'found-a-problem',
      note: null,
    },
    { name: '"public"', cache: 'public', outcome: 'found-a-problem', note: null },
    { name: '"max-age=0"', cache: 'max-age=0', outcome: 'found-a-problem', note: null },
    { name: '"s-maxage=60"', cache: 's-maxage=60', outcome: 'found-a-problem', note: null },
  ])('paid-headers $name: $outcome', ({ cache, outcome, note }) => {
    const r = judgePaidHeaders({ ...BASE, paid: paid({ cacheControl: cache }) });
    shapeOf(r, 'X402-04.paid-headers');
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    expect(r.counts).toEqual(ONE_OK);
  });

  it.each([
    {
      name: 'first not paid',
      p: paid({ paid: false, status: 402 }),
      note: 'first-not-paid',
      counts: { copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 },
    },
    {
      name: 'status null',
      p: paid({ status: null, cacheControl: null, bodySha256: null, bodyLength: null }),
      note: 'no-reply',
      counts: { copies: 1, sent: 0, delivered: 0, refused: 0, unclear: 1 },
    },
  ])('paid-headers $name: could-not-verify ($note)', ({ p, note, counts }) => {
    const r = judgePaidHeaders({ ...BASE, paid: p });
    shapeOf(r, 'X402-04.paid-headers');
    expect([r.outcome, r.note]).toEqual(['could-not-verify', note]);
    expect(r.counts).toEqual(counts);
  });

  it('cacheDirectives: lower case, trimmed, name before "=", empty parts dropped', () => {
    expect(cacheDirectives(' Private , MAX-AGE=0,, No-Store ')).toEqual(['private', 'max-age', 'no-store']);
    expect(cacheDirectives('')).toEqual([]);
  });

  it('parseCacheControl: commas and "=" inside quotes do not split, and each directive says if it has an argument', () => {
    expect(parseCacheControl('Private="A, B", no-store, max-age=0')).toEqual([
      { name: 'private', hasArgument: true },
      { name: 'no-store', hasArgument: false },
      { name: 'max-age', hasArgument: true },
    ]);
    expect(parseCacheControl('no-cache="x=y, private", public')).toEqual([
      { name: 'no-cache', hasArgument: true },
      { name: 'public', hasArgument: false },
    ]);
    expect(parseCacheControl('private=, x="a\\"b, c"')).toEqual([
      { name: 'private', hasArgument: true },
      { name: 'x', hasArgument: true },
    ]);
    expect(parseCacheControl('x="open, no-store')).toEqual([{ name: 'x', hasArgument: true }]);
    expect(parseCacheControl(' , ,')).toEqual([]);
  });

  it.each([
    ['no-store', 'no-store'],
    ['private', 'private'],
    ['private, no-store', 'no-store'],
    ['private="x-field"', 'other'],
    ['private="x-field", no-cache', 'no-cache'],
    ['no-cache', 'no-cache'],
    ['no-cache="x"', 'no-cache'],
    ['no-store="x"', 'no-cache'],
    ['no-store="x", no-store', 'no-store'],
    ['public', 'other'],
    ['', 'other'],
  ])('cacheKind(%j) is %s', (value, kind) => {
    expect(cacheKind(value)).toBe(kind);
  });
});

describe('X402-04.unpaid-after-paid', () => {
  it.each([
    {
      name: 'unpaid 402',
      p: paid(),
      u: unpaid(),
      outcome: 'found-no-problem',
      note: null,
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
    },
    {
      name: 'unpaid 200, same digest and length',
      p: paid(),
      u: unpaid({ status: 200, bodySha256: 'digest-a', bodyLength: 31 }),
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'unpaid 200, different digest',
      p: paid(),
      u: unpaid({ status: 200, bodySha256: 'digest-c', bodyLength: 31 }),
      outcome: 'could-not-verify',
      note: 'unpaid-2xx-different',
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'unpaid 200, same digest, different length',
      p: paid(),
      u: unpaid({ status: 200, bodySha256: 'digest-a', bodyLength: 30 }),
      outcome: 'could-not-verify',
      note: 'unpaid-2xx-different',
      counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
    },
    {
      name: 'unpaid not sent',
      p: paid(),
      u: unpaid({ sent: false, status: null, bodySha256: null, bodyLength: null }),
      outcome: 'could-not-verify',
      note: 'unpaid-not-sent',
      counts: { copies: 2, sent: 1, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'unpaid missing',
      p: paid(),
      u: undefined,
      outcome: 'could-not-verify',
      note: 'unpaid-not-sent',
      counts: { copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 },
    },
    {
      name: 'unpaid 500',
      p: paid(),
      u: unpaid({ status: 500 }),
      outcome: 'could-not-verify',
      note: 'unpaid-unclear',
      counts: { copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'paid digest null',
      p: paid({ bodySha256: null }),
      u: unpaid(),
      outcome: 'could-not-verify',
      note: 'no-reply',
      counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
    },
    {
      name: 'first not paid',
      p: paid({ paid: false, status: 402 }),
      u: unpaid(),
      outcome: 'could-not-verify',
      note: 'first-not-paid',
      counts: { copies: 2, sent: 2, delivered: 0, refused: 2, unclear: 0 },
    },
  ])('unpaid-after-paid $name: $outcome', ({ p, u, outcome, note, counts }) => {
    const r = judgeUnpaidAfterPaid({ ...BASE, paid: p, unpaid: u });
    shapeOf(r, 'X402-04.unpaid-after-paid');
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    expect(r.counts).toEqual(counts);
  });
});

describe('X402-04: a marked paid request (the seller said its payment service gave no usable answer)', () => {
  it.each([
    { name: 'a marked 402', p: paid({ paid: false, status: 402, unavailable: true }) },
    {
      name: 'a marked request made up as paid, with no Cache-Control (never proof)',
      p: paid({ cacheControl: null, unavailable: true }),
    },
  ])('$name: paid-headers facilitator-unavailable, unpaid-after-paid first-not-paid, counted as unclear', ({ p }) => {
    const headers = judgePaidHeaders({ ...BASE, paid: p });
    expect([headers.outcome, headers.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
    expect(headers.counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 0, unclear: 1 });
    // The same content served without payment would be a problem after a paid request; not after a marked one.
    const served = unpaid({ status: 200, bodySha256: 'digest-a', bodyLength: 31 });
    const after = judgeUnpaidAfterPaid({ ...BASE, paid: p, unpaid: served });
    expect([after.outcome, after.note]).toEqual(['could-not-verify', 'first-not-paid']);
    expect(after.counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 });
  });

  it('a flag that is anything but true is input-invalid from both judges', () => {
    for (const unavailable of [false, 'yes', 1, null]) {
      const p = { ...paid(), unavailable };
      expect(judgePaidHeaders({ ...BASE, paid: p }).note).toBe('input-invalid');
      expect(judgeUnpaidAfterPaid({ ...BASE, paid: p, unpaid: unpaid() }).note).toBe('input-invalid');
    }
  });
});

describe('X402-04.unpaid-after-paid: a marked request without payment', () => {
  it('a marked 402 is facilitator-unavailable and counted as unclear, never a refusal', () => {
    const r = judgeUnpaidAfterPaid({ ...BASE, paid: paid(), unpaid: unpaid({ unavailable: true }) });
    shapeOf(r, 'X402-04.unpaid-after-paid');
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'facilitator-unavailable']);
    expect(r.counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 0, unclear: 1 });
  });
  it('what is known about the paid request still comes first', () => {
    const u = unpaid({ unavailable: true });
    const noteFor = (p: PaidSummary) => judgeUnpaidAfterPaid({ ...BASE, paid: p, unpaid: u }).note;
    expect([noteFor(paid({ paid: false, status: 402 })), noteFor(paid({ pending: true }))]).toEqual([
      'first-not-paid',
      'settlement-pending',
    ]);
  });
  it('a flag that is anything but true is input-invalid', () => {
    for (const unavailable of [false, 'yes', 1, null]) {
      const u = { ...unpaid(), unavailable };
      expect(judgeUnpaidAfterPaid({ ...BASE, paid: paid(), unpaid: u }).note).toBe('input-invalid');
    }
  });
});

describe('X402-04 verdicts: input and result', () => {
  const throwing = Object.defineProperty({ ...BASE, unpaid: unpaid() }, 'paid', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  it.each([
    { name: 'not an object', input: null },
    { name: 'paid missing a field', input: { ...BASE, paid: { paid: true, status: 200 }, unpaid: unpaid() } },
    { name: 'status as a string', input: { ...BASE, paid: paid({ status: '200' as never }), unpaid: unpaid() } },
    { name: 'a throwing getter', input: throwing },
  ])('input with $name: could-not-verify (input-invalid) from both, no throw', ({ input }) => {
    for (const [judge, sub] of [
      [judgePaidHeaders, 'X402-04.paid-headers'],
      [judgeUnpaidAfterPaid, 'X402-04.unpaid-after-paid'],
    ] as const) {
      const r = judge(input as never);
      expect([r.checkId, r.subCheckId, r.verifiedBy, r.outcome, r.note]).toEqual([
        'X402-04',
        sub,
        'run',
        'could-not-verify',
        'input-invalid',
      ]);
      expect(r.counts).toEqual(ZERO);
    }
  });

  it('an unpaid summary of the wrong shape is input-invalid for unpaid-after-paid', () => {
    const r = judgeUnpaidAfterPaid({ ...BASE, paid: paid(), unpaid: { sent: 'yes' } });
    expect([r.outcome, r.note, r.checkVersion, r.settlementPath]).toEqual([
      'could-not-verify',
      'input-invalid',
      1,
      'local-facilitator',
    ]);
  });

  it('input-invalid keeps a valid version and label, and drops invalid ones (version 0, label null)', () => {
    const kept = judgePaidHeaders({ checkVersion: 3, settlementPath: 'own-relayer', paid: null });
    expect([kept.checkVersion, kept.settlementPath]).toEqual([3, 'own-relayer']);
    const dropped = judgePaidHeaders({ checkVersion: 0, settlementPath: 'Own-Relayer', paid: paid() });
    expect([dropped.checkVersion, dropped.settlementPath, dropped.note]).toEqual([0, null, 'input-invalid']);
  });

  it('each label is carried through, and every result and its counts are frozen', () => {
    for (const label of LIVE_SETTLEMENT_PATHS) {
      for (const r of [
        judgePaidHeaders({ checkVersion: 1, settlementPath: label, paid: paid() }),
        judgeUnpaidAfterPaid({ checkVersion: 1, settlementPath: label, paid: paid(), unpaid: unpaid() }),
        judgeUnpaidAfterPaid({ checkVersion: 1, settlementPath: label, paid: 'x', unpaid: unpaid() }),
      ]) {
        expect(r.settlementPath).toBe(label);
        expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
      }
    }
  });
});

describe('X402-04.paid-headers: a header that came but was not kept', () => {
  it.each([
    {
      name: 'cacheUnreadable true',
      p: paid({ cacheUnreadable: true }),
      outcome: 'could-not-verify',
      note: 'cache-unreadable',
    },
    {
      name: 'cacheUnreadable true, cacheControl null',
      p: paid({ cacheUnreadable: true, cacheControl: null }),
      outcome: 'could-not-verify',
      note: 'cache-unreadable',
    },
    { name: 'cacheUnreadable false', p: paid({ cacheUnreadable: false }), outcome: 'found-no-problem', note: null },
    {
      name: 'cacheUnreadable false, cacheControl null',
      p: paid({ cacheUnreadable: false, cacheControl: null }),
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'cacheUnreadable absent, cacheControl null',
      p: paid({ cacheControl: null }),
      outcome: 'found-a-problem',
      note: null,
    },
  ])('$name: $outcome', ({ p, outcome, note }) => {
    const r = judgePaidHeaders({ ...BASE, paid: p });
    shapeOf(r, 'X402-04.paid-headers');
    expect([r.outcome, r.note]).toEqual([outcome, note]);
  });

  it('cacheUnreadable not a boolean: input-invalid from both judges', () => {
    const p = { ...paid(), cacheUnreadable: 'yes' };
    expect(judgePaidHeaders({ ...BASE, paid: p }).note).toBe('input-invalid');
    expect(judgeUnpaidAfterPaid({ ...BASE, paid: p, unpaid: unpaid() }).note).toBe('input-invalid');
  });
});
