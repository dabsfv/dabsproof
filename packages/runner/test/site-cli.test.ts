// The unpaid-only command, through its real entry file, so that what is checked is what it really prints and
// the bundle it really writes. The sender is the real one, sent to an HTTPS server on 127.0.0.1. The resolver
// is a fake. A guard refuses any connection to anywhere else. The last part runs the built command in its own
// process, only with inputs that it refuses before anything is looked up.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUNDLE_SENTENCES } from '../src/site-bundle.js';
import { CLI_SENTENCES as T } from '../src/site-cli.js';
import type { GateParts } from '../src/site-gate.js';
import { PREFLIGHT_SENTENCES } from '../src/site-preflight.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { leaks } from './canary.js';
import { type LocalHttps, loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { HOST, NOW, PROOF_PATH, signedFiles } from './site-files.js';
import { ADDRESS, BODY, boom, HEADERS, type Json, keyMarkers, MARKERS, required, SIGNED } from './site-markers.js';

const fake = vi.hoisted(() => ({ parts: null as unknown }));
vi.mock('../src/site-gate.js', async (original) => {
  const real = await original<typeof import('../src/site-gate.js')>();
  const openSite: typeof real.openSite = (file, signature) =>
    real.openSiteWith(file, signature, fake.parts as GateParts);
  return { ...real, openSite };
});

const CERTIFICATE = throwawayCertificate(HOST);
let asked: string[];
let root: string;
let folder: string;
let paths: { authorisation: string; signature: string; bundle: string };
beforeEach(() => {
  asked = loopbackOnly();
  vi.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] });
  vi.stubEnv('ZQ_SETTING', MARKERS.environment);
  root = realpathSync(mkdtempSync(join(tmpdir(), 'site-cli-test-')));
  folder = join(root, MARKERS.filePath);
  mkdirSync(folder, { mode: 0o700 });
  const at = (name: string) => join(folder, name);
  paths = { authorisation: at('a.json'), signature: at('a.sig'), bundle: at('bundle.json') };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

/** Runs the entry file itself, with these arguments, and catches everything it prints. */
async function command(args: readonly string[]) {
  const argv = process.argv;
  const exitCode = process.exitCode;
  const listeners = process.listeners('uncaughtException');
  const out: string[] = [];
  const err: string[] = [];
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => out.push(String(text)) > 0),
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => err.push(String(text)) > 0),
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation((...a: unknown[]) => void err.push(a.map(String).join(' '))),
    ),
  ];
  try {
    process.argv = ['node', 'site-cli.js', ...args];
    vi.resetModules();
    await import('../src/site-cli-main.js');
    return { exitCode: process.exitCode, out: out.join(''), err: err.join('') };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    for (const spy of spies) spy.mockRestore();
    for (const l of process.listeners('uncaughtException')) {
      if (!listeners.includes(l)) process.off('uncaughtException', l);
    }
  }
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
interface World {
  /** Answers a listed route. The proof is answered with the right line unless proof is given. */
  page: Handler;
  proof: Handler | null;
  method: 'file' | 'dns';
  signed: Json;
  addresses: () => Promise<unknown>;
  trusted: string;
}
const answer =
  (status: number, terms: string | null = required(), body = BODY): Handler =>
  (_req, res) =>
    void res.writeHead(status, { ...HEADERS, ...(terms === null ? {} : { 'PAYMENT-REQUIRED': terms }) }).end(body);

