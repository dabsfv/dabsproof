// The whole unpaid run and its evidence bundle, through the real gate and preflight. The resolver and the
// sender are fakes, except in the last part, which uses the real sender against an HTTPS server on
// 127.0.0.1. A guard refuses any connection to anywhere else. Every file is in a temporary folder that is
// deleted afterwards.
//
// Markers are planted everywhere a secret or a private detail could come from. Every run here ends by
// looking for them in its result, its bundle and everything printed.
import { createHash } from 'node:crypto';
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePermit } from '../src/run-budget.js';
import { BUNDLE_SENTENCES, createBundleFile, type SiteBundle } from '../src/site-bundle.js';
import type { GateParts } from '../src/site-gate.js';
import { PREFLIGHT_SENTENCES } from '../src/site-preflight.js';
import { runSitePreflight } from '../src/site-run.js';
import { type SiteSendResult, sendSiteGetVia } from '../src/site-send.js';
import { formsOf, leaks } from './canary.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { HOST, NOW, PROOF_PATH, signedFiles } from './site-files.js';

const fake = vi.hoisted(() => ({ parts: null as unknown, failing: null as null | 'openSync' | 'writeSync' }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const unless = (name: 'openSync' | 'writeSync') =>
    ((...args: unknown[]) => {
      if (fake.failing === name) throw new Error('zqErrorMarker');
      return Reflect.apply(fs[name], fs, args);
    }) as never;
  return { ...fs, openSync: unless('openSync'), writeSync: unless('writeSync') };
});
vi.mock('../src/site-gate.js', async (original) => {
  const real = await original<typeof import('../src/site-gate.js')>();
  const openSite: typeof real.openSite = (file, signature) =>
    real.openSiteWith(file, signature, fake.parts as GateParts);
  return { ...real, openSite };
});

// ---- the markers ----

const ADDRESS = '8.8.4.231';
const MARKERS = {
  id: 'zq-id-marker-01',
  tester: 'zqTesterMarker',
  signerName: 'zqNameMarker',
  signerRole: 'zqRoleMarker',
  signerOrganisation: 'zqOrganisationMarker',
  cookie: 'zqCookieMarker',
  loginHeader: 'zqLoginMarker',
  redirect: 'zqRedirectMarker',
  otherHeader: 'zqHeaderMarker',
  body: 'zqBodyMarker',
  termsField: 'zqTermsMarker',
  dnsRecord: 'zqRecordMarker',
  errorText: 'zqErrorMarker',
  environment: 'zqEnvironmentMarker',
  filePath: 'zqPathMarker',
  address: ADDRESS,
};
const SIGNED = {
  id: MARKERS.id,
  tester: MARKERS.tester,
  signerNames: { name: MARKERS.signerName, role: MARKERS.signerRole, organisation: MARKERS.signerOrganisation },
};
/** On every reply, good or bad. */
const HEADERS = {
  'set-cookie': `s=${MARKERS.cookie}`,
  'www-authenticate': `Basic realm="${MARKERS.loginHeader}"`,
  location: `https://other.example.com/${MARKERS.redirect}`,
  server: MARKERS.otherHeader,
  'payment-response': MARKERS.otherHeader,
};
const boom = () => Promise.reject(new Error(`${MARKERS.errorText} ${ADDRESS}`));

const PAY_TO = `0x${'1'.repeat(40)}`;
const OPTION = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  note: MARKERS.termsField,
  extra: { name: 'USDC', version: '2', note: MARKERS.termsField },
};
type Json = Readonly<Record<string, unknown>>;
const required = (change: Json = {}, more: Json = {}) =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      error: MARKERS.termsField,
      resource: { description: MARKERS.termsField },
      accepts: [{ ...OPTION, ...change }],
      ...more,
    }),
  ).toString('base64');
const page = (status: number, terms?: string): SiteSendResult => ({
  ok: true,
  status,
  headers: { ...HEADERS, ...(terms === undefined ? {} : { 'payment-required': terms }) },
  body: new TextEncoder().encode(`<p>${MARKERS.body}</p>`),
});

