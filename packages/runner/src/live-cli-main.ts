// The process wrapper for live-cli.ts, built as dist/live-cli.js, and the only live file that touches the
// process. main takes a process-like object and the helpers, so a test can give fakes; the last line calls
// it with the real process, and only when this file is the script Node was started with.
//
// From the process it reads only the argument list after the script name and the user id. The repo folder
// is found from this file's own place (three folders below the repo root once built), never from the
// environment or the working folder. The folder helpers, the clock, the random source and sleep are the
// real ones. It calls runLiveCli and nothing else from the live script, writes stdout and stderr exactly as
// returned, and sets the exit code from the result. It reads no environment, no home folder and no key
// file: the home folder only ever arrives as the --home argument.
import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type LiveRunDeps, runLiveCli } from './live-cli.js';

/** The parts of a process main uses: never its environment. */
export interface LiveProcess {
  readonly argv: readonly string[];
  readonly getuid?: () => number;
  readonly stdout: { write: (text: string) => unknown };
  readonly stderr: { write: (text: string) => unknown };
  exitCode?: number | string | null | undefined;
}

/** Everything runLiveCli needs besides the arguments and the user id. */
export type LiveHelpers = Omit<LiveRunDeps, 'uid'>;

/** The refusal when the user id cannot be read: one fixed code line, exit code 2. */
export const NO_USER_ID = 'user-id-unavailable';

/** The repo root, three folders above the given module's folder, with links resolved; '' if it cannot be found. */
export function repoRootFrom(moduleUrl: string): string {
  try {
    return realpathSync(fileURLToPath(new URL('../../../', moduleUrl))).replace(/\/$/, '');
  } catch {
    return '';
  }
}

/** The real folder helpers: look without following a link, make one folder at 0700, set a mode. */
export const realFolders: LiveHelpers['folders'] = {
  look: (path) => {
    const s = lstatSync(path, { throwIfNoEntry: false });
    return s === undefined
      ? null
      : { isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink(), uid: s.uid, mode: s.mode };
  },
  make: (path) => {
    mkdirSync(path, { mode: 0o700 });
  },
  setMode: (path, mode) => {
    chmodSync(path, mode);
  },
};

/** The real helpers, with the repo root found from the given module's place. */
export function realHelpers(moduleUrl: string): LiveHelpers {
  return {
    repoRoot: repoRootFrom(moduleUrl),
    folders: realFolders,
    clock: () => Math.floor(Date.now() / 1000),
    random: (n) => new Uint8Array(randomBytes(n)),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** Runs the live script once with the given process and helpers, then writes its result. */
export async function main(proc: LiveProcess, helpers: LiveHelpers): Promise<void> {
  let out: { stdout: string; stderr: string; exitCode: number };
  let uid: number | undefined;
  try {
    uid = typeof proc.getuid === 'function' ? proc.getuid() : undefined;
  } catch {
    uid = undefined;
  }
  if (uid === undefined || !Number.isInteger(uid)) {
    out = { stdout: '', stderr: `${NO_USER_ID}\n`, exitCode: 2 };
  } else {
    out = await runLiveCli(proc.argv.slice(2), { ...helpers, uid });
  }
  if (out.stdout !== '') proc.stdout.write(out.stdout);
  if (out.stderr !== '') proc.stderr.write(out.stderr);
  proc.exitCode = out.exitCode;
}

/** True only when the script Node was started with is this file. */
export function isEntry(scriptPath: string | undefined, moduleUrl: string): boolean {
  try {
    return typeof scriptPath === 'string' && realpathSync(scriptPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isEntry(process.argv[1], import.meta.url)) void main(process, realHelpers(import.meta.url));
