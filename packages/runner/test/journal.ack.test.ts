// Closing an unfinished journal attempt by hand, in temporary folders only; each test removes only
// what it made. node:fs is wrapped for this file only, passing every call through unless a test sets
// a fault: the n-th write throws EBADF, a write is short, or fsync throws. Fingerprints, addresses and
// the fake buyer key are made at run time; no real key, signature or nonce. The end-to-end test runs
// payOnce against a fake seller on 127.0.0.1 (port 0, in this test only).
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { acknowledgeUnfinished, JOURNAL_FILE_NAME, openJournal } from '../src/journal.js';
import { buildLine } from '../src/journal-format.js';
import { payOnce } from '../src/pay.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { walletFolderParts } from '../src/wallet-path.js';

const fault = vi.hoisted(() => ({ writes: 0, failAt: 0, short: false, fsync: false }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const writeSync = ((fd: number, data: Uint8Array, ...rest: unknown[]) => {
    fault.writes += 1;
    if (fault.failAt > 0 && fault.writes === fault.failAt) {
      const e = new Error('EBADF: bad file descriptor, write') as Error & { code: string };
      e.code = 'EBADF';
      throw e;
    }
    if (fault.short) return real.writeSync(fd, data.subarray(0, 1));
    return (real.writeSync as (...a: unknown[]) => number)(fd, data, ...rest);
  }) as typeof real.writeSync;
  const fsyncSync = (fd: number) => {
    if (fault.fsync) {
      const e = new Error('EIO: i/o error, fsync') as Error & { code: string };
      e.code = 'EIO';
      throw e;
    }
    real.fsyncSync(fd);
  };
  return { ...real, default: { ...real, writeSync, fsyncSync }, writeSync, fsyncSync };
});

const PREFIX = 'journal-ack-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const FP = `fp1:${'D'.repeat(43)}`;
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
const clock = () => T0 + 99;
const TERMS = {
  network: 'eip155:84532',
  asset: TRANSFER_DOMAIN.verifyingContract,
  payTo: PAYEE,
  value: '1000',
  validBefore: String(T0 + 300),
};
const ROUTE = '/api/paid';

/** The lines of one attempt, as the journal writes them, up to the given last event. */
function attempt(run: string, att: number, upTo: 'intent' | 'signed' | 'send-begin' | 'outcome', from = 0): string {
  const all = [
    { ev: 'intent', ...TERMS, route: ROUTE, fp: FP },
    { ev: 'signed', fp: FP },
    { ev: 'send-begin', fp: FP },
    { ev: 'outcome', fp: FP, result: 'paid', status: 200 },
  ];
  const n = ['intent', 'signed', 'send-begin', 'outcome'].indexOf(upTo) + 1;
  return all
    .slice(0, n)
    .map((x, i) => {
      const r = buildLine({ ...x, v: 1, run, att, seq: from + i, t: T0 + i });
      if (!r.ok) throw new Error(r.reason);
      return r.line;
    })
    .join('');
}