/** One whole run against the local server, searched for every marker in the print-out and the bundle. */
async function run(change: Partial<World> = {}) {
  const world: World = {
    page: answer(402),
    proof: null,
    method: 'file',
    signed: {},
    addresses: async () => [ADDRESS],
    trusted: CERTIFICATE.cert,
    ...change,
  };
  const { id, tester, signerNames } = SIGNED;
  const files = signedFiles(world.method, { id, tester, ...world.signed }, signerNames);
  writeFileSync(paths.authorisation, files.file);
  writeFileSync(paths.signature, files.signature);
  const server: LocalHttps = await startLocalHttps(CERTIFICATE, (req, res) => {
    if (req.url !== PROOF_PATH) world.page(req, res);
    else (world.proof ?? answer(200, null, files.line))(req, res);
  });
  const none = () => Promise.reject(Object.assign(new Error(MARKERS.errorText), { code: 'ENODATA' }));
  const via = { port: server.port, ca: [world.trusted], totalMs: 5000, idleMs: 2000 };
  const parts: GateParts = {
    now: () => Math.floor(Date.now() / 1000),
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: world.addresses,
      resolve6: none,
      resolveTxt: async () => [[`other=${MARKERS.dnsRecord}`], [files.line]],
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: () => ({ ZQ_SETTING: process.env.ZQ_SETTING }),
    startupFlags: () => [],
    send: (ask) => sendSiteGetVia({ ...ask, address: '127.0.0.1' }, via),
  };
  fake.parts = parts;
  try {
    const printed = await command(['preflight', paths.authorisation, paths.signature, paths.bundle]);
    const written = existsSync(paths.bundle) ? readFileSync(paths.bundle, 'utf8') : null;
    const all = [printed.out, printed.err, written ?? ''].join('\n');
    expect(leaks(all, { ...MARKERS, ...keyMarkers(files) })).toEqual([]);
    return { ...printed, written, seen: server.seen.length };
  } finally {
    await server.close();
  }
}

describe('a good preflight', () => {
  it('prints exactly these lines to stdout, writes the bundle, and exits with 0', async () => {
    const { exitCode, out, err, written, seen } = await run();
    expect(out.split('\n')).toEqual([
      `Preflight of ${HOST}`,
      'Ownership proof: matched (file)',
      '/api/paid: asks for 0.01 test USDC on Base Sepolia, as authorised',
      '/api/beta: asks for 0.01 test USDC on Base Sepolia, as authorised',
      'X402-01, X402-03, X402-04: left out. They need a payment.',
      'Requests sent: 3. Payments: none.',
      BUNDLE_SENTENCES.coverage,
      'No check was run.',
      '',
    ]);
    expect([exitCode, err, seen]).toEqual([0, '', 3]);
    expect(JSON.parse(written ?? '{}').outcome).toEqual({
      code: 'as-authorised',
      sentence: BUNDLE_SENTENCES['as-authorised'],
      exitCode: 0,
    });
  });
  it('says dns for a DNS proof, and shows each different price once', async () => {
    const terms = (...amounts: string[]) => {
      const option = JSON.parse(Buffer.from(required(), 'base64').toString()).accepts[0];
      return required({}, { accepts: amounts.map((amount) => ({ ...option, amount })) });
    };
    const { exitCode, out } = await run({ method: 'dns', page: answer(402, terms('1', '10000', '2500', '1')) });
    expect(exitCode).toBe(0);
    expect(out).toContain('Ownership proof: matched (dns)\n/api/paid: asks for 0.000001 or 0.01 or 0.0025 test USDC');
  });
});

const BAD: [string, string, number, Partial<World>][] = [
  ['a login page sent as 200', PREFLIGHT_SENTENCES['preflight-open'], 2, { page: answer(200) }],
  ['a 403', PREFLIGHT_SENTENCES['preflight-not-402'], 2, { page: answer(403) }],
  ['no terms', PREFLIGHT_SENTENCES['preflight-terms-unreadable'], 2, { page: answer(402, null) }],
  [
    'a mainnet option',
    PREFLIGHT_SENTENCES['preflight-network'],
    2,
    { page: answer(402, required({ network: 'eip155:8453' })) },
  ],
  [
    'a marker as the pay-to address',
    PREFLIGHT_SENTENCES['preflight-pay-to'],
    2,
    { page: answer(402, required({ payTo: MARKERS.termsField })) },
  ],
  ['a redirect', 'The site sent the request somewhere else', 2, { page: answer(302) }],
  ['a login header', 'The site asked for a login.', 2, { page: answer(401) }],
  ['a 429', 'The site asked for fewer requests', 2, { page: answer(429) }],
  ['a 500', 'The site had an error of its own', 2, { page: answer(500) }],
  ['a dropped connection', 'The connection to the site failed', 2, { page: (req) => void req.socket.destroy() }],
  [
    'a reply that is too large',
    'reply was too large',
    2,
    { page: answer(402, required(), MARKERS.body.repeat(100_000)) },
  ],
  ['no proof', 'No ownership proof was found.', 1, { proof: answer(404) }],
  ['a web page as the proof', 'The ownership proof is not in the expected form.', 1, { proof: answer(200) }],
  [
    'a certificate that is not trusted',
    'A checked connection to the site could not be made.',
    0,
    { trusted: throwawayCertificate(HOST).cert },
  ],
  ['a private address', 'The host leads to a private network', 0, { addresses: async () => [ADDRESS, '10.0.0.1'] }],
  ['a failed lookup', 'The host could not be looked up', 0, { addresses: boom }],
];

