// Makes a signing key, signs an authorisation file with it, and prints a file's ownership proof line. The
// person who owns the key runs it, in their own Terminal, once the runner is built. Every path must be a
// full one:
//
//   node packages/runner/scripts/site-sign.mjs make-key KEY_FILE
//   node packages/runner/scripts/site-sign.mjs sign KEY_FILE AUTHORISATION_FILE SIGNATURE_FILE
//   node packages/runner/scripts/site-sign.mjs proof-line AUTHORISATION_FILE
//
// The key is an Ed25519 key for authorisation files only, never a wallet key. It is never printed, logged
// or put in an error: every message is a fixed sentence. The only other things ever printed are the public
// key, by make-key, and the proof line, by proof-line, which never reads a key. No network and no
// environment.
//
// The key must be a plain file of the person's own, not a link, with no access for anyone else, in a folder
// of mode 700 that is not inside a git repo. sign checks the authorisation file first, then checks its own
// new signature with the same code the runner uses, and only then writes the signature file. Nothing is
// ever overwritten.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_KEY_FILE_BYTES = 4096;
/** One byte over the reader's own limit, so that the reader is the one to refuse a file that is too large. */
const MAX_READ_BYTES = 16 * 1024 + 1;

export const SIGN_TEXT = Object.freeze({
  usage:
    'Use: make-key KEY_FILE, or: sign KEY_FILE AUTHORISATION_FILE SIGNATURE_FILE, or: proof-line AUTHORISATION_FILE. Every path must be a full path.',
  'not-built': 'Build the runner first, then try again.',
  'key-folder-missing': 'The folder for the key does not exist, or is a link or not yours.',
  'key-in-repo': 'The key must not be inside a git repo.',
  'key-folder-mode': 'The folder for the key must be open to you only (mode 700).',
  'key-exists': 'A file with that name already exists, so no key was made.',
  'key-missing': 'There is no key file at that path.',
  'key-is-link': 'The key file must not be a link.',
  'key-file-mode': 'The key file must be readable by you only (mode 600).',
  'key-not-usable': 'That file is not a signing key this tool can use.',
  'file-not-read': 'The authorisation file could not be read.',
  'output-exists': 'The signature file already exists, so nothing was written.',
  'output-not-written': 'The file could not be written.',
  failed: 'Something went wrong, so it stopped.',
  'key-made': 'Key made. Put this public key in signer.publicKey:',
  'add-to-sources': "Now add the key file's full path, on a line of its own, to your secret-sources.txt.",
  signed: 'Signature checked and written.',
});

/** A stop with one fixed sentence. Its message is never taken from a file, a path or another error. */
class Stop extends Error {}
const stop = (code) => new Stop(SIGN_TEXT[code]);

const isFullPath = (p) => typeof p === 'string' && !p.includes('\0') && isAbsolute(p) && resolve(p) === p;
const exists = (p) => lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const isMine = (stats) => stats.uid === process.getuid();

/** True if this folder, or any folder above it, is a git repo, a worktree or the inside of one. */
function insideRepo(folder) {
  for (let at = folder; ; at = dirname(at)) {
    if (exists(join(at, '.git'))) return true;
    if (['HEAD', 'objects', 'refs'].every((name) => exists(join(at, name)))) return true;
    if (dirname(at) === at) return false;
  }
}

function checkKeyFolder(keyFile) {
  const folder = dirname(keyFile);
  const stats = lstatSync(folder, { throwIfNoEntry: false });
  if (stats === undefined || !stats.isDirectory() || !isMine(stats)) throw stop('key-folder-missing');
  // The path as given, and where it really leads if a folder higher up is a link.
  if (insideRepo(folder) || insideRepo(realpathSync(folder))) throw stop('key-in-repo');
  if ((stats.mode & 0o7777) !== 0o700) throw stop('key-folder-mode');
}

/** Up to max bytes of an open file. */
function readUpTo(fd, max) {
  const buffer = Buffer.alloc(max);
  let total = 0;
  while (total < max) {
    const n = readSync(fd, buffer, total, max - total, total);
    if (n === 0) break;
    total += n;
  }
  return buffer.subarray(0, total);
}

