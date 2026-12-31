// The signing script, with throwaway keys only. Every key is made by the test that uses it, in a temporary
// folder that is deleted afterwards. No real key, and no folder under the home folder, is ever opened.
// Assertions on key text are yes or no only, so no key can be in a failure message. Nothing is sent.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintWording } from '@dabsproof/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SIGN_TEXT, siteSign } from '../scripts/site-sign.mjs';
import { readSiteAuthorisation, SITE_SENTENCES, STATEMENT } from '../src/site-authorisation.ts';
import { checkSiteProof, proofLine } from '../src/site-proof.ts';
import { checkSiteSignature, SIGNATURE_SENTENCES } from '../src/site-signature.ts';

const SCRIPT = fileURLToPath(new URL('../scripts/site-sign.mjs', import.meta.url));
const NOW = Date.parse('2026-12-09T09:00:00Z') / 1000;
const HOST = 'staging.example.com';
const checks = async () => ({ readSiteAuthorisation, checkSiteSignature, proofLine, now: () => NOW });

let root;
let keys;
let keyFile;
let authorisationFile;
let signatureFile;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'site-sign-test-')));
  keys = join(root, 'keys');
  mkdirSync(keys, { mode: 0o700 });
  keyFile = join(keys, 'owner.key');
  authorisationFile = join(root, 'authorisation.json');
  signatureFile = join(root, 'authorisation.sig');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const makeKey = (path = keyFile) => siteSign(['make-key', path], checks);
const sign = (key = keyFile, file = authorisationFile, out = signatureFile) =>
  siteSign(['sign', key, file, out], checks);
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
async function ready(change) {
  const made = await makeKey();
  expect(made.code).toBe(0);
  writeAuthorisation(made.lines[1], change);
  return made;
}
const refusal = (code) => ({ code: 2, lines: [SIGN_TEXT[code]] });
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

describe('a good run', () => {
  it('make-key writes one key file of mode 600, and prints only the public key and the reminder', async () => {
    const made = await makeKey();
    expect([made.code, made.lines.length, modeOf(keyFile), readdirSync(keys)]).toEqual([0, 3, 0o600, ['owner.key']]);
    expect([made.lines[0], made.lines[2]]).toEqual([SIGN_TEXT['key-made'], SIGN_TEXT['add-to-sources']]);
    expect(made.lines[2]).toContain('secret-sources.txt');
    expect(/^[A-Za-z0-9+/]{43}=$/.test(made.lines[1])).toBe(true);
    expect(holdsKey(made.lines.join('\n'), readFileSync(keyFile, 'utf8'))).toBe(false);
  });

  it('sign writes a signature the runner accepts, of mode 600, and prints one fixed line', async () => {
    await ready();
    expect(await sign()).toEqual({ code: 0, lines: ['Signature checked and written.'] });
    expect(modeOf(signatureFile)).toBe(0o600);
    const file = new Uint8Array(readFileSync(authorisationFile));
    const read = readSiteAuthorisation(file, NOW);
    const line = readFileSync(signatureFile, 'utf8');
    expect(read.ok && checkSiteSignature(file, line, read.authorisation).ok).toBe(true);
    expect(holdsKey(line, readFileSync(keyFile, 'utf8'))).toBe(false);
  });
});

describe('where the key may be', () => {
  it.each([
    ['a repo', (repo) => mkdirSync(join(repo, '.git'))],
    ['a worktree, where .git is a file', (repo) => writeFileSync(join(repo, '.git'), 'gitdir: elsewhere\n')],
    ['a bare repo', (repo) => ['HEAD', 'objects', 'refs'].forEach((name) => void mkdirSync(join(repo, name)))],
  ])('refuses a key inside %s, to make or to use', async (_name, makeRepo) => {
    await ready();
    makeRepo(root);
    expect(await sign()).toEqual(refusal('key-in-repo'));
    expect(await makeKey(join(keys, 'second.key'))).toEqual(refusal('key-in-repo'));
    expect([existsSync(signatureFile), readdirSync(keys)]).toEqual([false, ['owner.key']]);
  });
  it('refuses a key inside a repo reached through a link higher up', async () => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'keys'), { mode: 0o700 });
    symlinkSync(repo, join(root, 'link'));
    expect(await makeKey(join(root, 'link', 'keys', 'owner.key'))).toEqual(refusal('key-in-repo'));
  });
  it.each([0o755, 0o750, 0o701, 0o710, 0o500])('refuses a key folder of mode %o', async (mode) => {
    await ready();
    chmodSync(keys, mode);
    const got = [await sign(), await makeKey(join(keys, 'second.key'))];
    chmodSync(keys, 0o700);
    expect(got).toEqual([refusal('key-folder-mode'), refusal('key-folder-mode')]);
    expect([existsSync(signatureFile), readdirSync(keys)]).toEqual([false, ['owner.key']]);
  });
  it('refuses a key folder that is missing, a link or not a folder', async () => {
    await ready();
    symlinkSync(keys, join(root, 'link'));
    for (const folder of ['none', 'link', 'authorisation.json']) {
      expect(await sign(join(root, folder, 'owner.key'))).toEqual(refusal('key-folder-missing'));
      expect(await makeKey(join(root, folder, 'second.key'))).toEqual(refusal('key-folder-missing'));
    }
  });
});

