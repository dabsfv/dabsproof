// The ownership proof, on its own. The HTTP get, the DNS lookups and the timer are all fakes, so there is
// no network and no DNS here, and the real time is never waited for.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { brand } from '@dabsproof/brand';
import { lintWording } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import type { SiteAuthorisation } from '../src/site-authorisation.js';
import {
  checkSiteProof,
  MAX_PROOF_BYTES,
  PROOF_CODES,
  type ProofDeps,
  type ProofReply,
  proofLine,
  proofRefusal,
} from '../src/site-proof.js';

const HOST = 'staging.example.com';
const URL_ = `https://${HOST}/.well-known/${brand.wellKnownFile}`;
const NAME = `${brand.dnsLabel}.${HOST}`;
const KEY = Buffer.alloc(32, 7);
/** Only the parts the proof reads. */
const withProof = (proof: unknown, host = HOST) =>
  ({ host, publicKey: KEY.toString('base64'), proof }) as unknown as SiteAuthorisation;
const BY_FILE = withProof({ method: 'file', url: URL_ });
const BY_DNS = withProof({ method: 'dns', url: null });
const bytes = (text: string) => new TextEncoder().encode(text);
const FILE = bytes('{ "made-up": "authorisation file" }\n');
const GOOD = proofLine(FILE, BY_FILE);

async function* chunks(...parts: Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield part;
}
const reply = (body: string | Uint8Array, change: Partial<ProofReply> = {}): ProofReply => ({
  status: 200,
  encoding: null,
  body: chunks(typeof body === 'string' ? bytes(body) : body),
  ...change,
});
const failWith = (code: string) => () => Promise.reject(Object.assign(new Error('zqmarker'), { code }));
const never = () => new Promise<never>(() => {});

/** Fakes that log every call. By default there is no alias, no record and no page. */
function fakes(change: Partial<ProofDeps> = {}) {
  const log: string[] = [];
  const timer: { ms: number; fire: () => void } = { ms: 0, fire: () => {} };
  const base = {
    get: async () => reply('', { status: 404 }),
    resolveTxt: failWith('ENODATA'),
    resolveCname: failWith('ENODATA'),
    ...change,
  };
  const deps: ProofDeps = {
    cancel: () => void log.push('cancel'),
    startTimer: (ms, done) => {
      timer.ms = ms;
      timer.fire = done;
      return () => void log.push('timer stopped');
    },
    ...change,
    get: (url) => {
      log.push(`get ${url}`);
      return base.get(url);
    },
    resolveTxt: (name) => {
      log.push(`txt ${name}`);
      return base.resolveTxt(name);
    },
    resolveCname: (name) => {
      log.push(`cname ${name}`);
      return base.resolveCname(name);
    },
  };
  return { deps, log, timer };
}
const run = async (authorisation: SiteAuthorisation, change: Partial<ProofDeps>, file = FILE) => {
  const r = await checkSiteProof(file, authorisation, fakes(change).deps);
  return r.ok ? 'ok' : r.code;
};
const byFile = (body: string | Uint8Array, change: Partial<ProofReply> = {}) =>
  run(BY_FILE, { get: async () => reply(body, change) });
const byDns = (txt: unknown) => run(BY_DNS, { resolveTxt: async () => txt });
/** Lets every promise that can settle do so. */
const settle = () => new Promise((done) => setImmediate(done));