// ---- one run ----

let asked: string[];
let root: string;
let folder: string;
let printed: string[];
beforeEach(() => {
  fake.failing = null;
  asked = loopbackOnly();
  vi.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] });
  vi.stubEnv('ZQ_SETTING', MARKERS.environment);
  root = realpathSync(mkdtempSync(join(tmpdir(), 'site-run-test-')));
  folder = join(root, MARKERS.filePath);
  mkdirSync(folder, { mode: 0o700 });
  printed = [];
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      printed.push(String(text));
      return true;
    });
  }
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')));
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

interface World {
  method: 'file' | 'dns';
  /** Added to the signed file. */
  signed: Json;
  addresses: () => Promise<unknown>;
  txt: (line: string) => Promise<unknown>;
  proof: (line: string) => Promise<SiteSendResult>;
  pages: (path: string) => Promise<SiteSendResult>;
  settings: () => unknown;
  send: GateParts['send'] | null;
  path: string;
  afterOpen: () => void;
}
const good: Omit<World, 'path'> = {
  method: 'file',
  signed: {},
  addresses: async () => [ADDRESS],
  txt: async (line) => [[`other=${MARKERS.dnsRecord}`], [line]],
  proof: async (line) => ({ ...page(200), body: new TextEncoder().encode(line) }) as SiteSendResult,
  pages: async () => page(402, required()),
  settings: () => ({ ZQ_SETTING: process.env.ZQ_SETTING }),
  send: null,
  afterOpen: () => {},
};

/** Runs once, then looks for every marker, and the signature and key, in all that came out. */
async function run(change: Partial<World> = {}, files?: { file: Uint8Array; signature: Uint8Array; line: string }) {
  const world: World = { ...good, path: join(folder, 'bundle.json'), ...change };
  const { id, tester, signerNames } = SIGNED;
  const signed = files ?? signedFiles(world.method, { id, tester, ...world.signed }, signerNames);
  const calls: string[] = [];
  const none = () => Promise.reject(Object.assign(new Error(MARKERS.errorText), { code: 'ENODATA' }));
  const parts: GateParts = {
    now: () => Math.floor(Date.now() / 1000),
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: () => {
        calls.push('lookup');
        // Already there, and empty, before the first lookup.
        expect(readFileSync(world.path, 'utf8')).toBe('');
        return world.addresses();
      },
      resolve6: none,
      resolveTxt: () => world.txt(signed.line),
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: world.settings,
    startupFlags: () => [],
    send: async (ask) => {
      if (world.send !== null) return world.send(ask);
      if (!usePermit(ask.permit, ask.path)) return { ok: false, code: 'no-permit' };
      calls.push(`GET ${ask.path}`);
      return ask.purpose === 'proof' ? world.proof(signed.line) : world.pages(ask.path);
    },
  };
  fake.parts = parts;
  const result = await runSitePreflight(signed.file, signed.signature, world.path);
  const written = existsSync(world.path) && lstatSync(world.path).isFile() ? readFileSync(world.path, 'utf8') : null;

  const signatureText = new TextDecoder().decode(signed.signature).trim();
  const publicKey = /"publicKey": "([^"]+)"/.exec(new TextDecoder().decode(signed.file))?.[1] ?? 'no-key-in-file';
  const out = [JSON.stringify(result), written ?? '', ...printed].join('\n');
  expect(leaks(out, { ...MARKERS, signature: signatureText.slice(0, 40), publicKey: publicKey.slice(0, 40) })).toEqual(
    [],
  );
  expect(printed).toEqual([]);
  return { result, written, calls, files: signed };
}
const refusedReply = (code: Exclude<SiteSendResult, { ok: true }>['code']) => async (): Promise<SiteSendResult> => ({
  ok: false,
  code,
});