/** The private key, as a key object. The bytes read are wiped. */
function readKey(keyFile) {
  let fd;
  try {
    fd = openSync(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    throw stop(e?.code === 'ELOOP' ? 'key-is-link' : e?.code === 'ENOENT' ? 'key-missing' : 'key-not-usable');
  }
  let bytes;
  try {
    const stats = fstatSync(fd);
    // A second name for the same file could be inside a repo, so only one name is allowed.
    if (!stats.isFile() || !isMine(stats) || stats.nlink !== 1) throw stop('key-not-usable');
    if ((stats.mode & 0o077) !== 0) throw stop('key-file-mode');
    if (stats.size > MAX_KEY_FILE_BYTES) throw stop('key-not-usable');
    bytes = readUpTo(fd, MAX_KEY_FILE_BYTES);
    const key = createPrivateKey(bytes);
    if (key.asymmetricKeyType !== 'ed25519') throw stop('key-not-usable');
    return key;
  } catch (e) {
    throw e instanceof Stop ? e : stop('key-not-usable');
  } finally {
    bytes?.fill(0);
    closeSync(fd);
  }
}

function readAuthorisation(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw stop('file-not-read');
    return Uint8Array.from(readUpTo(fd, MAX_READ_BYTES));
  } catch {
    throw stop('file-not-read');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Writes a new file of mode 600. It never replaces one, and leaves nothing behind if it fails. */
function writeNew(path, text, existsCode) {
  let fd;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (e) {
    throw stop(e?.code === 'EEXIST' ? existsCode : 'output-not-written');
  }
  const bytes = Buffer.from(text, 'utf8');
  try {
    fchmodSync(fd, 0o600);
    if (writeSync(fd, bytes) !== bytes.length) throw stop('output-not-written');
    fsyncSync(fd);
  } catch {
    unlinkSync(path);
    throw stop('output-not-written');
  } finally {
    bytes.fill(0);
    closeSync(fd);
  }
}

function makeKey([keyFile, ...rest]) {
  if (rest.length > 0 || !isFullPath(keyFile)) throw stop('usage');
  checkKeyFolder(keyFile);
  const { privateKey } = generateKeyPairSync('ed25519');
  writeNew(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'key-exists');
  const publicKey = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url').toString(
    'base64',
  );
  return [SIGN_TEXT['key-made'], publicKey, SIGN_TEXT['add-to-sources']];
}

/** The file's bytes, and what the reader says they hold. Anything the reader refuses stops here. */
function readChecked(authorisationFile, { readSiteAuthorisation, now }) {
  const file = readAuthorisation(authorisationFile);
  const read = readSiteAuthorisation(file, now());
  // The reader's sentences are fixed too, and never repeat anything from the file.
  if (!read.ok) throw new Stop(read.sentence);
  return { file, authorisation: read.authorisation };
}

function signFile(paths, checks) {
  if (paths.length !== 3 || !paths.every(isFullPath)) throw stop('usage');
  const [keyFile, authorisationFile, signatureFile] = paths;
  if (exists(signatureFile)) throw stop('output-exists');
  const { file, authorisation } = readChecked(authorisationFile, checks);
  checkKeyFolder(keyFile);
  const line = `${sign(null, file, readKey(keyFile)).toString('base64')}\n`;
  const checked = checks.checkSiteSignature(file, line, authorisation);
  if (!checked.ok) throw new Stop(checked.sentence);
  writeNew(signatureFile, line, 'output-exists');
  return [SIGN_TEXT.signed];
}

/** The proof line and nothing else. It reads the authorisation file only, never a key. */
function printProofLine(paths, checks) {
  if (paths.length !== 1 || !paths.every(isFullPath)) throw stop('usage');
  const { file, authorisation } = readChecked(paths[0], checks);
  return [checks.proofLine(file, authorisation)];
}

/**
 * args: the command and its paths. loadChecks: gives readSiteAuthorisation, checkSiteSignature, proofLine and
 * now, for sign and proof-line. Returns the exit code and the lines to print. Never throws.
 */
export async function siteSign(args, loadChecks) {
  try {
    const [command, ...paths] = args;
    if (command === 'make-key') return { code: 0, lines: makeKey(paths) };
    if (command === 'sign') return { code: 0, lines: signFile(paths, await loadChecks()) };
    if (command === 'proof-line') return { code: 0, lines: printProofLine(paths, await loadChecks()) };
    throw stop('usage');
  } catch (e) {
    return { code: 2, lines: [e instanceof Stop ? e.message : SIGN_TEXT.failed] };
  }
}

/** The runner's own built checks, and the real time in whole seconds. */
async function builtChecks() {
  try {
    const { readSiteAuthorisation } = await import('../dist/site-authorisation.js');
    const { checkSiteSignature } = await import('../dist/site-signature.js');
    const { proofLine } = await import('../dist/site-proof.js');
    return { readSiteAuthorisation, checkSiteSignature, proofLine, now: () => Math.floor(Date.now() / 1000) };
  } catch {
    throw stop('not-built');
  }
}

function isMain() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const { code, lines } = await siteSign(process.argv.slice(2), builtChecks);
  for (const line of lines) (code === 0 ? process.stdout : process.stderr).write(`${line}\n`);
  process.exitCode = code;
}
