// Runs the November rows of expected/2026-11-results.json, one fork test at a time, and compares what each
// prints with what the row expects. It sends nothing and writes no file of its own: each row's fork test
// is started through vitest, with this process's environment passed on unchanged. The person running it
// sets the two switches that turn the fork tests on; without them every row is could not verify.
//
// It prints its own table and fixed lines, never a test's raw output. Exit code: 1 if a row is different,
// otherwise 2 if a row could not be verified, otherwise 0.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { compareRow, exitCodeFor } from './repro-nov-compare.mjs';

const PACKAGE = 'packages/runner/';
const RUNNER = fileURLToPath(new URL('../', import.meta.url));
export const VITEST = fileURLToPath(new URL('../../../node_modules/.bin/vitest', import.meta.url));
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const OVERALL = {
  0: 'every row matched',
  1: 'at least one row is different',
  2: 'no row is different, but at least one could not be verified',
};
const plain = (text) => text.replaceAll('-', ' ');

/** The vitest arguments that run one row's test and no other: its file, and its whole name up to the end. */
export function vitestArgs(row) {
  const name = row.testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The verbose reporter is fixed, because some reporters hide what a passing test prints.
  return ['run', row.forkTest.slice(PACKAGE.length), `--testNamePattern=${name}$`, '--reporter=verbose'];
}

/** The real way to run one row: waits for vitest to end. A run that could not start has no status. */
function spawnVitest(args) {
  const r = spawnSync(VITEST, args, {
    cwd: RUNNER,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  return { status: r.status, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

/** One row's result. With no result line, it says so plainly if the tests were skipped. */
function judge(row, { status, output }) {
  const text = stripVTControlCharacters(output);
  const r = compareRow(row, { output: text, passed: status === 0 });
  if (r.reason !== 'no result line') return r;
  if (text.includes('fork test not asked for')) {
    return { ...r, reason: 'tests were skipped; the two switches were not both set' };
  }
  if (/^\s*Tests\s+\d+ skipped \(\d+\)/m.test(text)) return { ...r, reason: 'tests were skipped; no test ran' };
  return r;
}

/** The table as text: one line per row, with the columns lined up. */
function table(lines) {
  const widths = lines[0].map((_cell, i) => Math.max(...lines.map((cells) => cells[i].length)));
  return lines.map((cells) =>
    cells
      .map((cell, i) => cell.padEnd(widths[i]))
      .join('  ')
      .trimEnd(),
  );
}

/**
 * Runs every row in file order, one at a time, and prints the table. runTest takes the vitest arguments
 * and returns { status, output }; print takes one line. Returns the exit code.
 */
export function runRepro(expected, { runTest, print }) {
  print(expected.whatAMatchMeans);
  const total = expected.rows.filter((row) => row.forkTest !== null).length;
  let started = 0;
  const results = expected.rows.map((row) => {
    if (row.forkTest === null) return compareRow(row, { output: '', passed: false });
    started += 1;
    print(`Running ${started} of ${total}: ${row.id}`);
    return judge(row, runTest(vitestArgs(row)));
  });

  print('');
  const cells = expected.rows.map((row, i) => [
    row.id,
    row.mode,
    plain(row.expectedOutcome),
    plain(results[i].result),
    results[i].reason,
  ]);
  for (const text of table([['Row', 'Mode', 'Expected', 'Result', 'Reason'], ...cells])) print(text);

  print('');
  expected.rows.forEach((row, i) => {
    if (results[i].result === 'matched') return;
    const where = row.forkTest === null ? 'It has no fork test.' : `Its fork test is in ${row.forkTest}.`;
    print(`${row.id}: ${plain(results[i].result)}. ${where}`);
  });
  const code = exitCodeFor(results);
  print(`Exit code ${code}: ${OVERALL[code]}.`);
  return code;
}

function isMain() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const expected = JSON.parse(readFileSync(new URL('../expected/2026-11-results.json', import.meta.url), 'utf8'));
  process.exitCode = runRepro(expected, { runTest: spawnVitest, print: (text) => console.log(text) });
}
