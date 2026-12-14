// The live report builder: which text each live result shows, the settlement and count lines, the fix
// section, the overall outcome and exit code, and what happens to input that cannot be read. Results
// are written here by hand in the live result shape; nothing is run or sent.
import { checks, getCheck, OUTCOME_LABEL, OUTCOMES } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { buildLiveReportDocument } from '../src/report/document.js';
import { renderMarkdown } from '../src/report/markdown.js';
import { renderTerminal } from '../src/report/terminal.js';
import { LIVE_REPORT_TEXT as L, SETTLEMENT_PATH_TEXT, REPORT_TEXT as T } from '../src/report/text.js';
import { LIVE_NOTE_CODES, LIVE_NOTE_TEXT, LIVE_SETTLEMENT_LABELS, type LiveCheckResult } from '../src/results/live.js';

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
const build = (results: readonly LiveCheckResult[]) => buildLiveReportDocument('Product', '127.0.0.1:4319', results);
const term = (results: readonly LiveCheckResult[]) => renderTerminal(build(results));
const entryOf = (id: string) => {
  const e = getCheck(id);
  if (!e || (e.status !== 'active' && e.status !== 'experimental')) throw new Error(id);
  return e;
};
const subOf = (checkId: string, subId: string) => entryOf(checkId).subChecks.find((s) => s.id === subId);
/** Every static text of every sub-check in the registry. */
const ALL_STATIC = checks.flatMap((e) =>
  e.status === 'active' || e.status === 'experimental'
    ? e.subChecks.flatMap((s) => Object.values(s.static ?? {}) as string[])
    : [],
);
// One result per live sub-check that has a live result today.
const LIVE_SUBS: [string, string][] = [
  ['X402-01', 'X402-01.burst'],
  ['X402-01', 'X402-01.late-replay'],
  ['X402-02', 'X402-02.balance-race'],
  ['X402-03', 'X402-03.query-variants'],
  ['X402-03', 'X402-03.cross-route'],
  ['X402-04', 'X402-04.paid-headers'],
  ['X402-04', 'X402-04.unpaid-after-paid'],
  ['X402-06', 'X402-06.standin-always-valid'],
  ['X402-06', 'X402-06.facilitator-error'],
];

describe('the heading of a part that was not tried', () => {
  const unverified = (note: LiveCheckResult['note']) =>
    live({
      checkId: 'X402-03',
      checkVersion: 6,
      subCheckId: 'X402-03.query-variants',
      outcome: 'could-not-verify',
      counts: counts(0, 0, 0, 0, 0),
      note,
    });
  const headings = (results: readonly LiveCheckResult[]) =>
    build(results).blocks.flatMap((b) => (b.type === 'h3' ? [b.text.map((t) => t.t).join('')] : []));

  it('is "Left out" for left-out, outside-no-query and other-part-ran, and for no other note', () => {
    for (const note of LIVE_NOTE_CODES.filter((c) => c !== 'result-unreadable')) {
      const notTried = note === 'left-out' || note === 'outside-no-query' || note === 'other-part-ran';
      expect(headings([unverified(note)]), note).toEqual([
        `X402-03.query-variants: ${notTried ? 'Left out (could not verify)' : OUTCOME_LABEL['could-not-verify']}`,
      ]);
    }
  });

  it('is the outcome’s own label for every result without a note', () => {
    for (const outcome of OUTCOMES) {
      expect(headings([live({ outcome })])[0]?.startsWith(`X402-02.balance-race: ${OUTCOME_LABEL[outcome]}`)).toBe(
        true,
      );
    }
  });

  it.each(['left-out', 'outside-no-query', 'other-part-ran'] as const)(
    '%s: the outcome, the JSON label, the counts and the exit code are those of any other could-not-verify',
    (note) => {
      for (const others of [[], [live()], [live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) })]]) {
        const { json } = build([...others, unverified(note)]);
        const usual = build([...others, unverified('not-run')]).json;
        expect([json.overall, json.exitCode, json.counts]).toEqual([usual.overall, usual.exitCode, usual.counts]);
        const shown = json.checks.at(-1)?.results[0];
        expect([shown?.outcome, shown?.label]).toEqual(['could-not-verify', OUTCOME_LABEL['could-not-verify']]);
      }
      expect(build([unverified(note)]).json.exitCode).toBe(2);
    },
  );
});

