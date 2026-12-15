// The payment journal on disk: one append-only file, journal.jsonl, in a folder the caller names. It is
// opened, read back through the line rules in journal-format.ts, and added to one whole line at a time,
// each line written once and flushed to disk (fsync) before append returns. Nothing here signs, holds
// a key, sends anything, or reads the environment. This code never creates the folder, and never
// deletes, shortens, renames or changes the mode of the file: the only file calls are open, fstat,
// lstat, realpath, read, write, fsync and close.
//
// Before anything is written, the folder must be a plain absolute path outside the repo folder and
// outside the product's own config folder, and must already exist as a real folder (not a link), owned
// by the current user, outside every git repo or worktree (both as given and by its real path, so that a
// link higher up cannot hide one), with mode exactly 0700. The file is opened without following a link, and the
// open file must be a plain file owned by the current user, with mode exactly 0600, one hard link, and
// the same device and inode as the path right after the open. A journal larger than the cap (1 MiB, or
// a lower cap the caller sets), one that does not parse cleanly, one whose order is broken, or one
// with an attempt that has no closing line is refused, and the file is closed again. No result holds
// a path, an error message or a line's values; only reason codes, and for unfinished attempts their
// run, att and last event.
//
// A separate route, acknowledgeUnfinished, lets a person close one attempt that has no closing line,
// so that the journal can be opened again. It runs the same checks but never creates the file, needs
// a confirmation that names the attempt and says no run is active, writes exactly one closing line,
// and gives no journal handle. openJournal never closes an attempt.
//
// Known limits. There is no lock: two processes could open the same journal at once (Node has no
// flock, and a lock file would need a delete). A second writer's lines would break the order and be
// caught as journal-corrupt at the next open, so a later run fails closed, but runs already open do
// not see them. Folders above the journal folder are looked at only for a git repo; whether one of them is
// a link is not checked otherwise. The folder is checked again after the open, by device and inode, but a
// folder swapped and swapped back between the two looks could not be seen.
//
// Used today by the live script and the paid command for an outside site, which open the journal with
// openJournal; by the acknowledge command, which calls acknowledgeUnfinished; and by the two payment steps
// (local and outside), which add lines through the handle they are given. The isolation tests limit which
// files may name those modules, so their file names are not written here.
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { brand } from '@dabsproof/brand';
import { insideGitRepo } from './git-folder.js';
import {
  buildLine,
  checkOrder,
  findUnfinished,
  JOURNAL_VERSION,
  type JournalEntry,
  type JournalEvent,
  type JournalReason,
  parseJournal,
} from './journal-format.js';

export const JOURNAL_FILE_NAME = 'journal.jsonl';
/** The largest journal this code opens or grows: a caller may lower it, never raise it. */
export const MAX_JOURNAL_BYTES = 1024 * 1024;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export type JournalOpenReason =
  | 'journal-dir-invalid'
  | 'journal-in-repo'
  | 'journal-unwritable'
  | 'journal-full'
  | 'journal-corrupt'
  | 'value-not-allowed';
type FormatReason = 'key-not-allowed' | 'value-not-allowed' | 'event-invalid' | 'line-too-long';
export type JournalAppendReason = FormatReason | 'order-invalid' | 'journal-full' | 'journal-write-failed';
export type UnfinishedAttempt = { run: string; att: number; last: JournalEvent };

export interface JournalOptions {
  /** The folder the journal lives in: absolute, already there, mode 0700, outside repoRoot. */
  dir: unknown;
  /** The repo folder, so that dir can be kept out of it. */
  repoRoot: unknown;
  /** This run's id, written on every line it appends. */
  run: unknown;
  /** A lower cap than MAX_JOURNAL_BYTES; a higher one is cut down to MAX_JOURNAL_BYTES. */
  maxBytes?: unknown;
}

export interface JournalHandle {
  /** The caller gives ev, att, t and the event's own keys; v, run and seq are added here. */
  append: (entry: unknown) => { ok: true } | { ok: false; reason: JournalAppendReason };
  /** Attempts with no closing line: none at open (the open is refused otherwise), plus any since. */
  unfinished: () => UnfinishedAttempt[];
  /** Closes the file; every later append returns journal-write-failed. */
  close: () => void;
}

export type JournalOpenResult =
  | { ok: true; journal: JournalHandle }
  | { ok: false; reason: JournalOpenReason }
  | { ok: false; reason: 'journal-unfinished-entry'; unfinished: UnfinishedAttempt[] };