describe('the line', () => {
  it('holds the SHA-256 of the file’s bytes and of the 32-byte key, in 174 characters', () => {
    const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    expect(GOOD).toBe(`site-authorisation-v1 file-sha256=${hash(FILE)} key-sha256=${hash(KEY)}`);
    expect(GOOD.length).toBe(174);
  });
  it('is accepted from a file, with one newline or none, and from DNS', async () => {
    expect([await byFile(GOOD), await byFile(`${GOOD}\n`), await byDns([[GOOD]])]).toEqual(['ok', 'ok', 'ok']);
  });
  it('a proof for one file does not work for another, even if only a space is different', async () => {
    const other = bytes('{ "made-up":  "authorisation file" }\n');
    expect(await run(BY_FILE, { get: async () => reply(GOOD) }, other)).toBe('proof-mismatch');
    expect(await run(BY_DNS, { resolveTxt: async () => [[GOOD]] }, other)).toBe('proof-mismatch');
  });
  it('one character changed in either hash is a mismatch', async () => {
    const other = (at: number) => `${GOOD.slice(0, at)}${GOOD[at] === '0' ? '1' : '0'}${GOOD.slice(at + 1)}`;
    for (const at of [34, 97, 110, 173]) {
      expect([await byFile(other(at)), await byDns([[other(at)]])]).toEqual(['proof-mismatch', 'proof-mismatch']);
    }
  });
  const [START = '', FILE_PART = '', KEY_PART = ''] = GOOD.split(' ');
  it('the two hashes swapped is a mismatch', async () => {
    const swapped = `${START} ${KEY_PART.replace('key', 'file')} ${FILE_PART.replace('file', 'key')}`;
    expect(await byFile(swapped)).toBe('proof-mismatch');
  });
  it.each<[string, string]>([
    ['nothing', ''],
    ['a newline only', '\n'],
    ['upper-case hashes', `${START} ${FILE_PART.toUpperCase()} ${KEY_PART}`],
    ['two newlines', `${GOOD}\n\n`],
    ['a Windows line end', `${GOOD}\r\n`],
    ['a space before', ` ${GOOD}`],
    ['a space after', `${GOOD} `],
    ['two spaces inside', GOOD.replace(' ', '  ')],
    ['a tab inside', GOOD.replace(' ', '\t')],
    ['no key part', `${START} ${FILE_PART}`],
    ['no file part', `${START} ${KEY_PART}`],
    ['the parts in the other order', `${START} ${KEY_PART} ${FILE_PART}`],
    ['an extra part', `${GOOD} x=1`],
    ['one character short', GOOD.slice(0, -1)],
    ['one character more', `${GOOD}0`],
    ['version 2', GOOD.replace('v1', 'v2')],
    ['quotes', `"${GOOD}"`],
    ['a byte-order mark', `\ufeff${GOOD}`],
    ['a web page', '<!doctype html><title>Not found</title>'],
  ])('a file with the wrong form is refused: %s', async (_name, text) => {
    expect(await byFile(text)).toBe('proof-form');
  });
  it('a file that is not UTF-8 is refused', async () => {
    expect(await byFile(Uint8Array.from([...bytes(GOOD), 0xff]))).toBe('proof-form');
  });
});

