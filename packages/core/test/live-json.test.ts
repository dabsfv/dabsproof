// The live report as JSON (added in format version 2). Documents come from buildLiveReportDocument with results
// written here by hand; nothing is run or sent.
import { describe, expect, it } from 'vitest';
import { buildLiveReportDocument, REPORT_JSON_VERSION } from '../src/report/document.js';
import { ReportJsonSchema, renderJson } from '../src/report/json.js';
import { LIVE_NOTE_TEXT, type LiveCheckResult } from '../src/results/live.js';

const counts = (copies: number, sent: number, delivered: number, refused: number, unclear: number) => ({
  copies,
  sent,
  delivered,
  refused,
  unclear,
});
const live = (o: Partial<LiveCheckResult> = {}): LiveCheckResult => ({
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
const problem = live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) });
const unclear = live({
  checkId: 'X402-04',
  subCheckId: 'X402-04.paid-headers',
  checkVersion: 1,
  outcome: 'could-not-verify',
  note: 'cache-needs-review',
  counts: counts(1, 1, 1, 0, 0),
});
const refused = live({
  checkVersion: 0,
  outcome: 'could-not-verify',
  settlementPath: null,
  note: 'input-invalid',
  counts: counts(0, 0, 0, 0, 0),
});
const x06 = live({ checkId: 'X402-06', subCheckId: 'X402-06.facilitator-error', counts: counts(2, 2, 0, 2, 0) });
const doc = (rs: readonly LiveCheckResult[]) => buildLiveReportDocument('Product', '127.0.0.1:4319', rs).json;
const ok = (v: unknown) => ReportJsonSchema.safeParse(v).success;