describe('the outcome text', () => {
  it('uses the live text when the sub-check has one (X402-02.balance-race)', () => {
    const want = subOf('X402-02', 'X402-02.balance-race')?.live?.['found-no-problem'];
    expect(typeof want).toBe('string');
    expect(term([live()])).toContain(want as string);
  });

  it.each([
    ['X402-01', 'X402-01.burst'],
    ['X402-04', 'X402-04.paid-headers'],
  ])(
    'uses the entry outcome text when %s has no live text for the outcome (%s, not-applicable)',
    (checkId, subCheckId) => {
      expect(subOf(checkId, subCheckId)?.live?.['not-applicable']).toBeUndefined();
      const r = live({ checkId, subCheckId, checkVersion: 1, outcome: 'not-applicable' });
      expect(build([r]).json.checks[0]?.results[0]?.text).toBe(entryOf(checkId).outcomes['not-applicable']);
    },
  );

  it('for every live sub-check and outcome: the note, the live text or the entry text, and never any static text', () => {
    for (const [checkId, subCheckId] of LIVE_SUBS) {
      for (const outcome of OUTCOMES) {
        // could-not-verify is tried with a note and without one.
        const notes = outcome === 'could-not-verify' ? (['reply-unclear', null] as const) : ([null] as const);
        for (const note of notes) {
          const r = live({ checkId, subCheckId, outcome, note });
          const doc = build([r]);
          const shown = doc.json.checks[0]?.results[0]?.text;
          // A could-not-verify result with a note shows only its note sentence; otherwise the live
          // text if the sub-check has one, else the entry's text.
          const want =
            note !== null
              ? LIVE_NOTE_TEXT[note]
              : (subOf(checkId, subCheckId)?.live?.[outcome] ?? entryOf(checkId).outcomes[outcome]);
          expect(shown, `${subCheckId} ${outcome} ${note}`).toBe(want);
          const out = renderTerminal(doc);
          for (const s of ALL_STATIC) expect(out.includes(s), `${subCheckId} ${outcome}: ${s}`).toBe(false);
          if (note !== null) {
            expect(out.includes(entryOf(checkId).outcomes['could-not-verify']), subCheckId).toBe(false);
            expect(out.split(LIVE_NOTE_TEXT[note]).length - 1, subCheckId).toBe(1);
          }
        }
      }
    }
  });

  it('a sub-check with static texts (X402-03.cross-route) still shows its live text', () => {
    const sub = subOf('X402-03', 'X402-03.cross-route');
    expect(Object.keys(sub?.static ?? {}).length > 0).toBe(true);
    const out = term([live({ checkId: 'X402-03', subCheckId: 'X402-03.cross-route', outcome: 'found-a-problem' })]);
    expect(out).toContain(sub?.live?.['found-a-problem'] as string);
    for (const s of Object.values(sub?.static ?? {})) expect(out.includes(s as string)).toBe(false);
  });
});

