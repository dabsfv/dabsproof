// The folder limit, on made-up folders under the system temp folder. The home folder here is made up too: no test
// asks for, lists or reads the real one.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chooseFolder, type FileAnswer } from '../src/folder.js';
import type { ResultKind } from '../src/wording.js';
import { makeKeys, printed, shows } from './helpers.js';

const DATA_VOLUME = '/System/Volumes/Data';
const TOO_WIDE = { ok: false, problem: 'folder-too-wide' };
const UNUSABLE = { ok: false, problem: 'folder-unusable' };
const PROTECTED = { ok: false, problem: 'folder-protected' };
const NOT_AVAILABLE = { ok: false, problem: 'not-available' };
const PRIVATE = { ok: false, problem: 'private-refused' };
const WRONG_ENDING = { ok: false, problem: 'ending-refused' };

/** Names that are refused for a folder wherever it is, and names refused only at or inside the chosen folder. */
const ANYWHERE = [
  '.env',
  '.ssh',
  '.aws',
  '.gnupg',
  '.docker',
  'keystore',
  'keystores',
  'wallets',
  'secrets',
  'private-keys',
];
const ONLY_INSIDE = ['private'];
/** A sharp s read as two letters, a zero-width space and a soft hyphen. */
const ODD_FOLDERS = ['.\u00dfh', 'wal\u200blets', 'key\u00adstore'];

let root = '';
let home = '';
let shop = '';

const put = (...path: string[]): string => {
  const file = join(...path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'made up\n');
  return file;
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'folder-limit-')));
  home = join(root, 'people', 'someone');
  shop = join(home, 'shop');
  mkdirSync(join(shop, 'src'), { recursive: true });
  mkdirSync(join(shop, 'folder.ts'));
  mkdirSync(join(home, 'shop-two'));
  put(shop, 'routes.json');
  put(shop, 'src', 'server.ts');
  put(home, 'outside.ts');
  put(home, 'shop-two', 'near.ts');
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const ask = (typed: string, kind: ResultKind = 'code'): FileAnswer => {
  const choice = chooseFolder(shop, [home]);
  if (!choice.ok) throw new Error(choice.problem);
  return choice.file(typed, kind);
};

