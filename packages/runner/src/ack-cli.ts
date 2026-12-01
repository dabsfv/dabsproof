// The command that closes one unfinished journal attempt by hand. Run it yourself, in your own
// Terminal, once no run is using the journal: node packages/runner/dist/ack-cli.js <journal folder>
// With the folder alone it shows the one unfinished attempt and writes nothing. With
// --confirm <run> <att> <fp> --no-run-active it closes that attempt through acknowledgeUnfinished,
// which writes one closing line and nothing else. It sends nothing, reads no key and no environment,
// and never prints the folder, a raw journal line, a stack trace or an error message: only the
// attempt's values as the journal's own checks accepted them, fixed text, and fixed refusal codes.
// The process wrapper (the command line, output and exit code) is ack-cli-main.ts.
import { type AcknowledgeResult, acknowledgeUnfinished } from './journal.js';

/** How a person runs the built command, as the shown text tells them. */
export const ACK_COMMAND = 'node packages/runner/dist/ack-cli.js';

export type AckArgsCode = 'args-invalid' | 'confirm-invalid' | 'no-run-active-required';
export type AckArgs =
  | { ok: true; dir: string; confirm: { run: string; att: number; fp: string } | null }
  | { ok: false; code: AckArgsCode };
export interface AckRun {
  /** 0: shown or closed; 1: refused by the journal; 2: the arguments were refused. */
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

// The journal's own run and fp rules; a run may not start with "-" here, so it is never read as a flag.
const RUN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const ATT = /^(?:0|[1-9][0-9]{0,8})$/;
const FP = /^fp1:[A-Za-z0-9_-]{43}$/;
const CODE = /^[a-z0-9-]{3,64}$/;

/**
 * Exactly one folder, plus optionally --confirm <run> <att> <fp> and --no-run-active. Anything
 * unknown, repeated or empty is args-invalid; a confirm value of the wrong shape is confirm-invalid;
 * --confirm without --no-run-active is no-run-active-required, and the journal is not opened.
 */
export function parseAckArgs(argv: readonly string[]): AckArgs {
  let dir: string | null = null;
  let confirm: string[] | null = null;
  let noRunActive = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (typeof a !== 'string' || a === '') return { ok: false, code: 'args-invalid' };
    if (a === '--confirm') {
      if (confirm !== null) return { ok: false, code: 'args-invalid' };
      confirm = argv.slice(i + 1, i + 4);
      i += 3;
    } else if (a === '--no-run-active') {
      if (noRunActive) return { ok: false, code: 'args-invalid' };
      noRunActive = true;
    } else if (a.startsWith('-')) {
      return { ok: false, code: 'args-invalid' };
    } else {
      if (dir !== null) return { ok: false, code: 'args-invalid' };
      dir = a;
    }
  }
  if (dir === null) return { ok: false, code: 'args-invalid' };
  if (confirm === null) return noRunActive ? { ok: false, code: 'args-invalid' } : { ok: true, dir, confirm: null };
  const [run = '', att = '', fp = ''] = confirm;
  if (confirm.length !== 3 || !RUN.test(run) || !ATT.test(att) || !FP.test(fp)) {
    return { ok: false, code: 'confirm-invalid' };
  }
  if (!noRunActive) return { ok: false, code: 'no-run-active-required' };
  return { ok: true, dir, confirm: { run, att: Number(att), fp } };
}

type Shown = Extract<AcknowledgeResult, { reason: 'confirmation-required' }>;
type Closed = Extract<AcknowledgeResult, { ok: true }>;

/** What is unfinished, what to check, and the confirm form to type. */
export function shownText(r: Shown): string {
  const u = r.unfinished;
  const t = u.terms;
  const sent = u.last === 'send-begin';
  return `${[
    'One attempt in this journal has no closing line:',
    `  run: ${u.run}`,
    `  att: ${u.att}`,
    `  last event: ${u.last}`,
    `  fp: ${u.fp}`,
    `  route: ${u.route}`,
    `  terms: network ${t.network}, asset ${t.asset}, payTo ${t.payTo}, value ${t.value}`,
    ...(sent
      ? [
          `  validBefore: ${r.validBefore ?? t.validBefore}`,
          'The paid request may have left, so the payment could still settle until validBefore.',
          'If you can, check on the chain whether it settled; this command does not.',
          'Closing it writes an outcome of could-not-verify, and its value counts as spent.',
        ]
      : ['The paid request was not sent. Closing it writes a refused line, and nothing counts as spent.']),
    r.note,
    'To close it, type:',
    `  ${ACK_COMMAND} <journal folder> --confirm ${u.run} ${u.att} ${u.fp} --no-run-active`,
    'Nothing was written.',
  ].join('\n')}\n`;
}

/** One line: what was written, and whether the value counts as spent. */
export function closedText(r: Closed): string {
  const what = `Closed run ${r.run} att ${r.att} (last event ${r.last})`;
  return r.wrote === 'outcome'
    ? `${what}: wrote an outcome of could-not-verify, reason acknowledged. Its value ${r.spent} counts as spent.\n`
    : `${what}: wrote a refused line, reason acknowledged. Nothing was sent, so nothing counts as spent.\n`;
}

const refusal = (code: string, exitCode: 1 | 2): AckRun => ({
  exitCode,
  stdout: '',
  stderr: `${CODE.test(code) ? code : 'unexpected'}\n`,
});

/** Runs the command on its arguments; never throws, and holds no path or outside text in what it returns. */
export function runAck(argv: readonly string[], options: { repoRoot: string; clock: () => number }): AckRun {
  try {
    const args = parseAckArgs(argv);
    if (!args.ok) return refusal(args.code, 2);
    const r = acknowledgeUnfinished({
      dir: args.dir,
      repoRoot: options.repoRoot,
      clock: options.clock,
      ...(args.confirm === null ? {} : { confirm: { ...args.confirm, noRunActive: true } }),
    });
    if (r.ok) return { exitCode: 0, stdout: closedText(r), stderr: '' };
    if (r.reason === 'confirmation-required') return { exitCode: 0, stdout: shownText(r), stderr: '' };
    return refusal(r.reason, 1);
  } catch {
    return refusal('unexpected', 1);
  }
}
