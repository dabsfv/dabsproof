// The entry of the paid command, and its only place that touches the process. From the process it reads the
// argument list, the user id, whether stdin and stderr are a terminal, and one typed line; it reads no
// environment. The plan and the question go to stderr, the report to stdout. See site-check-cli.ts.
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PAID_CLI_SENTENCES, type PaidAnswer, runPaidCli } from './site-check-cli.js';

// Node would print an unexpected error, with its text and file paths, and exit with 1.
process.on('uncaughtException', () => process.exit(2));

/** One line typed by a person at a terminal. Nothing else can answer. */
function askAtTerminal(plan: readonly string[]): Promise<PaidAnswer> {
  if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) return Promise.resolve({ kind: 'no-terminal' });
  process.stderr.write(`${plan.join('\n')}\n`);
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    let answered = false;
    rl.once('close', () => {
      if (!answered) done({ kind: 'no-answer' });
    });
    rl.question(PAID_CLI_SENTENCES['plan-ask'], (text) => {
      answered = true;
      rl.close();
      done({ kind: 'text', text });
    });
  });
}

/** The repo root, three folders above this built file; '' if it cannot be found. */
function repoRoot(): string {
  try {
    return realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
  } catch {
    return '';
  }
}

const out = await runPaidCli(process.argv.slice(2), {
  now: () => Math.floor(Date.now() / 1000),
  uid: typeof process.getuid === 'function' ? process.getuid() : -1,
  repoRoot: repoRoot(),
  ask: askAtTerminal,
});
if (out.stderr.length > 0) process.stderr.write(`${out.stderr.join('\n')}\n`);
if (out.stdout !== '') process.stdout.write(out.stdout);
process.exitCode = out.exitCode;