function withJournal(fn: (j: { root: string; dir: string; file: string }) => void | Promise<void>) {
  return (async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
    try {
      const dir = join(root, 'journal');
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      await fn({ root, dir, file: join(dir, JOURNAL_FILE_NAME) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  })();
}
function seed(file: string, text: string) {
  writeFileSync(file, text);
  chmodSync(file, 0o600);
}
const confirmFor = (o: Record<string, unknown> = {}) => ({ run: 'run-a', att: 0, fp: FP, noRunActive: true, ...o });
const ack = (dir: string, confirm?: unknown, extra: Record<string, unknown> = {}) =>
  acknowledgeUnfinished({ dir, repoRoot: REPO, clock, ...(confirm === undefined ? {} : { confirm }), ...extra });
const reasonOf = (r: { ok: boolean; reason?: string }) => (r.ok ? 'ok' : r.reason);
const lastLine = (file: string) => JSON.parse(readFileSync(file, 'utf8').trimEnd().split('\n').at(-1) ?? '{}');
const openFds = () => readdirSync('/dev/fd').length;

afterEach(() => {
  fault.writes = 0;
  fault.failAt = 0;
  fault.short = false;
  fault.fsync = false;
});

describe('acknowledge: closing the one unfinished attempt', () => {
  it('after send-begin it writes an outcome of could-not-verify with the same fp, and the value counts as spent', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      const r = ack(dir, confirmFor());
      expect(r).toEqual({
        ok: true,
        run: 'run-a',
        att: 0,
        fp: FP,
        last: 'send-begin',
        wrote: 'outcome',
        route: ROUTE,
        terms: TERMS,
        countAsSpent: true,
        spent: '1000',
      });
      expect(Object.isFrozen(r)).toBe(true);
      expect(lastLine(file)).toEqual({
        v: 1,
        run: 'run-a',
        att: 0,
        seq: 3,
        t: T0 + 99,
        ev: 'outcome',
        fp: FP,
        result: 'could-not-verify',
        reason: 'acknowledged',
      });
      const again = openJournal({ dir, repoRoot: REPO, run: 'run-b' });
      expect(again.ok).toBe(true);
      if (again.ok) again.journal.close();
    });
  });

  for (const last of ['signed', 'intent'] as const) {
    it(`after ${last} it writes a refused line with the route and no fp, and nothing counts as spent`, async () => {
      await withJournal(({ dir, file }) => {
        seed(file, attempt('run-a', 0, last));
        const r = ack(dir, confirmFor());
        expect(r).toMatchObject({ ok: true, last, wrote: 'refused', countAsSpent: false, spent: '0' });
        const line = lastLine(file);
        expect(line).toEqual({
          v: 1,
          run: 'run-a',
          att: 0,
          seq: last === 'signed' ? 2 : 1,
          t: T0 + 99,
          ev: 'refused',
          reason: 'acknowledged',
          route: ROUTE,
        });
        expect('fp' in line).toBe(false);
        const again = openJournal({ dir, repoRoot: REPO, run: 'run-b' });
        expect(again.ok).toBe(true);
        if (again.ok) again.journal.close();
      });
    });
  }

  it("the new line uses the attempt's own run and next seq, and every earlier byte is unchanged", async () => {
    await withJournal(({ dir, file }) => {
      const before =
        attempt('run-old', 0, 'outcome') + attempt('run-a', 0, 'outcome') + attempt('run-a', 1, 'signed', 4);
      seed(file, before);
      const r = ack(dir, confirmFor({ att: 1 }));
      expect(reasonOf(r)).toBe('ok');
      const after = readFileSync(file, 'utf8');
      expect(after.startsWith(before)).toBe(true);
      expect(lastLine(file)).toMatchObject({ run: 'run-a', att: 1, seq: 6, ev: 'refused' });
    });
  });
});

describe('acknowledge: the confirmation', () => {
  it('without confirm it writes nothing and gives the details, the no-run-active note, and validBefore after send-begin', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      const before = readFileSync(file, 'utf8');
      const r = ack(dir);
      expect(r).toEqual({
        ok: false,
        reason: 'confirmation-required',
        unfinished: { run: 'run-a', att: 0, last: 'send-begin', fp: FP, route: ROUTE, terms: TERMS },
        note: 'Before you confirm, make sure no run is using this journal: a run still going could send after this.',
        validBefore: TERMS.validBefore,
      });
      expect(Object.isFrozen(r)).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(before);
      seed(file, attempt('run-a', 0, 'signed'));
      const signed = ack(dir);
      expect(signed).toMatchObject({ reason: 'confirmation-required', unfinished: { last: 'signed' } });
      expect('validBefore' in signed).toBe(false);
    });
  });

  it('noRunActive missing, false or not literally true is confirmation-invalid, even when nothing else matches', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      const before = readFileSync(file, 'utf8');
      const { noRunActive: _n, ...noFlag } = confirmFor();
      for (const c of [
        noFlag,
        confirmFor({ noRunActive: false }),
        confirmFor({ noRunActive: 'true' }),
        confirmFor({ noRunActive: 1 }),
      ]) {
        expect(reasonOf(ack(dir, c)), JSON.stringify(c)).toBe('confirmation-invalid');
        expect(reasonOf(ack(dir, { ...c, fp: `fp1:${'E'.repeat(43)}` }))).toBe('confirmation-invalid');
      }
      expect(readFileSync(file, 'utf8')).toBe(before);
    });
  });

  it('a confirmation of the wrong type is confirmation-invalid', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      for (const c of [
        null,
        'yes',
        [confirmFor()],
        confirmFor({ att: '0' }),
        confirmFor({ run: 1 }),
        confirmFor({ fp: 7 }),
      ]) {
        expect(reasonOf(ack(dir, c)), JSON.stringify(c)).toBe('confirmation-invalid');
      }
    });
  });

  it('a confirmation naming another run, att or fp is confirmation-mismatch, and nothing is written', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      const before = readFileSync(file, 'utf8');
      for (const o of [{ run: 'run-b' }, { att: 1 }, { fp: `fp1:${'E'.repeat(43)}` }]) {
        expect(reasonOf(ack(dir, confirmFor(o))), JSON.stringify(o)).toBe('confirmation-mismatch');
      }
      expect(readFileSync(file, 'utf8')).toBe(before);
    });
  });
});