describe('the key file', () => {
  it.each([0o640, 0o604, 0o644, 0o620, 0o602, 0o610, 0o666])('refuses a key file of mode %o', async (mode) => {
    await ready();
    chmodSync(keyFile, mode);
    expect(await sign()).toEqual(refusal('key-file-mode'));
    expect(existsSync(signatureFile)).toBe(false);
  });
  it('refuses a link, to make or to use, and a second name for the same file', async () => {
    await ready();
    const real = join(keys, 'real.key');
    renameSync(keyFile, real);
    symlinkSync(real, keyFile);
    expect([await sign(), await makeKey()]).toEqual([refusal('key-is-link'), refusal('key-exists')]);
    rmSync(keyFile);
    linkSync(real, keyFile);
    expect(await sign()).toEqual(refusal('key-not-usable'));
    expect(existsSync(signatureFile)).toBe(false);
  });
  it('refuses a missing key, and a file that is not an Ed25519 key, without repeating it', async () => {
    await ready();
    rmSync(keyFile);
    expect(await sign()).toEqual(refusal('key-missing'));
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const locked = generateKeyPairSync('ed25519').privateKey;
    for (const text of [
      '',
      'zqmarker',
      'x'.repeat(5000),
      ec.export({ type: 'pkcs8', format: 'pem' }),
      locked.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'made-up' }),
    ]) {
      writeFileSync(keyFile, text, { mode: 0o600 });
      expect(await sign()).toEqual(refusal('key-not-usable'));
      rmSync(keyFile);
    }
    mkdirSync(keyFile);
    expect(await sign()).toEqual(refusal('key-not-usable'));
  });
  it('make-key never replaces a file', async () => {
    writeFileSync(keyFile, 'already here');
    expect([await makeKey(), readFileSync(keyFile, 'utf8')]).toEqual([refusal('key-exists'), 'already here']);
  });
});

describe('the authorisation file and the signature file', () => {
  it('refuses whatever the reader refuses, with its fixed sentence, and writes nothing', async () => {
    const cases = [
      [{ expires: '2026-12-08T10:00:00Z' }, 'authorisation-expired'],
      [{ starts: '2026-12-10T09:00:00Z' }, 'authorisation-not-started'],
      [{ network: 'eip155:8453' }, 'network-not-allowed'],
      [{ zqmarker: 'zqmarker' }, 'field-unknown'],
    ];
    const made = await ready();
    for (const [change, code] of cases) {
      writeAuthorisation(made.lines[1], change);
      expect(await sign()).toEqual({ code: 2, lines: [SITE_SENTENCES[code]] });
    }
    writeFileSync(authorisationFile, ' '.repeat(20_000));
    expect(await sign()).toEqual({ code: 2, lines: [SITE_SENTENCES['authorisation-too-large']] });
    expect(existsSync(signatureFile)).toBe(false);
  });
  it('refuses a key that is not the one named in the file, and writes nothing', async () => {
    await ready();
    const other = join(keys, 'other.key');
    expect((await makeKey(other)).code).toBe(0);
    expect(await sign(other)).toEqual({ code: 2, lines: [SIGNATURE_SENTENCES['signature-mismatch']] });
    expect(existsSync(signatureFile)).toBe(false);
  });
  it('checks the new signature before it writes anything', async () => {
    await ready();
    const seen = [];
    const result = await siteSign(['sign', keyFile, authorisationFile, signatureFile], async () => ({
      readSiteAuthorisation,
      checkSiteSignature: () => {
        seen.push(existsSync(signatureFile));
        return { ok: false, sentence: 'A made-up refusal.' };
      },
      now: () => NOW,
    }));
    expect([result, seen]).toEqual([{ code: 2, lines: ['A made-up refusal.'] }, [false]]);
    expect(existsSync(signatureFile)).toBe(false);
  });
  it('refuses an output path that exists: a file, a folder, a link, or a link to nothing', async () => {
    await ready();
    const makers = [
      () => writeFileSync(signatureFile, 'already here'),
      () => mkdirSync(signatureFile),
      () => symlinkSync(authorisationFile, signatureFile),
      () => symlinkSync(join(root, 'nothing'), signatureFile),
    ];
    for (const make of makers) {
      make();
      expect(await sign()).toEqual(refusal('output-exists'));
      rmSync(signatureFile, { recursive: true });
    }
    expect(existsSync(join(root, 'nothing'))).toBe(false);
  });
  it('an output file that appears while it is signing is not replaced', async () => {
    await ready();
    const result = await siteSign(['sign', keyFile, authorisationFile, signatureFile], async () => ({
      readSiteAuthorisation,
      checkSiteSignature: (...args) => {
        writeFileSync(signatureFile, 'already here');
        return checkSiteSignature(...args);
      },
      now: () => NOW,
    }));
    expect([result, readFileSync(signatureFile, 'utf8')]).toEqual([refusal('output-exists'), 'already here']);
  });
  it('refuses a missing authorisation file, a folder, and an output folder that is not there', async () => {
    await ready();
    expect(await sign(keyFile, join(root, 'none'))).toEqual(refusal('file-not-read'));
    expect(await sign(keyFile, keys)).toEqual(refusal('file-not-read'));
    expect(await sign(keyFile, authorisationFile, join(root, 'none', 'a.sig'))).toEqual(refusal('output-not-written'));
  });
});