describe('the folder', () => {
  it('takes a project folder, and refuses one that is missing, not a folder or not a full path', () => {
    expect(chooseFolder(shop, [home]).ok).toBe(true);
    for (const folder of [join(home, 'none'), join(shop, 'routes.json'), 'shop', '.', '', '~/shop', `${shop}\0`]) {
      expect(chooseFolder(folder, [home])).toEqual(UNUSABLE);
    }
  });

  it('refuses home, by its own path, by a link to it, and with any of several homes given', () => {
    const toHome = join(root, 'to-home');
    symlinkSync(home, toHome);
    for (const folder of [home, `${home}/`, `${shop}/..`, toHome]) {
      expect(chooseFolder(folder, [home]), folder).toEqual(TOO_WIDE);
    }
    expect(chooseFolder(home, [shop, home])).toEqual(TOO_WIDE);
    expect(chooseFolder(home, [toHome])).toEqual(TOO_WIDE);
  });

  it('refuses every folder above home, up to the top one', () => {
    for (const folder of [join(root, 'people'), root, tmpdir(), '/']) {
      expect(chooseFolder(folder, [home]), folder).toEqual(TOO_WIDE);
    }
  });

  it('refuses home and a folder above it in a different letter case', () => {
    for (const folder of [join(root, 'people', 'SomeOne'), join(root, 'PEOPLE')]) {
      // Where letter case matters to the disk, this is a folder that does not exist.
      expect(chooseFolder(folder, [home]), folder).toEqual(existsSync(folder) ? TOO_WIDE : UNUSABLE);
    }
  });

  it.skipIf(!existsSync(DATA_VOLUME))('refuses home and the folders above it by their second macOS path', () => {
    for (const folder of [
      `${DATA_VOLUME}${home}`,
      `${DATA_VOLUME}${root}`,
      DATA_VOLUME,
      '/System/Volumes',
      '/System',
    ]) {
      expect(chooseFolder(folder, [home]), folder).toEqual(TOO_WIDE);
    }
  });

  it('accepts no folder when home is not given or cannot be found, or is the top folder or not a folder', () => {
    const toTop = join(root, 'to-top');
    symlinkSync('/', toTop);
    const file = join(shop, 'routes.json');
    for (const homes of [
      [],
      [''],
      ['.'],
      ['someone'],
      [join(root, 'none')],
      ['/'],
      ['//'],
      [toTop],
      [file],
      ['/dev/null'],
    ]) {
      expect(chooseFolder(shop, homes), homes.join()).toEqual(UNUSABLE);
      if (homes.length > 0) expect(chooseFolder(shop, [home, ...homes]), homes.join()).toEqual(UNUSABLE);
    }
  });

  it('follows a home given as a link to where it really is', () => {
    const elsewhere = join(root, 'links', 'deeper');
    mkdirSync(elsewhere, { recursive: true });
    symlinkSync(home, join(elsewhere, 'my-home'));
    const homes = [join(elsewhere, 'my-home')];
    for (const folder of [home, join(root, 'people')]) expect(chooseFolder(folder, homes), folder).toEqual(TOO_WIDE);
    expect(chooseFolder(shop, homes).ok).toBe(true);
  });

  it('refuses a folder beside home and anything in it, but not one inside another home that was given', () => {
    const beside = join(root, 'people', 'other');
    mkdirSync(join(beside, 'project'), { recursive: true });
    symlinkSync(join(beside, 'project'), join(shop, 'theirs'));
    for (const folder of [beside, join(beside, 'project'), join(shop, 'theirs')]) {
      expect(chooseFolder(folder, [home]), folder).toEqual(PROTECTED);
    }
    expect(chooseFolder(join(beside, 'project'), [home, beside]).ok).toBe(true);
    expect(chooseFolder(beside, [home, beside])).toEqual(TOO_WIDE);
  });

  it("refuses the computer's own folders and anything in them, typed or behind a link", () => {
    const own = ['/dev', '/etc', '/usr', '/usr/bin', '/System', '/System/Library', '/Library', '/Library/Fonts'];
    const here = own.filter((folder) => existsSync(folder));
    expect(here.length).toBeGreaterThanOrEqual(4);
    for (const [i, folder] of here.entries()) {
      const link = join(shop, `own-${i}`);
      symlinkSync(folder, link);
      // On a Mac, home is also found under /System, so that one is refused as a folder above home.
      const answer = folder === '/System' ? TOO_WIDE : PROTECTED;
      for (const typed of [folder, link]) expect(chooseFolder(typed, [home]), typed).toEqual(answer);
    }
  });

  it('refuses a folder with a protected name anywhere in its real path', () => {
    for (const [i, name] of [...ANYWHERE, ...ODD_FOLDERS, '.SSH', 'Wallets', 'key\u017ftore'].entries()) {
      const folder = join(root, 'named', name, 'work');
      mkdirSync(folder, { recursive: true });
      const link = join(root, 'named', `link-${i}`);
      symlinkSync(folder, link);
      for (const typed of [folder, join(folder, '..'), link]) {
        expect(chooseFolder(typed, [home]), typed).toEqual(PROTECTED);
      }
    }
  });

  it('refuses a folder named private itself, but not a folder further down', () => {
    for (const name of [...ONLY_INSIDE, 'Private']) {
      const folder = join(root, 'named', name);
      put(folder, 'work', 'a.ts');
      expect(chooseFolder(folder, [home]), name).toEqual(PROTECTED);
      const further = chooseFolder(join(folder, 'work'), [home]);
      expect(further.ok && further.file('a.ts', 'code').ok, name).toBe(true);
      expect(further.ok && further.file(join(folder, 'work', 'a.ts'), 'code').ok, name).toBe(true);
    }
  });
});

