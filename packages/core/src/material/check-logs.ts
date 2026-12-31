// X402-05.logging: reads the log files a seller names, and judges whether they hold a signed payment.
// Nothing is sent, run or written. The report it returns holds file names, line numbers and fixed codes only:
// never a line, a value, a length or the marker word.
import type { Outcome } from '@dabsproof/registry';
import { LIMITS } from '../evidence/limits.js';
import { capOutcome } from '../evidence/logger.js';
import { createRunContext, type RunContext } from '../evidence/run-context.js';
import { exitCodeFor } from '../static/analyse.js';
import { findLogPayments, type LogFindings } from './log-payments.js';
import { type ReadProblem, type ReadResult, readNamedText } from './read-text.js';

/** Why something in the material could not be judged. Any one of these rules out found no problem. */
export type LogProblem =
  | ReadProblem
  | 'no-files'
  | 'no-marker'
  | 'lone-signature'
  | 'cut-short'
  | 'incomplete'
  | 'name-withheld';

export interface LogFile {
  /** The name to show (never the folder), or null when it was withheld. */
  name: string | null;
  /** How many lines were read, or null when the file was not read. */
  lines: number | null;
}
export interface LogPlace {
  /** The file's place in the order given, from 1. */
  file: number;
  line: number;
}
export interface LogUnclear {
  problem: LogProblem;
  /** Null when the problem is about all the files together. */
  file: number | null;
  /** Null when the problem is about a whole file. */
  line: number | null;
}
export interface LogReport {
  files: LogFile[];
  /** How many lines hold the marker word. */
  markerLines: number;
  /** Every line that holds a signed payment. */
  payments: LogPlace[];
  unclear: LogUnclear[];
  outcome: Outcome;
  exitCode: 0 | 1 | 2;
}
export interface LogCheck {
  report: LogReport;
  /** Holds, in memory only, the values that must not appear in any output. */
  ctx: RunContext;
}

/** The marker: 8 to 128 letters, digits, hyphens and underscores, starting with a letter or digit. */
export const isLogMarker = (word: unknown): word is string =>
  typeof word === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(word);

/** At most this many private values are kept for the check of the output; past it, no file name is shown. */
const MAX_SECRETS = 4_000;

export const fileNameOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? '';

export function countLines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return text === '' || text.endsWith('\n') ? n : n + 1;
}

/** How many lines hold the marker. */
function linesWith(text: string, marker: string): number {
  let n = 0;
  for (let i = text.indexOf(marker); i !== -1; ) {
    n++;
    const end = text.indexOf('\n', i);
    i = end === -1 ? -1 : text.indexOf(marker, end);
  }
  return n;
}

/** Looks through one text. Anything thrown is dropped, because its message could quote the text. */
function look(text: string, onSecret: (value: string) => void): LogFindings {
  try {
    return findLogPayments(text, onSecret);
  } catch {
    return { payments: [], loneSignatures: [], cutShort: [], incomplete: true };
  }
}

/** True when what was typed as a file name may itself hold a payment, so that it must not be shown. */
export function mayHoldPayment(typed: string, onSecret: (value: string) => void): boolean {
  const found = look(typed, onSecret);
  return found.incomplete || [found.payments, found.loneSignatures, found.cutShort].some((l) => l.length > 0);
}

/** The check. read is how a named file is read; a test may give its own, so that no payment is ever in a file. */
export function checkLogFiles(
  paths: readonly string[],
  marker: string,
  read: (path: string) => ReadResult = readNamedText,
): LogCheck {
  const ctx = createRunContext();
  const seen = new Set<string>();
  const remember = (value: string): void => {
    if (value.length < LIMITS.minSecretLength || seen.size > MAX_SECRETS || seen.has(value)) return;
    seen.add(value);
    if (seen.size <= MAX_SECRETS) ctx.registerSecret(value);
  };
  const payments: LogPlace[] = [];
  const unclear: LogUnclear[] = [];
  const lines: (number | null)[] = [];
  /** The files whose name is not shown. */
  const withheld = new Set<number>();
  const markerOk = isLogMarker(marker);
  let markerLines = 0;

  if (paths.length === 0) unclear.push({ problem: 'no-files', file: null, line: null });
  paths.forEach((path, i) => {
    const file = i + 1;
    // A payment typed in place of a file name must not be shown either.
    if (mayHoldPayment(path, remember)) withheld.add(file);
    const got = read(path);
    if (!got.ok) {
      lines.push(null);
      unclear.push({ problem: got.problem, file, line: null });
      return;
    }
    lines.push(countLines(got.text));
    if (markerOk) markerLines += linesWith(got.text, marker);
    const found = look(got.text, remember);
    for (const line of found.payments) payments.push({ file, line });
    for (const line of found.loneSignatures) unclear.push({ problem: 'lone-signature', file, line });
    for (const line of found.cutShort) unclear.push({ problem: 'cut-short', file, line });
    if (found.incomplete) unclear.push({ problem: 'incomplete', file, line: null });
  });
  if (markerLines === 0) unclear.push({ problem: 'no-marker', file: null, line: null });

  const files = paths.map((path, i): LogFile => {
    const name = fileNameOf(path);
    const show = !withheld.has(i + 1) && seen.size <= MAX_SECRETS && !ctx.holdsSecret(name);
    if (!show) {
      ctx.noteWithheld();
      unclear.push({ problem: 'name-withheld', file: i + 1, line: null });
    }
    return { name: show ? name : null, lines: lines[i] ?? null };
  });
  const judged: Outcome = payments.length
    ? 'found-a-problem'
    : unclear.length
      ? 'could-not-verify'
      : 'found-no-problem';
  const outcome = capOutcome(judged, ctx.withheld);
  return { report: { files, markerLines, payments, unclear, outcome, exitCode: exitCodeFor([{ outcome }]) }, ctx };
}
