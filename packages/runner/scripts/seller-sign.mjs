// For a seller: makes a signing key, signs an authorisation file with it, and prints the file's ownership proof
// line. One file, Node's own modules only, so that it runs on the seller's own computer with nothing else
// installed. Every path must be a full one:
//
//   node seller-sign.mjs make-key KEY_FILE
//   node seller-sign.mjs sign KEY_FILE AUTHORISATION_FILE SIGNATURE_FILE
//   node seller-sign.mjs proof-line AUTHORISATION_FILE
//
// The key is an Ed25519 key for authorisation files only, never a wallet key. It is never printed, logged or put
// in an error: every message is a fixed sentence. The only other things ever printed are the public key, by
// make-key, and the proof line, by proof-line, which never reads a key. No network and no environment.
//
// The key must be a plain file of the person's own, not a link, with one name only and no access for anyone
// else, in a folder of mode 700 that is not inside a git repository. sign checks the file's layout and that the
// file names this key, signs, checks its own new signature, and only then writes the signature file. Nothing is
// ever overwritten.
//
// It checks less than the tester does: it does not check the fields, the times or the statement. The tester
// checks the whole file again when it arrives. The signature and the proof line are made the same way as the
// tester's own tools make them.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as signBytes,
  verify,
} from 'node:crypto';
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
/** The largest authorisation file, as the tester's reader allows. */
const MAX_FILE_BYTES = 16 * 1024;
/** 32 bytes as standard base64, in its one canonical spelling. */
const PUBLIC_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
/** One Ed25519 signature as standard base64, in its one canonical spelling, and a newline. */
const SIGNATURE_LINE = /^[A-Za-z0-9+/]{85}[AQgw]==\n$/;
const PROOF_START = 'site-authorisation-v1';

export const SELLER_SIGN_TEXT = Object.freeze({
  usage:
    'Use: make-key KEY_FILE, or: sign KEY_FILE AUTHORISATION_FILE SIGNATURE_FILE, or: proof-line AUTHORISATION_FILE. Every path must be a full path.',
  'key-folder-missing': 'The folder for the key does not exist, or is a link or not yours.',
  'key-in-repo': 'The key must not be inside a git repository.',
  'key-folder-mode': 'The folder for the key must be open to you only (mode 700).',
  'key-exists': 'A file with that name already exists, so no key was made.',
  'key-missing': 'There is no key file at that path.',
  'key-is-link': 'The key file must not be a link.',
  'key-file-mode': 'The key file must be readable by you only (mode 600).',
  'key-not-usable': 'That file is not a signing key this tool can use.',
  'file-not-read': 'The authorisation file could not be read.',
  'file-too-large': 'The authorisation file is larger than 16 KiB.',
  'file-layout':
    'The authorisation file is not in the expected layout: JSON indented by two spaces, each field once, and a newline at the end. Do not re-save it in an editor that reformats it.',
  'key-not-in-file': 'The authorisation file has no public key in signer.publicKey.',
  'key-not-named': 'The authorisation file names another public key in signer.publicKey, so nothing was signed.',
  'output-exists': 'The signature file already exists, so nothing was written.',
  'output-not-written': 'The file could not be written.',
  failed: 'Something went wrong, so it stopped.',
  'key-made': 'Key made. Put this public key in signer.publicKey:',
  'keep-key':
    'Keep the key file only where you control it, and never share it. If it is lost, make a new key and a new authorisation file.',
  signed: 'Signature checked and written.',
  'checks-less': 'This tool checks less than the tester does. The tester checks the whole file again when it arrives.',
});

/** A stop with one fixed sentence. Its message is never taken from a file, a path or another error. */
class Stop extends Error {}
const stop = (code) => new Stop(SELLER_SIGN_TEXT[code]);

const isFullPath = (p) => typeof p === 'string' && !p.includes('\0') && isAbsolute(p) && resolve(p) === p;
const exists = (p) => lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const isMine = (stats) => stats.uid === process.getuid();
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** True if this folder, or any folder above it, is a git repository, a worktree or the inside of one. */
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
    // A second name for the same file could be inside a repository, so only one name is allowed.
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

/** The public key of a private key, as standard base64 of its 32 bytes. */
const publicKeyOf = (privateKey) =>
  Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url').toString('base64');

/** The authorisation file's exact bytes, and the public key it names. Refuses a file not in the layout. */
function readAuthorisation(file) {
  let bytes;
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw stop('file-not-read');
    bytes = Uint8Array.from(readUpTo(fd, MAX_FILE_BYTES + 1));
  } catch {
    throw stop('file-not-read');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (bytes.length > MAX_FILE_BYTES) throw stop('file-too-large');
  let value;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    value = JSON.parse(text);
    // The one layout the tester accepts. A field given twice is lost by JSON.parse, so it fails here too.
    if (`${JSON.stringify(value, null, 2)}\n` !== text) throw new Error();
  } catch {
    throw stop('file-layout');
  }
  const publicKey = value?.signer?.publicKey;
  if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) throw stop('key-not-in-file');
  return { bytes, publicKey };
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
  return [SELLER_SIGN_TEXT['key-made'], publicKeyOf(privateKey), SELLER_SIGN_TEXT['keep-key']];
}

function signFile(paths) {
  if (paths.length !== 3 || !paths.every(isFullPath)) throw stop('usage');
  const [keyFile, authorisationFile, signatureFile] = paths;
  if (exists(signatureFile)) throw stop('output-exists');
  const { bytes, publicKey } = readAuthorisation(authorisationFile);
  checkKeyFolder(keyFile);
  const privateKey = readKey(keyFile);
  if (publicKeyOf(privateKey) !== publicKey) throw stop('key-not-named');
  const signature = signBytes(null, bytes, privateKey);
  const line = `${signature.toString('base64')}\n`;
  // Its own signature, checked with the key the file names, before anything is written.
  const named = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey, 'base64').toString('base64url') },
    format: 'jwk',
  });
  if (!SIGNATURE_LINE.test(line) || !verify(null, bytes, named, signature)) throw stop('failed');
  writeNew(signatureFile, line, 'output-exists');
  return [SELLER_SIGN_TEXT.signed, SELLER_SIGN_TEXT['checks-less']];
}

/** The proof line and nothing else. It reads the authorisation file only, never a key. */
function printProofLine(paths) {
  if (paths.length !== 1 || !paths.every(isFullPath)) throw stop('usage');
  const { bytes, publicKey } = readAuthorisation(paths[0]);
  return [`${PROOF_START} file-sha256=${sha256(bytes)} key-sha256=${sha256(Buffer.from(publicKey, 'base64'))}`];
}

/** args: the command and its paths. Returns the exit code and the lines to print. Never throws. */
export function sellerSign(args) {
  try {
    const [command, ...paths] = args;
    if (command === 'make-key') return { code: 0, lines: makeKey(paths) };
    if (command === 'sign') return { code: 0, lines: signFile(paths) };
    if (command === 'proof-line') return { code: 0, lines: printProofLine(paths) };
    throw stop('usage');
  } catch (e) {
    return { code: 2, lines: [e instanceof Stop ? e.message : SELLER_SIGN_TEXT.failed] };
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
  const { code, lines } = sellerSign(process.argv.slice(2));
  for (const line of lines) (code === 0 ? process.stdout : process.stderr).write(`${line}\n`);
  process.exitCode = code;
}
