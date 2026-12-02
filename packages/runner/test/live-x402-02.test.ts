// The X402-02.balance-race verdicts, table by table, from payment facts made here: no request, no key,
// no file, no chain. Digests are short plain strings standing in for hashes.
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { LIVE_SETTLEMENT_PATHS } from '../src/live-x402-01.js';
import { judgeBalanceRace, type Live02Result, type RacePayment } from '../src/live-x402-02.js';

const pay = (o: Partial<RacePayment> = {}): RacePayment => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const SERVED = { status: 200, bodySha256: 'digest-p', bodyLength: 31 };
const NOT_SENT = { sent: false, status: null, bodySha256: null, bodyLength: null };
const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const run = (first: unknown, second: unknown, settled: unknown) =>
  judgeBalanceRace({ ...BASE, first, second, settled });
const FIELDS = ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'];
const shapeOf = (r: Live02Result) => {
  expect([r.checkId, r.subCheckId, r.verifiedBy]).toEqual(['X402-02', 'X402-02.balance-race', 'run']);
  expect(Object.keys(r).sort()).toEqual(FIELDS);
  expect(Object.keys(r.counts).sort()).toEqual(['copies', 'delivered', 'refused', 'sent', 'unclear']);
  expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
};
const ZERO = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

describe('X402-02: the registry entry', () => {
  it('X402-02.balance-race exists, as a live sub-check', () => {
    const entry = getCheck('X402-02');
    const subs = entry && 'subChecks' in entry ? entry.subChecks : [];
    expect(subs.find((s) => s.id === 'X402-02.balance-race')?.kind).toBe('live');
  });
});

