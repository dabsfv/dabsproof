// The paid command, with the real authorisation reader, plan, gate, preflight, payment step, sender, run
// modules, collector, report and bundle against an HTTPS seller on 127.0.0.1 that serves both listed routes.
// Each test makes a throwaway buyer key at run time, in a temporary home folder that it deletes, with the
// journal and bundle folders beside it. The gate's clock, lookup and settings are fakes, and a guard refuses any
// connection to anywhere else. The receipts are made up: no chain, no real key, wallet or facilitator, and no
// real payment. The typed answer comes from a fake question; the last part runs the built command in its own
// process, where nothing can answer.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import {
  chmodSync,
  existsSync,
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
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FACILITATOR_UNAVAILABLE } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insideGitRepo } from '../src/git-folder.js';
import { REPORT_FILE_SENTENCES } from '../src/report-file.js';
import { STATEMENT } from '../src/site-authorisation.js';
import { type PaidAnswer, type PaidOutput, runPaidCli, PAID_CLI_SENTENCES as T } from '../src/site-check-cli.js';
import type { GateParts } from '../src/site-gate.js';
import { sendSiteGetVia } from '../src/site-send.js';
import { walletFolderParts } from '../src/wallet-path.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { BETA, BURST, HOST, NOW, PAID, PROOF_PATH, signedFiles } from './site-files.js';

const fake = vi.hoisted(() => ({
  parts: null as unknown,
  opened: 0,
  /** Every path given to lstatSync, so that a test can see the wallet was not looked at. */
  looked: [] as string[],
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const lstatSync = ((...args: unknown[]) => {
    fake.looked.push(String(args[0]));
    return Reflect.apply(fs.lstatSync, fs, args);
  }) as typeof fs.lstatSync;
  return { ...fs, lstatSync };
});
vi.mock('../src/site-gate.js', async (original) => {
  const real = await original<typeof import('../src/site-gate.js')>();
  const openSite: typeof real.openSite = async (file, signature) => {
    fake.opened += 1;
    return real.openSiteWith(file, signature, fake.parts as GateParts);
  };
  return { ...real, openSite };
});
/** When set, the report file is made for real, and its one write is given something that is not text. */
const reportFake = vi.hoisted(() => ({ failWrite: false }));
vi.mock('../src/report-file.js', async (original) => {
  const real = await original<typeof import('../src/report-file.js')>();
  const createReportFile: typeof real.createReportFile = (path) => {
    const made = real.createReportFile(path);
    if (!made.ok || !reportFake.failWrite) return made;
    // The module's own failure path: the write is refused and the file it made is removed.
    return { ok: true, file: { write: () => made.file.write(null as unknown as string) } };
  };
  return { ...real, createReportFile };
});
beforeEach(() => {
  reportFake.failWrite = false;
});

const PAY_TO = `0x${'1'.repeat(40)}`;
const TX = `0x${'ef'.repeat(32)}`;
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const CERTIFICATE = throwawayCertificate(HOST);
const ALL = ['X402-01', 'X402-03', 'X402-04'] as const;
const MARKER = { body: 'zqPaidBodyMarker', header: 'zqSellerHeaderMarker' };
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const OPTION = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
const TERMS = { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [OPTION] }) };
const RECEIPT = { 'PAYMENT-RESPONSE': b64({ success: true, transaction: TX, network: 'eip155:84532' }) };
interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}
const paid = (n: string): Reply => ({
  status: 200,
  headers: { ...RECEIPT, 'Cache-Control': 'no-store', 'X-Seller': MARKER.header },
  body: `${MARKER.body} ${n}`,
});
const refused: Reply = { status: 402, headers: TERMS };
/** What the seller answers to each distinct payment's first arrival, check by check. */
const SCRIPT: Readonly<Record<(typeof ALL)[number], readonly Reply[]>> = {
  'X402-01': [paid('replay'), paid('working')],
  'X402-03': [paid('first'), paid('first'), refused, paid('second')],
  'X402-04': [paid('cache')],
};