/**
 * A plain absolute path as text: starts with /, no backslash or NUL, and no empty, "." or ".."
 * segment (so no doubled or trailing slash). Says nothing about where the path really leads.
 */
function isPlainAbsolute(p: unknown): p is string {
  if (typeof p !== 'string' || p === '' || p.includes('\0') || p.includes('\\') || !isAbsolute(p)) return false;
  if (!p.startsWith('/')) return false;
  return p
    .slice(1)
    .split('/')
    .every((s) => s !== '' && s !== '.' && s !== '..');
}

/** True if dir is the repo folder or lies inside it, compared as text and ignoring case. */
function insideRepo(dir: string, repoRoot: string): boolean {
  const x = dir.toLowerCase();
  const y = repoRoot.toLowerCase();
  return x === y || x.startsWith(`${y}/`);
}

/** The product's own config folder name: the last part of brand.configDir, as text, in lower case. */
const CONFIG_FOLDER = (brand.configDir.split('/').pop() ?? '').toLowerCase();

/** True if the path holds a ".config" segment followed at once by the config folder name, ignoring case. */
function namesOwnConfigDir(p: string): boolean {
  if (CONFIG_FOLDER === '') return true;
  const s = p.toLowerCase().split('/');
  return s.some((seg, i) => seg === '.config' && s[i + 1] === CONFIG_FOLDER);
}

const FORMAT_REASONS: readonly string[] = ['key-not-allowed', 'value-not-allowed', 'event-invalid', 'line-too-long'];
/** buildLine gives only format reasons; anything else is reported as value-not-allowed. */
const formatReason = (r: JournalReason): FormatReason =>
  FORMAT_REASONS.includes(r) ? (r as FormatReason) : 'value-not-allowed';

const unfinishedOf = (entries: readonly JournalEntry[]): UnfinishedAttempt[] =>
  findUnfinished(entries).map((u) => ({ run: u.run, att: u.att, last: u.last }));

const closeQuietly = (fd: number) => {
  try {
    closeSync(fd);
  } catch {
    // Nothing more can be done with it; the result stands.
  }
};

/** Steps 1 to 3: the folder's text, before anything on disk is looked at. Null if nothing is wrong. */
function textProblem(dir: unknown, repoRoot: unknown): JournalOpenReason | null {
  if (!isPlainAbsolute(dir)) return 'journal-dir-invalid';
  if (!isPlainAbsolute(repoRoot)) return 'journal-dir-invalid';
  if (insideRepo(dir, repoRoot)) return 'journal-in-repo';
  if (namesOwnConfigDir(dir)) return 'journal-dir-invalid';
  return null;
}

/** The cap: MAX_JOURNAL_BYTES, or the lower one given. Null if the value given is not usable. */
function capOf(maxGiven: unknown): number | null {
  if (maxGiven === undefined) return MAX_JOURNAL_BYTES;
  if (typeof maxGiven !== 'number' || !Number.isSafeInteger(maxGiven) || maxGiven < 1) return null;
  return Math.min(maxGiven, MAX_JOURNAL_BYTES);
}

type Checked =
  | { ok: true; fd: number; entries: JournalEntry[]; size: number }
  | { ok: false; reason: JournalOpenReason };

/** Only for mode 'existing': there is no journal file in the folder, and none was made. */
type Missing = { ok: false; reason: 'journal-missing' };

/**
 * Steps 4 to 8, shared by openJournal and acknowledgeUnfinished: the folder by metadata, the file
 * opened without following a link and checked, its size, and its whole text read back through the
 * line rules and the order rules. Gives the open descriptor, the entries and the size; every refusal
 * closes the descriptor first. Unfinished attempts are left to the caller. Mode 'create' (openJournal)
 * makes the file if it is not there; mode 'existing' (acknowledgeUnfinished) never makes it.
 */
