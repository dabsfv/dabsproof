// The live script's process wrapper. main is given fake process objects whose environment throws on any
// read, and the real helpers or fakes; every run here is refused before anything could be sent, with
// fetch replaced and sockets watched. The folder helpers run on temporary folders, each removed afterwards.
// Addresses are made up here; no key, signature or nonce is used.
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { refusal } from '../src/live-cli.js';
import {
  isEntry,
  type LiveHelpers,
  type LiveProcess,
  main,
  NO_USER_ID,
  realFolders,
  realHelpers,
  repoRootFrom,
} from '../src/live-cli-main.js';

const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const RUNNER = join(REPO, 'packages', 'runner');
const PREFIX = 'live-cli-main-test-';
const UID = typeof process.getuid === 'function' ? process.getuid() : -1;
const PAYER = `0x${'c3'.repeat(20)}`;
const PAYEE = `0x${'a1'.repeat(20)}`;
/** A full argument set with the journal folder given. */
const valid = (journal: string) => [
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
  journal,
  '--max-price',
  '1000',
  '--max-spend',
  '20000',
];

/** A fake process: its environment throws on any read, and every write is kept. */
function fakeProcess(args: readonly string[], opts: { getuid?: (() => number) | null } = {}) {
  const writes = { stdout: [] as string[], stderr: [] as string[] };
  const proc: LiveProcess & { readonly env: never } = {
    argv: ['node', '/script', ...args],
    ...(opts.getuid === null ? {} : { getuid: opts.getuid ?? (() => UID) }),
    stdout: { write: (t: string) => writes.stdout.push(t) },
    stderr: { write: (t: string) => writes.stderr.push(t) },
    exitCode: undefined,
    get env(): never {
      throw new Error('the environment must not be read');
    },
  };
  return { proc, writes };
}

/** Helpers that touch nothing: a run that reaches them is refused at the journal step. */
const quietHelpers = (): LiveHelpers => ({
  repoRoot: REPO,
  folders: { look: () => null, make: () => {}, setMode: () => {} },
  clock: () => 1_700_000_000,
  random: (n) => new Uint8Array(n),
  sleep: async () => {},
});

describe('main: refusals, each one code line on stderr, nothing on stdout, exit code 2', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('no arguments', async () => {
    const { proc, writes } = fakeProcess([]);
    await main(proc, quietHelpers());
    expect([writes.stdout, writes.stderr, proc.exitCode]).toEqual([[], ['local-flag-required\n'], 2]);
  });

  it('an unknown argument', async () => {
    const { proc, writes } = fakeProcess(['--nope']);
    await main(proc, quietHelpers());
    expect([writes.stdout, writes.stderr, proc.exitCode]).toEqual([[], ['argument-unknown\n'], 2]);
  });

  it('no getuid, or one that throws: user-id-unavailable, before the arguments are read', async () => {
    for (const getuid of [
      null,
      () => {
        throw new Error('x');
      },
    ]) {
      const { proc, writes } = fakeProcess(['--nope'], { getuid });
      await main(proc, quietHelpers());
      expect([writes.stdout, writes.stderr, proc.exitCode]).toEqual([[], [`${NO_USER_ID}\n`], 2]);
    }
  });

  it('a full argument set refused at the journal step, with the real helpers: nothing made, nothing sent', async () => {
    const fetchCalled = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetchCalled);
    const connect = vi.spyOn(Socket.prototype, 'connect');
    const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
    try {
      // The journal folder does not exist, so the journal step refuses before any folder is made.
      const missing = join(root, 'journals');
      const { proc, writes } = fakeProcess(valid(missing));
      await main(proc, { ...realHelpers(pathToFileURL(join(RUNNER, 'dist', 'live-cli.js')).href) });
      expect([writes.stdout, writes.stderr, proc.exitCode]).toEqual([[], ['journal-folder-missing\n'], 2]);
      expect(lstatSync(missing, { throwIfNoEntry: false })).toBe(undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(fetchCalled).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('the exit code is the result’s, replacing whatever the process had', async () => {
    const { proc } = fakeProcess([]);
    proc.exitCode = 0;
    await main(proc, quietHelpers());
    expect(proc.exitCode).toBe(refusal('local-flag-required').exitCode);
  });

  it('prints nothing beyond the result: one stderr write, no stdout, no console, no process write', async () => {
    const log = vi.spyOn(console, 'log');
    const error = vi.spyOn(console, 'error');
    const out = vi.spyOn(process.stdout, 'write');
    const err = vi.spyOn(process.stderr, 'write');
    const { proc, writes } = fakeProcess(['--format']);
    await main(proc, quietHelpers());
    expect(writes).toEqual({ stdout: [], stderr: ['value-missing\n'] });
    expect([log, error, out, err].map((s) => s.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('never reads the environment: the fake process throws on any env read and main still finishes', async () => {
    const { proc } = fakeProcess([]);
    await expect(main(proc, quietHelpers())).resolves.toBe(undefined);
    expect(() => (proc as { env: unknown }).env).toThrow();
  });
});

describe('the real helpers', () => {
  /** A temporary folder, removed afterwards. */
  function withRoot(fn: (root: string) => void) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
    try {
      fn(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('look reports a folder’s facts without following a link, and null for nothing there', () => {
    withRoot((root) => {
      const facts = realFolders.look(root);
      expect(facts).toEqual({ isDirectory: true, isSymbolicLink: false, uid: UID, mode: lstatSync(root).mode });
      expect(realFolders.look(join(root, 'absent'))).toBe(null);
    });
  });

  it('make creates one folder at 0700, and setMode fixes a wrong mode', () => {
    withRoot((root) => {
      const made = join(root, 'made');
      realFolders.make(made);
      expect(lstatSync(made).mode & 0o7777).toBe(0o700);
      const loose = join(root, 'loose');
      mkdirSync(loose);
      chmodSync(loose, 0o755);
      realFolders.setMode(loose, 0o700);
      expect(lstatSync(loose).mode & 0o7777).toBe(0o700);
      expect(() => realFolders.make(join(root, 'a', 'b'))).toThrow();
    });
  });

  it('the clock is whole seconds, random gives n bytes, sleep waits', async () => {
    const h = realHelpers(import.meta.url);
    const now = h.clock();
    expect(Number.isSafeInteger(now) && Math.abs(now - Date.now() / 1000) < 5).toBe(true);
    const bytes = h.random(4);
    expect([bytes instanceof Uint8Array, bytes.length]).toEqual([true, 4]);
    await expect(h.sleep(1)).resolves.toBe(undefined);
  });
});

describe('the repo folder, from the built script’s own place', () => {
  it('the built wrapper sits three folders below the repo root, so the derived folder is that root', () => {
    const built = pathToFileURL(join(RUNNER, 'dist', 'live-cli.js')).href;
    expect(repoRootFrom(built)).toBe(REPO);
    // The build entry that puts it there: live-cli-main.ts built as dist/live-cli.js in the runner package.
    const config = readFileSync(join(RUNNER, 'tsup.config.ts'), 'utf8');
    expect(config.includes("'live-cli': 'src/live-cli-main.ts',")).toBe(true);
    expect(/outDir/.test(config)).toBe(false);
    expect(realHelpers(built).repoRoot).toBe(REPO);
  });

  it('runs only as the started script: never when imported, as here', () => {
    const self = new URL('../src/live-cli-main.ts', import.meta.url).href;
    expect(isEntry(process.argv[1], self)).toBe(false);
    expect(isEntry(fileURLToPath(self), self)).toBe(true);
    expect(isEntry(undefined, self)).toBe(false);
  });
});
