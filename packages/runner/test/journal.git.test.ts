// The journal folder must lie outside every git repo or worktree, as the evidence bundle's folder must. Every
// repo here is made by hand in a temporary folder (a .git folder, a .git file as a worktree has, or HEAD,
// objects and refs together), and only that temporary folder is removed afterwards. The one exception is the
// repo this code lives in, which is only looked at: the check refuses it before any file is opened, and the
// test checks that no journal file appeared there.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { insideGitRepo } from '../src/git-folder.js';
import { acknowledgeUnfinished, JOURNAL_FILE_NAME, openJournal } from '../src/journal.js';

const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
const RUN = 'run-a';

/** A temp root outside every repo, and a stand-in repo root that is not above anything used here. */
function withTemp(fn: (t: { root: string; elsewhere: string }) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'journal-git-test-')));
  try {
    expect(insideGitRepo(root)).toBe(false);
    fn({ root, elsewhere: join(root, 'not-a-parent') });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
/** Makes a folder of mode 0700, with any folders above it. */
function folder(path: string): string {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o700);
  return path;
}
const reasonOf = (r: { ok: boolean; reason?: string }) => (r.ok ? 'ok' : r.reason);
const refusedHere = (dir: string, repoRoot: string) => {
  expect(reasonOf(openJournal({ dir, repoRoot, run: RUN }))).toBe('journal-in-repo');
  expect(existsSync(join(dir, JOURNAL_FILE_NAME))).toBe(false);
};

describe('journal: the folder must be outside every git repo', () => {
  it('a folder inside this repo is journal-in-repo even when another repo root is given, and nothing is made', () => {
    withTemp(({ elsewhere }) => {
      refusedHere(REPO, elsewhere);
      refusedHere(join(REPO, 'packages', 'runner'), elsewhere);
    });
  });

  it('a folder inside a hand-made .git folder (HEAD, objects and refs, with no .git above) is journal-in-repo', () => {
    withTemp(({ root, elsewhere }) => {
      const inner = folder(join(root, 'bare.git'));
      writeFileSync(join(inner, 'HEAD'), 'ref: refs/heads/main\n');
      mkdirSync(join(inner, 'objects'));
      mkdirSync(join(inner, 'refs'));
      refusedHere(folder(join(inner, 'journal')), elsewhere);
    });
  });

  it('a folder inside a worktree (a folder with a .git file) is journal-in-repo', () => {
    withTemp(({ root, elsewhere }) => {
      const worktree = folder(join(root, 'worktree'));
      writeFileSync(join(worktree, '.git'), 'gitdir: /nowhere/worktrees/a\n');
      refusedHere(folder(join(worktree, 'state')), elsewhere);
    });
  });

  it('a folder deep inside another hand-made repo (a .git folder above it) is journal-in-repo', () => {
    withTemp(({ root, elsewhere }) => {
      const other = folder(join(root, 'other'));
      mkdirSync(join(other, '.git'));
      refusedHere(folder(join(other, 'a', 'b', 'state')), elsewhere);
    });
  });

  it('a folder reached through a link higher up that leads into a repo is journal-in-repo', () => {
    withTemp(({ root, elsewhere }) => {
      const other = folder(join(root, 'other'));
      mkdirSync(join(other, '.git'));
      const sub = folder(join(other, 'sub'));
      folder(join(sub, 'state'));
      const plain = folder(join(root, 'plain'));
      symlinkSync(sub, join(plain, 'link'));
      const viaLink = join(plain, 'link', 'state');
      // The path as given shows no repo; only its real path does.
      expect(insideGitRepo(viaLink)).toBe(false);
      refusedHere(viaLink, elsewhere);
    });
  });

  it('acknowledging is refused in the same way', () => {
    withTemp(({ root, elsewhere }) => {
      const other = folder(join(root, 'other'));
      mkdirSync(join(other, '.git'));
      const dir = folder(join(other, 'state'));
      expect(reasonOf(acknowledgeUnfinished({ dir, repoRoot: elsewhere, clock: () => 0 }))).toBe('journal-in-repo');
      expect(existsSync(join(dir, JOURNAL_FILE_NAME))).toBe(false);
    });
  });

  it('a plain folder outside every repo still opens', () => {
    withTemp(({ root, elsewhere }) => {
      const dir = folder(join(root, 'state'));
      const r = openJournal({ dir, repoRoot: elsewhere, run: RUN });
      expect(reasonOf(r)).toBe('ok');
      if (r.ok) r.journal.close();
      expect(existsSync(join(dir, JOURNAL_FILE_NAME))).toBe(true);
    });
  });
});