describe('a preflight that stops', () => {
  it.each(BAD)(
    '%s: prints why to stderr only, writes the bundle, and exits with 2',
    async (_name, why, seen, change) => {
      const r = await run(change);
      expect([r.exitCode, r.out, r.seen]).toEqual([2, '', seen]);
      expect(r.err).toContain(why);
      expect(r.err.startsWith(`Preflight of ${HOST}\nOwnership proof: `)).toBe(true);
      expect(r.err.endsWith('No check was run.\n')).toBe(true);
      expect(r.err).toContain(`${T['not-a-finding']}\n`);
      expect(JSON.parse(r.written ?? '{}').outcome.exitCode).toBe(2);
    },
  );
  it('shows where it stopped, and nothing for a route it never asked', async () => {
    const second = await run({ page: (req, res) => answer(req.url === '/api/paid' ? 402 : 404)(req, res) });
    expect(second.err.split('\n').slice(1, 6)).toEqual([
      'Ownership proof: matched (file)',
      '/api/paid: asks for 0.01 test USDC on Base Sepolia, as authorised',
      '/api/beta: the run stopped here',
      PREFLIGHT_SENTENCES['preflight-not-402'],
      T['not-a-finding'],
    ]);
    rmSync(paths.bundle);
    expect((await run({ proof: answer(404) })).err.split('\n').slice(1, 3)).toEqual([
      'Ownership proof: not matched',
      'No ownership proof was found.',
    ]);
    rmSync(paths.bundle);
    expect((await run({ addresses: boom })).err).toContain('\nOwnership proof: not checked\n');
  });
});

describe('a refusal before anything is looked up', () => {
  it('a bad file or bundle path prints one sentence, and sends nothing', async () => {
    const expired = await run({ signed: { expires: '2026-12-08T10:00:00Z' } });
    expect(expired).toMatchObject({ exitCode: 2, out: '', written: null, seen: 0 });
    expect(expired.err).toBe('The authorisation has expired. Ask the seller for a new one.\n');
    writeFileSync(paths.bundle, 'already here');
    const taken = await run();
    expect(taken).toMatchObject({ exitCode: 2, out: '', written: 'already here', seen: 0 });
    expect(taken.err).toBe(`${BUNDLE_SENTENCES['bundle-exists']}\n`);
  });
  it('files that cannot be read', async () => {
    const tryWith = async (authorisation: string, signature: string) => {
      const r = await command(['preflight', authorisation, signature, paths.bundle]);
      expect([r.exitCode, r.out]).toEqual([2, '']);
      return r.err;
    };
    writeFileSync(paths.authorisation, 'x');
    expect(await tryWith(join(folder, 'none'), paths.signature)).toBe(`${T['authorisation-not-read']}\n`);
    expect(await tryWith(folder, paths.signature)).toBe(`${T['authorisation-not-read']}\n`);
    expect(await tryWith(paths.authorisation, join(folder, 'none'))).toBe(`${T['signature-not-read']}\n`);
    writeFileSync(paths.signature, 'x');
    writeFileSync(paths.authorisation, 'x'.repeat(1_000_000));
    expect(await tryWith(paths.authorisation, paths.signature)).toBe('The authorisation file is larger than 16 KiB.\n');
    expect(readdirSync(folder).sort()).toEqual(['a.json', 'a.sig']);
  });
  it('any other command, count of paths, or path that is not a full one', async () => {
    const { authorisation: a, signature: s, bundle: b } = paths;
    for (const args of [
      [],
      ['help'],
      ['preflight'],
      ['preflight', a, s],
      ['preflight', a, s, b, 'extra'],
      ['pay', a, s, b],
      ['preflight', 'a.json', s, b],
      ['preflight', a, '~/a.sig', b],
      ['preflight', a, s, `${folder}/../bundle.json`],
      ['preflight', a, s, `${b}\0`],
    ]) {
      expect(await command(args)).toEqual({ exitCode: 2, out: '', err: `${T.usage}\n` });
    }
  });
});

