// The report file, in temporary folders only: the text is written byte for byte to a new file of mode 600, and
// every unsafe place is refused with one fixed sentence that holds no path. The git repos here are made by hand
// (a .git folder, a worktree's .git file, a bare repo's HEAD, objects and refs): git itself is never run. A
// failed write is made by a fake write call.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintWording } from '@dabsproof/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insideGitRepo } from '../src/git-folder.js';
import { createReportFile, REPORT_FILE_SENTENCES, type ReportFileCode } from '../src/report-file.js';

const fake = vi.hoisted(() => ({
  /** Bytes the write call lets through, one per call, before it fails; -1 for the real call. */
  writesBeforeFailing: -1,
  fsyncFails: false,
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const writeSync = ((...args: unknown[]) => {
    if (fake.writesBeforeFailing === 0) throw Object.assign(new Error('fake'), { code: 'EIO' });
    if (fake.writesBeforeFailing > 0) {
      fake.writesBeforeFailing -= 1;
      const [fd, bytes, at] = args as [number, Buffer, number];
      return fs.writeSync(fd, bytes, at, 1);
    }
    return Reflect.apply(fs.writeSync, fs, args);
  }) as typeof fs.writeSync;
  const fsyncSync = ((...args: unknown[]) => {
    if (fake.fsyncFails) throw Object.assign(new Error('fake'), { code: 'EIO' });
    return Reflect.apply(fs.fsyncSync, fs, args);
  }) as typeof fs.fsyncSync;
  return { ...fs, writeSync, fsyncSync };
});

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'report-file-test-')));
  Object.assign(fake, { writesBeforeFailing: -1, fsyncFails: false });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A new folder of the given mode, with any folders above it. */
function folder(...parts: string[]): string {
  const dir = join(root, ...parts);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o700);
  return dir;
}
const mode = (path: string) => lstatSync(path).mode & 0o7777;

/** Asks for the file and expects this refusal, with nothing made and no path in what comes back. */
function refused(path: unknown, code: ReportFileCode) {
  const result = createReportFile(path);
  expect(result).toEqual({ ok: false, code, sentence: REPORT_FILE_SENTENCES[code] });
  const said = JSON.stringify(result);
  expect(said.includes(root)).toBe(false);
  expect(said.includes('report.txt')).toBe(false);
  return result;
}

describe('a new report file', () => {
  it('holds the text byte for byte, and has mode 600', () => {
    const out = folder('out');
    const path = join(out, 'report.txt');
    // Lines of each kind, letters beyond ASCII, no final newline, and more than one write can take.
    const text = `First line\r\nSecond line, café ✓ 名前\n\n${'x'.repeat(200_000)}\nlast`;
    const made = createReportFile(path);
    if (!made.ok) throw new Error(made.code);
    expect([existsSync(path), mode(path), readFileSync(path).length]).toEqual([true, 0o600, 0]);
    expect(made.file.write(text)).toBe(true);
    expect(readFileSync(path).equals(Buffer.from(text, 'utf8'))).toBe(true);
    expect(mode(path)).toBe(0o600);
    expect(lstatSync(path).nlink).toBe(1);
  });

  it('an empty text gives an empty file', () => {
    const path = join(folder('out'), 'report.txt');
    const made = createReportFile(path);
    if (!made.ok) throw new Error(made.code);
    expect(made.file.write('')).toBe(true);
    expect(readFileSync(path).length).toBe(0);
  });

  it('writes once only: a second write is refused and the first text is kept', () => {
    const path = join(folder('out'), 'report.txt');
    const made = createReportFile(path);
    if (!made.ok) throw new Error(made.code);
    expect(made.file.write('first\n')).toBe(true);
    expect(made.file.write('second\n')).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('first\n');
  });
});

