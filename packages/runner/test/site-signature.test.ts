// The signature check, on its own, with made-up files. Each key is a throwaway made in memory by the test
// that uses it: never written, printed or turned into text. Every assertion is on a code or a yes or no, so
// no key and no signature can be in a failure message. Nothing is sent.
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { lintWording } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { readSiteAuthorisation, type SiteAuthorisation, STATEMENT } from '../src/site-authorisation.js';
import { checkSiteSignature, MAX_SIGNATURE_FILE_BYTES, SIGNATURE_SENTENCES } from '../src/site-signature.js';

const NOW = Date.parse('2026-12-09T09:00:00Z') / 1000;
const HOST = 'staging.example.com';

interface Signer {
  publicKey: string;
  privateKey: KeyObject;
}
function newSigner(): Signer {
  const pair = generateKeyPairSync('ed25519');
  const x = pair.publicKey.export({ format: 'jwk' }).x ?? '';
  return { publicKey: Buffer.from(x, 'base64url').toString('base64'), privateKey: pair.privateKey };
}

/** A made-up authorisation file naming this public key, as bytes. */
function fileFor(publicKey: string, change: Record<string, unknown> = {}): Uint8Array {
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
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}
function checked(file: Uint8Array): SiteAuthorisation {
  const r = readSiteAuthorisation(file, NOW);
  if (!r.ok) throw new Error(r.code);
  return r.authorisation;
}
const rawSignature = (file: Uint8Array, by: Signer): Buffer => sign(null, file, by.privateKey);
const lineOf = (raw: Uint8Array): string => `${Buffer.from(raw).toString('base64')}\n`;

/** 'ok' or the code; never the inputs. */
const result = (file: unknown, signatureFile: unknown, authorisation: unknown): string => {
  const r = checkSiteSignature(file, signatureFile, authorisation as SiteAuthorisation);
  return r.ok ? 'ok' : r.code;
};
/** One signer, their file, its checked authorisation and its good signature line. */
function setUp() {
  const signer = newSigner();
  const file = fileFor(signer.publicKey);
  return { signer, file, authorisation: checked(file), line: lineOf(rawSignature(file, signer)) };
}
const flipped = (bytes: Uint8Array, at: number): Uint8Array => bytes.map((b, i) => (i === at ? b ^ 1 : b));
const MISMATCH = 'signature-mismatch';

describe('a good signature', () => {
  it('is accepted, as text or as bytes, and the line is 89 bytes long', () => {
    const { file, authorisation, line } = setUp();
    expect(result(file, line, authorisation)).toBe('ok');
    expect(result(file, new TextEncoder().encode(line), authorisation)).toBe('ok');
    expect(line.length).toBe(89);
  });
  it('leaves the expiry to the caller: it does not read the time', () => {
    const signer = newSigner();
    const file = fileFor(signer.publicKey, { starts: '2020-01-01T00:00:00Z', expires: '2020-01-02T00:00:00Z' });
    const old = readSiteAuthorisation(file, Date.parse('2020-01-01T12:00:00Z') / 1000);
    expect(old.ok && result(file, lineOf(rawSignature(file, signer)), old.authorisation)).toBe('ok');
  });
});