let asked: string[];
let closers: (() => unknown)[];
let last: { out: PaidOutput; typed: number; s: Site } | null;
beforeEach(() => {
  asked = loopbackOnly();
  closers = [];
  last = null;
  Object.assign(fake, { parts: null, opened: 0, looked: [] });
});
afterEach(async () => {
  try {
    if (last !== null) {
      // Signatures in the journal, at most the signatures made, at most the typed number.
      const { s, typed } = last;
      const bundle = s.bundle();
      const signedLines = s.journalLines().filter((l) => l.ev === 'signed').length;
      if (bundle !== null && typeof bundle.signed === 'number') {
        expect(bundle.signed).toBeLessThanOrEqual(typed);
        expect(signedLines).toBeLessThanOrEqual(bundle.signed as number);
      } else {
        expect(signedLines).toBe(0);
      }
    }
  } finally {
    for (const close of closers.reverse()) await close();
    vi.restoreAllMocks();
  }
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

type Site = Awaited<ReturnType<typeof setUp>>;

/** A seller, a throwaway buyer in a home folder, an empty journal folder and a bundle folder. */
async function setUp(change: Readonly<Record<string, unknown>> = { checks: [...ALL] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-check-cli-test-')));
  closers.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const wallet = join(home, ...walletFolderParts());
  mkdirSync(wallet, { recursive: true });
  chmodSync(wallet, 0o700);
  let key: Uint8Array;
  do key = new Uint8Array(randomBytes(32));
  while (!secp256k1.utils.isValidSecretKey(key));
  const keyHex = bytesToHex(key);
  const keyFile = join(wallet, 'buyer.key');
  writeFileSync(keyFile, `0x${keyHex}\n`, { mode: 0o600 });
  const payer = publicKeyToAddress(secp256k1.getPublicKey(key, true));
  const journal = join(root, 'journal');
  mkdirSync(journal, { mode: 0o700 });
  const out = join(root, 'out');
  mkdirSync(out, { mode: 0o700 });
  const files = signedFiles('file', change);
  const authorisation = join(root, 'a.json');
  const signature = join(root, 'a.sig');
  writeFileSync(authorisation, files.file);
  writeFileSync(signature, files.signature);

  /** Every payment header received, kept in this test's memory only, and each one's arrivals. */
  const headers: string[] = [];
  const arrivals = new Map<string, number>();
  const checks = (change.checks as readonly string[] | undefined) ?? [];
  const state = {
    script: ALL.filter((c) => checks.includes(c)).flatMap((c) => SCRIPT[c]) as readonly Reply[],
  };
  const server = await startLocalHttps(CERTIFICATE, (req, res: ServerResponse) => {
    const header = req.headers['payment-signature'];
    const reply = (a: Reply) => res.writeHead(a.status, { ...a.headers }).end(a.body ?? '');
    if (req.url === PROOF_PATH) {
      res.writeHead(200).end(`${files.line}\n`);
    } else if (typeof header === 'string') {
      if (!arrivals.has(header)) headers.push(header);
      const n = arrivals.get(header) ?? 0;
      arrivals.set(header, n + 1);
      reply(n > 0 ? refused : (state.script[headers.indexOf(header)] ?? refused));
    } else {
      reply(refused);
    }
  });
  closers.push(server.close);
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  fake.parts = {
    now: () => NOW,
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: async () => ['8.8.8.8'],
      resolve6: none,
      resolveTxt: none,
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: () => ({}),
    startupFlags: () => [],
    send: (ask) =>
      sendSiteGetVia(
        { ...ask, address: '127.0.0.1' },
        { port: server.port, ca: [CERTIFICATE.cert], totalMs: 5000, idleMs: 2000 },
      ),
  } satisfies GateParts;
  const bundlePath = join(out, 'bundle.json');
  const journalLines = (): Record<string, unknown>[] => {
    const file = join(journal, 'journal.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  const bundle = (): Record<string, unknown> | null => {
    if (!existsSync(bundlePath)) return null;
    try {
      return JSON.parse(readFileSync(bundlePath, 'utf8')) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const argv = (...checksGiven: string[]) => [
    '--authorisation',
    authorisation,
    '--signature',
    signature,
    '--bundle',
    bundlePath,
    '--journal',
    journal,
    '--home',
    home,
    '--payer',
    payer,
    ...checksGiven.flatMap((c) => ['--check', c]),
  ];
  return { root, home, wallet, keyFile, keyHex, journal, bundlePath, argv, server, headers, bundle, journalLines };
}

/** The questions asked, each as the plan lines shown. */
let plans: (readonly string[])[];
beforeEach(() => {
  plans = [];
});
/** One run of the command, with this answer to its one question. */
async function run(s: Site, argv: readonly string[], answer: PaidAnswer, typed = 0) {
  fake.looked = [];
  const out = await runPaidCli(argv, {
    now: () => NOW,
    uid: process.getuid?.() ?? -1,
    repoRoot: REPO,
    ask: async (plan) => {
      plans.push([...plan]);
      return answer;
    },
  });
  last = { out, typed, s };
  return out;
}
const text = (t: string): PaidAnswer => ({ kind: 'text', text: t });
/** Nothing sent, no file made or opened, and, unless asked otherwise, the wallet not looked at. */
function nothingDone(s: Site, { walletLooked = false } = {}) {
  expect([fake.opened, s.server.connections()]).toEqual([0, 0]);
  expect([existsSync(s.bundlePath), readdirSync(s.journal)]).toEqual([false, []]);
  expect(fake.looked.some((p) => p.startsWith(s.home))).toBe(walletLooked);
}

describe('the typed number of payments', () => {
  it.each(['6', '8', ' 7', '7 ', '07', 'seven', '', '7.0'])(
    'typed %j for a plan of 7: paid-typed, nothing sent, no file made, and the wallet not looked at',
    async (answer) => {
      const s = await setUp();
      const out = await run(s, s.argv(...ALL), text(answer));
      expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [T['paid-typed']] });
      nothingDone(s);
    },
  );

  it.each([
    ['no terminal', { kind: 'no-terminal' }, T['paid-no-terminal']],
    ['no answer', { kind: 'no-answer' }, T['paid-no-answer']],
  ] as const)('%s: refused, and nothing is sent or made', async (_name, answer, sentence) => {
    const s = await setUp();
    const out = await run(s, s.argv(...ALL), answer);
    expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [sentence] });
    nothingDone(s);
  });

  it('the plan shown before the question: payments per check, payees, the total and the most that can be spent', async () => {
    const s = await setUp();
    await run(s, s.argv(...ALL), text('6'));
    expect(plans).toEqual([
      [
        'Paid checks on staging.example.com, with test USDC on Base Sepolia (eip155:84532)',
        'Payments for X402-01: 2',
        'Payments for X402-03: 4',
        'Payments for X402-04: 1',
        '/api/paid pays 0x1111111111111111111111111111111111111111',
        '/api/beta pays 0x1111111111111111111111111111111111111111',
        // 7 payments at the limit per signature (0.01) would be 0.07, below the limit per run (0.1).
        'Payments in all: 7. At most 0.07 test USDC can be spent.',
      ],
    ]);
  });
});

describe('a run', () => {
  it.each([
    [['X402-01'], 2, '0.002'],
    [['X402-03'], 4, '0.004'],
    [['X402-04'], 1, '0.001'],
    [[...ALL], 7, '0.007'],
  ] as const)('%j with %i payments: the report, the bundle and the payments line', async (checks, typed, spent) => {
    const s = await setUp({ checks: [...checks] });
    const out = await run(s, s.argv(...checks), text(String(typed)), typed);
    // X402-03's query part and every check not chosen are could not verify, so the report's own code is 2.
    expect(out.exitCode).toBe(2);
    expect(out.stdout).toContain(HOST);
    expect(out.stderr).toEqual([
      `Payments signed: ${typed}, of the ${typed} you typed, for ${spent} test USDC in all.`,
      T['not-checked'],
    ]);
    const bundle = s.bundle() as Record<string, unknown>;
    expect([bundle.kind, bundle.typed, bundle.signed, bundle.payments, bundle.unreadable]).toEqual([
      'site-paid',
      typed,
      typed,
      { count: typed, spent: String(typed * 1000) },
      0,
    ]);
    expect(bundle.outcome).toEqual({ code: 'paid-ran', sentence: T['paid-ran'], exitCode: 2 });
    expect((bundle.checks as { id: string }[]).map((c) => c.id)).toEqual([...ALL]);
    expect(s.journalLines().filter((l) => l.ev === 'signed').length).toBe(typed);
  });

  it('the burst with X402-01 and X402-04: shown in the plan, and run within three payments', async () => {
    const s = await setUp({ checks: ['X402-01', 'X402-04'], ...BURST });
    const out = await run(s, [...s.argv('X402-01', 'X402-04'), '--burst'], text('3'), 3);
    expect(plans[0]).toContain(T['plan-burst']);
    expect(out.stderr[0]).toBe('Payments signed: 3, of the 3 you typed, for 0.003 test USDC in all.');
  });

  it('nothing from the site, no payment header and no key reaches the output or the bundle', async () => {
    const s = await setUp();
    const out = await run(s, s.argv(...ALL), text('7'), 7);
    const written = readFileSync(s.bundlePath, 'utf8');
    const everything = [written, out.stdout, ...out.stderr].join('\n');
    expect(s.headers.length).toBe(7);
    const key = readFileSync(s.keyFile, 'utf8');
    for (const marker of [...s.headers, MARKER.body, MARKER.header, s.keyHex, key.trim(), s.keyHex.toUpperCase()]) {
      expect(everything.includes(marker)).toBe(false);
    }
  });
});

describe('refused before anything is sent', () => {
  it.each([
    ['a key open to others', (s: Site) => chmodSync(s.keyFile, 0o644)],
    ['a wallet folder open to others', (s: Site) => chmodSync(s.wallet, 0o755)],
    ['a key outside the wallet folder', (s: Site) => renameSync(s.keyFile, join(s.wallet, '..', 'buyer.key'))],
    [
      'a key that is a link',
      (s: Site) => {
        const elsewhere = join(s.root, 'elsewhere.key');
        renameSync(s.keyFile, elsewhere);
        symlinkSync(elsewhere, s.keyFile);
      },
    ],
    [
      'a wallet folder that is a link',
      (s: Site) => {
        const elsewhere = join(s.root, 'elsewhere');
        renameSync(s.wallet, elsewhere);
        symlinkSync(elsewhere, s.wallet);
      },
    ],
  ])('%s: wallet-not-ready, with no file made', async (_name, spoil) => {
    const s = await setUp();
    spoil(s);
    const out = await run(s, s.argv(...ALL), text('7'), 7);
    expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [T['wallet-not-ready']] });
    nothingDone(s, { walletLooked: true });
  });

  it.each([
    ['holds an old journal', 'journal.jsonl'],
    ['holds any other file', 'other.txt'],
  ])('a journal folder that %s: journal-not-new, and no bundle file exists', async (_name, name) => {
    const s = await setUp();
    writeFileSync(join(s.journal, name), '', { mode: 0o600 });
    const out = await run(s, s.argv(...ALL), text('7'), 7);
    expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [T['journal-not-new']] });
    expect([fake.opened, s.server.connections(), existsSync(s.bundlePath)]).toEqual([0, 0, false]);
    expect(readdirSync(s.journal)).toEqual([name]);
  });

  it('a bundle file that already exists: refused, and no journal is made', async () => {
    const s = await setUp();
    writeFileSync(s.bundlePath, 'kept');
    const out = await run(s, s.argv(...ALL), text('7'), 7);
    expect(out.stderr).toEqual(['A file with the name of the bundle already exists, so nothing was sent.']);
    expect([fake.opened, s.server.connections(), readdirSync(s.journal)]).toEqual([0, 0, []]);
    expect(readFileSync(s.bundlePath, 'utf8')).toBe('kept');
  });

  it.each([
    ['no check', (a: string[]) => a.filter((x, i) => x !== '--check' && a[i - 1] !== '--check')],
    ['a check given twice', (a: string[]) => [...a, '--check', 'X402-01']],
    ['an unknown flag', (a: string[]) => [...a, '--yes']],
    ['a typed number given as a flag', (a: string[]) => [...a, '--typed', '7']],
    ['--burst twice', (a: string[]) => [...a, '--burst', '--burst']],
    ['a path that is not full', (a: string[]) => a.map((x, i) => (a[i - 1] === '--bundle' ? 'bundle.json' : x))],
    ['a payer that is not an address', (a: string[]) => a.map((x, i) => (a[i - 1] === '--payer' ? 'me' : x))],
  ])('%s: the usage line, and no question is asked', async (_name, change) => {
    const s = await setUp();
    const out = await run(s, change(s.argv(...ALL)), text('7'), 7);
    expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [T.usage] });
    expect(plans).toEqual([]);
    nothingDone(s);
  });
});

