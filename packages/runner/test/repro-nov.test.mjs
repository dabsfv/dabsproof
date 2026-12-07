// The comparison behind the November repro run, with made-up output only: no fork, no seller, nothing
// sent. The fork test files are read as text, so that a renamed test or a changed result line is caught
// here, without a fork run.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareRow, exitCodeFor } from '../scripts/repro-nov-compare.mjs';

const ROOT = new URL('../../../', import.meta.url);
const expected = JSON.parse(readFileSync(new URL('../expected/2026-11-results.json', import.meta.url), 'utf8'));
const rowOf = (id) => expected.rows.find((r) => r.id === id);
const BURST = rowOf('x402-01-burst');
const CACHE = rowOf('x402-04-paid-headers-default');
const WITH_TEST = expected.rows.filter((r) => r.forkTest !== null);

/** A made-up result line, in the form the fork tests print. */
const line = (prefix, outcome, [delivered, refused, unclear] = [1, 0, 0]) =>
  `${prefix}: outcome ${outcome}, note none, copies 10, sent 10, delivered ${delivered}, refused ${refused}, unclear ${unclear}, path local-facilitator, spent 1000, journaled true, reason none, wallet spent 1000, pinned block 1`;
const GOOD = line('x402-01 burst', 'found-no-problem', [1, 9, 0]);
const compare = (output, passed = true, row = BURST) => compareRow(row, { output, passed });

describe('compareRow', () => {
  it.each(WITH_TEST)('$id: its expected line and a passed run give matched', (row) => {
    const c = row.counts ?? { delivered: 1, refused: 0, unclear: 0 };
    const text = line(row.linePrefix, row.expectedOutcome, [c.delivered, c.refused, c.unclear]);
    expect(compare(`stdout | a test\n${text}\n\nother text\n`, true, row).result).toBe('matched');
  });

  it('another clear outcome is different, whether or not the run passed', () => {
    const text = line('x402-01 burst', 'found-a-problem', [2, 8, 0]);
    for (const passed of [true, false]) {
      expect(compare(text, passed)).toEqual({
        result: 'different',
        reason: 'outcome found-a-problem, expected found-no-problem',
      });
    }
    expect(compare(line('x402-01 burst', 'not-applicable')).result).toBe('different');
  });

  it.each([
    ['delivered', [2, 9, 0]],
    ['refused', [1, 8, 0]],
    ['unclear', [1, 9, 1]],
  ])('the expected outcome with another %s count is different', (name, counts) => {
    const r = compare(line('x402-01 burst', 'found-no-problem', counts), false);
    expect([r.result, r.reason.startsWith(`${name} `)]).toEqual(['different', true]);
  });

  it('counts are not compared for a row that has none', () => {
    expect(compare(line('x402-04 paidHeaders', 'found-no-problem', [7, 7, 7]), true, CACHE).result).toBe('matched');
  });

  it.each([
    ['no output', '', true],
    ['only another test’s line', line('x402-01 late-replay', 'found-no-problem'), true],
    ['two result lines', `${GOOD}\n${GOOD}`, true],
    ['a result line that cannot be read', 'x402-01 burst: outcome unknown', true],
    ['a setup failure', 'x402-01 burst fork test failed at step fork: fork-not-started-x', false],
    ['a cleanup failure after a matching line', `${GOOD}\nx402-01 burst fork test cleanup failed: cleanup-x`, false],
    ['a printed could-not-verify', line('x402-01 burst', 'could-not-verify', [1, 8, 1]), false],
    ['a matching line with a failed run', GOOD, false],
    ['a matching line with no word on the run', GOOD, null],
  ])('%s gives could-not-verify', (_name, output, passed) => {
    const r = compare(output, passed);
    expect([r.result, r.reason.length > 0]).toEqual(['could-not-verify', true]);
  });

  it('a failed cleanup does not hide a different result', () => {
    const text = line('x402-01 burst', 'found-a-problem', [2, 8, 0]);
    expect(compare(`${text}\nx402-01 burst fork test cleanup failed: cleanup-x`, false).result).toBe('different');
  });

  it('the default and shared, and the default and weakened, lines are not mixed up', () => {
    const shared = line('x402-03 cross-route shared', 'found-a-problem', [3, 0, 0]);
    expect(compare(shared, true, rowOf('x402-03-cross-route-separate')).reason).toBe('no result line');
    const weakened = line('x402-04 weakened paidHeaders', 'found-a-problem');
    expect(compare(weakened, true, CACHE).reason).toBe('no result line');
  });

  it('a row with no fork test is could-not-verify, whatever the output says', () => {
    const none = expected.rows.filter((r) => r.forkTest === null);
    expect(none.map((r) => compare(GOOD, true, r))).toEqual([
      { result: 'could-not-verify', reason: 'not built' },
      { result: 'could-not-verify', reason: 'not re-run' },
    ]);
  });
});

describe('exitCodeFor', () => {
  it.each([
    [['matched', 'matched'], 0],
    [['matched', 'could-not-verify'], 2],
    [['could-not-verify', 'different', 'matched'], 1],
    [['matched', 'something else'], 2],
    [[], 2],
  ])('%j gives %i', (results, code) => {
    expect(exitCodeFor(results.map((result) => ({ result })))).toBe(code);
  });
});

