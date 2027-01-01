// The folder limit. The seller picks one folder at install; a file is used only if it really sits inside that folder.
// Folders are compared by what they are on the disk (device and file number), not by how they are spelt, so another
// letter case or a link does not get round it. Nothing is opened or listed here, and every refusal is a fixed code.
// Paths are macOS and Linux paths only; anything else is refused.
import { realpathSync, statSync } from 'node:fs';
import { refusedName } from '@dabsproof/core';
import { holdsPrivateFolder, holdsProtectedFolder, isPrivateFile } from './names.js';
import type { ResultKind } from './wording.js';

export type FolderProblem = 'folder-unusable' | 'folder-too-wide' | 'folder-protected';
export type FileProblem =
  | 'not-available'
  | 'env-refused'
  | 'key-refused'
  | 'private-refused'
  | 'linked-refused'
  | 'ending-refused';

/** The path is for reading the file with, never for showing. */
export type FileAnswer = { ok: true; path: string } | { ok: false; problem: FileProblem };
export type FolderChoice =
  | { ok: true; file: (typed: string, kind: ResultKind) => FileAnswer }
  | { ok: false; problem: FolderProblem };

const ENDINGS: Readonly<Record<ResultKind, RegExp>> = Object.freeze({
  manifest: /\.json$/,
  code: /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$/,
});

/** macOS shows the same folders a second time under this one. */
const DATA_VOLUME = '/System/Volumes/Data';

/** The computer's own folders. A project is never in one of these. */
const SYSTEM_FOLDERS = ['/dev', '/etc', '/usr', '/System', '/Library'];

/** Where a path really leads, in the letters the disk has for it. The plain call keeps the letters typed. */
const realPathOf = (path: string): string => realpathSync.native(path);

/** Which folder or file this is on the disk, however it is spelt. */
function identityOf(path: string): string {
  const { dev, ino } = statSync(path, { bigint: true });
  return `${dev}:${ino}`;
}

/** The folder a full path sits in. The top folder sits in itself. */
const parentOf = (path: string): string => path.slice(0, Math.max(1, path.lastIndexOf('/')));

/** This path and every folder above it, as identities. */
function withAllAbove(path: string): string[] {
  const found = [identityOf(path)];
  for (let at = path; at !== '/'; ) {
    at = parentOf(at);
    found.push(identityOf(at));
  }
  return found;
}

/** The real path of a home folder. Throws if it cannot be found, is not a folder, or is the top folder. */
function realHome(home: string): string {
  if (!home.startsWith('/')) throw new Error('not a full path');
  const real = realPathOf(home);
  if (real === '/' || !statSync(real).isDirectory()) throw new Error('not a home folder');
  return real;
}

/** A home folder, by its real path, and every folder above it, by both of its macOS paths. */
function homeAndAbove(real: string): string[] {
  const found = withAllAbove(real);
  try {
    const second = withAllAbove(`${DATA_VOLUME}${real}`);
    if (second[0] === found[0]) found.push(...second);
  } catch {
    // There is no second path to it on this computer.
  }
  return found;
}

/** The system folders that this computer has. Throws if one is there but cannot be looked at. */
function systemFolders(): string[] {
  return SYSTEM_FOLDERS.flatMap((path) => {
    try {
      return [identityOf(realPathOf(path))];
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return [];
      throw error;
    }
  });
}

/** Why a folder that exists may not be chosen, or null. Each list runs from the folder itself up to the top one. */
function folderProblem(real: string, homes: readonly string[]): FolderProblem | null {
  const above = withAllAbove(real);
  const isIn = (folders: readonly string[]) => above.some((folder) => folders.includes(folder));
  if (homes.flatMap(homeAndAbove).includes(above[0] ?? '')) return 'folder-too-wide';
  const names = real.split('/');
  if (holdsProtectedFolder(names) || holdsPrivateFolder(names.slice(-1))) return 'folder-protected';
  if (isIn(systemFolders())) return 'folder-protected';
  // In the folder that holds home, but not in any home: another person's folder, or one that everyone shares.
  const beside = isIn(homes.map((home) => identityOf(parentOf(home)))) && !isIn(homes.map(identityOf));
  return beside ? 'folder-protected' : null;
}

/** The part of a real path that comes after the folder with this identity, or null if the path is not inside it. */
function partInside(real: string, identity: string): string | null {
  for (let at = parentOf(real); ; at = parentOf(at)) {
    if (identityOf(at) === identity) return real.slice(at.length);
    if (at === '/') return null;
  }
}

/** Why a path is refused by its names alone, or null. inside is the part of it known to be in the chosen folder. */
function nameProblem(path: string, inside: string): FileProblem | null {
  const problem = refusedName(path);
  if (problem !== null) return problem;
  const names = path.split(/[\\/]/);
  const file = names.pop() ?? '';
  const folders = inside.split(/[\\/]/).slice(0, -1);
  return holdsProtectedFolder(names) || holdsPrivateFolder(folders) || isPrivateFile(file) ? 'private-refused' : null;
}

/** The chosen folder: as it was typed, where it really is, and which folder it is on the disk. */
interface Chosen {
  typed: string;
  real: string;
  identity: string;
}

function fileIn(folder: Chosen, typed: string, kind: ResultKind): FileAnswer {
  const refuse = (problem: FileProblem): FileAnswer => ({ ok: false, problem });
  try {
    // First what the typed path alone shows, so these answers say nothing about what is on the disk.
    if (typed.split(/[\\/]/).includes('..')) return refuse('not-available');
    const start = [folder.typed, folder.real].find((f) => typed.startsWith(`${f}/`));
    const typedInside = start !== undefined ? typed.slice(start.length) : typed.startsWith('/') ? '' : typed;
    const typedName = nameProblem(typed, typedInside);
    if (typedName !== null) return refuse(typedName);
    if (!ENDINGS[kind].test(typed)) return refuse('ending-refused');

    // Then where it really is, before anything about it is said.
    const real = realPathOf(typed.startsWith('/') ? typed : `${folder.real}/${typed}`);
    const inside = partInside(real, folder.identity);
    if (inside === null) return refuse('not-available');
    const realName = nameProblem(real, inside);
    if (realName !== null) return refuse(realName);
    if (!ENDINGS[kind].test(real)) return refuse('ending-refused');
    const info = statSync(real);
    if (!info.isFile()) return refuse('not-available');
    // Its other name could be outside the folder, and nothing here can tell.
    if (info.nlink > 1) return refuse('linked-refused');
    return { ok: true, path: real };
  } catch {
    return refuse('not-available');
  }
}

/**
 * Takes the folder the seller picked. homes is every path known for the seller's home folder, and at least one is
 * needed: without it, home cannot be refused, so no folder is accepted. One that cannot be used refuses them all.
 */
export function chooseFolder(folder: string, homes: readonly string[]): FolderChoice {
  try {
    if (!folder.startsWith('/') || homes.length === 0) return { ok: false, problem: 'folder-unusable' };
    const real = realPathOf(folder);
    if (!statSync(real).isDirectory()) return { ok: false, problem: 'folder-unusable' };
    const problem = folderProblem(real, homes.map(realHome));
    if (problem !== null) return { ok: false, problem };
    const chosen = { typed: folder, real, identity: identityOf(real) };
    return { ok: true, file: (typed, kind) => fileIn(chosen, typed, kind) };
  } catch {
    return { ok: false, problem: 'folder-unusable' };
  }
}
