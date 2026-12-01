// The command that closes one unfinished journal attempt by hand: its argument rules, and runAck on
// journals in temporary folders only, each removed afterwards. The built command is not run here.
// Fingerprints and addresses are made at run time; no key, signature or nonce.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseAckArgs, runAck } from '../src/ack-cli.js';
import { JOURNAL_FILE_NAME } from '../src/journal.js';
import { buildLine } from '../src/journal-format.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';

const PREFIX = 'ack-cli-test-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const FP = `fp1:${'D'.repeat(43)}`;
const ASSET = TRANSFER_DOMAIN.verifyingContract;
const PAYEE = `0x${'2'.repeat(40)}`;
const T0 = 1_700_000_000;
const clock = () => T0 + 99;
const ROUTE = '/api/paid';
const CONFIRM = ['--confirm', 'run-a', '0', FP, '--no-run-active'];

/** The lines of one attempt, as the journal writes them, up to the given last event. */
function attempt(run: string, att: number, upTo: 'intent' | 'send-begin' | 'outcome'): string {
  const terms = { network: 'eip155:84532', asset: ASSET, payTo: PAYEE, value: '1000', validBefore: String(T0 + 300) };
  const all: Record<string, unknown>[] = [
    { ev: 'intent', ...terms, route: ROUTE, fp: FP },
    { ev: 'signed', fp: FP },
    { ev: 'send-begin', fp: FP },
    { ev: 'outcome', fp: FP, result: 'paid', status: 200 },
  ];
  const n = { intent: 1, 'send-begin': 3, outcome: 4 }[upTo];
  return all
    .slice(0, n)
    .map((x, i) => {
      const r = buildLine({ ...x, v: 1, run, att, seq: i, t: T0 + i });
      if (!r.ok) throw new Error(r.reason);
      return r.line;
    })
    .join('');
}