describe('the lines for each result', () => {
  it.each(LIVE_SETTLEMENT_LABELS)('the label %s shows its description', (label) => {
    expect(term([live({ settlementPath: label })])).toContain(
      `${L.settlementPathLabel} ${SETTLEMENT_PATH_TEXT[label]}`,
    );
  });

  it('a missing label shows the "not given" sentence, for input-invalid only', () => {
    const refused = live({
      checkVersion: 0,
      outcome: 'could-not-verify',
      settlementPath: null,
      note: 'input-invalid',
      counts: counts(0, 0, 0, 0, 0),
    });
    expect(term([refused])).toContain(L.settlementPathNotGiven);
    // Any other note with no label fails the schema, so it is shown as a result that could not be read.
    const stopped = live({ outcome: 'could-not-verify', settlementPath: null, note: 'not-run' });
    const doc = build([stopped]);
    expect(renderTerminal(doc)).not.toContain(L.settlementPathNotGiven);
    expect([doc.json.checks.length, doc.json.unreadable.length]).toEqual([0, 1]);
  });

  it('shows the note sentence, the counts, and "From a live run."', () => {
    const out = term([live({ outcome: 'could-not-verify', note: 'balance-unclear', counts: counts(2, 2, 2, 0, 0) })]);
    expect(out).toContain(LIVE_NOTE_TEXT['balance-unclear']);
    expect(out).toContain(
      `${L.countsLabel} 2 ${L.countMade}, 2 ${L.countSent}, 2 ${L.countDelivered}, 0 ${L.countRefused}, 0 ${L.countUnclear}.`,
    );
    expect(out).toContain(L.fromLiveRun);
  });

  it('only X402-06 results carry the line about a test copy of a seller', () => {
    const x06 = live({ checkId: 'X402-06', subCheckId: 'X402-06.facilitator-error' });
    expect(term([x06])).toContain(L.testCopy);
    for (const [checkId, subCheckId] of LIVE_SUBS.filter(([c]) => c !== 'X402-06')) {
      expect(term([live({ checkId, subCheckId })]), subCheckId).not.toContain(L.testCopy);
    }
  });

  it('severity: the entry severity on found-a-problem only', () => {
    const problem = build([live({ checkId: 'X402-01', subCheckId: 'X402-01.burst', outcome: 'found-a-problem' })]);
    expect(problem.json.checks[0]?.results[0]?.severity).toBe(entryOf('X402-01').severity);
    expect(renderTerminal(problem)).toContain(`X402-01.burst: found a problem (${T.severityLabel} high)`);
    const fine = build([live({ checkId: 'X402-01', subCheckId: 'X402-01.burst' })]);
    expect(fine.json.checks[0]?.results[0]?.severity).toBe(null);
  });
});

describe('the fix section', () => {
  it('appears only on found-a-problem, and says "From a live run." instead of the manifest sentence', () => {
    const problem = term([live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) })]);
    expect(problem).toContain(T.howToFix);
    expect(problem).toContain(entryOf('X402-02').remediation.summary);
    expect(problem).not.toContain(T.fromManifest);
    expect(problem.split(L.fromLiveRun).length - 1).toBe(3);
    expect(term([live()])).not.toContain(T.howToFix);
  });
});

describe('the overall outcome and exit code', () => {
  const problem = live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) });
  const unclear = live({
    checkId: 'X402-04',
    subCheckId: 'X402-04.paid-headers',
    outcome: 'could-not-verify',
    note: 'no-reply',
  });
  const fine = live();
  it.each([
    { name: 'a problem among others', rs: [fine, unclear, problem], outcome: 'found-a-problem', exit: 1 },
    { name: 'could not verify and no problem', rs: [fine, unclear], outcome: 'could-not-verify', exit: 2 },
    { name: 'no problem only', rs: [fine], outcome: 'found-no-problem', exit: 0 },
  ])('$name: $outcome, exit $exit', ({ rs, outcome, exit }) => {
    const doc = build(rs);
    expect([doc.json.overall.outcome, doc.json.exitCode]).toEqual([outcome, exit]);
  });

  it('an empty list: could not verify, exit 2, and the sentence that nothing produced a result', () => {
    const doc = build([]);
    expect([doc.json.overall.outcome, doc.json.exitCode]).toEqual(['could-not-verify', 2]);
    expect([doc.json.checks, doc.json.unreadable]).toEqual([[], []]);
    expect(doc.json.notes).toContain(L.noneRun);
    expect(renderTerminal(doc)).toContain(L.noneRun);
    expect(term([live()])).not.toContain(L.noneRun);
    // No table for an empty list: the overall label and the reason stand in its place; the JSON
    // still holds the counts, all zero. A list with results keeps its table.
    expect(renderTerminal(doc)).toContain(`could not verify: ${L.noneRun}`);
    expect(renderMarkdown(doc)).toContain(`**could not verify**: ${L.noneRun}`);
    for (const out of [renderTerminal(doc), renderMarkdown(doc)]) expect(out).not.toContain(T.outcomeCount);
    expect(doc.json.counts).toEqual({
      'found-a-problem': 0,
      'found-no-problem': 0,
      'could-not-verify': 0,
      'not-applicable': 0,
    });
    expect(term([live()])).toContain(T.outcomeCount);
  });
});