describe('a signature that does not match', () => {
  it('any one byte of the file changed', () => {
    const { file, authorisation, line } = setUp();
    let accepted = 0;
    for (let i = 0; i < file.length; i++) if (result(flipped(file, i), line, authorisation) !== MISMATCH) accepted++;
    expect(accepted).toBe(0);
  });
  it('any one byte of the signature changed', () => {
    const { signer, file, authorisation } = setUp();
    const raw = rawSignature(file, signer);
    let accepted = 0;
    for (let i = 0; i < 64; i++) if (result(file, lineOf(flipped(raw, i)), authorisation) !== MISMATCH) accepted++;
    expect([raw.length, accepted]).toEqual([64, 0]);
  });
  it('a different key signed the same file', () => {
    const { file, authorisation } = setUp();
    expect(result(file, lineOf(rawSignature(file, newSigner())), authorisation)).toBe(MISMATCH);
  });
  it('the right key signed a different file', () => {
    const { signer, file, authorisation } = setUp();
    const other = fileFor(signer.publicKey, { id: 'made-up-0002' });
    expect(result(file, lineOf(rawSignature(other, signer)), authorisation)).toBe(MISMATCH);
  });
  it('the two files differ only by a space, inside a value or in the layout', () => {
    const { signer, file, line, authorisation } = setUp();
    const inValue = fileFor(signer.publicKey, { tester: 'A made-up  tester' });
    expect(inValue.length - file.length).toBe(1);
    // Both are good files that say the same once checked, so only the signature tells them apart.
    expect(JSON.stringify(checked(inValue)) === JSON.stringify(authorisation)).toBe(true);
    expect(result(inValue, line, checked(inValue))).toBe(MISMATCH);
    expect(result(file, lineOf(rawSignature(inValue, signer)), authorisation)).toBe(MISMATCH);
    expect(result(inValue, lineOf(rawSignature(inValue, signer)), checked(inValue))).toBe('ok');
    const inLayout = Uint8Array.from([...file.slice(0, -1), 0x20, 0x0a]);
    expect(result(inLayout, line, authorisation)).toBe(MISMATCH);
    expect(result(inLayout, lineOf(rawSignature(inLayout, signer)), authorisation)).toBe(MISMATCH);
  });
  it('a good signature on one file cannot vouch for an authorisation read from another', () => {
    const { signer, file, line } = setUp();
    const other = checked(fileFor(signer.publicKey, { id: 'made-up-0002' }));
    expect(result(file, line, other)).toBe(MISMATCH);
  });
  it('the key comes only from the file, not from the authorisation the caller passes', () => {
    const { file, authorisation } = setUp();
    const stranger = newSigner();
    const forged = { ...authorisation, publicKey: stranger.publicKey };
    expect(result(file, lineOf(rawSignature(file, stranger)), forged)).toBe(MISMATCH);
  });
  it('a key that is not a point on the curve is refused, not thrown', () => {
    const { signer } = setUp();
    let accepted = 0;
    for (let n = 0; n < 32; n++) {
      const file = fileFor(Buffer.alloc(32, 200 + n).toString('base64'));
      if (result(file, lineOf(rawSignature(file, signer)), checked(file)) !== MISMATCH) accepted++;
    }
    expect(accepted).toBe(0);
  });
});