function openChecked(dir: string, maxBytes: number, mode: 'create'): Checked;
function openChecked(dir: string, maxBytes: number, mode: 'existing'): Checked | Missing;
function openChecked(dir: string, maxBytes: number, mode: 'create' | 'existing'): Checked | Missing {
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  const NOFOLLOW = constants.O_NOFOLLOW;
  if (uid < 0 || typeof NOFOLLOW !== 'number' || NOFOLLOW === 0) return { ok: false, reason: 'journal-dir-invalid' };

  // 4: the folder, by metadata only.
  let folder: ReturnType<typeof lstatSync>;
  try {
    folder = lstatSync(dir, { throwIfNoEntry: false });
  } catch {
    return { ok: false, reason: 'journal-dir-invalid' };
  }
  if (folder === undefined || folder.isSymbolicLink() || !folder.isDirectory() || folder.uid !== uid) {
    return { ok: false, reason: 'journal-dir-invalid' };
  }
  // Outside every git repo or worktree: the path as given, and where it really leads if a folder higher up is
  // a link. The same check as the evidence bundle's.
  try {
    if (insideGitRepo(dir) || insideGitRepo(realpathSync(dir))) return { ok: false, reason: 'journal-in-repo' };
  } catch {
    return { ok: false, reason: 'journal-dir-invalid' };
  }
  if ((folder.mode & 0o7777) !== DIR_MODE) return { ok: false, reason: 'journal-dir-invalid' };

  // 5: the file. A link at the file's own name makes the open fail (no link is followed).
  const file = join(dir, JOURNAL_FILE_NAME);
  const create = mode === 'create' ? constants.O_CREAT : 0;
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_APPEND | create | NOFOLLOW, FILE_MODE);
  } catch (e) {
    if (mode === 'existing' && (e as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { ok: false, reason: 'journal-missing' };
    }
    return { ok: false, reason: 'journal-unwritable' };
  }
  // 8: every refusal from here on closes the file first.
  const refuse = <R extends JournalOpenReason>(reason: R): { ok: false; reason: R } => {
    closeQuietly(fd);
    return { ok: false, reason };
  };

  let total = 0;
  let bytes: Uint8Array;
  try {
    const open = fstatSync(fd);
    if (!open.isFile() || open.uid !== uid || (open.mode & 0o7777) !== FILE_MODE || open.nlink !== 1) {
      return refuse('journal-unwritable');
    }
    // The path must still lead to the file that was opened, and the folder must be the one checked.
    const atPath = lstatSync(file, { throwIfNoEntry: false });
    if (atPath === undefined || atPath.isSymbolicLink() || atPath.dev !== open.dev || atPath.ino !== open.ino) {
      return refuse('journal-unwritable');
    }
    const again = lstatSync(dir, { throwIfNoEntry: false });
    if (
      again === undefined ||
      again.isSymbolicLink() ||
      !again.isDirectory() ||
      again.dev !== folder.dev ||
      again.ino !== folder.ino
    ) {
      return refuse('journal-dir-invalid');
    }
    // 6: the size, before anything is read.
    if (open.size > maxBytes) return refuse('journal-full');
    // 7: the whole file, from position 0, through the same descriptor; one byte more than the cap at most.
    bytes = new Uint8Array(maxBytes + 1);
    for (;;) {
      const n = readSync(fd, bytes, total, bytes.length - total, total);
      if (n === 0) break;
      total += n;
      if (total >= bytes.length) break;
    }
  } catch {
    return refuse('journal-unwritable');
  }
  if (total > maxBytes) return refuse('journal-full');

  let text: string;
  try {
    // A byte order mark is kept, so that it fails the line rules rather than being dropped.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, total));
  } catch {
    return refuse('journal-corrupt');
  }
  const parsed = parseJournal(text);
  if (!parsed.ok) return refuse('journal-corrupt');
  if (!checkOrder(parsed.entries).ok) return refuse('journal-corrupt');
  return { ok: true, fd, entries: [...parsed.entries], size: total };
}

/** One write of the whole line, then fsync. False on any error or short write; there is no second try. */
function writeWhole(fd: number, line: Uint8Array): boolean {
  try {
    if (writeSync(fd, line) !== line.length) return false;
    fsyncSync(fd);
    return true;
  } catch {
    return false;
  }
}