describe('the coverage line', () => {
  const problem = live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) });
  it.each([
    { name: 'an empty list', v: [] },
    { name: 'one result', v: [live()] },
    { name: 'a found problem, with its fix section', v: [problem] },
    { name: 'a result that cannot be read', v: [null] },
    {
      name: 'input whose reads throw',
      v: new Proxy([], {
        get: () => {
          throw new Error('trap');
        },
      }),
    },
  ])('every live report ends with it ($name), in the document and in both renders', ({ v }) => {
    const doc = buildLiveReportDocument('Product', '127.0.0.1:4319', v as never);
    expect(doc.json.coverage).toBe(L.coverage);
    expect(doc.blocks.at(-1)).toEqual({ type: 'para', text: [{ t: L.coverage }] });
    expect(renderTerminal(doc).endsWith(`${L.coverage}\n`)).toBe(true);
    expect(renderMarkdown(doc).endsWith(`${L.coverage}\n`)).toBe(true);
  });
});

describe('the requests-counted line', () => {
  const line = (n: number) => `${L.requestsCountedLabel} ${n}. ${L.requestsCountedUpperBound}`;

  it('a whole number shows the line, with the upper-bound sentence right after it, before the coverage line', () => {
    const doc = buildLiveReportDocument('Product', '127.0.0.1:4319', [live()], 39);
    for (const out of [renderTerminal(doc), renderMarkdown(doc)]) {
      expect(out).toContain(line(39));
      expect(out.indexOf(line(39)) < out.indexOf(L.coverage)).toBe(true);
      expect(out.endsWith(`${L.coverage}\n`)).toBe(true);
    }
    expect(doc.json.requestsCounted).toBe(39);
    expect(buildLiveReportDocument('Product', 's', [live()], 0).json.requestsCounted).toBe(0);
    expect(renderTerminal(buildLiveReportDocument('Product', 's', [live()], 0))).toContain(line(0));
  });

  it.each([
    { name: 'no count', v: undefined },
    { name: 'a negative', v: -1 },
    { name: 'a fraction', v: 1.5 },
    { name: 'NaN', v: Number.NaN },
    { name: 'Infinity', v: Number.POSITIVE_INFINITY },
    { name: 'a string', v: '39' },
    { name: 'null', v: null },
  ])('$name counts as not given: no line, no sentence, and null in the JSON', ({ v }) => {
    const doc = buildLiveReportDocument('Product', '127.0.0.1:4319', [live()], v as never);
    for (const out of [renderTerminal(doc), renderMarkdown(doc)]) {
      expect(out).not.toContain(L.requestsCountedLabel);
      expect(out).not.toContain(L.requestsCountedUpperBound);
      expect(out.endsWith(`${L.coverage}\n`)).toBe(true);
    }
    expect(doc.json.requestsCounted).toBe(null);
  });

  it('shows on an empty report and on hostile input too, and never throws', () => {
    for (const results of [[], null, [null], 'x']) {
      const doc = buildLiveReportDocument('Product', '127.0.0.1:4319', results as never, 7);
      expect(doc.json.requestsCounted).toBe(7);
      expect(renderTerminal(doc)).toContain(line(7));
      expect(renderTerminal(doc).endsWith(`${L.coverage}\n`)).toBe(true);
    }
  });
});