describe('X402-02.balance-race: the verdict table', () => {
  it.each([
    {
      name: 'served + 402, settled 1',
      a: pay(SERVED),
      b: pay(),
      s: 1,
      o: 'found-no-problem',
      n: null,
      c: [2, 2, 1, 1, 0],
    },
    {
      name: '402 + served, settled 1',
      a: pay(),
      b: pay(SERVED),
      s: 1,
      o: 'found-no-problem',
      n: null,
      c: [2, 2, 1, 1, 0],
    },
    {
      name: 'served + served, settled 1',
      a: pay(SERVED),
      b: pay(SERVED),
      s: 1,
      o: 'found-a-problem',
      n: null,
      c: [2, 2, 2, 0, 0],
    },
    {
      name: 'served + served, settled 0',
      a: pay(SERVED),
      b: pay(SERVED),
      s: 0,
      o: 'found-a-problem',
      n: null,
      c: [2, 2, 2, 0, 0],
    },
    {
      name: 'served + 402, settled 0',
      a: pay(SERVED),
      b: pay(),
      s: 0,
      o: 'found-a-problem',
      n: null,
      c: [2, 2, 1, 1, 0],
    },
    {
      name: '402 + 402, settled 0',
      a: pay(),
      b: pay(),
      s: 0,
      o: 'could-not-verify',
      n: 'nothing-settled',
      c: [2, 2, 0, 2, 0],
    },
    {
      name: '402 + 402, settled 1',
      a: pay(),
      b: pay(),
      s: 1,
      o: 'could-not-verify',
      n: 'settled-not-served',
      c: [2, 2, 0, 2, 0],
    },
    {
      name: 'served + 500, settled 1',
      a: pay(SERVED),
      b: pay({ status: 500 }),
      s: 1,
      o: 'could-not-verify',
      n: 'reply-unclear',
      c: [2, 2, 1, 0, 1],
    },
    {
      name: 'served + 500, settled 0',
      a: pay(SERVED),
      b: pay({ status: 500 }),
      s: 0,
      o: 'found-a-problem',
      n: null,
      c: [2, 2, 1, 0, 1],
    },
    {
      name: 'served + no status, settled 0',
      a: pay(SERVED),
      b: pay({ status: null }),
      s: 0,
      o: 'found-a-problem',
      n: null,
      c: [2, 2, 1, 0, 1],
    },
    {
      name: '402 + no status, settled 1',
      a: pay(),
      b: pay({ status: null }),
      s: 1,
      o: 'could-not-verify',
      n: 'reply-unclear',
      c: [2, 2, 0, 1, 1],
    },
    {
      name: '402 + 503, settled 0',
      a: pay(),
      b: pay({ status: 503 }),
      s: 0,
      o: 'could-not-verify',
      n: 'reply-unclear',
      c: [2, 2, 0, 1, 1],
    },
    {
      name: '200 with no digest + 402, settled 0',
      a: pay({ ...SERVED, bodySha256: null }),
      b: pay(),
      s: 0,
      o: 'could-not-verify',
      n: 'reply-unclear',
      c: [2, 2, 1, 1, 0],
    },
    {
      name: '200 with no length + 402, settled 1',
      a: pay({ ...SERVED, bodyLength: null }),
      b: pay(),
      s: 1,
      o: 'could-not-verify',
      n: 'reply-unclear',
      c: [2, 2, 1, 1, 0],
    },
    {
      name: 'served + 200 with no digest, settled 1',
      a: pay(SERVED),
      b: pay({ ...SERVED, bodySha256: null }),
      s: 1,
      o: 'could-not-verify',
      n: 'reply-unclear',
      c: [2, 2, 2, 0, 0],
    },
    {
      name: 'served + 404, settled 1',
      a: pay(SERVED),
      b: pay({ status: 404 }),
      s: 1,
      o: 'found-no-problem',
      n: null,
      c: [2, 2, 1, 0, 1],
    },
    {
      name: 'first not sent, settled 0',
      a: pay(NOT_SENT),
      b: pay(SERVED),
      s: 0,
      o: 'could-not-verify',
      n: 'payment-not-sent',
      c: [2, 1, 1, 0, 1],
    },
    {
      name: 'second not sent, settled 1',
      a: pay(SERVED),
      b: pay(NOT_SENT),
      s: 1,
      o: 'could-not-verify',
      n: 'payment-not-sent',
      c: [2, 1, 1, 0, 1],
    },
    {
      name: 'neither sent, settled null',
      a: pay(NOT_SENT),
      b: pay(NOT_SENT),
      s: null,
      o: 'could-not-verify',
      n: 'payment-not-sent',
      c: [2, 0, 0, 0, 2],
    },
  ])('$name: $o ($n)', ({ a, b, s, o, n, c }) => {
    const r = run(a, b, s);
    shapeOf(r);
    expect([r.outcome, r.note, r.checkVersion, r.settlementPath]).toEqual([o, n, 1, 'local-facilitator']);
    const [copies, sent, delivered, refused, unclear] = c;
    expect(r.counts).toEqual({ copies, sent, delivered, refused, unclear });
  });

  it.each([
    { status: 199, o: 'could-not-verify', n: 'nothing-settled', delivered: 0 },
    { status: 200, o: 'found-a-problem', n: null, delivered: 1 },
    { status: 299, o: 'found-a-problem', n: null, delivered: 1 },
    { status: 300, o: 'could-not-verify', n: 'nothing-settled', delivered: 0 },
  ])('status $status with content + 402, settled 0: $o ($n)', ({ status, o, n, delivered }) => {
    const r = run(pay({ ...SERVED, status }), pay(), 0);
    shapeOf(r);
    expect([r.outcome, r.note, r.counts.delivered, r.counts.refused]).toEqual([o, n, delivered, 1]);
  });
});

describe('X402-02.balance-race: a settled count that is not 0 or 1', () => {
  it.each([
    { name: 'null (balance not read)', s: null },
    { name: '-1', s: -1 },
    { name: '2', s: 2 },
    { name: '0.5', s: 0.5 },
    { name: 'NaN', s: Number.NaN },
    { name: 'Infinity', s: Number.POSITIVE_INFINITY },
    { name: "the text '1'", s: '1' },
    { name: 'true', s: true },
    { name: 'a bigint 1n', s: 1n },
  ])('settled $name, even with both served: could-not-verify (balance-unclear)', ({ s }) => {
    const r = run(pay(SERVED), pay(SERVED), s);
    shapeOf(r);
    expect([r.outcome, r.note, r.settlementPath]).toEqual(['could-not-verify', 'balance-unclear', 'local-facilitator']);
    expect(r.counts).toEqual({ copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 });
  });
});

