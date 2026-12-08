// The evidence bundle of an outside run: what it holds, and the one file it goes in. It connects to nothing.
//
// No text from the site is ever written. Every value is one of our own codes or sentences, a time, a count,
// a status number, a SHA-256, or a value from the signed authorisation. Terms are written only for a route
// that matched, and then from the authorisation, not from the reply. The authorisation's ID and the names in
// it are left out: its SHA-256 says which file it was.
//
// The file is made before anything is looked up or sent, so a bad path stops the run first. It is new, of
// mode 600, in a folder of mode 700 that is the person's own and outside every git repo. Nothing is ever
// replaced. If the program is killed, an empty file is left behind.
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  realpathSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { getCheck } from '@dabsproof/registry';
import { SITE_CHECKS, type SiteAuthorisation } from './site-authorisation.js';
import type { RouteFacts } from './site-preflight.js';

export const BUNDLE_SENTENCES = Object.freeze({
  'as-authorised': 'Every listed route asks for payment as authorised. No check was run.',
  coverage: 'This shows only what each route answered to one request without payment. It is not a check result.',
  'bundle-path': 'The bundle needs the full path of a new file.',
  'bundle-folder': "The bundle's folder does not exist, or is a link or not yours.",
  'bundle-in-repo': 'The bundle must not be inside a git repo.',
  'bundle-folder-mode': "The bundle's folder must be open to you only (mode 700).",
  'bundle-exists': 'A file with the name of the bundle already exists, so nothing was sent.',
  'bundle-not-created': 'The bundle could not be created, so nothing was sent.',
  'bundle-not-written': 'The run has ended, but its bundle could not be written.',
  'run-failed': 'Something went wrong, so the run stopped.',
});
export type BundleCode = keyof typeof BUNDLE_SENTENCES;
export interface BundleRefusal {
  readonly ok: false;
  readonly code: BundleCode;
  readonly sentence: string;
}
const no = (code: BundleCode): BundleRefusal => Object.freeze({ ok: false, code, sentence: BUNDLE_SENTENCES[code] });

// ---- what it holds ----

export interface SiteBundle {
  readonly formatVersion: 1;
  readonly kind: 'site-preflight';
  readonly runId: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly authorisation: {
    readonly sha256: string;
    readonly starts: string;
    readonly expires: string;
    readonly statementVersion: number;
    readonly statementStatus: string;
  };
  readonly host: string;
  readonly proof: {
    readonly method: string;
    readonly checks: readonly { readonly at: string; readonly code: string }[];
  };
  readonly routes: readonly {
    readonly path: string;
    readonly at: string;
    readonly status: number | null;
    readonly code: string;
    readonly bodySha256: string | null;
    readonly bodyLength: number | null;
    readonly terms:
      | readonly {
          readonly scheme: string;
          readonly network: string;
          readonly asset: string;
          readonly amount: string;
          readonly payTo: string;
          readonly maxTimeoutSeconds: number;
        }[]
      | null;
  }[];
  readonly requests: {
    readonly total: number;
    readonly perRoute: readonly { readonly path: string; readonly count: number }[];
  };
  readonly payments: { readonly count: number; readonly spent: string };
  readonly checks: readonly { readonly id: string; readonly version: number; readonly result: 'left-out' }[];
  readonly outcome: { readonly code: string; readonly sentence: string; readonly exitCode: 0 | 2 };
  readonly coverage: string;
}

export interface BundleFacts {
  readonly authorisation: SiteAuthorisation;
  readonly authorisationSha256: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly proofChecks: SiteBundle['proof']['checks'];
  readonly routes: readonly RouteFacts[];
  readonly requests: SiteBundle['requests'];
  readonly outcome: SiteBundle['outcome'];
}

const isoTime = (seconds: number): string => new Date(seconds * 1000).toISOString();