describe('acknowledge: refusals', () => {
  it('nothing unfinished, two unfinished, a corrupt journal and a torn line are each refused and nothing is written', async () => {
    await withJournal(({ dir, file }) => {
      const cases: [string, string][] = [
        ['', 'journal-nothing-unfinished'],
        [attempt('run-a', 0, 'outcome'), 'journal-nothing-unfinished'],
        [attempt('run-a', 0, 'signed') + attempt('run-b', 0, 'intent'), 'journal-several-unfinished'],
        ['not a line\n', 'journal-corrupt'],
        [attempt('run-a', 0, 'signed').slice(0, -3), 'journal-corrupt'],
      ];
      for (const [text, reason] of cases) {
        seed(file, text);
        expect(reasonOf(ack(dir, confirmFor())), reason).toBe(reason);
        expect(readFileSync(file, 'utf8')).toBe(text);
      }
    });
  });

  it('the folder and file checks of openJournal apply: 0755, a folder link, 0644 and a file link', async () => {
    await withJournal(({ root, dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      chmodSync(dir, 0o755);
      expect(reasonOf(ack(dir, confirmFor()))).toBe('journal-dir-invalid');
      chmodSync(dir, 0o700);
      const link = join(root, 'journal-link');
      symlinkSync(dir, link);
      expect(reasonOf(ack(link, confirmFor()))).toBe('journal-dir-invalid');
      chmodSync(file, 0o644);
      expect(reasonOf(ack(dir, confirmFor()))).toBe('journal-unwritable');
      chmodSync(file, 0o600);
      const text = readFileSync(file, 'utf8');
      rmSync(file);
      const target = join(root, 'target.jsonl');
      seed(target, text);
      symlinkSync(target, file);
      expect(reasonOf(ack(dir, confirmFor()))).toBe('journal-unwritable');
      expect(readFileSync(target, 'utf8')).toBe(text);
      expect(reasonOf(ack(join(REPO, 'journal-x'), confirmFor()))).toBe('journal-in-repo');
      expect(
        reasonOf(acknowledgeUnfinished({ dir, repoRoot: REPO, clock: 'not a function', confirm: confirmFor() })),
      ).toBe('journal-dir-invalid');
    });
  });

  it('a cap the closing line would pass is journal-full, and nothing is written', async () => {
    await withJournal(({ dir, file }) => {
      const text = attempt('run-a', 0, 'send-begin');
      seed(file, text);
      expect(reasonOf(ack(dir, confirmFor(), { maxBytes: text.length + 10 }))).toBe('journal-full');
      expect(readFileSync(file, 'utf8')).toBe(text);
    });
  });
});

describe('acknowledge: write failures', () => {
  it('a write that throws is journal-write-failed; the file is unchanged and the attempt still open', async () => {
    await withJournal(({ dir, file }) => {
      const text = attempt('run-a', 0, 'send-begin');
      seed(file, text);
      fault.failAt = 1;
      expect(ack(dir, confirmFor())).toEqual({ ok: false, reason: 'journal-write-failed' });
      fault.failAt = 0;
      expect(readFileSync(file, 'utf8')).toBe(text);
      expect(openJournal({ dir, repoRoot: REPO, run: 'run-b' })).toMatchObject({
        reason: 'journal-unfinished-entry',
        unfinished: [{ last: 'send-begin' }],
      });
    });
  });

  it('a short write is journal-write-failed, and the next open finds the journal corrupt', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      fault.short = true;
      expect(reasonOf(ack(dir, confirmFor()))).toBe('journal-write-failed');
      fault.short = false;
      expect(reasonOf(openJournal({ dir, repoRoot: REPO, run: 'run-b' }))).toBe('journal-corrupt');
    });
  });

  it('an fsync that fails is journal-write-failed; the line may be on disk, so only the next open tells', async () => {
    await withJournal(({ dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      fault.fsync = true;
      expect(reasonOf(ack(dir, confirmFor()))).toBe('journal-write-failed');
      fault.fsync = false;
      const next = openJournal({ dir, repoRoot: REPO, run: 'run-b' });
      expect(next.ok || (!next.ok && next.reason === 'journal-unfinished-entry')).toBe(true);
      if (next.ok) next.journal.close();
    });
  });
});

