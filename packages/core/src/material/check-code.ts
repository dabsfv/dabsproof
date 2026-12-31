// X402-06.facilitator-config-source: reads the source files a seller names, and judges where the facilitator's
// address comes from. The code is read as text: nothing is run, imported, sent or written. The report it returns
// holds file names, line numbers and fixed codes only: never code, a name used in the code, or a value.
import type { Outcome } from '@dabsproof/registry';
import { capOutcome } from '../evidence/logger.js';
import { createRunContext, type RunContext } from '../evidence/run-context.js';
import { exitCodeFor } from '../static/analyse.js';
import { countLines, fileNameOf, type LogFile, type LogPlace, mayHoldPayment } from './check-logs.js';
import { findFacilitatorSources, type SourceProblem } from './facilitator-source.js';
import { MAX_SOURCE_BYTES, parseSource } from './parse-source.js';
import { type ReadProblem, type ReadResult, readNamedText } from './read-text.js';

/** Why something in the code could not be judged. Any one of these rules out found no problem. */
export type CodeProblem =
  | ReadProblem
  | SourceProblem
  | 'no-files'
  | 'no-place'
  | 'cannot-parse'
  | 'incomplete'
  | 'name-withheld';

export interface CodeUnclear {
  problem: CodeProblem;
  /** Null when the problem is about all the files together. */
  file: number | null;
  /** Null when the problem is about a whole file. */
  line: number | null;
}
export interface CodeReport {
  files: LogFile[];
  /** How many places a facilitator address is used. */
  places: number;
  /** The places where the address may come from the request. */
  fromRequest: LogPlace[];
  /** The places where the client's address comes from an environment setting that could be empty. */
  emptySetting: LogPlace[];
  unclear: CodeUnclear[];
  outcome: Outcome;
  exitCode: 0 | 1 | 2;
}
export interface CodeCheck {
  report: CodeReport;
  /** Holds, in memory only, the values that must not appear in any output. */
  ctx: RunContext;
}

/** The check. read is how a named file is read; a test may give its own. */
export function checkCodeFiles(
  paths: readonly string[],
  read: (path: string) => ReadResult = (path) => readNamedText(path, MAX_SOURCE_BYTES),
): CodeCheck {
  const ctx = createRunContext();
  const fromRequest: LogPlace[] = [];
  const emptySetting: LogPlace[] = [];
  const unclear: CodeUnclear[] = [];
  let places = 0;

  if (paths.length === 0) unclear.push({ problem: 'no-files', file: null, line: null });
  const files = paths.map((path, i): LogFile => {
    const file = i + 1;
    const name = fileNameOf(path);
    // A payment typed in place of a file name must not be shown.
    const show = !mayHoldPayment(path, (value) => ctx.registerSecret(value)) && !ctx.holdsSecret(name);
    if (!show) {
      ctx.noteWithheld();
      unclear.push({ problem: 'name-withheld', file, line: null });
    }
    const shown = show ? name : null;
    const got = read(path);
    if (!got.ok) {
      unclear.push({ problem: got.problem, file, line: null });
      return { name: shown, lines: null };
    }
    const parsed = parseSource(got.text, name);
    if (!parsed.ok) {
      unclear.push({ problem: 'cannot-parse', file, line: null });
      return { name: shown, lines: null };
    }
    const found = findFacilitatorSources(parsed.program, parsed.lineOf);
    places += found.places;
    for (const line of found.fromRequest) fromRequest.push({ file, line });
    for (const line of found.emptySetting) emptySetting.push({ file, line });
    for (const { problem, line } of found.unclear) unclear.push({ problem, file, line });
    if (found.incomplete) unclear.push({ problem: 'incomplete', file, line: null });
    return { name: shown, lines: countLines(got.text) };
  });
  if (places === 0) unclear.push({ problem: 'no-place', file: null, line: null });

  const judged: Outcome = fromRequest.length
    ? 'found-a-problem'
    : unclear.length
      ? 'could-not-verify'
      : 'found-no-problem';
  const outcome = capOutcome(judged, ctx.withheld);
  return {
    report: { files, places, fromRequest, emptySetting, unclear, outcome, exitCode: exitCodeFor([{ outcome }]) },
    ctx,
  };
}