describe('the file method', () => {
  it('makes one get, to the authorised URL only, with 10 seconds, and no DNS lookup', async () => {
    const { deps, log, timer } = fakes({ get: async () => reply(GOOD) });
    expect(await checkSiteProof(FILE, BY_FILE, deps)).toEqual({ ok: true });
    expect([log, timer.ms]).toEqual([[`get ${URL_}`, 'timer stopped', 'cancel'], 10_000]);
  });
  it.each<[number, string]>([
    [301, 'proof-redirect'],
    [302, 'proof-redirect'],
    [303, 'proof-redirect'],
    [307, 'proof-redirect'],
    [308, 'proof-redirect'],
    [401, 'login-required'],
    [403, 'proof-forbidden'],
    [404, 'proof-not-found'],
    [410, 'proof-not-found'],
    [201, 'proof-unavailable'],
    [204, 'proof-unavailable'],
    [206, 'proof-unavailable'],
    [304, 'proof-unavailable'],
    [402, 'proof-unavailable'],
    [429, 'proof-unavailable'],
    [500, 'proof-unavailable'],
    [503, 'proof-unavailable'],
  ])('status %i gives %s, even with the right line in the body', async (status, code) => {
    expect(await byFile(GOOD, { status })).toBe(code);
  });
  it('reads up to 256 bytes, and stops at 257 or in an endless body', async () => {
    expect(MAX_PROOF_BYTES).toBe(256);
    expect([await byFile('x'.repeat(256)), await byFile('x'.repeat(257))]).toEqual(['proof-form', 'proof-too-large']);
    let given = 0;
    let closed = false;
    async function* endless() {
      try {
        for (;;) {
          given += 100;
          yield new Uint8Array(100);
        }
      } finally {
        closed = true;
      }
    }
    expect([await byFile('', { body: endless() }), given, closed]).toEqual(['proof-too-large', 300, true]);
  });
  it('a body in pieces is joined', async () => {
    const body = chunks(bytes(GOOD.slice(0, 50)), bytes(GOOD.slice(50)), bytes('\n'));
    expect(await byFile('', { body })).toBe('ok');
  });
  it('a compressed reply is refused', async () => {
    for (const encoding of ['gzip', 'br', 'deflate', '']) expect(await byFile(GOOD, { encoding })).toBe('proof-form');
    expect(await byFile(GOOD, { encoding: 'Identity' })).toBe('ok');
  });
  it('a failed connection, or a body that breaks off, is proof-connection', async () => {
    for (const code of ['ECONNREFUSED', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', '']) {
      expect(await run(BY_FILE, { get: failWith(code) })).toBe('proof-connection');
    }
    async function* broken() {
      yield bytes(GOOD);
      throw new Error('zqmarker');
    }
    expect(await byFile('', { body: broken() })).toBe('proof-connection');
  });
  it('a request the run’s counter refused is reported as that', async () => {
    expect(await run(BY_FILE, { get: failWith('run-request-limit') })).toBe('run-request-limit');
  });
  it('a slow reply, or a slow body, stops at 10 seconds and is cancelled', async () => {
    async function* slow() {
      yield bytes(GOOD);
      await never();
    }
    for (const get of [never, async () => reply('', { body: slow() })]) {
      const { deps, log, timer } = fakes({ get });
      const pending = checkSiteProof(FILE, BY_FILE, deps);
      await settle();
      expect(log).toEqual([`get ${URL_}`]);
      timer.fire();
      expect(await pending).toEqual(proofRefusal('proof-timeout'));
      expect(log).toEqual([`get ${URL_}`, 'timer stopped', 'cancel']);
    }
  });
});

describe('the DNS method', () => {
  it('looks up the label on the exact host, with 5 seconds: no parent domain, and nothing sent to the site', async () => {
    for (const txt of [[[GOOD]], []]) {
      const { deps, log, timer } = fakes({ resolveTxt: async () => txt });
      await checkSiteProof(FILE, BY_DNS, deps);
      expect([log, timer.ms]).toEqual([[`cname ${NAME}`, `txt ${NAME}`, 'timer stopped', 'cancel'], 5000]);
    }
  });
  it('one record in several pieces is joined, and records that are not ours are left alone', async () => {
    expect(await byDns([[GOOD.slice(0, 100), GOOD.slice(100)]])).toBe('ok');
    expect(await byDns([['v=spf1 -all'], [GOOD], ['something else'], []])).toBe('ok');
    expect(await byDns([['v=spf1 -all']])).toBe('proof-not-found');
  });
  it('two of ours are refused, even if one is right or both are the same', async () => {
    const old = GOOD.replace(/[0-9a-f]{64}$/, '0'.repeat(64));
    for (const txt of [
      [[GOOD], [old]],
      [[old], [GOOD]],
      [[GOOD], [GOOD]],
    ])
      expect(await byDns(txt)).toBe('proof-several');
  });
  it('an alias is refused, even with the right record behind it', async () => {
    const alias = { resolveCname: async () => ['other.example.com'], resolveTxt: async () => [[GOOD]] };
    expect(await run(BY_DNS, alias)).toBe('proof-alias');
  });
  it('no record is not-found; a failed lookup of either kind is lookup-failed', async () => {
    for (const code of ['ENODATA', 'ENOTFOUND']) {
      expect(await run(BY_DNS, { resolveTxt: failWith(code), resolveCname: failWith(code) })).toBe('proof-not-found');
    }
    for (const code of ['ESERVFAIL', 'ETIMEOUT', 'EREFUSED', '']) {
      expect(await run(BY_DNS, { resolveTxt: failWith(code) })).toBe('proof-lookup-failed');
      const unsure = { resolveCname: failWith(code), resolveTxt: async () => [[GOOD]] };
      expect(await run(BY_DNS, unsure)).toBe('proof-lookup-failed');
    }
    for (const odd of [undefined, null, GOOD, {}]) expect(await byDns(odd)).toBe('proof-lookup-failed');
  });
  it('the wrong form, a newline and an over-long record are refused', async () => {
    expect([await byDns([[`${GOOD}\n`]]), await byDns([[`${GOOD} x`]])]).toEqual(['proof-form', 'proof-form']);
    expect(await byDns([['site-authorisation-v1'.padEnd(257, 'x')]])).toBe('proof-too-large');
  });
  it('a host too long to take the label is not looked up', async () => {
    const long = `${'a'.repeat(60)}.`.repeat(4).concat('com');
    expect(long.length + brand.dnsLabel.length + 1).toBeGreaterThan(253);
    const { deps, log } = fakes();
    const r = await checkSiteProof(FILE, withProof({ method: 'dns', url: null }, long), deps);
    expect([r, log]).toEqual([proofRefusal('proof-lookup-failed'), ['timer stopped', 'cancel']]);
  });
  it('a slow lookup stops at 5 seconds, and a late answer changes nothing', async () => {
    let answer: (v: unknown) => void = () => {};
    const { deps, log, timer } = fakes({ resolveTxt: () => new Promise((done) => (answer = done)) });
    const pending = checkSiteProof(FILE, BY_DNS, deps);
    await settle();
    timer.fire();
    const r = await pending;
    answer([[GOOD]]);
    await settle();
    expect([r, log.at(-1)]).toEqual([proofRefusal('proof-timeout'), 'cancel']);
  });
});

describe('checking again', () => {
  it('every check fetches again, so a proof that goes away or changes between two checks is noticed', async () => {
    const replies = [reply(GOOD), reply('', { status: 404 }), reply(GOOD.replace(/.$/, 'x')), reply(GOOD)];
    const { deps, log } = fakes({ get: async () => replies.shift() as ProofReply });
    const results: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await checkSiteProof(FILE, BY_FILE, deps);
      results.push(r.ok ? 'ok' : r.code);
    }
    expect(results).toEqual(['ok', 'proof-not-found', 'proof-form', 'ok']);
    expect(log.filter((l) => l.startsWith('get ')).length).toBe(4);
  });
});

