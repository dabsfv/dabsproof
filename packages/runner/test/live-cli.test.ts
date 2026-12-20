// The live script's argument check and its journal step. Arguments are text only; the journal step runs on
// temporary folders, each removed afterwards. Nothing is sent: one test replaces fetch and watches sockets.
// Addresses are made up here; no key, signature or nonce is used.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '@dabsproof/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACK_COMMAND } from '../src/ack-cli.js';
import { JOURNAL_FILE_NAME, MAX_JOURNAL_BYTES } from '../src/journal.js';
import { buildLine } from '../src/journal-format.js';
import {
  type LiveArgs,
  type LiveArgsCode,
  type LivePrepareDeps,
  type LivePrepared,
  liveRunEntries,
  PUBLIC_FACILITATOR_URL,
  parseLiveArgs,
  prepareLiveRun,
  refusal,
  runPreparedEntries,
} from '../src/live-cli.js';
import { LIVE_PAYMENT_NAMES, leftOutResults } from '../src/live-entries.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';

const PAYER = `0x${'c3'.repeat(20)}`;
const PAYEE = `0x${'a1'.repeat(20)}`;
const RACE_PAYER = `0x${'d4'.repeat(20)}`;
const VALID = [
  '--local',
  '--target',
  'http://127.0.0.1:4319',
  '--settlement',
  'local-facilitator',
  '--format',
  'json',
  '--home',
  '/nowhere/home',
  '--payer',
  PAYER,
  '--payee',
  PAYEE,
  '--route',
  '/api/paid',
  '--cross-route',
  '/api/beta',
  '--journal',
  '/nowhere/journals',
  '--max-price',
  '1000',
  '--max-spend',
  '20000',
];
const RACE = ['--race-home', '/nowhere/home-b', '--race-payer', RACE_PAYER, '--chain', 'http://127.0.0.1:18558'];

/** VALID with one flag's value replaced. */
const setting = (flag: string, value: string) => {
  const out = [...VALID];
  out[out.indexOf(flag) + 1] = value;
  return out;
};
/** VALID with one flag (and its value, if it takes one) left out. */
const without = (flag: string) => {
  const i = VALID.indexOf(flag);
  return flag === '--local' ? VALID.filter((a) => a !== flag) : [...VALID.slice(0, i), ...VALID.slice(i + 2)];
};
const codeOf = (args: unknown) => {
  const r = parseLiveArgs(args);
  return r.ok ? 'ok' : r.code;
};

describe('parseLiveArgs: accepted', () => {
  it('the full set, checked and frozen', () => {
    const r = parseLiveArgs(VALID);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.args).toEqual({
      target: { origin: 'http://127.0.0.1:4319', host: '127.0.0.1', port: 4319 },
      settlement: 'local-facilitator',
      format: 'json',
      home: '/nowhere/home',
      payer: PAYER,
      payee: PAYEE,
      route: '/api/paid',
      crossRoute: '/api/beta',
      journal: '/nowhere/journals',
      maxPrice: '1000',
      maxSpend: '20000',
      leaveOut: [],
      race: null,
    });
    expect(Object.isFrozen(r.args) && Object.isFrozen(r.args.leaveOut)).toBe(true);
  });

  it('with leave-outs in any order, the race trio and an IPv6 loopback target', () => {
    const args = [...setting('--target', 'http://[::1]:4319'), '--leave-out', 'X402-04', '--leave-out', 'X402-01'];
    const r = parseLiveArgs([...args, ...RACE]);
    if (!r.ok) throw new Error(r.code);
    expect(r.args.leaveOut).toEqual(['X402-01', 'X402-04']);
    expect(r.args.target.host).toBe('[::1]');
    expect(r.args.race).toEqual({
      home: '/nowhere/home-b',
      payer: RACE_PAYER,
      chain: { origin: 'http://127.0.0.1:18558', host: '127.0.0.1', port: 18558 },
    });
  });

  it('each of the four formats, and the largest caps', () => {
    for (const f of ['terminal', 'markdown', 'json', 'html']) expect(codeOf(setting('--format', f))).toBe('ok');
    const largest = setting('--max-price', '100000');
    largest[largest.indexOf('--max-spend') + 1] = '1000000';
    expect(codeOf(largest)).toBe('ok');
  });
});

