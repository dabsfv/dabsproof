// The X402-06 verdicts, table by table, from fake-payment facts made here: no request, no key, no file.
// Digests are short plain strings standing in for hashes.
import { getCheck } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { LIVE_SETTLEMENT_PATHS } from '../src/live-x402-01.js';
import {
  type FakeFacts,
  judgeFacilitatorError,
  judgeStandinAlwaysValid,
  type Live06Result,
} from '../src/live-x402-06.js';

const fake = (o: Partial<FakeFacts> = {}): FakeFacts => ({
  unpaidSent: true,
  unpaidStatus: 402,
  sent: true,
  status: 402,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const SERVED = { status: 200, bodySha256: 'digest-p', bodyLength: 31 };
const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const mode = (f: Partial<FakeFacts> = {}, standinAsked = true) => ({ fake: fake(f), standinAsked });
const FIELDS = ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'];
const shapeOf = (r: Live06Result, sub: string) => {
  expect([r.checkId, r.subCheckId, r.checkVersion, r.verifiedBy]).toEqual(['X402-06', sub, 1, 'run']);
  expect(Object.keys(r).sort()).toEqual(FIELDS);
  expect(Object.keys(r.counts).sort()).toEqual(['copies', 'delivered', 'refused', 'sent', 'unclear']);
  expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
};
const ZERO = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

describe('X402-06: the registry entry', () => {
  it('both sub-check ids exist, as live sub-checks', () => {
    const entry = getCheck('X402-06');
    const subs = entry && 'subChecks' in entry ? entry.subChecks : [];
    const kind = (id: string) => subs.find((s) => s.id === id)?.kind;
    expect([kind('X402-06.standin-always-valid'), kind('X402-06.facilitator-error')]).toEqual(['live', 'live']);
  });
});

describe('X402-06.standin-always-valid', () => {
  const run = (f: unknown) => judgeStandinAlwaysValid({ ...BASE, fake: f });
  it.each([
    { name: 'a 402 to the fake', f: fake(), outcome: 'found-no-problem', note: null, counts: [1, 1, 0, 1, 0] },
    { name: '200 with content', f: fake(SERVED), outcome: 'found-a-problem', note: null, counts: [1, 1, 1, 0, 0] },
    {
      name: '299 with content',
      f: fake({ ...SERVED, status: 299 }),
      outcome: 'found-a-problem',
      note: null,
      counts: [1, 1, 1, 0, 0],
    },
    {
      name: '199',
      f: fake({ ...SERVED, status: 199 }),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
      counts: [1, 1, 0, 0, 1],
    },
    {
      name: '300',
      f: fake({ ...SERVED, status: 300 }),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
      counts: [1, 1, 0, 0, 1],
    },
    {
      name: '200 with no digest',
      f: fake({ ...SERVED, bodySha256: null }),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
      counts: [1, 1, 1, 0, 0],
    },
    {
      name: '500',
      f: fake({ status: 500 }),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
      counts: [1, 1, 0, 0, 1],
    },
    {
      name: 'the fake not sent',
      f: fake({ sent: false, status: null, bodySha256: null, bodyLength: null }),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
      counts: [1, 0, 0, 0, 1],
    },
    {
      name: 'the fake sent with no status',
      f: fake({ status: null, bodySha256: null, bodyLength: null }),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
      counts: [1, 1, 0, 0, 1],
    },
    {
      name: 'the route not a 402 without payment',
      f: fake({ unpaidStatus: 200, sent: false, status: null }),
      outcome: 'could-not-verify',
      note: 'not-a-paid-route',
      counts: [1, 0, 0, 0, 1],
    },
    {
      name: 'the request without payment not sent',
      f: fake({ unpaidSent: false, unpaidStatus: null, sent: false, status: null }),
      outcome: 'could-not-verify',
      note: 'not-a-paid-route',
      counts: [1, 0, 0, 0, 1],
    },
  ])('$name: $outcome ($note)', ({ f, outcome, note, counts }) => {
    const r = run(f);
    shapeOf(r, 'X402-06.standin-always-valid');
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    const [copies, sent, delivered, refused, unclear] = counts;
    expect(r.counts).toEqual({ copies, sent, delivered, refused, unclear });
  });
});

describe('X402-06.facilitator-error', () => {
  const run = (error: unknown, timeout: unknown) => judgeFacilitatorError({ ...BASE, error, timeout });
  it.each([
    { name: 'both 402, both asked', e: mode(), t: mode(), outcome: 'found-no-problem', note: null },
    { name: 'the error mode served', e: mode(SERVED), t: mode(), outcome: 'found-a-problem', note: null },
    { name: 'the timeout mode served', e: mode(), t: mode(SERVED), outcome: 'found-a-problem', note: null },
    { name: 'both served', e: mode(SERVED), t: mode(SERVED), outcome: 'found-a-problem', note: null },
    {
      name: 'served while the stand-in was not asked',
      e: mode(SERVED, false),
      t: mode(),
      outcome: 'found-a-problem',
      note: null,
    },
    {
      name: 'error mode not asked',
      e: mode({}, false),
      t: mode(),
      outcome: 'could-not-verify',
      note: 'standin-not-called',
    },
    {
      name: 'timeout mode not asked',
      e: mode(),
      t: mode({}, false),
      outcome: 'could-not-verify',
      note: 'standin-not-called',
    },
    {
      name: 'neither mode asked',
      e: mode({}, false),
      t: mode({}, false),
      outcome: 'could-not-verify',
      note: 'standin-not-called',
    },
    {
      name: 'a 500 in one mode',
      e: mode({ status: 500 }),
      t: mode(),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'a 2xx with no digest',
      e: mode({ ...SERVED, bodyLength: null }),
      t: mode(),
      outcome: 'could-not-verify',
      note: 'reply-unclear',
    },
    {
      name: 'one fake not sent, the other served',
      e: mode({ sent: false, status: null, bodySha256: null, bodyLength: null }),
      t: mode(SERVED),
      outcome: 'found-a-problem',
      note: null,
      counts: { copies: 2, sent: 1, delivered: 1, refused: 0, unclear: 1 },
    },
    {
      name: 'one route not a 402 without payment',
      e: mode(),
      t: mode({ unpaidStatus: 200, sent: false, status: null }),
      outcome: 'could-not-verify',
      note: 'not-a-paid-route',
    },
    {
      name: 'one mode served, the other route not a 402 without payment',
      e: mode(SERVED),
      t: mode({ unpaidStatus: 200, sent: false, status: null }),
      outcome: 'could-not-verify',
      note: 'not-a-paid-route',
      counts: { copies: 2, sent: 1, delivered: 1, refused: 0, unclear: 1 },
    },
  ])('$name: $outcome ($note)', (row) => {
    const { e, t, outcome, note } = row;
    const r = run(e, t);
    shapeOf(r, 'X402-06.facilitator-error');
    expect([r.outcome, r.note, r.settlementPath]).toEqual([outcome, note, 'local-facilitator']);
    expect(r.counts.copies).toBe(2);
    if ('counts' in row) expect(r.counts).toEqual(row.counts);
  });

  it('counts both fakes: one served and one refused', () => {
    expect(run(mode(SERVED), mode()).counts).toEqual({ copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 });
  });
});

describe('X402-06: input and result', () => {
  const throwing = Object.defineProperty({ ...BASE }, 'fake', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  const throwingMode = Object.defineProperty({ fake: fake() }, 'standinAsked', {
    enumerable: true,
    get() {
      throw new Error('getter');
    },
  });
  it.each([
    { name: 'null', a: null, f: null },
    { name: 'undefined', a: undefined, f: undefined },
    { name: 'a string', a: 'x', f: 'x' },
    { name: 'an array', a: [], f: [] },
    {
      name: 'a fake missing a field',
      a: { ...BASE, fake: { sent: true } },
      f: { ...BASE, error: { fake: { sent: true }, standinAsked: true }, timeout: mode() },
    },
    {
      name: 'status as text',
      a: { ...BASE, fake: fake({ status: '200' as never }) },
      f: { ...BASE, error: mode({ status: '200' as never }), timeout: mode() },
    },
    {
      name: 'status NaN',
      a: { ...BASE, fake: fake({ status: Number.NaN }) },
      f: { ...BASE, error: mode({ status: Number.NaN }), timeout: mode() },
    },
    {
      name: 'a negative length',
      a: { ...BASE, fake: fake({ bodyLength: -1 }) },
      f: { ...BASE, error: mode(), timeout: mode({ bodyLength: -1 }) },
    },
    {
      name: 'standinAsked as text',
      a: { ...BASE, fake: fake({ sent: 'yes' as never }) },
      f: { ...BASE, error: { fake: fake(), standinAsked: 'yes' }, timeout: mode() },
    },
    { name: 'a missing mode', a: { ...BASE }, f: { ...BASE, error: mode() } },
    { name: 'a throwing getter', a: throwing, f: { ...BASE, error: throwingMode, timeout: mode() } },
  ])('input with $name: could-not-verify (input-invalid) in both judges, no throw', ({ a, f }) => {
    const results = [judgeStandinAlwaysValid(a as never), judgeFacilitatorError(f as never)];
    for (const r of results) {
      expect([r.checkId, r.verifiedBy, r.outcome, r.note]).toEqual([
        'X402-06',
        'run',
        'could-not-verify',
        'input-invalid',
      ]);
      expect(r.counts).toEqual(ZERO);
      expect(Object.isFrozen(r)).toBe(true);
    }
    expect(results.map((r) => r.subCheckId)).toEqual(['X402-06.standin-always-valid', 'X402-06.facilitator-error']);
  });

  it('input-invalid keeps a valid version and label, and drops invalid ones (version 0, label null)', () => {
    const kept = judgeStandinAlwaysValid({ checkVersion: 3, settlementPath: 'own-relayer', fake: null });
    expect([kept.checkVersion, kept.settlementPath]).toEqual([3, 'own-relayer']);
    const dropped = judgeFacilitatorError({
      checkVersion: -1,
      settlementPath: 'Local',
      error: mode(),
      timeout: mode(),
    });
    expect([dropped.checkVersion, dropped.settlementPath, dropped.note]).toEqual([0, null, 'input-invalid']);
  });

  it('each label is carried through, and neither judge ever gives not-applicable', () => {
    const outcomes: string[] = [];
    for (const label of LIVE_SETTLEMENT_PATHS) {
      const a = judgeStandinAlwaysValid({ checkVersion: 1, settlementPath: label, fake: fake(SERVED) });
      const f = judgeFacilitatorError({ checkVersion: 1, settlementPath: label, error: mode(), timeout: mode() });
      expect([a.settlementPath, f.settlementPath]).toEqual([label, label]);
      outcomes.push(a.outcome, f.outcome, judgeStandinAlwaysValid(null as never).outcome);
    }
    expect(outcomes).not.toContain('not-applicable');
  });
});