describe('the report file', () => {
  /** A new folder of mode 700 under the test's own folder. */
  const folder = (s: Site, ...parts: string[]) => {
    const dir = join(s.root, ...parts);
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o700);
    return dir;
  };

  it('holds exactly the report printed, byte for byte, with mode 600, and the run is otherwise the same', async () => {
    const s = await setUp();
    const path = join(folder(s, 'reports'), 'report.txt');
    const out = await run(s, [...s.argv(...ALL), '--report', path], text('7'), 7);
    expect(out.stdout).toContain(HOST);
    expect(readFileSync(path).equals(Buffer.from(out.stdout, 'utf8'))).toBe(true);
    expect(statSync(path).mode & 0o7777).toBe(0o600);
    // As without the flag: the same exit code and lines, the bundle written and the payments signed.
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toEqual([
      'Payments signed: 7, of the 7 you typed, for 0.007 test USDC in all.',
      T['not-checked'],
    ]);
    expect((s.bundle() as Record<string, unknown>).signed).toBe(7);
    expect(s.journalLines().filter((l) => l.ev === 'signed').length).toBe(7);
  });

  it.each([
    [
      'a file that already exists',
      'report-exists',
      (s: Site) => {
        const path = join(folder(s, 'reports'), 'report.txt');
        writeFileSync(path, 'kept', { mode: 0o600 });
        return path;
      },
    ],
    [
      'a link with the name of the report',
      'report-exists',
      (s: Site) => {
        const path = join(folder(s, 'reports'), 'report.txt');
        symlinkSync(join(s.root, 'elsewhere.txt'), path);
        return path;
      },
    ],
    [
      'a folder inside a git repo, as given',
      'report-in-repo',
      (s: Site) => {
        mkdirSync(join(s.root, 'repo', '.git'), { recursive: true });
        return join(folder(s, 'repo', 'reports'), 'report.txt');
      },
    ],
    [
      'a folder inside a git repo, seen only by its real path',
      'report-in-repo',
      (s: Site) => {
        mkdirSync(join(s.root, 'repo', '.git'), { recursive: true });
        folder(s, 'repo', 'deep', 'reports');
        symlinkSync(join(s.root, 'repo', 'deep'), join(s.root, 'via'));
        const given = join(s.root, 'via', 'reports');
        expect([insideGitRepo(given), insideGitRepo(realpathSync(given))]).toEqual([false, true]);
        return join(given, 'report.txt');
      },
    ],
    [
      'a folder not of mode 700',
      'report-folder-mode',
      (s: Site) => {
        const dir = folder(s, 'reports');
        chmodSync(dir, 0o755);
        return join(dir, 'report.txt');
      },
    ],
  ] as const)('%s: refused, nothing is sent and nothing is spent', async (_name, code, make) => {
    const s = await setUp();
    const path = make(s);
    const before = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const out = await run(s, [...s.argv(...ALL), '--report', path], text('7'), 7);
    expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [REPORT_FILE_SENTENCES[code]] });
    // Nothing sent, no payment signed, and the journal never opened.
    expect([fake.opened, s.server.connections(), s.headers.length, readdirSync(s.journal)]).toEqual([0, 0, 0, []]);
    // The bundle file was made just before, and is left empty.
    expect(readFileSync(s.bundlePath, 'utf8')).toBe('');
    expect(existsSync(path) ? readFileSync(path, 'utf8') : null).toBe(before);
    expect(JSON.stringify(out).includes(s.root)).toBe(false);
  });

  it('a report that cannot be written: exit code 2 and one sentence, the report still printed, and no file left', async () => {
    const s = await setUp();
    const reports = folder(s, 'reports');
    reportFake.failWrite = true;
    const out = await run(s, [...s.argv(...ALL), '--report', join(reports, 'report.txt')], text('7'), 7);
    expect(out.exitCode).toBe(2);
    expect(out.stdout).toContain(HOST);
    expect(out.stderr).toEqual([
      'Payments signed: 7, of the 7 you typed, for 0.007 test USDC in all.',
      T['not-checked'],
      T['report-not-written'],
    ]);
    expect(readdirSync(reports)).toEqual([]);
    // The bundle is written as usual.
    expect((s.bundle() as Record<string, unknown>).kind).toBe('site-paid');
  });

  it.each([
    ['--report twice', (p: string) => ['--report', p, '--report', `${p}.2`]],
    ['a report path that is not full', () => ['--report', 'report.txt']],
    ['--report with no value', () => ['--report']],
  ])('%s: the usage line, and no question is asked', async (_name, extra) => {
    const s = await setUp();
    const out = await run(s, [...s.argv(...ALL), ...extra(join(folder(s, 'reports'), 'report.txt'))], text('7'), 7);
    expect(out).toEqual({ exitCode: 2, stdout: '', stderr: [T.usage] });
    expect(plans).toEqual([]);
    nothingDone(s);
  });
});