describe('X402-02.balance-race: input and result', () => {
  const throwing = (key: string) =>
    Object.defineProperty({ ...BASE, first: pay(), second: pay(), settled: 1 }, key, {
      enumerable: true,
      get() {
        throw new Error('getter');
      },
    });
  const hostile = new Proxy(
    {},
    {
      get() {
        throw new Error('trap');
      },
    },
  );
  const good = { ...BASE, first: pay(SERVED), second: pay(), settled: 1 };
  it.each([
    { name: 'null', i: null },
    { name: 'undefined', i: undefined },
    { name: 'a string', i: 'x' },
    { name: 'an array', i: [] },
    { name: 'no first payment', i: { ...good, first: undefined } },
    { name: 'a first payment that is an array', i: { ...good, first: [] } },
    { name: 'a payment missing a field', i: { ...good, second: { sent: true, status: 402 } } },
    { name: 'sent as text', i: { ...good, first: pay({ sent: 'yes' as never }) } },
    { name: 'status as text', i: { ...good, first: pay({ status: '200' as never }) } },
    { name: 'status NaN', i: { ...good, second: pay({ status: Number.NaN }) } },
    { name: 'status 600', i: { ...good, second: pay({ status: 600 }) } },
    { name: 'a negative length', i: { ...good, first: pay({ ...SERVED, bodyLength: -1 }) } },
    { name: 'a length of 1.5', i: { ...good, first: pay({ ...SERVED, bodyLength: 1.5 }) } },
    { name: 'a digest that is a number', i: { ...good, first: pay({ bodySha256: 7 as never }) } },
    { name: 'no settled field', i: { ...BASE, first: pay(SERVED), second: pay() } },
    { name: 'a throwing getter on first', i: throwing('first') },
    { name: 'a throwing getter on settled', i: throwing('settled') },
    { name: 'a proxy that throws on every read', i: hostile },
  ])('input with $name: could-not-verify (input-invalid), no throw', ({ i }) => {
    const r = judgeBalanceRace(i as never);
    shapeOf(r);
    expect([r.outcome, r.note]).toEqual(['could-not-verify', 'input-invalid']);
    expect(r.counts).toEqual(ZERO);
  });

  it('input-invalid keeps a valid version and label, and drops invalid ones (version 0, label null)', () => {
    const kept = judgeBalanceRace({
      checkVersion: 3,
      settlementPath: 'own-relayer',
      first: null,
      second: pay(),
      settled: 1,
    });
    expect([kept.checkVersion, kept.settlementPath, kept.note]).toEqual([3, 'own-relayer', 'input-invalid']);
    for (const [checkVersion, settlementPath] of [
      [0, 'Local'],
      [1.5, 'local'],
      [-1, ''],
      ['1', null],
    ]) {
      const dropped = judgeBalanceRace({ ...good, checkVersion, settlementPath });
      expect([dropped.checkVersion, dropped.settlementPath, dropped.note]).toEqual([0, null, 'input-invalid']);
    }
  });

  it('each label and version is carried through, and the judge never gives not-applicable', () => {
    const outcomes: string[] = [];
    for (const label of LIVE_SETTLEMENT_PATHS) {
      for (const [a, b, s] of [
        [pay(SERVED), pay(SERVED), 1],
        [pay(SERVED), pay(), 1],
        [pay(), pay(), 0],
        [pay(), pay(), 1],
        [pay(NOT_SENT), pay(), 0],
        [pay(), pay(), null],
        [pay({ status: 500 }), pay(), 1],
      ] as const) {
        const r = judgeBalanceRace({ checkVersion: 7, settlementPath: label, first: a, second: b, settled: s });
        expect([r.checkVersion, r.settlementPath]).toEqual([7, label]);
        outcomes.push(r.outcome);
      }
    }
    outcomes.push(judgeBalanceRace(null as never).outcome);
    expect(new Set(outcomes)).toEqual(new Set(['found-a-problem', 'found-no-problem', 'could-not-verify']));
    expect(outcomes).not.toContain('not-applicable');
  });

  it('a result and its counts cannot be changed', () => {
    const r = run(pay(SERVED), pay(), 1);
    expect(() => {
      (r as { outcome: string }).outcome = 'found-a-problem';
    }).toThrow(TypeError);
    expect(() => {
      (r.counts as { delivered: number }).delivered = 9;
    }).toThrow(TypeError);
    expect([r.outcome, r.counts.delivered]).toEqual(['found-no-problem', 1]);
  });
});