describe('parseLiveArgs: refused, each with its own code', () => {
  const REQUIRED = [
    '--target',
    '--settlement',
    '--format',
    '--home',
    '--payer',
    '--payee',
    '--route',
    '--cross-route',
    '--journal',
    '--max-price',
    '--max-spend',
  ];
  it.each(REQUIRED)('a missing %s', (flag) => {
    expect(codeOf(without(flag))).toBe(`${flag.slice(2)}-missing`);
  });

  it.each([
    { name: 'no list', args: null, code: 'argument-empty' },
    { name: 'an empty argument', args: [...VALID, ''], code: 'argument-empty' },
    { name: 'an argument that is not text', args: [...VALID, 7], code: 'argument-empty' },
    { name: 'an empty value', args: setting('--format', ''), code: 'argument-empty' },
    { name: 'an unknown flag', args: [...VALID, '--other', 'x'], code: 'argument-unknown' },
    { name: 'a stray word', args: [...VALID, 'stray'], code: 'argument-unknown' },
    { name: 'a flag with its value joined', args: [...VALID, '--leave-out=X402-01'], code: 'argument-unknown' },
    { name: 'a repeated flag', args: [...VALID, '--format', 'json'], code: 'argument-repeated' },
    { name: 'a repeated --local', args: [...VALID, '--local'], code: 'argument-repeated' },
    { name: 'a flag with no value at the end', args: [...VALID, '--leave-out'], code: 'value-missing' },
    { name: 'a flag followed by a flag', args: [...VALID, '--leave-out', '--local'], code: 'value-missing' },
    { name: 'no --local', args: without('--local'), code: 'local-flag-required' },
    { name: 'a private address', args: setting('--target', 'http://10.0.0.1:4319'), code: 'target-not-loopback' },
    { name: 'the name localhost', args: setting('--target', 'http://localhost:4319'), code: 'target-not-loopback' },
    { name: 'https', args: setting('--target', 'https://127.0.0.1:4319'), code: 'target-invalid' },
    { name: 'no port', args: setting('--target', 'http://127.0.0.1'), code: 'target-invalid' },
    { name: 'a target with a path', args: setting('--target', 'http://127.0.0.1:4319/api'), code: 'target-invalid' },
    {
      name: 'public-facilitator without --facilitator-authorised',
      args: setting('--settlement', 'public-facilitator'),
      code: 'public-facilitator-not-authorised',
    },
    { name: 'own-relayer', args: setting('--settlement', 'own-relayer'), code: 'settlement-not-supported' },
    {
      name: 'seller-facilitator',
      args: setting('--settlement', 'seller-facilitator'),
      code: 'settlement-not-supported',
    },
    { name: 'an unknown label', args: setting('--settlement', 'mainnet'), code: 'settlement-invalid' },
    { name: 'an unknown format', args: setting('--format', 'pdf'), code: 'format-invalid' },
    { name: 'a relative home', args: setting('--home', 'home/someone'), code: 'home-not-absolute' },
    { name: 'a home with ..', args: setting('--home', '/nowhere/../home'), code: 'home-not-absolute' },
    { name: 'a short payer', args: setting('--payer', '0x1234'), code: 'payer-invalid' },
    { name: 'the zero payer', args: setting('--payer', `0x${'0'.repeat(40)}`), code: 'payer-invalid' },
    { name: 'a payee that is not hex', args: setting('--payee', `0x${'g'.repeat(40)}`), code: 'payee-invalid' },
    { name: 'a route with a query', args: setting('--route', '/api/paid?a=1'), code: 'route-invalid' },
    { name: 'a route with no slash', args: setting('--route', 'api/paid'), code: 'route-invalid' },
    { name: 'a route with a fragment', args: setting('--route', '/api/paid#x'), code: 'route-invalid' },
    { name: 'a route with an empty segment', args: setting('--route', '/api//paid'), code: 'route-invalid' },
    {
      name: 'a cross route with a query',
      args: setting('--cross-route', '/api/beta?x=1'),
      code: 'cross-route-invalid',
    },
    { name: 'the same route twice', args: setting('--cross-route', '/api/paid'), code: 'routes-same' },
    { name: 'a relative journal', args: setting('--journal', 'journals'), code: 'journal-not-absolute' },
    { name: 'a price of 0', args: setting('--max-price', '0'), code: 'max-price-invalid' },
    { name: 'a price with a fraction', args: setting('--max-price', '1.5'), code: 'max-price-invalid' },
    { name: 'a price over 100,000', args: setting('--max-price', '100001'), code: 'max-price-invalid' },
    { name: 'a negative price', args: setting('--max-price', '-1'), code: 'max-price-invalid' },
    { name: 'a spend over 1,000,000', args: setting('--max-spend', '1000001'), code: 'max-spend-invalid' },
    { name: 'a spend that is not a number', args: setting('--max-spend', '2e4'), code: 'max-spend-invalid' },
    { name: 'a price over the spend', args: setting('--max-price', '30000'), code: 'max-price-over-max-spend' },
    { name: 'X402-06 left out', args: [...VALID, '--leave-out', 'X402-06'], code: 'leave-out-invalid' },
    { name: 'an unknown check left out', args: [...VALID, '--leave-out', 'X402-1'], code: 'leave-out-invalid' },
    {
      name: 'a check left out twice',
      args: [...VALID, '--leave-out', 'X402-02', '--leave-out', 'X402-02'],
      code: 'leave-out-repeated',
    },
    {
      name: 'every check left out',
      args: [...VALID, ...['X402-01', 'X402-02', 'X402-03', 'X402-04'].flatMap((c) => ['--leave-out', c])],
      code: 'leave-out-all',
    },
    { name: 'only the race home', args: [...VALID, ...RACE.slice(0, 2)], code: 'race-arguments-partial' },
    { name: 'two of the race trio', args: [...VALID, ...RACE.slice(2)], code: 'race-arguments-partial' },
    {
      name: 'a relative race home',
      args: [...VALID, '--race-home', 'home-b', ...RACE.slice(2)],
      code: 'race-home-not-absolute',
    },
    {
      name: 'a race payer that is not an address',
      args: [...VALID, ...RACE.slice(0, 2), '--race-payer', 'nobody', ...RACE.slice(4)],
      code: 'race-payer-invalid',
    },
    {
      name: 'a chain that is not loopback',
      args: [...VALID, ...RACE.slice(0, 4), '--chain', 'http://192.168.0.1:8545'],
      code: 'chain-not-loopback',
    },
    {
      name: 'a chain with a path',
      args: [...VALID, ...RACE.slice(0, 4), '--chain', 'http://127.0.0.1:8545/rpc'],
      code: 'chain-invalid',
    },
  ] satisfies { name: string; args: unknown; code: LiveArgsCode }[])('$name: $code', ({ args, code }) => {
    expect(codeOf(args)).toBe(code);
  });

  it('a refusal is one code line on stderr, nothing on stdout, exit code 2', () => {
    for (const args of [null, without('--local'), setting('--home', 'relative')]) {
      const r = parseLiveArgs(args);
      if (r.ok) throw new Error('accepted');
      const out = refusal(r.code);
      expect(out).toEqual({ stdout: '', stderr: `${r.code}\n`, exitCode: 2 });
      expect(/^[a-z0-9-]+\n$/.test(out.stderr)).toBe(true);
    }
  });

  it('never throws on hostile input', () => {
    const hostile = new Proxy([], {
      get() {
        throw new Error('x');
      },
    });
    for (const v of [undefined, 'x', {}, hostile]) expect(() => parseLiveArgs(v)).not.toThrow();
  });
});