describe('a good run', () => {
  it('writes one new file of mode 600, holding exactly what it gives back', async () => {
    const { result, written, calls } = await run();
    expect([result.exitCode, result.code]).toEqual([0, 'as-authorised']);
    expect(written).toBe(`${JSON.stringify(result.bundle, null, 2)}\n`);
    expect([lstatSync(join(folder, 'bundle.json')).mode & 0o7777, readdirSync(folder)]).toEqual([
      0o600,
      ['bundle.json'],
    ]);
    expect(calls).toEqual(['lookup', `GET ${PROOF_PATH}`, 'GET /api/paid', 'GET /api/beta']);
  });
  it('has exactly these fields: a new one fails here', async () => {
    const fieldsOf = (value: unknown, at = ''): string[] => {
      if (Array.isArray(value)) return [...new Set(value.flatMap((v) => fieldsOf(v, `${at}[]`)))];
      if (typeof value !== 'object' || value === null) return [at];
      return Object.entries(value).flatMap(([key, v]) => fieldsOf(v, at === '' ? key : `${at}.${key}`));
    };
    const { result } = await run();
    expect(fieldsOf(result.bundle)).toEqual([
      'formatVersion',
      'kind',
      'runId',
      'startedAt',
      'endedAt',
      'authorisation.sha256',
      'authorisation.starts',
      'authorisation.expires',
      'authorisation.statementVersion',
      'authorisation.statementStatus',
      'host',
      'proof.method',
      'proof.checks[].at',
      'proof.checks[].code',
      'routes[].path',
      'routes[].at',
      'routes[].status',
      'routes[].code',
      'routes[].bodySha256',
      'routes[].bodyLength',
      'routes[].terms[].scheme',
      'routes[].terms[].network',
      'routes[].terms[].asset',
      'routes[].terms[].amount',
      'routes[].terms[].payTo',
      'routes[].terms[].maxTimeoutSeconds',
      'requests.total',
      'requests.perRoute[].path',
      'requests.perRoute[].count',
      'payments.count',
      'payments.spent',
      'checks[].id',
      'checks[].version',
      'checks[].result',
      'outcome.code',
      'outcome.sentence',
      'outcome.exitCode',
      'coverage',
    ]);
  });
  it('has the right values', async () => {
    const { result, files } = await run();
    const at = new Date(NOW * 1000).toISOString();
    const body = new TextEncoder().encode(`<p>${MARKERS.body}</p>`);
    const { note: _note, extra: _extra, ...terms } = OPTION;
    const route = (path: string) => ({
      path,
      at,
      status: 402,
      code: 'as-authorised',
      bodySha256: createHash('sha256').update(body).digest('hex'),
      bodyLength: body.length,
      terms: [terms],
    });
    const expected: SiteBundle = {
      formatVersion: 1,
      kind: 'site-preflight',
      runId: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown as string,
      startedAt: at,
      endedAt: at,
      authorisation: {
        sha256: createHash('sha256').update(files.file).digest('hex'),
        starts: '2026-12-08T09:00:00.000Z',
        expires: '2026-12-11T09:00:00.000Z',
        statementVersion: 1,
        statementStatus: 'draft',
      },
      host: HOST,
      proof: { method: 'file', checks: [{ at, code: 'proof-matched' }] },
      routes: [route('/api/paid'), route('/api/beta')],
      requests: {
        total: 3,
        perRoute: [
          { path: '/api/paid', count: 1 },
          { path: '/api/beta', count: 1 },
          { path: PROOF_PATH, count: 1 },
        ],
      },
      payments: { count: 0, spent: '0' },
      checks: ['X402-01', 'X402-03', 'X402-04'].map((id) => ({
        id,
        version: expect.any(Number) as unknown as number,
        result: 'left-out',
      })),
      outcome: { code: 'as-authorised', sentence: BUNDLE_SENTENCES['as-authorised'], exitCode: 0 },
      coverage: BUNDLE_SENTENCES.coverage,
    };
    expect(result.bundle).toEqual(expected);
    expect(result.bundle?.checks.every((c) => c.version >= 1)).toBe(true);
  });
  it('with a DNS proof, other records beside it stay out, and nothing is fetched for it', async () => {
    const { result, calls } = await run({ method: 'dns' });
    expect([result.code, result.bundle?.requests.total]).toEqual(['as-authorised', 2]);
    expect(calls).toEqual(['lookup', 'GET /api/paid', 'GET /api/beta']);
  });
  it('terms are written from the authorisation, not as the site spelled them', async () => {
    const asset = `0x${OPTION.asset.slice(2).toUpperCase()}`;
    const { result } = await run({ pages: async () => page(402, required({ asset })) });
    expect(result.bundle?.routes[0]?.terms?.[0]?.asset).toBe(OPTION.asset);
  });
});