describe('acknowledge: what can be seen', () => {
  it('the descriptor is closed on every path', async () => {
    await withJournal(({ dir, file }) => {
      const before = openFds();
      seed(file, attempt('run-a', 0, 'send-begin'));
      ack(dir);
      ack(dir, confirmFor({ noRunActive: false }));
      ack(dir, confirmFor({ att: 5 }));
      fault.failAt = 1;
      ack(dir, confirmFor());
      fault.failAt = 0;
      ack(dir, confirmFor());
      ack(dir, confirmFor());
      seed(file, 'not a line\n');
      ack(dir, confirmFor());
      expect(openFds()).toBe(before);
    });
  });

  it('no result holds the temp path or any error text', async () => {
    await withJournal(({ root, dir, file }) => {
      seed(file, attempt('run-a', 0, 'send-begin'));
      const results: unknown[] = [
        ack(dir),
        ack(dir, confirmFor({ fp: 'x' })),
        ack(join(root, 'missing'), confirmFor()),
      ];
      fault.failAt = 1;
      results.push(ack(dir, confirmFor()));
      fault.failAt = 0;
      results.push(ack(dir, confirmFor()));
      const text = results.map((r) => `${JSON.stringify(r)} ${inspect(r)}`).join('\n');
      expect(text.includes(root)).toBe(false);
      expect(/Error|errno|syscall|EBADF|EIO|ENOENT/.test(text)).toBe(false);
    });
  });
});