/** Runs every check in order; the first that fails gives its reason, and no handle is returned. */
export function openJournal(options: JournalOptions): JournalOpenResult {
  // Each option is read once, so a value cannot change between its check and its use.
  let dir: unknown;
  let repoRoot: unknown;
  let run: unknown;
  let maxGiven: unknown;
  try {
    ({ dir, repoRoot, run, maxBytes: maxGiven } = options);
  } catch {
    return { ok: false, reason: 'journal-dir-invalid' };
  }

  // 1 to 3: the folder's text, before anything on disk is looked at.
  const text = textProblem(dir, repoRoot);
  if (text !== null) return { ok: false, reason: text };

  // The run id must pass the line rules; a refused line of this run is built and thrown away.
  const probe = buildLine({ run, att: 0, seq: 0, t: 0, ev: 'refused', reason: 'run-check' });
  if (!probe.ok) return { ok: false, reason: 'value-not-allowed' };
  const runId = run as string;
  const maxBytes = capOf(maxGiven);
  if (maxBytes === null) return { ok: false, reason: 'journal-dir-invalid' };

  const checked = openChecked(dir as string, maxBytes, 'create');
  if (!checked.ok) return checked;
  const { fd, entries } = checked;
  const left = unfinishedOf(entries);
  if (left.length > 0) {
    closeQuietly(fd);
    return { ok: false, reason: 'journal-unfinished-entry', unfinished: left };
  }

  let size = checked.size;
  // After checkOrder, this run's seq values are 0, 1, 2 and so on, so the next one is their count.
  let seq = entries.filter((e) => e.run === runId).length;
  let usable = true;
  let fdOpen = true;
  const shut = () => {
    usable = false;
    if (!fdOpen) return;
    fdOpen = false;
    closeQuietly(fd);
  };
  const writeFailed = () => {
    shut();
    return { ok: false as const, reason: 'journal-write-failed' as const };
  };

  const append: JournalHandle['append'] = (entry) => {
    if (!usable) return { ok: false, reason: 'journal-write-failed' };
    const copy: Record<string, unknown> = {};
    try {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return { ok: false, reason: 'value-not-allowed' };
      }
      for (const k of Object.keys(entry)) copy[k] = (entry as Record<string, unknown>)[k];
    } catch {
      return { ok: false, reason: 'value-not-allowed' };
    }
    // v, run and seq are this file's to give.
    if ('v' in copy || 'run' in copy || 'seq' in copy) return { ok: false, reason: 'key-not-allowed' };
    const built = buildLine({ ...copy, v: JOURNAL_VERSION, run: runId, seq });
    if (!built.ok) return { ok: false, reason: formatReason(built.reason) };
    const next = Object.freeze(JSON.parse(built.line) as JournalEntry);
    if (!checkOrder([...entries, next]).ok) return { ok: false, reason: 'order-invalid' };
    const line = new TextEncoder().encode(built.line);
    if (size + line.length > maxBytes) return { ok: false, reason: 'journal-full' };
    // Any error or short write leaves the handle unusable, with no second try.
    if (!writeWhole(fd, line)) return writeFailed();
    entries.push(next);
    size += line.length;
    seq += 1;
    return { ok: true };
  };

  const journal: JournalHandle = Object.freeze({
    append,
    unfinished: () => unfinishedOf(entries),
    close: shut,
  });
  return { ok: true, journal };
}

export type AcknowledgeTerms = { network: string; asset: string; payTo: string; value: string; validBefore: string };
export type AcknowledgeDetails = {
  run: string;
  att: number;
  last: JournalEvent;
  fp: string;
  route: string;
  terms: AcknowledgeTerms;
};
export type AcknowledgeReason =
  | Exclude<JournalOpenReason, 'value-not-allowed'>
  | 'journal-nothing-unfinished'
  | 'journal-several-unfinished'
  | 'confirmation-invalid'
  | 'confirmation-mismatch'
  | JournalAppendReason;
export type AcknowledgeResult =
  | {
      ok: true;
      run: string;
      att: number;
      fp: string;
      last: JournalEvent;
      wrote: 'outcome' | 'refused';
      route: string;
      terms: AcknowledgeTerms;
      /** True only when the attempt reached send-begin: the paid request may have left. */
      countAsSpent: boolean;
      /** The value when countAsSpent, else '0'. */
      spent: string;
    }
  | {
      ok: false;
      reason: 'confirmation-required';
      unfinished: AcknowledgeDetails;
      note: string;
      /** Only when the attempt reached send-begin: the payment could still settle until then. */
      validBefore?: string;
    }
  | { ok: false; reason: AcknowledgeReason };

export interface AcknowledgeOptions {
  dir: unknown;
  repoRoot: unknown;
  maxBytes?: unknown;
  /** Left out to see what is unfinished; given to close it. */
  confirm?: unknown;
  /** Whole seconds, for the closing line's t. */
  clock: unknown;
}

/** A frozen refusal with its reason code only. */
const no = (reason: AcknowledgeReason): AcknowledgeResult => Object.freeze({ ok: false, reason });

const NO_RUN_ACTIVE_NOTE =
  'Before you confirm, make sure no run is using this journal: a run still going could send after this.';

/**
 * Closes the one attempt that has no closing line, for a person who has looked at it. Without
 * confirm it writes nothing and gives the attempt's details. With confirm { run, att, fp,
 * noRunActive: true } naming that attempt, it writes one line: an outcome of could-not-verify after
 * send-begin, or a refused line after intent or signed, both with reason acknowledged. The file is
 * closed before it returns, on every path. It never creates the journal file: a folder without one
 * gives journal-nothing-unfinished.
 */
