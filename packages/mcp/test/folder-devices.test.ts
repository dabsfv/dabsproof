// Two disks can each have a folder with the same number, and a path under the second macOS folder can lead somewhere
// else. Neither can be set up on every computer, so here the file module's answer is changed for the paths in `seen`.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { chooseFolder } from '../src/folder.js';

const { seen } = vi.hoisted(() => ({ seen: [] as ((path: string) => object | null)[] }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    statSync: (path: string, options?: object) => {
      for (const change of seen) {
        const changed = change(String(path));
        if (changed !== null) return changed;
      }
      return fs.statSync(path, options);
    },
  };
});

let root = '';
let home = '';
let shop = '';
let away = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'folder-devices-')));
  home = join(root, 'people', 'someone');
  shop = join(home, 'shop');
  away = join(root, 'other-disk');
  for (const folder of [shop, away, join(home, 'second')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(away, 'a.ts'), 'made up\n');
  symlinkSync(join(away, 'a.ts'), join(shop, 'a.ts'));
});
beforeEach(() => {
  seen.length = 0;
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

it('tells two folders with the same number on two disks apart', () => {
  const { dev, ino } = statSync(shop, { bigint: true });
  const twin = Object.assign(statSync(away, { bigint: true }), { dev: dev + 1n, ino });
  seen.push((path) => (path === away ? twin : null));
  const choice = chooseFolder(shop, [home]);
  expect(choice.ok && choice.file('a.ts', 'code')).toEqual({ ok: false, problem: 'not-available' });
});

it('uses the second macOS path to home only if it leads to the same folder', () => {
  const second = join(home, 'second');
  const other = statSync(second, { bigint: true });
  seen.push((path) => (path.startsWith('/System/Volumes/Data') ? other : null));
  expect(chooseFolder(second, [home]).ok).toBe(true);
});
