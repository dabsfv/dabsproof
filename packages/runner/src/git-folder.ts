// Whether a folder lies in a git repository, for the files and folders the runner writes to. It looks at names
// on disk only, with lstat: it never reads, makes or changes anything, and never follows a link at the end of a
// name. A caller that must see through a link higher up asks again with the folder's real path.
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';

const exists = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * True if this folder, or any folder above it, is a git repo, a worktree or the inside of one: it holds a .git
 * entry (a folder, or the file a worktree has), or it holds HEAD, objects and refs together (the inside of a .git
 * folder, or a bare repo).
 */
export function insideGitRepo(folder: string): boolean {
  for (let at = folder; ; at = dirname(at)) {
    if (exists(join(at, '.git'))) return true;
    if (['HEAD', 'objects', 'refs'].every((name) => exists(join(at, name)))) return true;
    if (dirname(at) === at) return false;
  }
}