describe('input that cannot be read', () => {
  it('a result that fails the schema becomes a could-not-verify row with the result-unreadable sentence', () => {
    const bad = { ...live(), subCheckId: 'X402-02.code-order' } as LiveCheckResult;
    const doc = build([live(), bad]);
    expect(doc.json.unreadable).toEqual([
      {
        outcome: 'could-not-verify',
        label: 'could not verify',
        note: LIVE_NOTE_TEXT['result-unreadable'],
        noteCode: 'result-unreadable',
      },
    ]);
    expect(renderTerminal(doc)).not.toContain(LIVE_NOTE_TEXT['input-invalid']);
    expect([doc.json.overall.outcome, doc.json.exitCode]).toEqual(['could-not-verify', 2]);
    const out = renderTerminal(doc);
    expect(out).toContain(L.unreadableHeading);
    expect(out.split(L.settlementPathLabel).length - 1).toBe(1);
  });

  const throwingArray = new Proxy([live()], {
    get(t, k, r) {
      if (k === 'length' || k === Symbol.iterator) throw new Error('trap');
      return Reflect.get(t, k, r);
    },
  });
  const throwingItem = new Proxy(
    {},
    {
      get() {
        throw new Error('trap');
      },
    },
  );
  it.each([
    { name: 'null', v: null },
    { name: 'an array of nulls', v: [null, null] },
    { name: 'an array whose reads throw', v: throwingArray },
    { name: 'a result whose reads throw', v: [throwingItem] },
    { name: 'a string', v: 'x' },
  ])('$name: never throws, and is could not verify', ({ v }) => {
    const doc = buildLiveReportDocument('Product', '127.0.0.1:4319', v as never);
    expect([doc.json.overall.outcome, doc.json.exitCode]).toEqual(['could-not-verify', 2]);
    expect(doc.json.unreadable.length > 0).toBe(true);
    expect(() => renderTerminal(doc)).not.toThrow();
  });

  it('a product or service name that is not text is left empty, with no throw', () => {
    const doc = buildLiveReportDocument(null as never, 7 as never, [live()]);
    expect(doc.json.service).toBe('');
    expect(doc.json.overall.outcome).toBe('found-no-problem');
  });
});

describe('the rendered report', () => {
  const sample = [
    live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) }),
    live({
      checkId: 'X402-06',
      subCheckId: 'X402-06.facilitator-error',
      checkVersion: 2,
      counts: counts(2, 2, 0, 2, 0),
    }),
    live({
      checkId: 'X402-04',
      subCheckId: 'X402-04.paid-headers',
      checkVersion: 1,
      outcome: 'could-not-verify',
      note: 'cache-needs-review',
      counts: counts(1, 1, 1, 0, 0),
    }),
  ];

  it('the same input gives the same output twice', () => {
    expect(build(sample)).toEqual(build(sample));
    expect(renderMarkdown(build(sample))).toBe(renderMarkdown(build(sample)));
  });

  it('terminal and Markdown both hold the sentences, and no digest, address or key-like value', () => {
    for (const out of [renderTerminal(build(sample)), renderMarkdown(build(sample))]) {
      for (const s of [
        L.fromLiveRun,
        L.testCopy,
        LIVE_NOTE_TEXT['cache-needs-review'],
        SETTLEMENT_PATH_TEXT['local-facilitator'],
      ]) {
        expect(out).toContain(s);
      }
      expect(out).toContain(`${L.serviceLabel} `);
      expect(/0x[0-9a-fA-F]{8,}|[0-9a-fA-F]{32,}/.test(out)).toBe(false);
    }
  });
});