describe('the page', () => {
  const page = readFileSync(new URL('../docs/site-check.md', import.meta.url), 'utf8');
  it('says what the person running it needs to know', () => {
    for (const text of [
      'node packages/runner/dist/site-check-cli.js --authorisation AUTHORISATION_FILE --signature SIGNATURE_FILE --bundle BUNDLE_FILE --journal JOURNAL_FOLDER --home HOME_FOLDER --payer PAYER_ADDRESS --check CHECK [--report REPORT_FILE]',
      'Only if you want the report kept in a file: make sure the folder REPORT_FILE goes in follows the same rules',
      'If it is refused, nothing is sent, but the empty bundle file is left',
      '**DRAFT.**',
      "only for the owner's own staging site, until a solicitor's wording replaces it",
      'only this one can sign a payment, so only this one can spend',
      '`--check` is given once for each check you choose',
      'Bursts stay off for outside sites',
      'You then type the number of payments in all, exactly as the plan shows. Anything else stops the run, and nothing is sent.',
      'The journal folder must be new and empty.',
      'Make JOURNAL_FOLDER: a new, empty folder of your own, with mode 700, outside every git repository.',
      'The bundle file is made new, readable only by its owner (mode 600).',
      'The wallet is looked at by its file details only',
      'The run does not look at the chain.',
      'It covers only what was tried, in this run, on these routes.',
      'If that service fails, including when it is a public facilitator, the result is could not verify, never found a problem.',
      'A request that carries a payment: 60 seconds in all.',
      'A request without payment: 30 seconds in all.',
      `have \`${FACILITATOR_UNAVAILABLE}\`, exactly, in their \`error\` field. X402-01, X402-03 and X402-04 show this as could not verify, never as a refusal.`,
      'So a failure can look like a refusal, and found no problem could then be wrong.',
      'Outside runs made before this change, on 1 January 2027, did not read the marker.',
      "X402-03's query-variants part cannot run on an outside site.",
      'Exit code 0 does not show that the site has no problems.',
      'The payments for each check are: X402-01, 2; X402-03, 4; X402-04, 1. All three make 7.',
    ]) {
      expect(page).toContain(text);
    }
  });
  it('explains every line the plan and the end of a run can print', () => {
    const plan = ['plan-heading', 'plan-check', 'plan-payee', 'plan-total'] as const;
    const end = ['ended-early', 'payments-made', 'payments-unknown', 'paid-over', 'not-checked'] as const;
    for (const key of [...plan, ...end]) {
      expect(page).toContain(`\`${T[key]}\``);
    }
  });
});