// ---- the journal step, on temporary folders ----

const PREFIX = 'live-cli-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const UID = typeof process.getuid === 'function' ? process.getuid() : -1;
const T0 = 1_700_000_000;
const FP = `fp1:${'D'.repeat(43)}`;
const folders: LivePrepareDeps['folders'] = {
  look: (p) => {
    const s = lstatSync(p, { throwIfNoEntry: false });
    return s === undefined
      ? null
      : { isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink(), uid: s.uid, mode: s.mode };
  },
  make: (p) => mkdirSync(p),
  setMode: (p, m) => chmodSync(p, m),
};
const deps = (o: Partial<LivePrepareDeps> = {}): LivePrepareDeps => ({
  repoRoot: REPO,
  uid: UID,
  clock: () => T0,
  random: (n) => new Uint8Array(n).fill(0xab),
  folders,
  ...o,
});

/** The lines of one attempt, as the journal writes them, up to the given last event. */
function attempt(run: string, att: number, upTo: 'intent' | 'send-begin'): string {
  const terms = {
    network: 'eip155:84532',
    asset: TRANSFER_DOMAIN.verifyingContract,
    payTo: PAYEE,
    value: '1000',
    validBefore: String(T0 + 300),
  };
  const all: Record<string, unknown>[] = [
    { ev: 'intent', ...terms, route: '/api/paid', fp: FP },
    { ev: 'signed', fp: FP },
    { ev: 'send-begin', fp: FP },
  ];
  return all
    .slice(0, upTo === 'intent' ? 1 : 3)
    .map((x, i) => {
      const r = buildLine({ ...x, v: 1, run, att, seq: i, t: T0 + i });
      if (!r.ok) throw new Error(r.reason);
      return r.line;
    })
    .join('');
}