describe('proof-line', () => {
  const PUBLIC_KEY = Buffer.alloc(32, 7).toString('base64');
  const print = (file = authorisationFile) => siteSign(['proof-line', file], checks);

  it('prints one line, which the proof check accepts for that file, and writes nothing', async () => {
    writeAuthorisation(PUBLIC_KEY);
    const before = readdirSync(root);
    const { code, lines } = await print();
    expect([code, lines.length]).toEqual([0, 1]);
    expect(lines[0]).toMatch(/^site-authorisation-v1 file-sha256=[0-9a-f]{64} key-sha256=[0-9a-f]{64}$/);
    expect(readdirSync(root)).toEqual(before);
    const file = new Uint8Array(readFileSync(authorisationFile));
    const read = readSiteAuthorisation(file, NOW);
    // Fakes: a DNS record holding the line, no alias, and a timer that never fires.
    const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
    const deps = { resolveTxt: async () => [lines], resolveCname: none, cancel: () => {}, startTimer: () => () => {} };
    expect(read.ok && (await checkSiteProof(file, read.authorisation, deps))).toEqual({ ok: true });
  });
  it('a file that differs only by a space gives another line', async () => {
    writeAuthorisation(PUBLIC_KEY);
    const first = await print();
    writeAuthorisation(PUBLIC_KEY, { tester: 'A made-up  tester' });
    const second = await print();
    expect([first.code, second.code, first.lines[0] === second.lines[0]]).toEqual([0, 0, false]);
  });
  it('never reads a key: it works with no key anywhere', async () => {
    rmSync(keys, { recursive: true });
    writeAuthorisation(PUBLIC_KEY);
    expect((await print()).code).toBe(0);
  });
  it('refuses whatever the reader refuses, with its fixed sentence', async () => {
    for (const [change, code] of [
      [{ expires: '2026-12-08T10:00:00Z' }, 'authorisation-expired'],
      [{ starts: '2026-12-10T09:00:00Z' }, 'authorisation-not-started'],
      [{ zqmarker: 'zqmarker' }, 'field-unknown'],
    ]) {
      writeAuthorisation(PUBLIC_KEY, change);
      expect(await print()).toEqual({ code: 2, lines: [SITE_SENTENCES[code]] });
    }
    writeFileSync(authorisationFile, ' '.repeat(16_385));
    expect(await print()).toEqual({ code: 2, lines: [SITE_SENTENCES['authorisation-too-large']] });
  });
  it('refuses a missing file, a folder, and the wrong paths', async () => {
    expect([await print(join(root, 'none')), await print(keys)]).toEqual([
      refusal('file-not-read'),
      refusal('file-not-read'),
    ]);
    for (const args of [[], ['authorisation.json'], [authorisationFile, 'extra']]) {
      expect(await siteSign(['proof-line', ...args], checks)).toEqual(refusal('usage'));
    }
  });
});