/** Runs that stop after the bundle's file is made: each code, and the requests sent by then. */
const STOPS: [string, number, Partial<World>][] = [
  ['node-setting', 0, { settings: () => ({ NODE_DEBUG: MARKERS.environment }) }],
  ['lookup-failed', 0, { addresses: boom }],
  ['address-private', 0, { addresses: async () => [ADDRESS, '10.0.0.1'] }],
  ['proof-not-found', 1, { proof: async () => page(404) }],
  ['proof-form', 1, { proof: async () => page(200) }],
  ['proof-redirect', 1, { proof: async () => page(302) }],
  ['login-required', 1, { proof: async () => page(401) }],
  ['proof-connection', 1, { proof: boom }],
  ['proof-form', 0, { method: 'dns', txt: async () => [[`site-authorisation-v1 ${MARKERS.dnsRecord}`]] }],
  ['proof-not-found', 0, { method: 'dns', txt: async () => [[MARKERS.dnsRecord]] }],
  ['proof-lookup-failed', 0, { method: 'dns', txt: boom }],
  ['preflight-open', 2, { pages: async () => page(200) }],
  ['preflight-not-402', 2, { pages: async () => page(403) }],
  ['preflight-terms-unreadable', 2, { pages: async () => page(402, MARKERS.termsField) }],
  ['preflight-network', 2, { pages: async () => page(402, required({ network: MARKERS.termsField })) }],
  ['preflight-asset', 2, { pages: async () => page(402, required({ asset: MARKERS.termsField })) }],
  ['preflight-pay-to', 2, { pages: async () => page(402, required({ payTo: MARKERS.termsField })) }],
  ['preflight-price', 2, { pages: async () => page(402, required({ amount: MARKERS.termsField })) }],
  ['preflight-kind', 2, { pages: async () => page(402, required({ scheme: MARKERS.termsField })) }],
  [
    'preflight-resource',
    2,
    { pages: async () => page(402, required({}, { resource: { url: `https://${HOST}/${MARKERS.termsField}` } })) },
  ],
  ['site-redirect', 2, { pages: async () => page(302) }],
  ['login-required', 2, { pages: async () => page(401) }],
  ['site-busy', 2, { pages: async () => page(429) }],
  ['site-error', 2, { pages: async () => page(500) }],
  ['site-connection', 2, { pages: boom }],
  ['site-certificate', 2, { pages: refusedReply('site-certificate') }],
  ['site-timeout', 2, { pages: refusedReply('site-timeout') }],
  ['site-reply-too-large', 2, { pages: refusedReply('site-reply-too-large') }],
];