describe('outcomes, the source and the page', () => {
  it('each code has one fixed sentence that passes the wording lint, and a kind', () => {
    const noAnswer = ['proof-timeout', 'proof-lookup-failed', 'proof-unavailable', 'proof-connection'];
    expect(PROOF_CODES.length).toBe(14);
    for (const code of PROOF_CODES) {
      const r = proofRefusal(code);
      expect(r).toEqual({
        ok: false,
        code,
        kind: noAnswer.includes(code) ? 'could-not-verify' : 'refused',
        sentence: r.sentence,
      });
      expect(lintWording(r.sentence), r.sentence).toEqual([]);
    }
  });
  it('a refusal never shows a hash, the host or any part of a reply', async () => {
    const results = [
      await checkSiteProof(FILE, BY_FILE, fakes({ get: async () => reply('zqmarker') }).deps),
      await checkSiteProof(FILE, BY_FILE, fakes({ get: failWith('zqmarker') }).deps),
      await checkSiteProof(bytes('x'), BY_FILE, fakes({ get: async () => reply(GOOD) }).deps),
      await checkSiteProof(FILE, BY_DNS, fakes({ resolveTxt: async () => [['site-authorisation-v1 zqmarker']] }).deps),
    ];
    expect(results.map((r) => r.ok)).toEqual([false, false, false, false]);
    expect(JSON.stringify(results)).not.toMatch(/zqmarker|example\.com|[0-9a-f]{16}/);
  });
  it('odd inputs and fakes that throw give a code, not an error', async () => {
    const boom = () => {
      throw new Error('zqmarker');
    };
    const odd = [undefined, null, {}, { status: 200 }, { status: 200, encoding: null, body: null }];
    for (const value of odd) {
      expect(await run(BY_FILE, { get: async () => value as unknown as ProofReply })).toMatch(/^proof-/);
    }
    expect(await run(BY_FILE, { get: boom })).toBe('proof-connection');
    expect(await run(BY_FILE, { startTimer: boom })).toBe('proof-connection');
    expect(await run(BY_FILE, { get: async () => reply(GOOD), cancel: boom })).toBe('ok');
    expect(await run(undefined as unknown as SiteAuthorisation, {})).toBe('proof-connection');
  });
  it('the source has no network, DNS, clock, environment or output of its own', () => {
    const source = readFileSync(new URL('../src/site-proof.ts', import.meta.url), 'utf8');
    expect(source.match(/^import .*$/gm)).toEqual([
      "import { createHash } from 'node:crypto';",
      "import { brand } from '@dabsproof/brand';",
      "import { SITE_SENTENCES, type SiteAuthorisation } from './site-authorisation.js';",
    ]);
    expect(
      /\bimport\s*\(|\brequire\s*\(|\bfetch\(|node:(?!crypto)|process\.|console|Date\b|setTimeout|Socket|connect\(/.test(
        source,
      ),
    ).toBe(false);
  });
  it('the page says what the owner needs to know', () => {
    const page = readFileSync(new URL('../docs/site-authorisation.md', import.meta.url), 'utf8');
    for (const text of [
      '## The ownership proof',
      'site-authorisation-v1 file-sha256=HASH_1 key-sha256=HASH_2',
      'The file method is preferred. DNS is weaker',
      'A host that serves a normal page for every path will be refused as too long or wrong form.',
      'The proof is checked before the first request, and again before each payment.',
    ]) {
      expect(page).toContain(text);
    }
  });
  it('nothing else in the runner uses it yet', () => {
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'site-proof.ts');
    expect(files.length > 0).toBe(true);
    const using = files.filter((f) => /site-proof|checkSiteProof/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(using).toEqual([]);
  });
});