/** A temporary folder holding a journal folder (mode 0700), removed afterwards. */
function withRoot(fn: (j: { root: string; journals: string; args: LiveArgs }) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  try {
    const journals = join(root, 'journals');
    mkdirSync(journals);
    chmodSync(journals, 0o700);
    const r = parseLiveArgs(setting('--journal', journals));
    if (!r.ok) throw new Error(r.code);
    fn({ root, journals, args: r.args });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
/** One payment folder at 0700 (made if missing) holding the given journal text, at 0600 (or the mode given). */
function plant(journals: string, name: string, text: string, mode = 0o600) {
  const dir = join(journals, name);
  if (!existsSync(dir)) {
    mkdirSync(dir);
    chmodSync(dir, 0o700);
  }
  const file = join(dir, JOURNAL_FILE_NAME);
  writeFileSync(file, text);
  chmodSync(file, mode);
}
const refusedWith = (r: ReturnType<typeof prepareLiveRun>) => (r.ok ? null : r.output);

describe('prepareLiveRun: the journal step', () => {
  it('makes the eleven payment folders at 0700 and opens every journal with a fresh run id', () => {
    withRoot(({ journals, args }) => {
      const r = prepareLiveRun(args, deps());
      if (!r.ok) throw new Error(r.output.stderr);
      expect(r.run).toBe(`live-${T0}-abababab`);
      expect(Object.keys(r.journals)).toEqual([...LIVE_PAYMENT_NAMES]);
      for (const name of LIVE_PAYMENT_NAMES) {
        const dir = lstatSync(join(journals, name));
        expect([dir.isDirectory(), dir.mode & 0o7777]).toEqual([true, 0o700]);
        expect(lstatSync(join(journals, name, JOURNAL_FILE_NAME)).mode & 0o7777).toBe(0o600);
      }
      r.close();
      expect(r.journals['x402-01-burst'].append({ ev: 'refused', att: 0, t: T0, reason: 'x' })).toEqual({
        ok: false,
        reason: 'journal-write-failed',
      });
    });
  });

  it('reuses the same folder on a second prepare, with a different run id', () => {
    withRoot(({ args }) => {
      const first = prepareLiveRun(args, deps());
      if (!first.ok) throw new Error(first.output.stderr);
      first.close();
      const second = prepareLiveRun(args, deps({ clock: () => T0 + 60, random: (n) => new Uint8Array(n).fill(0x01) }));
      if (!second.ok) throw new Error(second.output.stderr);
      second.close();
      expect([first.run, second.run]).toEqual([`live-${T0}-abababab`, `live-${T0 + 60}-01010101`]);
    });
  });

  it.each([
    {
      name: 'a missing journal folder',
      set: (j: string) => rmSync(j, { recursive: true }),
      code: 'journal-folder-missing',
    },
    {
      name: 'a file where the folder should be',
      set: (j: string) => {
        rmSync(j, { recursive: true });
        writeFileSync(j, '');
      },
      code: 'journal-folder-not-a-folder',
    },
    {
      name: 'a link to a folder',
      set: (j: string) => {
        rmSync(j, { recursive: true });
        const real = `${j}-real`;
        mkdirSync(real);
        chmodSync(real, 0o700);
        symlinkSync(real, j);
      },
      code: 'journal-folder-not-a-folder',
    },
    { name: 'a folder at mode 0755', set: (j: string) => chmodSync(j, 0o755), code: 'journal-folder-mode-wrong' },
    {
      name: 'a payment folder at mode 0755',
      set: (j: string) => {
        mkdirSync(join(j, 'x402-03-control'));
        chmodSync(join(j, 'x402-03-control'), 0o755);
      },
      code: 'journal-subfolder-invalid',
    },
    {
      name: 'a journal file at mode 0644',
      set: (j: string) => plant(j, 'x402-01-burst', '', 0o644),
      code: 'journal-unwritable',
    },
  ])('$name: $code, one line', ({ set, code }) => {
    withRoot(({ journals, args }) => {
      set(journals);
      expect(refusedWith(prepareLiveRun(args, deps()))).toEqual(refusal(code as never));
    });
  });

  it('a folder not owned by the user: journal-folder-not-owned', () => {
    withRoot(({ args }) => {
      expect(refusedWith(prepareLiveRun(args, deps({ uid: UID + 1 })))).toEqual(refusal('journal-folder-not-owned'));
    });
  });

  it('a payment folder that cannot be made: journal-subfolder-failed', () => {
    withRoot(({ args }) => {
      const failing = {
        ...folders,
        make: () => {
          throw new Error('x');
        },
      };
      expect(refusedWith(prepareLiveRun(args, deps({ folders: failing })))).toEqual(
        refusal('journal-subfolder-failed'),
      );
    });
  });

  it('inside the repo or the config folder: refused before any folder is looked at or made', () => {
    withRoot(({ root, journals, args }) => {
      const look = vi.fn(folders.look);
      const make = vi.fn(folders.make);
      const watched = { ...folders, look, make };
      expect(refusedWith(prepareLiveRun(args, deps({ repoRoot: root, folders: watched })))).toEqual(
        refusal('journal-in-repo'),
      );
      const config = (brand.configDir.split('/').pop() ?? '').toLowerCase();
      const inConfig = { ...args, journal: `${root}/.config/${config}/journals` };
      expect(refusedWith(prepareLiveRun(inConfig, deps({ folders: watched })))).toEqual(
        refusal('journal-in-config-folder'),
      );
      expect([look.mock.calls.length, make.mock.calls.length]).toEqual([0, 0]);
      expect(existsSync(join(journals, 'x402-01-burst'))).toBe(false);
    });
  });

  it('a clock or random source that cannot make a run id: run-id-failed', () => {
    withRoot(({ args }) => {
      expect(refusedWith(prepareLiveRun(args, deps({ clock: () => Number.NaN })))).toEqual(refusal('run-id-failed'));
      expect(refusedWith(prepareLiveRun(args, deps({ random: () => new Uint8Array(3) })))).toEqual(
        refusal('run-id-failed'),
      );
    });
  });

  it('unusable helpers: prepare-input-invalid, and nothing thrown', () => {
    withRoot(({ args }) => {
      const throwing = {
        ...folders,
        look: () => {
          throw new Error('x');
        },
      };
      for (const d of [deps({ folders: throwing }), deps({ uid: Number.NaN }), null as never]) {
        expect(() => prepareLiveRun(args, d)).not.toThrow();
        expect(refusedWith(prepareLiveRun(args, d))).toEqual(refusal('prepare-input-invalid'));
      }
    });
  });
});

describe('prepareLiveRun: a journal that cannot be opened', () => {
  const lines = (name: string, run: string, att: string, last: string, code: string) =>
    [
      'The journal for one payment could not be opened, so nothing was sent.',
      `  payment: ${name}`,
      `  run: ${run}`,
      `  attempt: ${att}`,
      `  last event: ${last}`,
      'To see or close an unfinished attempt, once no run is using the journal:',
      `  ${ACK_COMMAND} <journal folder>/${name}`,
      code,
      '',
    ].join('\n');

  it('an unfinished attempt: the payment, run, attempt, last event and the command, then the code', () => {
    withRoot(({ root, journals, args }) => {
      plant(journals, 'x402-02-first', attempt('run-a', 0, 'send-begin'));
      const out = refusedWith(prepareLiveRun(args, deps()));
      expect(out).toEqual({
        stdout: '',
        stderr: lines('x402-02-first', 'run-a', '0', 'send-begin', 'journal-unfinished-entry'),
        exitCode: 2,
      });
      expect(out?.stderr.includes(root)).toBe(false);
    });
  });

  it('an unfinished attempt with only its intent line', () => {
    withRoot(({ journals, args }) => {
      plant(journals, 'x402-04-cache', attempt('run-b', 3, 'intent'));
      expect(refusedWith(prepareLiveRun(args, deps()))?.stderr).toBe(
        lines('x402-04-cache', 'run-b', '3', 'intent', 'journal-unfinished-entry'),
      );
    });
  });

  /** A corrupt or full journal: the first line, the payment and the code; no run, attempt, event or command. */
  const short = (name: string, code: string) =>
    ['The journal for one payment could not be opened, so nothing was sent.', `  payment: ${name}`, code, ''].join(
      '\n',
    );
  const corrupt = (journals: string) => plant(journals, 'x402-01-burst', 'not a journal line\n');
  const full = (journals: string) => plant(journals, 'x402-03-variant', 'a'.repeat(MAX_JOURNAL_BYTES + 1));
  /** True if the text holds any part of the unfinished-attempt lines. */
  const anyAttemptPart = (s: string) =>
    [ACK_COMMAND, 'ack-cli', 'To see or close', '  run:', '  attempt:', '  last event:', 'not known'].some((p) =>
      s.includes(p),
    );

  it('a corrupt journal: the first line, the payment name and the code only', () => {
    withRoot(({ journals, args }) => {
      corrupt(journals);
      expect(refusedWith(prepareLiveRun(args, deps()))).toEqual({
        stdout: '',
        stderr: short('x402-01-burst', 'journal-corrupt'),
        exitCode: 2,
      });
    });
  });

  it('a full journal: the first line, the payment name and the code only', () => {
    withRoot(({ journals, args }) => {
      full(journals);
      expect(refusedWith(prepareLiveRun(args, deps()))).toEqual({
        stdout: '',
        stderr: short('x402-03-variant', 'journal-full'),
        exitCode: 2,
      });
    });
  });

  it('a corrupt journal shows no ack command and no attempt lines', () => {
    withRoot(({ journals, args }) => {
      corrupt(journals);
      const stderr = refusedWith(prepareLiveRun(args, deps()))?.stderr ?? '';
      expect([stderr.endsWith('journal-corrupt\n'), anyAttemptPart(stderr)]).toEqual([true, false]);
    });
  });

  it('a full journal shows no ack command and no attempt lines', () => {
    withRoot(({ journals, args }) => {
      full(journals);
      const stderr = refusedWith(prepareLiveRun(args, deps()))?.stderr ?? '';
      expect([stderr.endsWith('journal-full\n'), anyAttemptPart(stderr)]).toEqual([true, false]);
    });
  });
});

describe('nothing is sent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parsing and preparing, accepted or refused, call no fetch and open no socket', () => {
    const fetchCalled = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetchCalled);
    const connect = vi.spyOn(Socket.prototype, 'connect');
    for (const args of [VALID, [...VALID, ...RACE], setting('--target', 'http://10.0.0.1:4319')]) parseLiveArgs(args);
    withRoot(({ journals, args }) => {
      const ok = prepareLiveRun(args, deps());
      if (ok.ok) ok.close();
      plant(journals, 'x402-02-second', attempt('run-c', 1, 'send-begin'));
      prepareLiveRun({ ...args, journal: `${journals}` }, deps());
    });
    expect(fetchCalled).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});

// ---- the public facilitator label ----
// The address is never written here: it is PUBLIC_FACILITATOR_URL from the script.

describe('the public facilitator label', () => {
  const PUBLIC = [...setting('--settlement', 'public-facilitator'), '--facilitator-authorised', PUBLIC_FACILITATOR_URL];
  const withAuthorised = (value: string) => [
    ...setting('--settlement', 'public-facilitator'),
    '--facilitator-authorised',
    value,
  ];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('with the one address is accepted, and its rows reach the report with settlement path public-facilitator', async () => {
    const r = parseLiveArgs(PUBLIC);
    if (!r.ok) throw new Error(r.code);
    expect([r.args.settlement, r.args.race]).toEqual(['public-facilitator', null]);
    const close = vi.fn();
    const journals = Object.fromEntries(LIVE_PAYMENT_NAMES.map((n) => [n, { append: () => ({ ok: true }) }]));
    const prepared = { ok: true, run: 'live-1-abababab', journals, close } as unknown as LivePrepared;
    const deps = { clock: () => 1, random: (n: number) => new Uint8Array(n), sleep: async () => {} };
    const built = await liveRunEntries(r.args, prepared, deps, null);
    if (!built.ok) throw new Error(built.code);
    expect(built.leftOut).toEqual(['X402-02', 'X402-06']);
    // Only the two left-out entries are run: neither sends anything.
    const leftOnly = built.entries.filter((e) => e.checkId === 'X402-02' || e.checkId === 'X402-06');
    const out = await runPreparedEntries(r.args, prepared, leftOnly);
    const json = JSON.parse(out.stdout) as { checks: { results: { settlementPath: string; noteCode: string }[] }[] };
    const rows = json.checks.flatMap((c) => c.results);
    const expected = [
      ...leftOutResults('X402-02', 'public-facilitator').results,
      ...leftOutResults('X402-06', 'public-facilitator').results,
    ];
    expect(rows.length).toBe(expected.length);
    expect(rows.every((x) => x.settlementPath === 'public-facilitator' && x.noteCode === 'left-out')).toBe(true);
    expect([out.exitCode, out.stderr, close.mock.calls.length]).toEqual([2, '', 1]);
  });

  it.each([
    ['a trailing slash', `${PUBLIC_FACILITATOR_URL}/`],
    ['www.', PUBLIC_FACILITATOR_URL.replace('//', '//www.')],
    ['http', PUBLIC_FACILITATOR_URL.replace('https:', 'http:')],
    ['a different case', PUBLIC_FACILITATOR_URL.toUpperCase()],
    ['empty', ''],
  ])('any other value (%s): public-facilitator-mismatch, and the value is never shown', (_name, value) => {
    const r = parseLiveArgs(withAuthorised(value));
    expect(r).toEqual({ ok: false, code: 'public-facilitator-mismatch' });
    const out = refusal('public-facilitator-mismatch');
    expect(out).toEqual({ stdout: '', stderr: 'public-facilitator-mismatch\n', exitCode: 2 });
  });

  it('the address argument without the public label: argument-unknown', () => {
    expect(codeOf([...VALID, '--facilitator-authorised', PUBLIC_FACILITATOR_URL])).toBe('argument-unknown');
  });

  it('the race wallet and chain with the public label: race-not-on-public-chain, all three or any one', () => {
    expect(codeOf([...PUBLIC, ...RACE])).toBe('race-not-on-public-chain');
    expect(codeOf([...PUBLIC, ...RACE.slice(0, 2)])).toBe('race-not-on-public-chain');
    expect(codeOf([...PUBLIC, ...RACE.slice(4)])).toBe('race-not-on-public-chain');
  });

  it('own-relayer and seller-facilitator stay settlement-not-supported, even with the address argument', () => {
    for (const label of ['own-relayer', 'seller-facilitator']) {
      expect(codeOf(setting('--settlement', label))).toBe('settlement-not-supported');
      const withArg = [...setting('--settlement', label), '--facilitator-authorised', PUBLIC_FACILITATOR_URL];
      expect(codeOf(withArg)).toBe('settlement-not-supported');
    }
  });

  it('the runner’s address and the demo seller’s address are the same', () => {
    const seller = readFileSync(new URL('../../../apps/demo-seller/lib/facilitator.js', import.meta.url), 'utf8');
    const m = /export const PUBLIC_FACILITATOR = '([^']*)';/.exec(seller);
    expect(m?.[1]).toBe(PUBLIC_FACILITATOR_URL);
  });

  it('nothing is sent while checking any of these', () => {
    const fetchCalled = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetchCalled);
    const connect = vi.spyOn(Socket.prototype, 'connect');
    for (const args of [
      PUBLIC,
      setting('--settlement', 'public-facilitator'),
      withAuthorised(`${PUBLIC_FACILITATOR_URL}/`),
      [...VALID, '--facilitator-authorised', PUBLIC_FACILITATOR_URL],
      [...PUBLIC, ...RACE],
      setting('--settlement', 'own-relayer'),
    ]) {
      parseLiveArgs(args);
    }
    expect(fetchCalled).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});