describe('a run that stops later', () => {
  it.each(STOPS)(
    '%s, after %i requests, still writes its bundle, with nothing from the site in it',
    async (code, sent, change) => {
      const { result, written } = await run(change);
      expect([result.exitCode, result.code]).toEqual([2, code]);
      expect(written).toBe(`${JSON.stringify(result.bundle, null, 2)}\n`);
      expect(result.bundle?.outcome).toEqual({ code, sentence: result.sentence, exitCode: 2 });
      expect(result.bundle?.requests.total).toBe(sent);
      expect(result.bundle?.routes.every((r) => r.terms === null)).toBe(true);
    },
  );
  it('covers every preflight code but the one for a second preflight, which cannot happen here', () => {
    const covered = STOPS.map(([code]) => code);
    const missing = Object.keys(PREFLIGHT_SENTENCES).filter((code) => !covered.includes(code));
    expect(missing).toEqual(['preflight-repeated']);
  });
  it('an authorisation that ends after the first route: the second is not counted as sent', async () => {
    const { result } = await run({
      pages: async () => {
        vi.setSystemTime(new Date('2026-12-11T09:00:00Z'));
        return page(402, required());
      },
    });
    expect([result.code, result.bundle?.requests.total]).toEqual(['authorisation-expired', 2]);
    expect(result.bundle?.routes.map((r) => [r.code, r.status])).toEqual([
      ['as-authorised', 402],
      ['authorisation-expired', null],
    ]);
  });
  it('a bundle that cannot be written gives exit code 2, even after a good preflight, and an empty file', async () => {
    fake.failing = 'writeSync';
    const { result, written } = await run();
    expect([result.exitCode, result.code, written]).toEqual([2, 'bundle-not-written', '']);
  });
  it('a bundle is written once only', () => {
    const path = join(folder, 'once.json');
    const made = createBundleFile(path);
    const bundle = { kind: 'site-preflight' } as SiteBundle;
    expect(made.ok && [made.file.write(bundle), made.file.write(bundle)]).toEqual([true, false]);
    expect(readFileSync(path, 'utf8')).toBe(`${JSON.stringify(bundle, null, 2)}\n`);
  });
  it('something unexpected gives a fixed sentence, and the bundle is still written', async () => {
    const { result, written } = await run({
      settings: () => {
        throw new Error(MARKERS.errorText);
      },
    });
    expect([result.exitCode, result.code, written === null]).toEqual([2, 'gate-failed', false]);
  });
});

describe('a refusal before the gate sends nothing and leaves no file', () => {
  it('a bad authorisation, signature or request limit', async () => {
    const { id, tester, signerNames } = SIGNED;
    const signed = signedFiles('file', { id, tester }, signerNames);
    const other = signedFiles('file', { id, tester }, signerNames);
    const cases: [string, Partial<World>, typeof signed | undefined][] = [
      ['network-not-allowed', { signed: { network: 'eip155:8453' } }, undefined],
      ['field-unknown', { signed: { extra: MARKERS.body } }, undefined],
      ['signature-mismatch', {}, { ...signed, signature: other.signature }],
      ['signature-form', {}, { ...signed, signature: new TextEncoder().encode(MARKERS.errorText) }],
      ['plan-total', { signed: { limits: { requests: 2 } } }, undefined],
    ];
    for (const [code, change, files] of cases) {
      const { result, written, calls } = await run(change, files);
      expect([result.exitCode, result.code, result.bundle, written, calls]).toEqual([2, code, null, null, []]);
    }
    expect(readdirSync(folder)).toEqual([]);
  });

  const refused = async (path: unknown) => {
    const { result, calls } = await run({ path: path as string });
    expect([result.exitCode, result.bundle, calls]).toEqual([2, null, []]);
    return result.code;
  };
  it('a file that cannot be created', async () => {
    fake.failing = 'openSync';
    expect(await refused(join(folder, 'bundle.json'))).toBe('bundle-not-created');
  });
  it('a path that is not a full one', async () => {
    for (const path of [
      'bundle.json',
      '~/bundle.json',
      `${folder}/../bundle.json`,
      `${folder}/`,
      `${folder}/a\0b`,
      '',
    ]) {
      expect(await refused(path)).toBe('bundle-path');
    }
  });
  it('a folder that is missing, a link, a file, or someone else’s', async () => {
    symlinkSync(folder, join(root, 'link'));
    writeFileSync(join(root, 'file'), '');
    for (const name of ['none', 'link', 'file']) {
      expect(await refused(join(root, name, 'bundle.json'))).toBe('bundle-folder');
    }
    expect(await refused('/usr/site-run-test-bundle.json')).toBe('bundle-folder');
  });
  it.each([0o755, 0o750, 0o701, 0o770, 0o500])('a folder of mode %o', async (mode) => {
    chmodSync(folder, mode);
    expect(await refused(join(folder, 'bundle.json'))).toBe('bundle-folder-mode');
    chmodSync(folder, 0o700);
    expect(readdirSync(folder)).toEqual([]);
  });
  it.each([
    ['a repo', (at: string) => mkdirSync(join(at, '.git'))],
    ['a worktree, where .git is a file', (at: string) => writeFileSync(join(at, '.git'), 'gitdir: elsewhere\n')],
    ['a bare repo', (at: string) => ['HEAD', 'objects', 'refs'].forEach((name) => void mkdirSync(join(at, name)))],
  ])('a folder inside %s, at any depth or through a link higher up', async (_name, makeRepo) => {
    const repo = join(root, 'repo');
    mkdirSync(join(repo, 'a', 'b'), { recursive: true, mode: 0o700 });
    makeRepo(repo);
    symlinkSync(repo, join(root, 'link'));
    for (const at of [repo, join(repo, 'a', 'b'), join(root, 'link', 'a', 'b')]) {
      expect(await refused(join(at, 'bundle.json'))).toBe('bundle-in-repo');
    }
  });
  it('a name that is taken: by a file, a folder, a link, or a link to nothing', async () => {
    const path = join(folder, 'bundle.json');
    const makers = [
      () => writeFileSync(path, 'already here'),
      () => mkdirSync(path),
      () => symlinkSync(join(root, 'elsewhere'), path),
    ];
    for (const make of makers) {
      make();
      expect(await refused(path)).toBe('bundle-exists');
      if (make === makers[0]) expect(readFileSync(path, 'utf8')).toBe('already here');
      rmSync(path, { recursive: true });
    }
    expect(existsSync(join(root, 'elsewhere'))).toBe(false);
  });
});