describe('refused, with no file made', () => {
  it.each([
    ['not text', 42],
    ['nothing', null],
    ['empty', ''],
    ['not a full path', 'out/report.txt'],
    ['a path with ..', '/tmp/out/../report.txt'],
    ['a path with a trailing slash', '/tmp/out/report.txt/'],
    ['a path holding a null', '/tmp/out/report\0.txt'],
  ])('%s: report-path', (_name, path) => {
    refused(path, 'report-path');
  });

  it('a file that already exists: report-exists, and it is left as it was', () => {
    const out = folder('out');
    const path = join(out, 'report.txt');
    writeFileSync(path, 'kept', { mode: 0o600 });
    refused(path, 'report-exists');
    expect(readFileSync(path, 'utf8')).toBe('kept');
  });

  it('a folder with the name of the report: report-exists', () => {
    const path = join(folder('out'), 'report.txt');
    mkdirSync(path);
    refused(path, 'report-exists');
    expect(readdirSync(path)).toEqual([]);
  });

  it.each([
    ['to a file', true],
    ['that leads nowhere', false],
  ])('a link %s with the name of the report: report-exists, and nothing is written through it', (_name, real) => {
    const out = folder('out');
    const target = join(root, 'target.txt');
    if (real) writeFileSync(target, 'kept', { mode: 0o600 });
    const path = join(out, 'report.txt');
    symlinkSync(target, path);
    refused(path, 'report-exists');
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(real ? readFileSync(target, 'utf8') : existsSync(target)).toBe(real ? 'kept' : false);
  });

  it.each([
    ['does not exist', () => join(root, 'missing')],
    [
      'is a file',
      () => {
        writeFileSync(join(root, 'plain'), '');
        return join(root, 'plain');
      },
    ],
    [
      'is a link to a folder of mode 700',
      () => {
        const real = folder('real');
        symlinkSync(real, join(root, 'link'));
        return join(root, 'link');
      },
    ],
  ])('a folder that %s: report-folder', (_name, make) => {
    const dir = make();
    refused(join(dir, 'report.txt'), 'report-folder');
    expect(existsSync(join(realpathSync(root), 'real', 'report.txt'))).toBe(false);
  });

  it.each([0o755, 0o750, 0o770, 0o711, 0o500, 0o1700])('a folder of mode %o: report-folder-mode', (bits) => {
    const out = folder('out');
    chmodSync(out, bits);
    refused(join(out, 'report.txt'), 'report-folder-mode');
    chmodSync(out, 0o700);
    expect(readdirSync(out)).toEqual([]);
  });

  it('a folder inside a git repo, as given: report-in-repo', () => {
    mkdirSync(join(root, 'repo', '.git'), { recursive: true });
    const out = folder('repo', 'deep', 'out');
    refused(join(out, 'report.txt'), 'report-in-repo');
    expect(readdirSync(out)).toEqual([]);
  });

  it('a folder inside a git repo, seen only by its real path: report-in-repo', () => {
    mkdirSync(join(root, 'repo', '.git'), { recursive: true });
    const out = folder('repo', 'deep', 'out');
    // A link outside the repo to a folder inside it: the path as given shows no repo above it.
    symlinkSync(join(root, 'repo', 'deep'), join(root, 'via'));
    const given = join(root, 'via', 'out');
    expect([insideGitRepo(given), insideGitRepo(realpathSync(given))]).toEqual([false, true]);
    refused(join(given, 'report.txt'), 'report-in-repo');
    expect(readdirSync(out)).toEqual([]);
  });

  it('a folder inside a worktree (a .git file, not a folder): report-in-repo', () => {
    folder('worktree');
    writeFileSync(join(root, 'worktree', '.git'), 'gitdir: /nowhere/made-up\n');
    const out = folder('worktree', 'out');
    refused(join(out, 'report.txt'), 'report-in-repo');
    expect(readdirSync(out)).toEqual([]);
  });

  it('a folder inside a bare repo (HEAD, objects and refs): report-in-repo', () => {
    const bare = folder('bare');
    writeFileSync(join(bare, 'HEAD'), 'ref: refs/heads/main\n');
    mkdirSync(join(bare, 'objects'));
    mkdirSync(join(bare, 'refs'));
    const out = folder('bare', 'out');
    refused(join(out, 'report.txt'), 'report-in-repo');
    expect(readdirSync(out)).toEqual([]);
  });
});

describe('a failed write', () => {
  it.each([
    [
      'a write that fails part way',
      () => {
        fake.writesBeforeFailing = 3;
      },
    ],
    [
      'a write that fails at once',
      () => {
        fake.writesBeforeFailing = 0;
      },
    ],
    [
      'a flush to disk that fails',
      () => {
        fake.fsyncFails = true;
      },
    ],
  ])('%s: false, and no file is left behind', (_name, spoil) => {
    const out = folder('out');
    const path = join(out, 'report.txt');
    const made = createReportFile(path);
    if (!made.ok) throw new Error(made.code);
    spoil();
    expect(made.file.write('A report that will not be written in full.\n')).toBe(false);
    expect(readdirSync(out)).toEqual([]);
    expect(made.file.write('again')).toBe(false);
    expect(readdirSync(out)).toEqual([]);
  });

  it('something that is not text: false, and no file is left behind', () => {
    const out = folder('out');
    const made = createReportFile(join(out, 'report.txt'));
    if (!made.ok) throw new Error(made.code);
    expect(made.file.write(42 as unknown as string)).toBe(false);
    expect(readdirSync(out)).toEqual([]);
  });

  it('removes only the file it made: one put in its place is kept', () => {
    const out = folder('out');
    const path = join(out, 'report.txt');
    const made = createReportFile(path);
    if (!made.ok) throw new Error(made.code);
    renameSync(path, join(out, 'moved.txt'));
    writeFileSync(path, 'someone else', { mode: 0o600 });
    fake.writesBeforeFailing = 0;
    expect(made.file.write('text')).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('someone else');
  });
});

describe('the sentences', () => {
  it('hold no path, pass the wording lint and never say "passed"', () => {
    for (const sentence of Object.values(REPORT_FILE_SENTENCES)) {
      expect(lintWording(sentence), sentence).toEqual([]);
      expect(/\bpass(?:ed|es)?\b/i.test(sentence), sentence).toBe(false);
      expect(/\//.test(sentence.replace('(mode 700)', '')), sentence).toBe(false);
    }
  });
});