describe('a file', () => {
  it('is found inside the folder by a short or a full path, and through a link that stays inside', () => {
    const server = join(shop, 'src', 'server.ts');
    symlinkSync(server, join(shop, 'inside.ts'));
    for (const typed of ['src/server.ts', './src/server.ts', server, 'inside.ts']) {
      expect(ask(typed), typed).toEqual({ ok: true, path: server });
    }
    expect(ask('routes.json', 'manifest')).toEqual({ ok: true, path: join(shop, 'routes.json') });
  });

  it('gives one identical answer for a missing file, an outside one and a folder', () => {
    const cases = {
      missing: 'src/none.ts',
      'missing, full path': join(shop, 'none.ts'),
      'missing and outside': join(home, 'none.ts'),
      outside: join(home, 'outside.ts'),
      'outside, in a folder whose name starts the same': join(home, 'shop-two', 'near.ts'),
      'a folder': 'folder.ts',
      'a broken path': 'src/\0.ts',
    };
    for (const [name, typed] of Object.entries(cases)) expect(ask(typed), name).toEqual(NOT_AVAILABLE);
  });

  it('is refused through a link that leads outside, whether the link is the file or a folder', () => {
    symlinkSync(join(home, 'outside.ts'), join(shop, 'link.ts'));
    symlinkSync(join(home, 'shop-two'), join(shop, 'linked'));
    symlinkSync(join(home, 'none.ts'), join(shop, 'nowhere.ts'));
    for (const typed of ['link.ts', 'linked/near.ts', 'nowhere.ts']) expect(ask(typed), typed).toEqual(NOT_AVAILABLE);
  });

  it('is refused if its path holds "..", even when it would end up inside', () => {
    for (const typed of ['../outside.ts', 'src/../src/server.ts', `${shop}/../shop/src/server.ts`, 'src\\..\\a.ts']) {
      expect(ask(typed), typed).toEqual(NOT_AVAILABLE);
    }
  });

  it('is refused with an env or key name, typed or behind a link, whether or not it exists', () => {
    const env = { ok: false, problem: 'env-refused' };
    const key = { ok: false, problem: 'key-refused' };
    put(shop, '.env.json');
    put(shop, 'my-keystore.json');
    symlinkSync(join(shop, '.env.json'), join(shop, 'settings.json'));
    symlinkSync(join(shop, 'my-keystore.json'), join(shop, 'store.json'));
    for (const typed of ['.env.json', '.ENV.json', '.env', 'src/.env.local', 'prod.env', 'settings.json']) {
      expect(ask(typed, 'manifest'), typed).toEqual(env);
    }
    for (const typed of ['my-keystore.json', 'id_rsa', 'server.pem', 'server.key', 'store.json']) {
      expect(ask(typed, 'manifest'), typed).toEqual(key);
    }
  });

  it('is refused when an unusual letter in its name makes the disk find a file with a protected name', () => {
    put(shop, 'odd', 'my-keystore.json');
    put(shop, 'odd', 'id_rsa.json');
    put(shop, 'odd', 'my-secrets.json');
    // A long s, and two joined forms of "st". A Mac disk takes these as the same names; on Linux they are other names.
    const odd = [
      'my-key\u017ftore.json',
      'my-key\ufb05ore.json',
      'my-key\ufb06ore.json',
      'id_r\u017fa.json',
      'my-\u017fecrets.json',
    ];
    for (const [i, name] of odd.entries()) {
      symlinkSync(join(shop, 'odd', name), join(shop, 'odd', `plain-${i}.json`));
      for (const typed of [`odd/${name}`, join(shop, 'odd', name), `odd/plain-${i}.json`]) {
        expect(ask(typed, 'manifest').ok, `spelling ${i + 1}`).toBe(false);
      }
    }
  });

  it('is given by the path the disk has for it, not by the letters typed', () => {
    const typed = join('SRC', 'Server.ts');
    const found = existsSync(join(shop, typed));
    expect(ask(typed)).toEqual(found ? { ok: true, path: join(shop, 'src', 'server.ts') } : NOT_AVAILABLE);
  });

  it('is refused in a folder with a protected name, typed or behind a link, whether or not it exists', () => {
    const odd = [...ODD_FOLDERS, '.Aws', 'PRIVATE', '\u017fecrets'];
    for (const [i, name] of [...ANYWHERE, ...ONLY_INSIDE, ...odd].entries()) {
      put(shop, 'kept', name, 'deeper', 'a.ts');
      symlinkSync(join(shop, 'kept', name), join(shop, `kept-${i}`));
      const inside = ['deeper/a.ts', 'deeper/none.ts', 'none.ts'].map((f) => `kept/${name}/${f}`);
      for (const typed of [...inside, ...inside.map((f) => join(shop, f)), `kept-${i}/deeper/a.ts`]) {
        expect(ask(typed), typed).toEqual(PRIVATE);
      }
    }
    // The name of a folder must be the whole word.
    for (const name of ['private-beta', 'walletsmith', 'env']) {
      expect(ask(put(shop, 'kept', name, 'a.ts')).ok, name).toBe(true);
    }
  });

  it('is refused with a name that suggests private values, unless it is source code', () => {
    const words = [
      'wallet',
      'my-Wallets-2',
      'mnemonic',
      'credentials',
      'secrets',
      'keystore-old',
      'x.id_rsa',
      'my-id_ed25519',
      'secret',
      'client-Secret-2',
      'wal\u200blet',
    ];
    const joined = [
      'private-key',
      'private_key',
      'privateKey',
      'private.key',
      'private key',
      'private--key',
      'seed phrase',
      'seed-phrase',
      'seed_phrase',
      'seedPhrase',
      'my.seed--phrase.old',
    ];
    for (const [i, word] of [...words, ...joined].entries()) {
      put(shop, 'words', `${word}.json`);
      symlinkSync(join(shop, 'words', `${word}.json`), join(shop, 'words', `plain-${i}.json`));
      for (const typed of [`words/${word}.json`, `words/plain-${i}.json`, `words/none/${word}.json`]) {
        expect(ask(typed, 'manifest').ok, typed).toBe(false);
      }
      for (const ending of ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs']) {
        expect(ask(put(shop, 'words', `${word}.${ending}`)).ok, `${word}.${ending}`).toBe(true);
      }
      // These two endings are read as code, but are not on the list of endings that may have such a name.
      for (const ending of ['mts', 'cts']) {
        expect(ask(put(shop, 'words', `${word}.${ending}`)), `${word}.${ending}`).toEqual(PRIVATE);
      }
    }
    for (const name of [
      'server.key.json',
      'server.pem.json',
      'app.env.json',
      'shop.authorisation.json',
      'SHOP.Authorisation.json',
    ]) {
      put(shop, 'words', name);
      expect(ask(`words/${name}`, 'manifest'), name).toEqual(PRIVATE);
    }
    // These hold part of a word on the list, or are ordinary names.
    for (const name of [
      'keys.json',
      'environment.json',
      'authorisation.json',
      'private.json',
      'routes.json',
      'seed.json',
      'pem.json',
    ]) {
      expect(ask(put(shop, 'words', name), 'manifest').ok, name).toBe(true);
    }
  });

  it('is refused when an accent mark is joined to the last letter of a word that suggests private values', () => {
    const names = [
      'wallet\u0323.json',
      'mnemonic\u0301.json',
      'secret\u0323.json',
      'seed phrase\u0301.json',
      'private-key\u0301.json',
      'credentials\u0301.json',
      'x.id_rsa\u0301.json',
    ];
    for (const name of names) put(shop, 'accents', name);
    expect(names.filter((name) => ask(`accents/${name}`, 'manifest').ok)).toEqual([]);
  });

  it('gives an outside file the same answer whatever its name or ending is', () => {
    const outside = [put(home, 'my-keystore.json'), put(home, 'notes.txt'), put(home, 'wallets', 'b.json')];
    for (const [i, file] of outside.entries()) {
      symlinkSync(file, join(shop, `away-${i}.json`));
      expect(ask(`away-${i}.json`, 'manifest'), file).toEqual(NOT_AVAILABLE);
    }
  });

  it('is refused if it is a pipe or has a second name on the disk', () => {
    execFileSync('mkfifo', [join(shop, 'pipe.ts')]);
    expect(ask('pipe.ts')).toEqual(NOT_AVAILABLE);
    linkSync(join(home, 'outside.ts'), join(shop, 'second.ts'));
    try {
      expect(ask('second.ts')).toEqual({ ok: false, problem: 'linked-refused' });
    } finally {
      rmSync(join(shop, 'second.ts'));
    }
  });

  it('is refused if ".." is in its path between backslashes, even when a file of that whole name exists', () => {
    const typed = 'src\\..\\whole.ts';
    put(shop, typed);
    expect(ask(typed)).toEqual(NOT_AVAILABLE);
  });

  it('is looked for in the folder that was chosen, not in another one that takes its place', () => {
    const folder = join(home, 'swapped');
    put(folder, 'a.ts');
    const choice = chooseFolder(folder, [home]);
    renameSync(folder, join(home, 'moved'));
    put(folder, 'a.ts');
    expect(choice.ok && choice.file('a.ts', 'code')).toEqual(NOT_AVAILABLE);
    const moved = join(home, 'moved', 'a.ts');
    expect(choice.ok && choice.file(moved, 'code')).toEqual({ ok: true, path: moved });
  });

  it('is refused with a wrong ending, typed or behind a link', () => {
    const wrong = WRONG_ENDING;
    put(shop, 'notes.txt');
    put(shop, 'loud.TS');
    put(shop, 'loud.JSON');
    symlinkSync(join(shop, 'notes.txt'), join(shop, 'notes.ts'));
    for (const typed of ['notes.txt', 'notes.ts', 'routes.json', 'src', 'server.ts.bak', '', 'none.py', 'loud.TS']) {
      expect(ask(typed), typed).toEqual(wrong);
    }
    for (const typed of ['src/server.ts', 'notes.txt', 'loud.JSON']) {
      expect(ask(typed, 'manifest'), typed).toEqual(wrong);
    }
    for (const ending of ['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx']) {
      expect(ask(put(shop, `made.${ending}`)).ok, ending).toBe(true);
    }
  });

  it('never repeats the path it was given, or the folder, in a refusal', () => {
    for (const value of Object.values(makeKeys())) {
      expect(shows(printed(ask(`${value}.ts`)), value)).toBe(false);
      expect(shows(printed(chooseFolder(`${shop}/${value}`, [home])), value)).toBe(false);
    }
    expect(printed(chooseFolder(shop, [home]))).not.toContain(shop);
  });
});