describe('the page', () => {
  const page = readFileSync(new URL('../docs/site-preflight.md', import.meta.url), 'utf8');
  it('says what the person running it needs to know', () => {
    for (const text of [
      'node packages/runner/dist/site-cli.js preflight FOLDER/staging.authorisation.json FOLDER/staging.authorisation.sig FOLDER/staging.bundle.json',
      '**DRAFT.**',
      "only for the owner's own staging site, until a solicitor's wording replaces it",
      'Exit code 0 is not a check result.',
      'An empty bundle file means the run did not finish.',
      'Nothing is sent before the checks pass',
      'happens before ownership is proven: one request, to one fixed path, with fixed headers',
      'A hosted version should check a DNS proof first',
    ]) {
      expect(page).toContain(text);
    }
  });
  it('explains every line the command can print about a run', () => {
    const lines = [
      'heading',
      'proof-matched',
      'proof-not-matched',
      'proof-not-checked',
      'route-matched',
      'route-stopped',
    ];
    for (const key of [...lines, 'left-out', 'counts', 'not-a-finding', 'no-check'] as (keyof typeof T)[]) {
      expect(page).toContain(`\`${T[key]}\``);
    }
  });
});

describe('the built command, in its own process', () => {
  const SCRIPT = fileURLToPath(new URL('../dist/site-cli.js', import.meta.url));
  // CI does not build the runner before its tests, so this runs only when the built file is newer than its
  // source. Every input here is refused before anything could be looked up.
  const sources = ['site-cli-main', 'site-cli', 'site-run', 'site-authorisation'];
  const fresh =
    existsSync(SCRIPT) &&
    sources.every((n) => statSync(SCRIPT).mtimeMs > statSync(new URL(`../src/${n}.ts`, import.meta.url)).mtimeMs);
  it.skipIf(!fresh)(
    'refuses with exit code 2 and one sentence, and loads no curve library',
    () => {
      const start = (...args: string[]) => {
        const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: {}, encoding: 'utf8' });
        return { exitCode: r.status, out: r.stdout, err: r.stderr };
      };
      expect(start()).toEqual({ exitCode: 2, out: '', err: `${T.usage}\n` });
      writeFileSync(paths.authorisation, 'not an authorisation');
      writeFileSync(paths.signature, 'not a signature');
      expect(start('preflight', paths.authorisation, paths.signature, paths.bundle)).toEqual({
        exitCode: 2,
        out: '',
        err: 'The authorisation file is not plain JSON text.\n',
      });
      expect(existsSync(paths.bundle)).toBe(false);
      // The built file and every chunk it loads.
      const seen = new Set<string>();
      const outside = new Set<string>();
      const visit = (name: string) => {
        if (seen.has(name)) return;
        seen.add(name);
        const text = readFileSync(new URL(`../dist/${name}`, import.meta.url), 'utf8');
        for (const [, from = ''] of text.matchAll(/\b(?:from|import)\s*"([^"]+)"/g)) {
          if (from.startsWith('./')) visit(from.slice(2));
          else outside.add(from);
        }
      };
      visit('site-cli.js');
      expect(
        [...outside]
          .filter((name) => !/^(?:crypto|fs|https|os|path|tls|dns\/promises)$/.test(name.replace('node:', '')))
          .sort(),
      ).toEqual(['@dabsproof/brand', '@dabsproof/registry']);
    },
    30_000,
  );
});