/** A fresh journal folder (mode 0700) holding text, in a temporary folder that is removed afterwards. */
async function withJournal(text: string, fn: (j: { root: string; dir: string; file: string }) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  try {
    const dir = join(root, 'journal');
    mkdirSync(dir);
    chmodSync(dir, 0o700);
    const file = join(dir, JOURNAL_FILE_NAME);
    writeFileSync(file, text);
    chmodSync(file, 0o600);
    fn({ root, dir, file });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const run = (argv: string[]) => runAck(argv, { repoRoot: REPO, clock });
const lastLine = (file: string) => JSON.parse(readFileSync(file, 'utf8').trimEnd().split('\n').at(-1) ?? '{}');

const shown = (last: 'intent' | 'send-begin') =>
  [
    'One attempt in this journal has no closing line:',
    '  run: run-a',
    '  att: 0',
    `  last event: ${last}`,
    `  fp: ${FP}`,
    `  route: ${ROUTE}`,
    `  terms: network eip155:84532, asset ${ASSET}, payTo ${PAYEE}, value 1000`,
    ...(last === 'send-begin'
      ? [
          `  validBefore: ${T0 + 300}`,
          'The paid request may have left, so the payment could still settle until validBefore.',
          'If you can, check on the chain whether it settled; this command does not.',
          'Closing it writes an outcome of could-not-verify, and its value counts as spent.',
        ]
      : ['The paid request was not sent. Closing it writes a refused line, and nothing counts as spent.']),
    'Before you confirm, make sure no run is using this journal: a run still going could send after this.',
    'To close it, type:',
    `  node packages/runner/dist/ack-cli.js <journal folder> --confirm run-a 0 ${FP} --no-run-active`,
    'Nothing was written.',
    '',
  ].join('\n');
const closed = {
  intent:
    'Closed run run-a att 0 (last event intent): wrote a refused line, reason acknowledged. Nothing was sent, so nothing counts as spent.\n',
  'send-begin':
    'Closed run run-a att 0 (last event send-begin): wrote an outcome of could-not-verify, reason acknowledged. Its value 1000 counts as spent.\n',
};

describe('ack-cli: arguments', () => {
  it('a folder alone shows; the full confirm form closes, in any order of its parts', () => {
    expect(parseAckArgs(['/j'])).toEqual({ ok: true, dir: '/j', confirm: null });
    expect(parseAckArgs(['/j', ...CONFIRM])).toEqual({
      ok: true,
      dir: '/j',
      confirm: { run: 'run-a', att: 0, fp: FP },
    });
    expect(parseAckArgs(['--no-run-active', '/j', '--confirm', 'run-a', '7', FP])).toEqual({
      ok: true,
      dir: '/j',
      confirm: { run: 'run-a', att: 7, fp: FP },
    });
  });

  it.each([
    { name: 'no arguments', argv: [], code: 'args-invalid' },
    { name: 'an unknown flag', argv: ['/j', '--help'], code: 'args-invalid' },
    { name: 'two folders', argv: ['/j', '/k'], code: 'args-invalid' },
    { name: 'an empty argument', argv: ['/j', ''], code: 'args-invalid' },
    { name: 'no-run-active alone', argv: ['/j', '--no-run-active'], code: 'args-invalid' },
    { name: 'confirm twice', argv: ['/j', ...CONFIRM.slice(0, 4), ...CONFIRM], code: 'args-invalid' },
    { name: 'no-run-active twice', argv: ['/j', ...CONFIRM, '--no-run-active'], code: 'args-invalid' },
    { name: 'too few confirm values', argv: ['/j', '--confirm', 'run-a', '0'], code: 'confirm-invalid' },
    { name: 'att 01', argv: ['/j', '--confirm', 'run-a', '01', FP, '--no-run-active'], code: 'confirm-invalid' },
    { name: 'att -1', argv: ['/j', '--confirm', 'run-a', '-1', FP, '--no-run-active'], code: 'confirm-invalid' },
    { name: 'a run like a flag', argv: ['/j', '--confirm', '-r', '0', FP, '--no-run-active'], code: 'confirm-invalid' },
    {
      name: 'a short fp',
      argv: ['/j', '--confirm', 'run-a', '0', 'fp1:x', '--no-run-active'],
      code: 'confirm-invalid',
    },
    { name: 'confirm without no-run-active', argv: ['/j', ...CONFIRM.slice(0, 4)], code: 'no-run-active-required' },
  ])('arguments with $name: $code, exit 2, nothing on stdout', ({ argv, code }) => {
    expect(parseAckArgs(argv)).toEqual({ ok: false, code });
    expect(run(argv)).toEqual({ exitCode: 2, stdout: '', stderr: `${code}\n` });
  });
});

describe('ack-cli: on a journal in a temporary folder', () => {
  for (const last of ['intent', 'send-begin'] as const) {
    it(`after ${last}: shown with nothing written, then closed with confirm`, async () => {
      await withJournal(attempt('run-a', 0, last), ({ root, dir, file }) => {
        const before = readFileSync(file);
        const shownRun = run([dir]);
        expect(shownRun).toEqual({ exitCode: 0, stdout: shown(last), stderr: '' });
        expect(shownRun.stdout.includes(root)).toBe(false);
        expect(readFileSync(file).equals(before)).toBe(true);

        expect(run([dir, ...CONFIRM])).toEqual({ exitCode: 0, stdout: closed[last], stderr: '' });
        expect(readFileSync(file).subarray(0, before.length).equals(before)).toBe(true);
        expect([lastLine(file).ev, lastLine(file).reason]).toEqual([
          last === 'send-begin' ? 'outcome' : 'refused',
          'acknowledged',
        ]);
        // Closed: a second confirm finds nothing left.
        expect(run([dir, ...CONFIRM])).toEqual({ exitCode: 1, stdout: '', stderr: 'journal-nothing-unfinished\n' });
      });
    });
  }

  it.each([
    {
      name: 'nothing unfinished',
      text: () => attempt('run-a', 0, 'outcome'),
      argv: [],
      code: 'journal-nothing-unfinished',
    },
    {
      name: 'several unfinished',
      text: () => attempt('run-a', 0, 'intent') + attempt('run-b', 0, 'intent'),
      argv: [],
      code: 'journal-several-unfinished',
    },
    {
      name: 'a wrong confirmation',
      text: () => attempt('run-a', 0, 'send-begin'),
      argv: ['--confirm', 'run-a', '1', FP, '--no-run-active'],
      code: 'confirmation-mismatch',
    },
  ])('$name: $code, exit 1, nothing written', async ({ text, argv, code }) => {
    await withJournal(text(), ({ dir, file }) => {
      const before = readFileSync(file);
      expect(run([dir, ...argv])).toEqual({ exitCode: 1, stdout: '', stderr: `${code}\n` });
      expect(readFileSync(file).equals(before)).toBe(true);
    });
  });

  it('confirm without --no-run-active: refused before the journal is opened, nothing written', async () => {
    await withJournal(attempt('run-a', 0, 'send-begin'), ({ dir, file }) => {
      const before = readFileSync(file);
      expect(run([dir, ...CONFIRM.slice(0, 4)])).toEqual({
        exitCode: 2,
        stdout: '',
        stderr: 'no-run-active-required\n',
      });
      expect(readFileSync(file).equals(before)).toBe(true);
    });
  });

  it('a fresh empty folder: journal-nothing-unfinished, exit 1, and the folder stays empty', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
    try {
      const dir = join(root, 'journal');
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      const refused = { exitCode: 1, stdout: '', stderr: 'journal-nothing-unfinished\n' };
      expect(run([dir])).toEqual(refused);
      expect(run([dir, ...CONFIRM])).toEqual(refused);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a relative folder or one inside the repo is refused by the journal checks, with only the code', () => {
    expect(run(['journal'])).toEqual({ exitCode: 1, stdout: '', stderr: 'journal-dir-invalid\n' });
    expect(run([`${REPO}/journal`])).toEqual({ exitCode: 1, stdout: '', stderr: 'journal-in-repo\n' });
  });
});
