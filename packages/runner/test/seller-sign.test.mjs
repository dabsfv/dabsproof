// The seller's signing script, with throwaway keys only. Every key is made by the test that uses it, in a
// temporary folder that is deleted afterwards. No real key, and no folder under the home folder, is ever opened.
// It is checked against the runner's own signature and proof checks, and against the owner's signing script with
// the same key and file. Nothing is sent.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '@dabsproof/brand';
import { lintWording } from '@dabsproof/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SELLER_SIGN_TEXT, sellerSign } from '../scripts/seller-sign.mjs';
import { siteSign } from '../scripts/site-sign.mjs';
import { readSiteAuthorisation, STATEMENT } from '../src/site-authorisation.ts';
import { proofLine } from '../src/site-proof.ts';
import { checkSiteSignature } from '../src/site-signature.ts';

const SCRIPT = fileURLToPath(new URL('../scripts/seller-sign.mjs', import.meta.url));
const NOW = Date.parse('2026-12-09T09:00:00Z') / 1000;
const HOST = 'staging.example.com';
const checks = async () => ({ readSiteAuthorisation, checkSiteSignature, proofLine, now: () => NOW });

let root;
let keys;
let keyFile;
let authorisationFile;
let signatureFile;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'seller-sign-test-')));
  keys = join(root, 'keys');
  mkdirSync(keys, { mode: 0o700 });
  keyFile = join(keys, 'seller.key');
  authorisationFile = join(root, 'authorisation.json');
  signatureFile = join(root, 'authorisation.sig');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const makeKey = (path = keyFile) => sellerSign(['make-key', path]);
const sign = (key = keyFile, file = authorisationFile, out = signatureFile) => sellerSign(['sign', key, file, out]);
/** Writes a made-up authorisation file naming this public key. */
function writeAuthorisation(publicKey, change = {}) {
  const value = {
    version: 1,
    id: 'made-up-0001',
    starts: '2026-12-08T09:00:00Z',
    expires: '2026-12-11T09:00:00Z',
    host: HOST,
    routes: [{ url: `https://${HOST}/api/paid`, payTo: `0x${'1'.repeat(40)}` }],
    network: 'eip155:84532',
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    checks: ['X402-01'],
    proof: { method: 'dns' },
    tester: 'A made-up tester',
    signer: { name: 'A made-up person', role: 'Owner', organisation: 'A made-up shop', publicKey },
    statementVersion: 1,
    statement: STATEMENT,
    ...change,
  };
  writeFileSync(authorisationFile, `${JSON.stringify(value, null, 2)}\n`);
}
/** A key and an authorisation file that names it. */
function ready(change) {
  const made = makeKey();
  expect(made.code).toBe(0);
  writeAuthorisation(made.lines[1], change);
  return made;
}
const refusal = (code) => ({ code: 2, lines: [SELLER_SIGN_TEXT[code]] });
const modeOf = (path) => lstatSync(path).mode & 0o7777;

/** True if any 8 characters in a row of the key, in its file's form or as hex, are in the text. */
function holdsKey(text, pem) {
  const body = pem.split('\n').filter((l) => l !== '' && !l.startsWith('-----'))[0];
  const secret = Buffer.from(body, 'base64').subarray(-32);
  const forms = [body.slice(22), secret.toString('base64'), secret.toString('base64url'), secret.toString('hex')];
  return forms.some((form) => {
    for (let i = 0; i + 8 <= form.length; i++) if (text.includes(form.slice(i, i + 8))) return true;
    return false;
  });
}

describe('a good run, checked by the runner', () => {
  it('make-key writes one key file of mode 600, and prints the public key and the advice on keeping it', () => {
    const made = makeKey();
    expect([made.code, made.lines.length, modeOf(keyFile), readdirSync(keys)]).toEqual([0, 3, 0o600, ['seller.key']]);
    expect([made.lines[0], made.lines[2]]).toEqual([SELLER_SIGN_TEXT['key-made'], SELLER_SIGN_TEXT['keep-key']]);
    expect(/^[A-Za-z0-9+/]{43}=$/.test(made.lines[1])).toBe(true);
    expect(holdsKey(made.lines.join('\n'), readFileSync(keyFile, 'utf8'))).toBe(false);
  });

  it('sign writes a signature the runner accepts, and proof-line prints the runner’s own line', () => {
    ready();
    expect(sign()).toEqual({ code: 0, lines: [SELLER_SIGN_TEXT.signed, SELLER_SIGN_TEXT['checks-less']] });
    const file = new Uint8Array(readFileSync(authorisationFile));
    const read = readSiteAuthorisation(file, NOW);
    const line = readFileSync(signatureFile, 'utf8');
    expect(read.ok && checkSiteSignature(file, line, read.authorisation).ok).toBe(true);
    const printed = sellerSign(['proof-line', authorisationFile]);
    expect(printed).toEqual({ code: 0, lines: [read.ok && proofLine(file, read.authorisation)] });
  });

  it('gives the same signature bytes and proof line as the owner’s signing script, with the same key and file', async () => {
    ready();
    const ownersSignature = join(root, 'owner.sig');
    expect(sign().code).toBe(0);
    expect((await siteSign(['sign', keyFile, authorisationFile, ownersSignature], checks)).code).toBe(0);
    expect(readFileSync(signatureFile).equals(readFileSync(ownersSignature))).toBe(true);
    const mine = sellerSign(['proof-line', authorisationFile]);
    const owners = await siteSign(['proof-line', authorisationFile], checks);
    expect([mine.code, owners.code, mine.lines]).toEqual([0, 0, owners.lines]);
  });
});

