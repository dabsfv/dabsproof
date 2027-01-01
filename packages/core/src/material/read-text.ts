// Reads one named text file, and only that file: never a folder, never an environment file and never a
// file named like a key. The name typed and the real file behind a link are both checked before anything
// is opened. Every problem is a fixed code; no path, system message or content is ever passed on.
import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';

/** The largest file read: 20 MB. */
export const MAX_TEXT_BYTES = 20 * 1024 * 1024;

export const READ_PROBLEMS = [
  'env-refused',
  'key-refused',
  'cannot-open',
  'not-a-file',
  'too-large',
  'compressed',
  'not-text',
] as const;
export type ReadProblem = (typeof READ_PROBLEMS)[number];

export type ReadResult = { ok: true; text: string } | { ok: false; problem: ReadProblem };

const KEY_ENDING = /\.(?:pem|key|p8|p12|pfx|jks|ppk|kdbx|keystore)$/;
const KEY_NAME = /^id_(?:rsa|dsa|ecdsa|ed25519)|keystore.*\.json$|^utc--.*--[0-9a-f]{40}$/;

/**
 * A name in plain letters, because some disks take the unusual forms as the same name: a long s is made an s (NFKC), a
 * sharp s is made ss, and invisible characters are taken out.
 */
const plain = (name: string): string =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replaceAll('\u00df', 'ss');

/**
 * Why a file of this name is never read, or null. The name as given is looked at as well as its plain form, because
 * NFKC joins an accent mark to the letter before it, which would hide that letter.
 */
export function refusedName(path: string): 'env-refused' | 'key-refused' | null {
  const given = basename(path);
  const names = [given.toLowerCase(), plain(given)];
  if (names.some((name) => name.startsWith('.env') || name.endsWith('.env'))) return 'env-refused';
  return names.some((name) => KEY_ENDING.test(name) || KEY_NAME.test(name)) ? 'key-refused' : null;
}

// The first bytes of gzip, bzip2, zstd, xz, lz4 and zip files, in hex.
const COMPRESSED = ['1f8b', '425a68', '28b52ffd', 'fd377a585a00', '04224d18', '504b0304'];

const refuse = (problem: ReadProblem): ReadResult => ({ ok: false, problem });

/** Reads to the end of the file, or returns null as soon as there is more than the limit. */
function readAll(fd: number, size: number, limit: number): Buffer | null {
  let buffer = Buffer.alloc(Math.min(size, limit) + 1);
  let used = 0;
  for (;;) {
    if (used > limit) return null;
    if (used === buffer.length) buffer = Buffer.concat([buffer], Math.min(buffer.length * 2, limit + 1));
    const got = readSync(fd, buffer, used, buffer.length - used, null);
    if (got === 0) return buffer.subarray(0, used);
    used += got;
  }
}

export function readNamedText(path: string, limit = MAX_TEXT_BYTES): ReadResult {
  const typed = refusedName(path);
  if (typed !== null) return refuse(typed);
  let fd: number | null = null;
  try {
    // The plain call keeps the letters as they were typed. The native one gives the name as the disk holds it, so it is
    // checked too, but never opened: for redirected input on a Mac it names a file that does not exist.
    const real = realpathSync(path);
    const behind = refusedName(real) ?? refusedName(realpathSync.native(path));
    if (behind !== null) return refuse(behind);
    // Checked before opening, because opening a pipe would wait for a writer.
    if (!statSync(real).isFile()) return refuse('not-a-file');
    fd = openSync(real, 'r');
    const info = fstatSync(fd);
    if (!info.isFile()) return refuse('not-a-file');
    if (info.size > limit) return refuse('too-large');
    const bytes = readAll(fd, info.size, limit);
    if (bytes === null) return refuse('too-large');
    const start = bytes.subarray(0, 8).toString('hex');
    if (COMPRESSED.some((c) => start.startsWith(c))) return refuse('compressed');
    if (bytes.includes(0)) return refuse('not-text');
    return { ok: true, text: bytes.toString('utf8') };
  } catch {
    return refuse('cannot-open');
  } finally {
    if (fd !== null) closeSync(fd);
  }
}
