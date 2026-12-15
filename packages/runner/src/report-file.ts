// A report written to a file of its own: the same text a command prints, byte for byte. It connects to nothing.
//
// The file is made before anything is sent, so a bad path stops a run first, and the text is written at the
// end. It is new, of mode 600, in a folder of mode 700 that is the person's own and outside every git repo.
// Nothing is ever replaced and no link is followed. If the text cannot be written in full, the file is removed,
// so nothing is left behind. Every refusal is one fixed sentence, with no path and no text from the file, and
// nothing here throws.
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { insideGitRepo } from './git-folder.js';

export const REPORT_FILE_SENTENCES = Object.freeze({
  'report-path': 'The report needs the full path of a new file.',
  'report-folder': "The report's folder does not exist, or is a link or not yours.",
  'report-in-repo': 'The report must not be inside a git repo.',
  'report-folder-mode': "The report's folder must be open to you only (mode 700).",
  'report-exists': 'A file or link with the name of the report already exists.',
  'report-not-created': 'The report file could not be created.',
});
export type ReportFileCode = keyof typeof REPORT_FILE_SENTENCES;
export interface ReportFileRefusal {
  readonly ok: false;
  readonly code: ReportFileCode;
  readonly sentence: string;
}
const no = (code: ReportFileCode): ReportFileRefusal =>
  Object.freeze({ ok: false, code, sentence: REPORT_FILE_SENTENCES[code] });

export interface ReportFile {
  /** Writes the text and closes the file. False if it could not; the file is then removed. Once only. */
  readonly write: (text: string) => boolean;
}

/** Makes the new, empty file, or refuses. Never throws. */
export function createReportFile(path: unknown): { readonly ok: true; readonly file: ReportFile } | ReportFileRefusal {
  if (typeof path !== 'string' || path.includes('\0') || !isAbsolute(path) || resolve(path) !== path) {
    return no('report-path');
  }
  let fd: number;
  try {
    const folder = dirname(path);
    const stats = lstatSync(folder, { throwIfNoEntry: false });
    if (stats === undefined || !stats.isDirectory() || stats.uid !== process.getuid?.()) return no('report-folder');
    // The path as given, and where it really leads if a folder higher up is a link.
    if (insideGitRepo(folder) || insideGitRepo(realpathSync(folder))) return no('report-in-repo');
    if ((stats.mode & 0o7777) !== 0o700) return no('report-folder-mode');
    // A link is an existing name, even one that leads nowhere.
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) return no('report-exists');
    // O_EXCL: never an existing file, and never through a link, even if one appears after the look above.
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (e) {
    return no((e as { code?: unknown }).code === 'EEXIST' ? 'report-exists' : 'report-not-created');
  }
  let made: { readonly dev: number; readonly ino: number };
  try {
    fchmodSync(fd, 0o600);
    const { dev, ino } = fstatSync(fd);
    made = { dev, ino };
  } catch {
    removeMade(fd, path, null);
    return no('report-not-created');
  }
  let used = false;
  const write = (text: string): boolean => {
    // Once closed, the same number could belong to another file.
    if (used) return false;
    used = true;
    if (typeof text !== 'string') {
      removeMade(fd, path, made);
      return false;
    }
    try {
      const bytes = Buffer.from(text, 'utf8');
      for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
      fsyncSync(fd);
      closeSync(fd);
      return true;
    } catch {
      removeMade(fd, path, made);
      return false;
    }
  };
  return { ok: true, file: { write } };
}

/**
 * Closes the file and removes it, but only if the name still leads to the file this module made. With null,
 * the file is looked at through its open number first.
 */
function removeMade(fd: number, path: string, made: { readonly dev: number; readonly ino: number } | null): void {
  let own = made;
  try {
    if (own === null) {
      const { dev, ino } = fstatSync(fd);
      own = { dev, ino };
    }
  } catch {
    own = null;
  }
  try {
    closeSync(fd);
  } catch {
    // Already closed.
  }
  try {
    const now = lstatSync(path, { throwIfNoEntry: false });
    if (own !== null && now?.isFile() && now.dev === own.dev && now.ino === own.ino) {
      unlinkSync(path);
    }
  } catch {
    // Nothing more to do.
  }
}