describe('with the real sender, on 127.0.0.1', () => {
  it.each([
    ['as-authorised', 402, 3],
    ['site-redirect', 302, 2],
    ['login-required', 401, 2],
    ['preflight-open', 200, 2],
  ])('%s: real cookies, login headers and bodies stay out', async (code, status, sent) => {
    const certificate = throwawayCertificate(HOST);
    const { id, tester, signerNames } = SIGNED;
    const signed = signedFiles('file', { id, tester }, signerNames);
    const server = await startLocalHttps(certificate, (req, res) => {
      const isProof = req.url === PROOF_PATH;
      res.writeHead(isProof ? 200 : status, { ...HEADERS, 'PAYMENT-REQUIRED': required() });
      res.end(isProof ? signed.line : `<p>${MARKERS.body}</p>`);
    });
    try {
      const via = { port: server.port, ca: [certificate.cert], totalMs: 5000, idleMs: 2000 };
      const send: GateParts['send'] = (ask) => sendSiteGetVia({ ...ask, address: '127.0.0.1' }, via);
      const { result } = await run({ send }, signed);
      expect([result.code, result.bundle?.requests.total, server.seen.length]).toEqual([code, sent, sent]);
    } finally {
      await server.close();
    }
  });
});

describe('the search itself', () => {
  it('finds a marker planted on purpose in a real bundle, in every form and for every marker', async () => {
    const { written } = await run();
    const bundle = JSON.parse(written ?? '{}');
    expect(leaks(JSON.stringify(bundle), MARKERS)).toEqual([]);
    for (const [name, marker] of Object.entries(MARKERS)) {
      for (const [form, texts] of Object.entries(formsOf(marker))) {
        for (const text of texts) {
          const planted = JSON.stringify({ ...bundle, coverage: `x${text}x` });
          expect(leaks(planted, MARKERS)).toContain(`${name} as ${form}`);
        }
      }
    }
  });
  it('finds one that was encoded together with other text', () => {
    for (const before of ['', 'a', 'ab', 'abc']) {
      const inside = Buffer.from(`${before}${MARKERS.cookie}; path=/`);
      expect(leaks(inside.toString('base64'), MARKERS)).toContain('cookie as base64');
      expect(leaks(inside.toString('hex').toUpperCase(), MARKERS)).toContain('cookie as hex');
    }
  });
});