describe('the built command, in its own process', () => {
  const SCRIPT = fileURLToPath(new URL('../dist/site-check-cli.js', import.meta.url));
  // CI does not build the runner before its tests, so this runs only when the built file is newer than its
  // source, as for the unpaid command. Nothing here can be sent: the run stops at the question.
  const sources = ['site-check-cli-main', 'site-check-cli', 'site-paid-run', 'site-authorisation', 'site-plan'];
  const fresh =
    existsSync(SCRIPT) &&
    sources.every((n) => statSync(SCRIPT).mtimeMs > statSync(new URL(`../src/${n}.ts`, import.meta.url)).mtimeMs);
  it.skipIf(!fresh)(
    'with no terminal, it refuses at the question: nothing is made, and nothing is sent',
    () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'site-check-cli-test-')));
      try {
        // An authorisation that holds at the real time, signed with a key made here.
        const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        const now = Math.floor(Date.now() / 1000);
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url').toString('base64');
        const file = new TextEncoder().encode(
          `${JSON.stringify(
            {
              version: 1,
              id: 'made-up-0002',
              starts: iso(now - 3600),
              expires: iso(now + 86400),
              host: HOST,
              routes: [PAID, BETA].map((url) => ({ url, payTo: PAY_TO })),
              network: 'eip155:84532',
              asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
              checks: ['X402-04'],
              proof: { method: 'file', url: `https://${HOST}${PROOF_PATH}` },
              tester: 'A made-up tester',
              signer: { name: 'A made-up person', role: 'Owner', organisation: 'A made-up shop', publicKey: pub },
              statementVersion: 1,
              statement: STATEMENT,
            },
            null,
            2,
          )}\n`,
        );
        const at = (name: string) => join(root, name);
        writeFileSync(at('a.json'), file);
        writeFileSync(at('a.sig'), `${sign(null, file, privateKey).toString('base64')}\n`);
        mkdirSync(at('journal'), { mode: 0o700 });
        mkdirSync(at('out'), { mode: 0o700 });
        const args = ['--authorisation', at('a.json'), '--signature', at('a.sig'), '--bundle', at('out/b.json')];
        const more = ['--journal', at('journal'), '--home', at('home'), '--payer', PAY_TO, '--check', 'X402-04'];
        const r = spawnSync(process.execPath, [SCRIPT, ...args, ...more], { env: {}, encoding: 'utf8' });
        expect({ exitCode: r.status, out: r.stdout, err: r.stderr }).toEqual({
          exitCode: 2,
          out: '',
          err: `${T['paid-no-terminal']}\n`,
        });
        expect([existsSync(at('out/b.json')), readdirSync(at('journal')), existsSync(at('home'))]).toEqual([
          false,
          [],
          false,
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