/** Copies each field by name, so that nothing else in the facts can come along. */
export function buildBundle(facts: BundleFacts): SiteBundle {
  const { authorisation: a, outcome, requests } = facts;
  return {
    formatVersion: 1,
    kind: 'site-preflight',
    runId: randomBytes(8).toString('hex'),
    startedAt: facts.startedAt,
    endedAt: facts.endedAt,
    authorisation: {
      sha256: facts.authorisationSha256,
      starts: isoTime(a.starts),
      expires: isoTime(a.expires),
      statementVersion: a.statementVersion,
      statementStatus: a.statementStatus,
    },
    host: a.host,
    proof: { method: a.proof.method, checks: facts.proofChecks.map(({ at, code }) => ({ at, code })) },
    routes: facts.routes.map((r) => ({
      path: r.path,
      at: r.at,
      status: r.status,
      code: r.code,
      bodySha256: r.bodySha256,
      bodyLength: r.bodyLength,
      // The preflight gives terms only once each is known to match. The price is digits, within the cap.
      terms:
        r.terms?.map((t) => ({
          scheme: 'exact',
          network: a.network,
          asset: a.asset,
          amount: t.amount,
          payTo: a.routes.find((route) => route.path === r.path)?.payTo ?? '',
          maxTimeoutSeconds: t.maxTimeoutSeconds,
        })) ?? null,
    })),
    requests: { total: requests.total, perRoute: requests.perRoute.map(({ path, count }) => ({ path, count })) },
    payments: { count: 0, spent: '0' },
    checks: SITE_CHECKS.map((id) => ({ id, version: versionOf(id), result: 'left-out' })),
    outcome: { code: outcome.code, sentence: outcome.sentence, exitCode: outcome.exitCode },
    coverage: BUNDLE_SENTENCES.coverage,
  };
}
function versionOf(id: string): number {
  const entry = getCheck(id);
  return entry !== undefined && 'version' in entry ? entry.version : 0;
}

// ---- the file ----

const exists = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** True if this folder, or any folder above it, is a git repo, a worktree or the inside of one. */
function insideRepo(folder: string): boolean {
  for (let at = folder; ; at = dirname(at)) {
    if (exists(join(at, '.git'))) return true;
    if (['HEAD', 'objects', 'refs'].every((name) => exists(join(at, name)))) return true;
    if (dirname(at) === at) return false;
  }
}

export interface BundleFile {
  /** Writes the bundle and closes the file. False if it could not; the file is then left empty. Once only. */
  readonly write: (bundle: SiteBundle) => boolean;
}

/** Makes the new, empty file, or refuses. Never throws. */
export function createBundleFile(path: unknown): { readonly ok: true; readonly file: BundleFile } | BundleRefusal {
  if (typeof path !== 'string' || path.includes('\0') || !isAbsolute(path) || resolve(path) !== path) {
    return no('bundle-path');
  }
  let fd: number;
  try {
    const folder = dirname(path);
    const stats = lstatSync(folder, { throwIfNoEntry: false });
    if (stats === undefined || !stats.isDirectory() || stats.uid !== process.getuid?.()) return no('bundle-folder');
    // The path as given, and where it really leads if a folder higher up is a link.
    if (insideRepo(folder) || insideRepo(realpathSync(folder))) return no('bundle-in-repo');
    if ((stats.mode & 0o7777) !== 0o700) return no('bundle-folder-mode');
    // O_EXCL: never an existing file, and never through a link.
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch (e) {
    return no((e as { code?: unknown }).code === 'EEXIST' ? 'bundle-exists' : 'bundle-not-created');
  }
  try {
    fchmodSync(fd, 0o600);
  } catch {
    closeSync(fd);
    return no('bundle-not-created');
  }
  let used = false;
  const write = (bundle: SiteBundle): boolean => {
    // Once closed, the same number could belong to another file.
    if (used) return false;
    used = true;
    return writeAll(fd, `${JSON.stringify(bundle, null, 2)}\n`);
  };
  return { ok: true, file: { write } };
}

function writeAll(fd: number, text: string): boolean {
  try {
    const bytes = Buffer.from(text, 'utf8');
    for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
    fsyncSync(fd);
    closeSync(fd);
    return true;
  } catch {
    try {
      ftruncateSync(fd, 0);
      closeSync(fd);
    } catch {
      // Nothing more to do.
    }
    return false;
  }
}
