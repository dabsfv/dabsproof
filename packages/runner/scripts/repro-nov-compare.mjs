// Compares what one fork test printed with one row of expected/2026-11-results.json. Pure: it starts
// nothing, sends nothing and reads or writes no file. A match means that today's demo seller gives the
// same outcome on a local fork, not that the November runs were reproduced.

const RESULT =
  /^: outcome (found-a-problem|found-no-problem|could-not-verify|not-applicable), note \S+, copies \d+, sent \d+, delivered (\d+), refused (\d+), unclear (\d+), path /;

const answer = (result, reason) => ({ result, reason });

/**
 * row: one row of the expected file. output: the text printed by that row's fork test, run on its own.
 * passed: true only if that test run passed. Returns { result, reason }, where result is matched,
 * different or could-not-verify.
 *
 * A clear result that is not the expected one is different even if the cleanup after it failed: the
 * result was complete by then, and a failed cleanup must not hide it.
 */
export function compareRow(row, { output, passed }) {
  if (row.forkTest === null) return answer('could-not-verify', row.reason);
  const lines = output.split(/\r?\n/);
  const has = (text) => lines.some((l) => l.startsWith(`${row.failurePrefix} fork test ${text}`));
  if (has('failed at step ')) return answer('could-not-verify', 'the fork test did not finish its setup or run');

  const found = lines.filter((l) => l.startsWith(`${row.linePrefix}: `));
  if (found.length === 0) return answer('could-not-verify', 'no result line');
  if (found.length > 1) return answer('could-not-verify', 'more than one result line');
  const m = RESULT.exec(found[0].slice(row.linePrefix.length));
  if (m === null) return answer('could-not-verify', 'the result line could not be read');

  const outcome = m[1];
  if (outcome === 'could-not-verify') return answer('could-not-verify', 'the check itself could not verify');
  if (outcome !== row.expectedOutcome) {
    return answer('different', `outcome ${outcome}, expected ${row.expectedOutcome}`);
  }
  if (row.counts !== null) {
    const counts = { delivered: Number(m[2]), refused: Number(m[3]), unclear: Number(m[4]) };
    for (const name of Object.keys(counts)) {
      if (counts[name] !== row.counts[name]) {
        return answer('different', `${name} ${counts[name]}, expected ${row.counts[name]}`);
      }
    }
  }
  if (has('cleanup failed: ')) return answer('could-not-verify', 'the cleanup after the fork test failed');
  if (passed !== true) return answer('could-not-verify', 'the result line matches, but the test run failed');
  return answer('matched', 'the expected outcome');
}

/** 1 if any row is different; otherwise 2 if any row is not matched, or there are no rows; otherwise 0. */
export function exitCodeFor(results) {
  if (results.some((r) => r.result === 'different')) return 1;
  return results.length > 0 && results.every((r) => r.result === 'matched') ? 0 : 2;
}
