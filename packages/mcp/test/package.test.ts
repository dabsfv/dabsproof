// What this package promises, pinned: it is private, has no command, has an exact dependency list, and holds no
// code that could use the network, start a program or a worker, or write a file.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const OWN = fileURLToPath(new URL('../', import.meta.url));
const PACKAGES = fileURLToPath(new URL('../../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(OWN, 'package.json'), 'utf8'));

/** The only packages it may import. The one Node module it may use is the file module, for the calls below only. */
const ALLOWED_IMPORTS = ['@dabsproof/brand', '@dabsproof/core', '@dabsproof/registry', '@modelcontextprotocol/server'];

/** The only calls it may take from the file module, by name: where a path really leads, and what is there. */
const READING_CALLS = ['realpathSync', 'statSync'];
/** A plain import of named calls from the file module. Any other way of naming that module is refused. */
const FILE_IMPORT = /\bimport\s*\{([^{}]*)\}\s*from\s*['"]node:fs['"]/g;
const FILE_MODULE = /['"`](?:node:)?fs(?:\/[^'"`]*)?['"`]/g;

/** Modules that reach the network, start a program or a worker, or run text as code. */
const BANNED_MODULE =
  /['"`](?:node:)?(?:http|https|http2|net|tls|dgram|dns|child_process|cluster|worker_threads|inspector|repl|vm|wasi|undici|ws)(?:\/[^'"`]*)?['"`]/;

/** Calls that change files, by names that are not also ordinary words. */
const FILE_WRITE =
  /\b(?:writeFile|appendFile|createWriteStream|writeSync|writev|mkdir|mkdtemp|rmdir|unlink|copyFile|symlink|truncate|ftruncate|l?chmod|fchmod|l?chown|fchown|[lf]?utimes)(?:Sync)?\b|\b(?:rm|cp|link|rename)(?:Sync)?\s*\(/;

/** Rules for this package's own code, one code per rule. Comments are not skipped, so nothing can hide in one. */
const OWN_RULES: Record<string, RegExp> = {
  'banned-module': BANNED_MODULE,
  'network-call': /\b(?:fetch|WebSocket|WebSocketStream|EventSource|XMLHttpRequest|sendBeacon)\b/,
  'process-or-worker':
    /\b(?:spawn|execFile)(?:Sync)?\b|\bexecSync\b|(?<!\.)\bexec\s*\(|\bfork\s*\(|\b(?:Shared)?Worker\b/,
  'file-write': FILE_WRITE,
  'file-open': /\bopen(?:Sync)?\s*\(/,
  // It opens any path it is given, and does not look at where a link leads.
  'core-manifest-reader': /\bloadManifest\b/,
  'loads-by-name':
    /\bimport\s*\(|\brequire\b|\bcreateRequire\b|\bgetBuiltinModule\b|\beval\b|\bFunction\s*\(|\bglobalThis\b|\bprocess\s*\.\s*(?:binding|dlopen)\b/,
};

/** The rules a source text breaks, empty if none. A file of its own must be named by a path that only goes down. */
function problemsIn(source: string): string[] {
  const problems = Object.entries(OWN_RULES)
    .filter(([, rule]) => rule.test(source))
    .map(([code]) => code);
  const imports = [...source.matchAll(/\b(?:from|import)\s*['"]([^'"]*)['"]/g)].map((m) => m[1] ?? '');
  const calls = [...source.matchAll(FILE_IMPORT)].map((m) => (m[1] ?? '').split(',').map((c) => c.trim()));
  const readsOnly =
    (source.match(FILE_MODULE) ?? []).length === calls.length &&
    calls.flat().every((c) => c === '' || READING_CALLS.includes(c));
  if (!readsOnly) problems.push('file-call-not-allowed');
  const known = (name: string) =>
    ALLOWED_IMPORTS.includes(name) ||
    (name === 'node:fs' && readsOnly) ||
    (name.startsWith('./') && !name.includes('..'));
  if (!imports.every(known)) problems.push('import-not-allowed');
  return problems;
}

const filesIn = (dir: string, ending: string) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith(ending))
    .map((f) => join(dir, f));

describe('the package file', () => {
  it('is private and has no command, no install script and no field that is not listed here', () => {
    expect(pkg.private).toBe(true);
    expect('bin' in pkg).toBe(false);
    expect(Object.keys(pkg).sort()).toEqual([
      'dependencies',
      'exports',
      'files',
      'name',
      'private',
      'scripts',
      'type',
      'version',
    ]);
    expect(Object.keys(pkg.scripts).sort()).toEqual(['build', 'test', 'typecheck']);
  });

  it('depends only on these packages, at these versions, and the approved version is the one installed', () => {
    expect(pkg.dependencies).toEqual({
      '@dabsproof/brand': 'workspace:*',
      '@dabsproof/core': 'workspace:*',
      '@dabsproof/registry': 'workspace:*',
      '@modelcontextprotocol/server': '2.6.0',
    });
    const installed = readFileSync(join(OWN, 'node_modules/@modelcontextprotocol/server/package.json'), 'utf8');
    expect(JSON.parse(installed).version).toBe('2.6.0');
  });
});

describe('the code', () => {
  it('its source and its built file import only the allowed packages, and use no network, program, worker or file-writing call', () => {
    const source = filesIn(join(OWN, 'src'), '');
    expect(source.length).toBeGreaterThan(0);
    // turbo.json builds the package before this test, so the built file is there and is today's.
    const built = filesIn(join(OWN, 'dist'), '.js');
    expect(built).toEqual([join(OWN, 'dist/index.js')]);
    for (const f of [...source, ...built]) expect(problemsIn(readFileSync(f, 'utf8')), f).toEqual([]);
  });

  it('the scan above catches each kind of call, and lets the allowed imports through', () => {
    const CAUGHT: [string, string[]][] = [
      ["import { get } from 'node:https';", ['banned-module', 'import-not-allowed']],
      ["import { lookup } from 'dns/promises';", ['banned-module', 'import-not-allowed']],
      ["await fetch('x');", ['network-call']],
      ["new WebSocket('x');", ['network-call']],
      ["import { execFile } from 'node:child_process';", ['banned-module', 'process-or-worker', 'import-not-allowed']],
      ["spawnSync('x');", ['process-or-worker']],
      ["new Worker('x');", ['process-or-worker']],
      ["import { writeFileSync } from 'node:fs';", ['file-write', 'file-call-not-allowed', 'import-not-allowed']],
      ["import { statSync, readdirSync } from 'node:fs';", ['file-call-not-allowed', 'import-not-allowed']],
      ["import { readFileSync } from 'node:fs';", ['file-call-not-allowed', 'import-not-allowed']],
      ["import { statSync as s } from 'node:fs';", ['file-call-not-allowed', 'import-not-allowed']],
      ["import * as fs from 'node:fs';", ['file-call-not-allowed', 'import-not-allowed']],
      ["import fs from 'fs';", ['file-call-not-allowed', 'import-not-allowed']],
      ["import { stat } from 'node:fs/promises';", ['file-call-not-allowed', 'import-not-allowed']],
      ["export * from 'node:fs';", ['file-call-not-allowed', 'import-not-allowed']],
      ["fs.rmSync('x');", ['file-write']],
      ["fs.openSync('x', 'w');", ['file-open']],
      ["await import('x');", ['loads-by-name']],
      ["process.getBuiltinModule('x');", ['loads-by-name']],
      ["import { loadManifest } from '@dabsproof/core';", ['core-manifest-reader']],
      ["import { type Manifest, loadManifest as read } from '@dabsproof/core';", ['core-manifest-reader']],
      ["import * as core from '@dabsproof/core'; core.loadManifest('x');", ['core-manifest-reader']],
      ["export * from 'left-pad';", ['import-not-allowed']],
      ["import '../../other/src/index.js';", ['import-not-allowed']],
    ];
    for (const [text, codes] of CAUGHT) expect(problemsIn(text), text).toEqual(codes);
    const fine = ALLOWED_IMPORTS.map((name) => `import { x } from '${name}';`).join('\n');
    expect(
      problemsIn(
        `${fine}\nimport { y } from './y.js';\nimport { ${READING_CALLS.join(', ')} } from 'node:fs';\n/a/.exec('a');\n`,
      ),
    ).toEqual([]);
  });

  it('the workspace packages it uses name no network, program or worker module, and take only reading calls from the file module', () => {
    const taken = new Set<string>();
    // evm is here because core uses it.
    for (const name of ['brand', 'core', 'evm', 'registry']) {
      const files = filesIn(join(PACKAGES, name, 'src'), '.ts');
      expect(files.length, name).toBeGreaterThan(0);
      for (const f of files) {
        const text = readFileSync(f, 'utf8');
        expect(BANNED_MODULE.test(text), f).toBe(false);
        // Each mention of the file module is a plain import of named calls, so the names below are all of them.
        const named = [...text.matchAll(/^import \{([^}]*)\} from 'node:fs';$/gm)].map((m) => m[1] ?? '');
        expect(text.match(/['"`](?:node:)?fs(?:\/[^'"`]*)?['"`]/g) ?? [], f).toHaveLength(named.length);
        for (const call of named.join(',').split(',')) if (call.trim() !== '') taken.add(call.trim());
      }
    }
    expect([...taken].sort()).toEqual([
      'closeSync',
      'fstatSync',
      'openSync',
      'readFileSync',
      'readSync',
      'realpathSync',
      'statSync',
    ]);
  });
});