describe('the expected file', () => {
  it('holds the seven November rows', () => {
    expect(
      expected.rows.map((r) => [r.check, r.mode, r.expectedOutcome, r.counts && Object.values(r.counts).join('/')]),
    ).toEqual([
      ['X402-01.burst', 'default', 'found-no-problem', '1/9/0'],
      ['X402-03.cross-route', 'separate-pay-to', 'found-no-problem', '2/1/0'],
      ['X402-03.cross-route', 'shared-pay-to', 'found-a-problem', '3/0/0'],
      ['X402-04.paid-headers', 'default', 'found-no-problem', null],
      ['X402-04.paid-headers', 'weakened', 'found-a-problem', null],
      ['X402-07', 'upto', 'could-not-verify', null],
      ['17 November experiment', 'route-keyed-nonce', 'could-not-verify', null],
    ]);
    expect(expected.whatAMatchMeans).toContain('does not mean that the November runs were reproduced');
  });
});

describe('the fork test files, read as text', () => {
  const sourceOf = (path) => readFileSync(new URL(path, ROOT), 'utf8');
  const fileOf = (name) => `packages/runner/test/${name}.fork.test.mjs`;
  /** The one template in a file that holds this text, with each placeholder filled in; an unknown one throws. */
  const fill = (source, text, values) => {
    const templates = [...source.matchAll(/`([^`\n]*)`/g)].map((m) => m[1]).filter((t) => t.includes(text));
    expect(templates.length, text).toBe(1);
    return templates[0].replace(/\$\{([^}]*)\}/g, (_all, name) => {
      if (!Object.hasOwn(values, name)) throw new Error(`unknown placeholder: ${name}`);
      return values[name];
    });
  };
  const VALUES = {
    outcome: 'found-no-problem',
    "note ?? 'none'": 'none',
    'c.copies': '10',
    'c.sent': '10',
    'c.delivered': '1',
    'c.refused': '9',
    'c.unclear': '0',
    settlementPath: 'local-facilitator',
    spent: '1000',
    journaled: 'true',
    "reason ?? 'none'": 'none',
    walletSpent: '1000',
    pinnedBlock: '1',
    'out.step': 'fork',
    'out.failure': 'a-code',
  };
  const X01 = fileOf('x402-01');
  const X03 = fileOf('x402-03-cross');
  const X04 = fileOf('x402-04');
  const TAGS_03 = "'x402-03 cross-route shared' : 'x402-03 cross-route'";
  const TAGS_04 = "'x402-04 weakened' : 'x402-04'";
  const NAMES_04 = "['paidHeaders', 'unpaidAfterPaid']";

  // The files build each prefix from parts: marks are the parts, and values fill the printed template.
  it.each([
    ['x402-01 burst', 'x402-01 burst', X01, ["print('burst', out)"], { kind: 'burst' }],
    ['x402-01 late-replay', 'x402-01 late-replay', X01, ["print('late-replay', out)"], { kind: 'late-replay' }],
    ['x402-03 cross-route', 'x402-03 cross-route', X03, [TAGS_03], { tag: 'x402-03 cross-route' }],
    ['x402-03 cross-route shared', 'x402-03 cross-route shared', X03, [TAGS_03], { tag: 'x402-03 cross-route shared' }],
    ['x402-04 paidHeaders', 'x402-04', X04, [TAGS_04, NAMES_04], { tag: 'x402-04', name: 'paidHeaders' }],
    ['x402-04 unpaidAfterPaid', 'x402-04', X04, [TAGS_04, NAMES_04], { tag: 'x402-04', name: 'unpaidAfterPaid' }],
    [
      'x402-04 weakened paidHeaders',
      'x402-04 weakened',
      X04,
      [TAGS_04, NAMES_04],
      { tag: 'x402-04 weakened', name: 'paidHeaders' },
    ],
    [
      'x402-04 weakened unpaidAfterPaid',
      'x402-04 weakened',
      X04,
      [TAGS_04, NAMES_04],
      { tag: 'x402-04 weakened', name: 'unpaidAfterPaid' },
    ],
  ])(
    '%s: the file still prints this line, and its failure lines, in the form the comparison reads',
    (linePrefix, failurePrefix, file, marks, parts) => {
      const source = sourceOf(file);
      for (const mark of marks) expect(source.includes(mark), mark).toBe(true);
      const values = { ...VALUES, ...parts };
      const row = { ...BURST, linePrefix, failurePrefix };
      const printed = fill(source, ': outcome ', values);
      expect(printed.startsWith(`${linePrefix}: outcome `)).toBe(true);
      expect(compare(printed, true, row).result).toBe('matched');
      const setup = fill(source, ' fork test failed at step ', values);
      expect(compare(setup, false, row).reason).toContain('did not finish');
      const cleanup = fill(source, ' fork test cleanup failed: ', values);
      expect(compare(`${printed}\n${cleanup}`, false, row).reason).toContain('cleanup');
    },
  );

  it.each(WITH_TEST)('$id: its fork test is still there, under the same name', (row) => {
    expect(sourceOf(row.forkTest).split(`it('${row.testName}', `).length).toBe(2);
  });
});