describe('the command line, the messages and the source', () => {
  it('refuses any other command, count of paths, or path that is not a full one', async () => {
    await ready();
    for (const args of [
      [],
      ['help'],
      ['make-key'],
      ['make-key', 'owner.key'],
      ['make-key', '~/owner.key'],
      ['make-key', `${keys}/../keys/second.key`],
      ['make-key', `${keys}/a\0b`],
      ['make-key', join(keys, 'second.key'), 'extra'],
      ['sign', keyFile, authorisationFile],
      ['sign', keyFile, authorisationFile, 'a.sig'],
      ['sign', keyFile, authorisationFile, signatureFile, 'extra'],
    ]) {
      expect(await siteSign(args, checks)).toEqual(refusal('usage'));
    }
    expect(readdirSync(keys)).toEqual(['owner.key']);
  });
  it('an unexpected error gives a fixed sentence, not its own message', async () => {
    const result = await siteSign(['sign', keyFile, authorisationFile, signatureFile], async () => {
      throw new Error('zqmarker');
    });
    expect(result).toEqual(refusal('failed'));
  });
  it('no refusal holds any part of the key or a path', async () => {
    await ready();
    const pem = readFileSync(keyFile, 'utf8');
    const results = [await makeKey(), await sign(keyFile, join(root, 'none'))];
    chmodSync(keyFile, 0o644);
    results.push(await sign());
    chmodSync(keyFile, 0o600);
    writeFileSync(signatureFile, 'already here');
    results.push(await sign());
    const text = results.flatMap((r) => r.lines).join('\n');
    expect(results.map((r) => r.code)).toEqual([2, 2, 2, 2]);
    expect([holdsKey(text, pem), text.includes(root), holdsKey(pem, pem)]).toEqual([false, false, true]);
  });
  it('every message passes the wording lint', () => {
    for (const text of Object.values(SIGN_TEXT)) expect(lintWording(text), text).toEqual([]);
  });
  it('the source imports only what it needs, has no network or environment, and prints in one place only', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    const modules = [...source.matchAll(/^(?:import|\}) .*?from '([^']+)';$/gm)].map((m) => m[1]);
    expect(modules).toEqual(['node:crypto', 'node:fs', 'node:path', 'node:url']);
    const loaded = [...source.matchAll(/\bimport\('([^']+)'\)/g)].map((m) => m[1]);
    expect(loaded).toEqual(['../dist/site-authorisation.js', '../dist/site-signature.js', '../dist/site-proof.js']);
    expect(/\bfetch\b|node:(?:http|https|http2|net|tls|dns|dgram|child_process)|require\(/.test(source)).toBe(false);
    expect(/process\.env|homedir|console|util\.inspect|\.stack\b/.test(source)).toBe(false);
    expect(source.match(/process\.std(?:out|err)/g)?.length).toBe(2);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the text looked for is source code that holds a template literal
    expect(source).toContain('(code === 0 ? process.stdout : process.stderr).write(`${line}\\n`)');
  });

  /** Runs the real script in its own process, with an empty environment. */
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: {}, encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  it('the real script makes a key, and prints refusals to stderr only', () => {
    const made = run('make-key', keyFile);
    const pem = readFileSync(keyFile, 'utf8');
    expect([made.status, made.err, made.out.split('\n').length]).toEqual([0, '', 4]);
    expect(holdsKey(made.out, pem)).toBe(false);
    expect(run('make-key', keyFile)).toEqual({ status: 2, out: '', err: `${SIGN_TEXT['key-exists']}\n` });
    expect(run()).toEqual({ status: 2, out: '', err: `${SIGN_TEXT.usage}\n` });
  }, 30_000);

  // sign and proof-line need the runner's built files, which CI does not build before its tests. So this one
  // runs only when they are there and newer than their source.
  const builtAndFresh = ['site-authorisation', 'site-proof', 'site-signature'].every((name) => {
    const built = new URL(`../dist/${name}.js`, import.meta.url);
    return (
      existsSync(built) && statSync(built).mtimeMs > statSync(new URL(`../src/${name}.ts`, import.meta.url)).mtimeMs
    );
  });
  it.skipIf(!builtAndFresh)(
    'the real script signs and prints the proof line, with the built checks and the real time',
    () => {
      const publicKey = run('make-key', keyFile).out.split('\n')[1];
      const at = (seconds) => new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      writeAuthorisation(publicKey, { starts: at(-60), expires: at(3600) });
      expect(run('sign', keyFile, authorisationFile, signatureFile)).toEqual({
        status: 0,
        out: `${SIGN_TEXT.signed}\n`,
        err: '',
      });
      const file = new Uint8Array(readFileSync(authorisationFile));
      const read = readSiteAuthorisation(file, Math.floor(Date.now() / 1000));
      const line = readFileSync(signatureFile, 'utf8');
      expect(read.ok && checkSiteSignature(file, line, read.authorisation).ok).toBe(true);
      const printed = run('proof-line', authorisationFile);
      expect(printed).toEqual({ status: 0, out: `${read.ok && proofLine(file, read.authorisation)}\n`, err: '' });
    },
    30_000,
  );
});