export function acknowledgeUnfinished(options: AcknowledgeOptions): AcknowledgeResult {
  let dir: unknown;
  let repoRoot: unknown;
  let maxGiven: unknown;
  let confirm: unknown;
  let clock: unknown;
  try {
    ({ dir, repoRoot, maxBytes: maxGiven, confirm, clock } = options);
  } catch {
    return no('journal-dir-invalid');
  }
  const text = textProblem(dir, repoRoot);
  if (text !== null) return no(text);
  const maxBytes = capOf(maxGiven);
  if (maxBytes === null || typeof clock !== 'function') return no('journal-dir-invalid');

  // The file is opened only if it is already there: a folder with no journal has nothing unfinished,
  // and is left exactly as it was.
  const checked = openChecked(dir as string, maxBytes, 'existing');
  if (!checked.ok) return no(checked.reason === 'journal-missing' ? 'journal-nothing-unfinished' : checked.reason);
  const { fd, entries, size } = checked;
  try {
    const left = unfinishedOf(entries);
    if (left.length === 0) return no('journal-nothing-unfinished');
    if (left.length > 1) return no('journal-several-unfinished');
    const u = left[0] as UnfinishedAttempt;
    // Every unfinished attempt begins with its intent line, which holds the fp, route and terms.
    const intent = entries.find((e) => e.run === u.run && e.att === u.att && e.ev === 'intent');
    if (intent === undefined) return no('journal-corrupt');
    const details: AcknowledgeDetails = {
      run: u.run,
      att: u.att,
      last: u.last,
      fp: String(intent.fp),
      route: String(intent.route),
      terms: {
        network: String(intent.network),
        asset: String(intent.asset),
        payTo: String(intent.payTo),
        value: String(intent.value),
        validBefore: String(intent.validBefore),
      },
    };
    const sendBegun = u.last === 'send-begin';
    if (confirm === undefined) {
      return Object.freeze({
        ok: false as const,
        reason: 'confirmation-required' as const,
        unfinished: Object.freeze({ ...details, terms: Object.freeze({ ...details.terms }) }),
        note: NO_RUN_ACTIVE_NOTE,
        ...(sendBegun ? { validBefore: details.terms.validBefore } : {}),
      });
    }
    // The confirmation's shape first, then whether it names this attempt.
    if (typeof confirm !== 'object' || confirm === null || Array.isArray(confirm)) {
      return no('confirmation-invalid');
    }
    const c = confirm as Record<string, unknown>;
    const { run: cRun, att: cAtt, fp: cFp, noRunActive } = c;
    if (noRunActive !== true || typeof cRun !== 'string' || typeof cAtt !== 'number' || typeof cFp !== 'string') {
      return no('confirmation-invalid');
    }
    if (cRun !== details.run || cAtt !== details.att || cFp !== details.fp) {
      return no('confirmation-mismatch');
    }

    let t: unknown;
    try {
      t = (clock as () => unknown)();
    } catch {
      t = -1;
    }
    // The attempt's own run; its seq values are 0, 1, 2 and so on, so the next one is their count.
    const seq = entries.filter((e) => e.run === u.run).length;
    const base = { v: JOURNAL_VERSION, run: u.run, att: u.att, seq, t };
    const entry = sendBegun
      ? { ...base, ev: 'outcome', fp: details.fp, result: 'could-not-verify', reason: 'acknowledged' }
      : { ...base, ev: 'refused', reason: 'acknowledged', route: details.route };
    const built = buildLine(entry);
    if (!built.ok) return no(formatReason(built.reason));
    if (!checkOrder([...entries, JSON.parse(built.line) as JournalEntry]).ok) {
      return no('order-invalid');
    }
    const line = new TextEncoder().encode(built.line);
    if (size + line.length > maxBytes) return no('journal-full');
    if (!writeWhole(fd, line)) return no('journal-write-failed');
    return Object.freeze({
      ok: true as const,
      run: details.run,
      att: details.att,
      fp: details.fp,
      last: details.last,
      wrote: sendBegun ? ('outcome' as const) : ('refused' as const),
      route: details.route,
      terms: Object.freeze({ ...details.terms }),
      countAsSpent: sendBegun,
      spent: sendBegun ? details.terms.value : '0',
    });
  } finally {
    closeQuietly(fd);
  }
}