describe('refusals', () => {
  it.each([
    ['a repository', (repo) => mkdirSync(join(repo, '.git'))],
    ['a worktree, where .git is a file', (repo) => writeFileSync(join(repo, '.git'), 'gitdir: elsewhere\n')],
    ['a bare repository', (repo) => ['HEAD', 'objects', 'refs'].forEach((name) => void mkdirSync(join(repo, name)))],
  ])('refuses a key folder inside %s, to make or to use', (_name, makeRepo) => {
    ready();
    makeRepo(root);
    expect(sign()).toEqual(refusal('key-in-repo'));
    expect(makeKey(join(keys, 'second.key'))).toEqual(refusal('key-in-repo'));
    expect([existsSync(signatureFile), readdirSync(keys)]).toEqual([false, ['seller.key']]);
  });

  it('refuses a key folder inside a repository reached through a link higher up', () => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'keys'), { mode: 0o700 });
    symlinkSync(repo, join(root, 'link'));
    expect(makeKey(join(root, 'link', 'keys', 'seller.key'))).toEqual(refusal('key-in-repo'));
    expect(readdirSync(join(repo, 'keys'))).toEqual([]);
  });

  it.each([0o755, 0o750, 0o701, 0o710, 0o500])('refuses a key folder of mode %o', (mode) => {
    ready();
    chmodSync(keys, mode);
    const got = [sign(), makeKey(join(keys, 'second.key'))];
    chmodSync(keys, 0o700);
    expect(got).toEqual([refusal('key-folder-mode'), refusal('key-folder-mode')]);
    expect([existsSync(signatureFile), readdirSync(keys)]).toEqual([false, ['seller.key']]);
  });

  it('refuses a key file open to others', () => {
    ready();
    chmodSync(keyFile, 0o644);
    expect(sign()).toEqual(refusal('key-file-mode'));
    expect(existsSync(signatureFile)).toBe(false);
  });

  it('never replaces an existing key file', () => {
    writeFileSync(keyFile, 'already here');
    expect([makeKey(), readFileSync(keyFile, 'utf8')]).toEqual([refusal('key-exists'), 'already here']);
  });

  it('refuses a file whose public key is not this key, and writes nothing', () => {
    ready();
    const other = join(keys, 'other.key');
    expect(makeKey(other).code).toBe(0);
    expect(sign(other)).toEqual(refusal('key-not-named'));
    expect(existsSync(signatureFile)).toBe(false);
  });

  it('refuses a file not in the layout, and an existing signature file', () => {
    const made = ready();
    const text = readFileSync(authorisationFile, 'utf8');
    writeFileSync(authorisationFile, text.replace('\n  "version"', '\n    "version"'));
    expect(sign()).toEqual(refusal('file-layout'));
    writeAuthorisation(made.lines[1]);
    writeFileSync(signatureFile, 'already here');
    expect([sign(), readFileSync(signatureFile, 'utf8')]).toEqual([refusal('output-exists'), 'already here']);
  });
});

describe('the script itself', () => {
  it('every message passes the wording lint', () => {
    for (const text of Object.values(SELLER_SIGN_TEXT)) expect(lintWording(text), text).toEqual([]);
  });

  it('names no product, slug, public facilitator, build folder, hooks or secret list, and imports only Node', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    // Built from parts so that this file does not hold the texts it looks for.
    const forbidden = [
      ['x402', 'org'].join('.'),
      brand.productName,
      brand.slug,
      brand.cliName,
      ['', ''].join('@'),
      ['di', 'st'].join(''),
      ['ho', 'oks'].join(''),
      ['secret', 'sources'].join('-'),
    ];
    for (const text of forbidden) expect(source.toLowerCase().includes(text.toLowerCase()), text).toBe(false);
    const modules = [...source.matchAll(/^(?:import|\}) .*?from '([^']+)';$/gm)].map((m) => m[1]);
    expect(modules).toEqual(['node:crypto', 'node:fs', 'node:path', 'node:url']);
    expect(
      /\bimport\(|\brequire\(|\bfetch\b|node:(?:http|https|http2|net|tls|dns|dgram|child_process)/.test(source),
    ).toBe(false);
    expect(/process\.env|homedir|console|util\.inspect|\.stack\b/.test(source)).toBe(false);
  });

  it('the real script makes a key and prints refusals to stderr only', () => {
    const run = (...args) => {
      const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: {}, encoding: 'utf8' });
      return { status: r.status, out: r.stdout, err: r.stderr };
    };
    const made = run('make-key', keyFile);
    expect([made.status, made.err, made.out.split('\n').length, modeOf(keyFile)]).toEqual([0, '', 4, 0o600]);
    expect(holdsKey(made.out, readFileSync(keyFile, 'utf8'))).toBe(false);
    expect(run('make-key', keyFile)).toEqual({ status: 2, out: '', err: `${SELLER_SIGN_TEXT['key-exists']}\n` });
    expect(run()).toEqual({ status: 2, out: '', err: `${SELLER_SIGN_TEXT.usage}\n` });
  }, 30_000);
});