describe('the signature file', () => {
  it('missing or empty', () => {
    const { file, authorisation } = setUp();
    for (const none of [undefined, null, '', new Uint8Array(0)]) {
      expect(result(file, none, authorisation)).toBe('signature-missing');
    }
  });
  it('huge, or one byte over 128', () => {
    const { file, authorisation, line } = setUp();
    expect(MAX_SIGNATURE_FILE_BYTES).toBe(128);
    for (const big of ['A'.repeat(129), new Uint8Array(129), 'A'.repeat(5_000_000), new Uint8Array(5_000_000)]) {
      expect(result(file, big, authorisation)).toBe('signature-too-large');
    }
    expect(result(file, line.padEnd(128, '\n'), authorisation)).toBe('signature-form');
  });
  it('not text', () => {
    const { file, authorisation, signer } = setUp();
    const notText = Uint8Array.from([0xff, 0xfe, 0x41]);
    for (const bad of [notText, 5, {}, [], true]) {
      expect(result(file, bad, authorisation)).toBe('signature-not-readable');
    }
    // The raw 64 bytes are not the text form. They may or may not happen to be valid UTF-8.
    expect(['signature-not-readable', 'signature-form']).toContain(
      result(file, new Uint8Array(rawSignature(file, signer)), authorisation),
    );
  });
  it.each<[string, (line: string) => string]>([
    ['no newline at the end', (l) => l.trim()],
    ['two newlines', (l) => `${l}\n`],
    ['a Windows line end', (l) => l.replace('\n', '\r\n')],
    ['a space before', (l) => ` ${l}`],
    ['a space after', (l) => l.replace('\n', ' \n')],
    ['a second line', (l) => `${l}x\n`],
    ['a label', (l) => `ed25519 ${l}`],
    ['a byte-order mark', (l) => `\ufeff${l}`],
    ['extra padding', (l) => l.replace('==', '===')],
    ['one = missing', (l) => l.replace('==', '=')],
    ['no padding', (l) => l.replace('==', '')],
    ['one character short', (l) => l.slice(1)],
    ['URL-safe letters', (l) => `-_${l.slice(2)}`],
    ['hex', (l) => `${Buffer.from(l, 'base64').toString('hex').slice(0, 100)}\n`],
    ['JSON', (l) => `"${l.trim()}"\n`],
  ])('the wrong form: %s', (_name, change) => {
    const { file, authorisation, line } = setUp();
    expect(result(file, change(line), authorisation)).toBe('signature-form');
  });
  it('another spelling of the same 64 bytes is refused: only canonical base64 counts', () => {
    const { file, authorisation, line } = setUp();
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const last = LETTERS.indexOf(line[85] ?? '');
    for (let n = 1; n < 16; n++) {
      const loose = `${line.slice(0, 85)}${LETTERS[last + n]}==\n`;
      expect(Buffer.from(loose, 'base64').equals(Buffer.from(line, 'base64'))).toBe(true);
      expect(result(file, loose, authorisation)).toBe('signature-form');
    }
  });
});

describe('inputs that are not what they should be', () => {
  it('gives a code and never throws', () => {
    const { file, authorisation, line } = setUp();
    const text = new TextDecoder().decode(file);
    for (const bad of [undefined, null, '', text, {}, [], new Uint8Array(0)]) {
      expect(result(bad, line, authorisation)).toBe(MISMATCH);
    }
    const throws = {
      get starts(): number {
        throw new Error('made-up failure');
      },
    };
    for (const bad of [undefined, null, {}, 5, throws]) expect(result(file, line, bad)).toBe(MISMATCH);
  });
});

describe('refusals, the source and the page', () => {
  it('a refusal is the code and its fixed sentence only, and every sentence passes the wording lint', () => {
    const { file, authorisation } = setUp();
    const r = checkSiteSignature(file, 'zqmarker', authorisation);
    expect(r).toEqual({
      ok: false,
      code: 'signature-form',
      sentence: 'The signature file must be one line holding one Ed25519 signature.',
    });
    for (const text of Object.values(SIGNATURE_SENTENCES)) expect(lintWording(text), text).toEqual([]);
  });
  it('the source verifies only: no signing, no private key, and no file, network, clock or setting', () => {
    const source = readFileSync(new URL('../src/site-signature.ts', import.meta.url), 'utf8');
    expect(source.match(/^import .*$/gm)).toEqual([
      "import { createPublicKey, verify } from 'node:crypto';",
      "import { readSiteAuthorisation, type SiteAuthorisation } from './site-authorisation.js';",
    ]);
    expect(
      /\bimport\s*\(|\brequire\s*\(|\bfetch\b|node:(?!crypto)|process\.|console|Date\b|createPrivateKey|generateKey|\bsign\(/.test(
        source,
      ),
    ).toBe(false);
  });
  it('the page describes the signature file', () => {
    const page = readFileSync(new URL('../docs/site-authorisation.md', import.meta.url), 'utf8');
    expect(page).toContain('## The signature file');
    expect(page).toContain('88 characters');
  });
  it('only the gate and the unpaid run use it', () => {
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'site-signature.ts');
    expect(files.length > 0).toBe(true);
    const using = files.filter((f) => /site-signature|SiteSignature/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(using).toEqual(['site-gate.ts', 'site-run.ts']);
  });
});