describe('the live-report kind', () => {
  it('is format version 3', () => {
    expect([REPORT_JSON_VERSION, doc([live()]).formatVersion]).toEqual([3, 3]);
  });

  it.each([
    { name: 'an empty list', rs: [] },
    { name: 'one found-no-problem', rs: [live()] },
    { name: 'one found-a-problem, with its fix section', rs: [problem] },
    { name: 'a could-not-verify with a note', rs: [unclear] },
    { name: 'an input-invalid with no label', rs: [refused] },
    {
      name: 'a mix, with a test copy and a result that cannot be read',
      rs: [live(), problem, unclear, refused, x06, null as never],
    },
  ])('accepts the document for $name', ({ rs }) => {
    const parsed = ReportJsonSchema.safeParse(doc(rs));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  it.each([
    { name: 'an extra field', change: (j: Record<string, unknown>) => ({ ...j, extra: 'x' }) },
    {
      name: 'an extra field on a result',
      change: (j: ReturnType<typeof doc>) => ({
        ...j,
        checks: j.checks.map((c) => ({ ...c, results: c.results.map((r) => ({ ...r, digest: 'x' })) })),
      }),
    },
    {
      name: 'no coverage',
      change: (j: Record<string, unknown>) => {
        const { coverage: _, ...rest } = j;
        return rest;
      },
    },
    { name: 'the wrong version', change: (j: Record<string, unknown>) => ({ ...j, formatVersion: 2 }) },
    {
      name: 'a missing settlement path on a result that is not input-invalid',
      change: (j: ReturnType<typeof doc>) => ({
        ...j,
        checks: j.checks.map((c) => ({
          ...c,
          results: c.results.map((r) => ({
            ...r,
            settlement: 'Settlement path: not given, because the run was refused before anything was sent.',
          })),
        })),
      }),
    },
    {
      name: 'a settlement line that is not one of the fixed lines',
      change: (j: ReturnType<typeof doc>) => ({
        ...j,
        checks: j.checks.map((c) => ({
          ...c,
          results: c.results.map((r) => ({ ...r, settlement: 'Settlement path: elsewhere.' })),
        })),
      }),
    },
  ])('refuses $name', ({ change }) => {
    expect(ok((change as (j: ReturnType<typeof doc>) => unknown)(doc([live()])))).toBe(false);
  });

  describe('the code fields settlementPath and noteCode', () => {
    type Result = ReturnType<typeof doc>['checks'][number]['results'][number];
    /** The document for these results, with the first result changed. */
    const withFirst = (rs: readonly LiveCheckResult[], change: (r: Result) => Record<string, unknown>) => {
      const j = doc(rs);
      return {
        ...j,
        checks: j.checks.map((c, i) => ({
          ...c,
          results: c.results.map((r, k) => (i === 0 && k === 0 ? change(r) : r)),
        })),
      };
    };
    const first = (rs: readonly LiveCheckResult[]) => doc(rs).checks[0]?.results[0];

    it.each(['public-facilitator', 'local-facilitator', 'own-relayer', 'seller-facilitator'] as const)(
      'carries the label code %s, accepted',
      (label) => {
        const rs = [live({ settlementPath: label })];
        expect(first(rs)?.settlementPath).toBe(label);
        expect(ok(doc(rs))).toBe(true);
      },
    );

    it('carries the note code, and null with no note; a refused run has a null path and input-invalid', () => {
      expect([first([unclear])?.noteCode, first([live()])?.noteCode]).toEqual(['cache-needs-review', null]);
      expect([first([refused])?.settlementPath, first([refused])?.noteCode]).toEqual([null, 'input-invalid']);
      expect(doc([null as never]).unreadable[0]?.noteCode).toBe('result-unreadable');
      for (const rs of [[unclear], [live()], [refused], [null as never]]) expect(ok(doc(rs))).toBe(true);
    });

    it.each([
      {
        name: 'a label code that does not match its sentence',
        rs: [live()],
        change: (r: Result) => ({ ...r, settlementPath: 'own-relayer' }),
      },
      {
        name: 'a note code that does not match its sentence',
        rs: [unclear],
        change: (r: Result) => ({ ...r, noteCode: 'no-reply' }),
      },
      {
        name: 'a null path with a note other than input-invalid',
        rs: [live({ outcome: 'could-not-verify', note: 'not-run' })],
        change: (r: Result) => ({
          ...r,
          settlementPath: null,
          settlement: 'Settlement path: not given, because the run was refused before anything was sent.',
        }),
      },
      {
        name: 'a note sentence with a null note code',
        rs: [unclear],
        change: (r: Result) => ({ ...r, noteCode: null }),
      },
      { name: 'a note code with no note sentence', rs: [unclear], change: (r: Result) => ({ ...r, note: null }) },
      { name: 'an unknown note code', rs: [unclear], change: (r: Result) => ({ ...r, noteCode: 'something-else' }) },
      { name: 'an unknown label code', rs: [live()], change: (r: Result) => ({ ...r, settlementPath: 'mainnet' }) },
      {
        name: 'the code result-unreadable on a result row',
        rs: [unclear],
        change: (r: Result) => ({
          ...r,
          noteCode: 'result-unreadable',
          note: LIVE_NOTE_TEXT['result-unreadable'],
          text: LIVE_NOTE_TEXT['result-unreadable'],
        }),
      },
      {
        name: 'a could-not-verify text that is not its note sentence',
        rs: [unclear],
        change: (r: Result) => ({ ...r, text: 'Something else.' }),
      },
    ])('refuses $name', ({ rs, change }) => {
      expect(ok(withFirst(rs, change))).toBe(false);
    });

    it('refuses an unreadable item whose note code is not result-unreadable, or whose sentence does not match', () => {
      const j = doc([null as never]);
      const item = j.unreadable[0];
      expect(ok({ ...j, unreadable: [{ ...item, noteCode: 'not-run' }] })).toBe(false);
      expect(
        ok({ ...j, unreadable: [{ ...item, noteCode: 'input-invalid', note: LIVE_NOTE_TEXT['input-invalid'] }] }),
      ).toBe(false);
      expect(ok({ ...j, unreadable: [{ ...item, note: 'Something else.' }] })).toBe(false);
    });
  });

  it('refuses a static report kind that carries a live field', () => {
    const live1 = doc([live()]);
    const staticWithLive = {
      formatVersion: 3,
      kind: 'report',
      manifest: 'm.json',
      routesRead: 0,
      networksChecked: [],
      overall: live1.overall,
      exitCode: 0,
      counts: live1.counts,
      notes: [],
      information: [],
      checks: [],
      coverage: 'x',
      service: live1.service,
    };
    expect(ok(staticWithLive)).toBe(false);
    const { service: _, ...plainStatic } = staticWithLive;
    expect(ok(plainStatic)).toBe(true);
  });
});

describe('requestsCounted in the live-report JSON', () => {
  const withCount = (n: number) => buildLiveReportDocument('Product', '127.0.0.1:4319', [live()], n).json;

  it('accepts a whole number, 0, and null', () => {
    expect([withCount(39).requestsCounted, withCount(0).requestsCounted, doc([live()]).requestsCounted]).toEqual([
      39,
      0,
      null,
    ]);
    for (const j of [withCount(39), withCount(0), doc([live()])]) expect(ok(j)).toBe(true);
  });

  it.each([
    { name: 'a negative', v: -1 },
    { name: 'a fraction', v: 1.5 },
    { name: 'a string', v: '39' },
    { name: 'NaN', v: Number.NaN },
  ])('refuses $name', ({ v }) => {
    expect(ok({ ...withCount(39), requestsCounted: v })).toBe(false);
  });

  it('refuses a live-report with no requestsCounted field', () => {
    const { requestsCounted: _, ...rest } = withCount(39);
    expect(ok(rest)).toBe(false);
  });
});

describe('renderJson of a live document', () => {
  const mix = [live(), problem, unclear, refused, x06];

  it('round-trips: parsing the output gives back the document JSON', () => {
    const d = buildLiveReportDocument('Product', '127.0.0.1:4319', mix);
    expect(JSON.parse(renderJson(d))).toEqual(d.json);
  });

  it('holds no digest, address or key-like value', () => {
    const out = renderJson(buildLiveReportDocument('Product', '127.0.0.1:4319', mix));
    expect(/0x[0-9a-fA-F]{8,}|[0-9a-fA-F]{32,}/.test(out)).toBe(false);
  });
});