describe('acknowledge: a folder with no journal file', () => {
  it('no journal file, without or with confirm: journal-nothing-unfinished, and the folder stays empty', async () => {
    await withJournal(({ dir }) => {
      expect(readdirSync(dir)).toEqual([]);
      expect(ack(dir)).toEqual({ ok: false, reason: 'journal-nothing-unfinished' });
      expect(readdirSync(dir)).toEqual([]);
      expect(ack(dir, confirmFor())).toEqual({ ok: false, reason: 'journal-nothing-unfinished' });
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  it('a journal made by openJournal with nothing unfinished: journal-nothing-unfinished, unchanged', async () => {
    await withJournal(({ dir, file }) => {
      const opened = openJournal({ dir, repoRoot: REPO, run: 'run-a' });
      if (!opened.ok) throw new Error(opened.reason);
      opened.journal.close();
      expect(readdirSync(dir)).toEqual([JOURNAL_FILE_NAME]);
      const before = readFileSync(file);
      expect(reasonOf(ack(dir))).toBe('journal-nothing-unfinished');
      expect(reasonOf(ack(dir, confirmFor()))).toBe('journal-nothing-unfinished');
      expect(readFileSync(file).equals(before)).toBe(true);
    });
  });
});

describe('acknowledge: end to end with payOnce', () => {
  it('an outcome write that fails leaves send-begin open; acknowledging closes it; the next payOnce with a new att is paid', async () => {
    await withJournal(async ({ root, dir }) => {
      // The fake buyer key, 32 random bytes checked valid, in a temporary home.
      const home = join(root, 'home');
      const folder = join(home, ...walletFolderParts());
      mkdirSync(folder, { recursive: true });
      chmodSync(folder, 0o700);
      let key: Uint8Array;
      do key = new Uint8Array(randomBytes(32));
      while (!secp256k1.utils.isValidSecretKey(key));
      writeFileSync(join(folder, 'buyer.key'), `0x${bytesToHex(key)}\n`);
      chmodSync(join(folder, 'buyer.key'), 0o600);
      const payer = publicKeyToAddress(secp256k1.getPublicKey(key, true));
      const entry = {
        scheme: 'exact',
        network: 'eip155:84532',
        asset: TRANSFER_DOMAIN.verifyingContract,
        amount: '1000',
        payTo: PAYEE,
        maxTimeoutSeconds: 300,
        extra: { name: 'USDC', version: '2' },
      };
      let paid = 0;
      // fake seller begins
      const server = createServer((req, res) => {
        if (typeof req.headers['payment-signature'] !== 'string') {
          const required = { x402Version: 2, resource: { url: `http://127.0.0.1:0${ROUTE}` }, accepts: [entry] };
          return res
            .writeHead(402, { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(required)).toString('base64') })
            .end('{}');
        }
        paid += 1;
        const receipt = Buffer.from(
          JSON.stringify({ success: true, transaction: `0x${'ef'.repeat(32)}`, network: 'eip155:84532' }),
        ).toString('base64');
        return res.writeHead(200, { 'PAYMENT-RESPONSE': receipt }).end('{"content":"demo-paid-content"}');
      });
      // fake seller ends
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      try {
        const port = (server.address() as AddressInfo).port;
        const ctx = createRunContext();
        const opened = openJournal({ dir, repoRoot: REPO, run: 'run-a' });
        if (!opened.ok) throw new Error(opened.reason);
        const base = {
          target: { origin: `http://127.0.0.1:${port}` },
          route: ROUTE,
          path: ROUTE,
          payer,
          policy: { payees: [PAYEE], perSignatureCap: '100000', perRunCap: '1000000', spentSoFar: '0', excluded: [] },
          home,
          journal: opened.journal,
          clock: () => T0,
          random: (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff),
          budget: new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
          paidBudget: new RequestBudget({ requestsPerRoute: 2, burst: 1 }),
          ctx,
          settlementPath: 'local-facilitator',
        };
        // The fourth journal write is the outcome line.
        fault.writes = 0;
        fault.failAt = 4;
        const first = await payOnce({ ...base, att: 0 });
        fault.failAt = 0;
        expect(first).toMatchObject({ ok: true, outcome: 'paid', journaled: false });
        opened.journal.close();
        expect(paid).toBe(1);

        const shown = acknowledgeUnfinished({ dir, repoRoot: REPO, clock });
        expect(shown).toMatchObject({ ok: false, reason: 'confirmation-required', unfinished: { last: 'send-begin' } });
        if (shown.ok || shown.reason !== 'confirmation-required') throw new Error('not shown');
        const closed = acknowledgeUnfinished({
          dir,
          repoRoot: REPO,
          clock,
          confirm: { run: shown.unfinished.run, att: shown.unfinished.att, fp: shown.unfinished.fp, noRunActive: true },
        });
        expect(closed).toMatchObject({ ok: true, wrote: 'outcome', countAsSpent: true, spent: '1000' });

        const reopened = openJournal({ dir, repoRoot: REPO, run: 'run-a' });
        if (!reopened.ok) throw new Error(reopened.reason);
        const second = await payOnce({ ...base, journal: reopened.journal, att: 1 });
        reopened.journal.close();
        expect(second).toMatchObject({ ok: true, outcome: 'paid', journaled: true });
        expect(paid).toBe(2);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      }
    });
  });
});
