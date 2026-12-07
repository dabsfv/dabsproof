// The November repro run's comparison and wrapper, with made-up output only: no fork, no seller, nothing
// started or sent. The fork test files are read as text, so that a renamed test or a changed result line
// is caught here, without a fork run.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runRepro, VITEST, vitestArgs } from '../scripts/repro-nov.mjs';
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

  it.each(WITH_TEST)('$id: the wrapper’s name filter selects its test and no other in the file', (row) => {
    const names = [...sourceOf(row.forkTest).matchAll(/^ {4}it\('([^'\n]*)', /gm)].map((m) => m[1]);
    expect(names.length).toBe(2);
    const filter = new RegExp(vitestArgs(row)[2].slice('--testNamePattern='.length));
    expect(names.filter((name) => filter.test(`the group's name ${name}`))).toEqual([row.testName]);
  });

  it.each([X01, X03, X04])('%s: a skipped run still says what the wrapper looks for', (file) => {
    expect(sourceOf(file).includes('fork test not asked for (needs ')).toBe(true);
  });
});

describe('the wrapper, with a fake in place of vitest', () => {
  const goodOutput = (row) => {
    const c = row.counts ?? { delivered: 1, refused: 0, unclear: 0 };
    return `stdout | a test\n${line(row.linePrefix, row.expectedOutcome, [c.delivered, c.refused, c.unclear])}\n`;
  };
  /** Runs the wrapper; answer gives each row's made-up { status, output }, the good one by default. */
  const wrap = (answer = () => undefined) => {
    const calls = [];
    const printed = [];
    let running = 0;
    const runTest = (args) => {
      running += 1;
      expect(running).toBe(1);
      const row = WITH_TEST[calls.length];
      calls.push(args);
      const result = answer(row) ?? { status: 0, output: goodOutput(row) };
      running -= 1;
      return result;
    };
    const code = runRepro(expected, { runTest, print: (text) => printed.push(text) });
    return { code, calls, printed };
  };
  const tableOf = (printed) => {
    const from = printed.findIndex((text) => text.startsWith('Row '));
    return printed.slice(from, from + 8);
  };
  const NOT_RUN = [
    'x402-07-upto                   upto               could not verify  could not verify  not built',
    '17-november-route-keyed-nonce  route-keyed-nonce  could not verify  could not verify  not re-run',
  ];

  it('five matched rows and the two that cannot match give exit code 2', () => {
    const { code, printed } = wrap();
    expect(code).toBe(2);
    expect(printed[0]).toBe(expected.whatAMatchMeans);
    expect(tableOf(printed)).toEqual([
      'Row                            Mode               Expected          Result            Reason',
      'x402-01-burst                  default            found no problem  matched           the expected outcome',
      'x402-03-cross-route-separate   separate-pay-to    found no problem  matched           the expected outcome',
      'x402-03-cross-route-shared     shared-pay-to      found a problem   matched           the expected outcome',
      'x402-04-paid-headers-default   default            found no problem  matched           the expected outcome',
      'x402-04-paid-headers-weakened  weakened           found a problem   matched           the expected outcome',
      ...NOT_RUN,
    ]);
    expect(printed.slice(-3)).toEqual([
      'x402-07-upto: could not verify. It has no fork test.',
      '17-november-route-keyed-nonce: could not verify. It has no fork test.',
      'Exit code 2: no row is different, but at least one could not be verified.',
    ]);
  });

  it('one different row gives exit code 1, the rows after it still run, and no raw output is printed', () => {
    const { code, calls, printed } = wrap((row) =>
      row.id === 'x402-01-burst'
        ? { status: 1, output: `raw text\n${line('x402-01 burst', 'found-a-problem', [2, 8, 0])}\n` }
        : undefined,
    );
    expect([code, calls.length]).toEqual([1, 5]);
    expect(tableOf(printed)[1].replace(/ {2,}/g, ' | ')).toBe(
      'x402-01-burst | default | found no problem | different | outcome found-a-problem, expected found-no-problem',
    );
    expect(printed).toContain(
      'x402-01-burst: different. Its fork test is in packages/runner/test/x402-01.fork.test.mjs.',
    );
    expect(printed.at(-1)).toBe('Exit code 1: at least one row is different.');
    expect(printed.some((text) => text.includes('raw text') || text.includes('pinned block'))).toBe(false);
  });

  it('skipped tests give could not verify for each fork row, with a plain reason, and exit code 2', () => {
    const output =
      ' ↓ a file > cache check fork test not asked for (needs both) > a test\n\n      Tests  2 skipped (2)\n';
    const { code, printed } = wrap(() => ({ status: 0, output }));
    expect(code).toBe(2);
    const rows = tableOf(printed);
    for (const text of rows.slice(1, 6)) {
      expect(text.endsWith('could not verify  tests were skipped; the two switches were not both set')).toBe(true);
    }
    expect(rows.slice(6)).toEqual(NOT_RUN);
  });

  it.each([
    [
      'a filter that selects no test',
      { status: 0, output: '      Tests  2 skipped (2)\n' },
      'tests were skipped; no test ran',
    ],
    ['a run that could not start', { status: null, output: '\n' }, 'no result line'],
  ])('%s gives could not verify', (_name, result, reason) => {
    const { code, printed } = wrap(() => result);
    expect(code).toBe(2);
    for (const text of tableOf(printed).slice(1, 6)) expect(text.endsWith(`could not verify  ${reason}`)).toBe(true);
  });

  it('a coloured result line is still read', () => {
    const { printed } = wrap((row) => ({ status: 0, output: goodOutput(row).replace('\n', '\n\u001b[22m\u001b[39m') }));
    expect(tableOf(printed).filter((text) => text.includes('  matched  ')).length).toBe(5);
  });

  it('runs the five fork rows in file order, one at a time, each with its own file and name filter, and no other row', () => {
    const { calls, printed } = wrap();
    const filter = (text) => `--testNamePattern=${text}$`;
    expect(calls).toEqual([
      [
        'run',
        'test/x402-01.fork.test.mjs',
        filter('burst: ten copies of one payment give one delivery and nine 402s \\(found-no-problem\\)'),
        '--reporter=verbose',
      ],
      [
        'run',
        'test/x402-03-cross.fork.test.mjs',
        filter('default seller: a payment made for /api/paid is refused on /api/beta \\(found-no-problem\\)'),
        '--reporter=verbose',
      ],
      [
        'run',
        'test/x402-03-cross.fork.test.mjs',
        filter(
          'shared seller: a payment made for /api/paid is accepted on /api/beta with its own content \\(found-a-problem\\)',
        ),
        '--reporter=verbose',
      ],
      [
        'run',
        'test/x402-04.fork.test.mjs',
        filter('one payment: a paid reply marked not to be stored, then a 402 without payment \\(found-no-problem\\)'),
        '--reporter=verbose',
      ],
      [
        'run',
        'test/x402-04.fork.test.mjs',
        filter(
          'one payment, weakened seller: a paid reply with no cache header \\(found-a-problem\\), then a 402 without payment',
        ),
        '--reporter=verbose',
      ],
    ]);
    expect(printed.filter((text) => text.startsWith('Running '))).toEqual(
      WITH_TEST.map((row, i) => `Running ${i + 1} of 5: ${row.id}`),
    );
  });

  it('the workspace’s vitest is where the wrapper looks for it', () => {
    expect(existsSync(VITEST)).toBe(true);
  });
});
