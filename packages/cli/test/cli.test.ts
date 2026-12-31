import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { brand } from '@dabsproof/brand';
import { analyse, buildStaticReportDocument, loadManifest, renderHtml } from '@dabsproof/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from '../src/index.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const spawn = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: 'utf8' });
/** Markdown output unless a test names a format: the earlier tests check Markdown text. */
const exec = (...args: string[]) => spawn(...args, ...(args.includes('--format') ? [] : ['--format', 'markdown']));

describe('command name', () => {
  it('is cliName from brand.config.json (the second exception in CLAUDE.md)', () => {
    expect(Object.keys(pkg.bin)).toEqual([brand.cliName]);
  });
});

describe('run()', () => {
  it('exits 2 with usage for a wrong command or a missing file', () => {
    expect(run([]).exitCode).toBe(2);
    expect(run(['scan', 'x.json']).exitCode).toBe(2);
    expect(run(['check']).exitCode).toBe(2);
    expect(run(['check', 'a.json', 'b.json']).exitCode).toBe(2);
  });
  it('exits 2 for a file that does not exist, and never reads an environment file', () => {
    expect(run(['check', 'no-such-file.json']).exitCode).toBe(2);
    expect(run(['check', '.env']).stderr).toContain('Environment files are never read.');
  });
});

describe('built command, run as a seller would (step 0.7 exit test)', () => {
  it('shared.json reports the 7-route clash and exits 1', () => {
    const r = exec('check', 'fixtures/manifests/shared.json');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('### X402-03.cross-route: found a problem (severity: medium)');
    const start = r.stdout.indexOf('### X402-03.cross-route');
    const section = r.stdout.slice(start, r.stdout.indexOf('###', start + 4));
    expect(section.split('(`0x0000…0010`)').length - 1).toBe(7);
  }, 30_000);
  it('hd-per-resource.json exits 0 (moved here from hd.json in step 1.3)', () => {
    expect(exec('check', 'fixtures/manifests/hd-per-resource.json').status).toBe(0);
  }, 30_000);
  it('hd.json exits 1: its dynamic route has one address for every item', () => {
    const r = exec('check', 'fixtures/manifests/hd.json');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('### X402-03.dynamic-per-pattern: found a problem');
  }, 30_000);
  it('hd-dup-index.json exits 1', () => {
    expect(exec('check', 'fixtures/manifests/hd-dup-index.json').status).toBe(1);
  }, 30_000);
  it('mainnet.json is checked from the manifest and exits 1, with the other-networks line', () => {
    const r = exec('check', 'fixtures/manifests/mainnet.json');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('These routes are on networks other than Base Sepolia.');
  }, 30_000);
});

describe('step 1.1 fixtures through the built command', () => {
  it('schemes.json exits 0 and says schemes were compared separately', () => {
    const r = exec('check', 'fixtures/manifests/schemes.json');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Routes with different payment schemes were compared separately.');
  }, 30_000);
  it('tiers.json exits 1', () => {
    expect(exec('check', 'fixtures/manifests/tiers.json').status).toBe(1);
  }, 30_000);
  it('not-exported.json exits 2', () => {
    expect(exec('check', 'fixtures/manifests/not-exported.json').status).toBe(2);
  }, 30_000);
});

describe('step 1.3: --previous', () => {
  it('stale-reuse.json with --previous stale-previous.json exits 1', () => {
    const r = exec(
      'check',
      'fixtures/manifests/stale-reuse.json',
      '--previous',
      'fixtures/manifests/stale-previous.json',
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('### X402-03.stale-mapping: found a problem');
    expect(r.stdout).toContain('- `stale-previous.json`');
  }, 30_000);
  it('accepts --previous more than once', () => {
    const r = exec(
      'check',
      'fixtures/manifests/stale-reuse.json',
      '--previous',
      'fixtures/manifests/stale-previous.json',
      '--previous',
      'fixtures/manifests/stale-reuse.json',
    );
    expect(r.status).toBe(1);
  }, 30_000);
  it('an unreadable earlier manifest is named, and makes the result could not verify (exit 2)', () => {
    const r = exec(
      'check',
      'fixtures/manifests/dynamic-per-item.json',
      '--previous',
      'fixtures/manifests/no-such-file.json',
    );
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('These earlier manifests could not be read:');
    expect(r.stdout).toContain('- `no-such-file.json`: The manifest file could not be opened.');
  }, 30_000);
  it('usage errors: --previous without a file, or an unknown option', () => {
    expect(run(['check', 'a.json', '--previous']).exitCode).toBe(2);
    expect(run(['check', 'a.json', '--other', 'b.json']).exitCode).toBe(2);
  });
});

describe('step 1.3: one fixture per finding', () => {
  const cases: [string, number][] = [
    ['range-overlap', 1],
    ['range-unknown', 2],
    ['dynamic-per-item', 0],
    ['tiers-same-terms', 1],
    ['hd-moved', 1],
  ];
  for (const [f, code] of cases) {
    it(`${f}.json exits ${code}`, () => {
      expect(exec('check', `fixtures/manifests/${f}.json`).status).toBe(code);
    }, 30_000);
  }
});

describe('step 1.4: --format', () => {
  it('the default is terminal: plain text, no Markdown markers, same exit code', () => {
    const r = spawn('check', 'fixtures/manifests/shared.json');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('X402-03.cross-route: found a problem (severity: medium)');
    expect(r.stdout).not.toMatch(/`|\*\*|^#|^\|/m);
    expect(r.stdout).toBe(spawn('check', 'fixtures/manifests/shared.json', '--format', 'terminal').stdout);
  }, 30_000);
  it('markdown, json and html give the same exit codes as terminal', () => {
    for (const [f, code] of [
      ['shared', 1],
      ['hd-per-resource', 0],
      ['not-exported', 2],
    ] as const) {
      for (const format of ['terminal', 'markdown', 'json', 'html']) {
        expect(spawn('check', `fixtures/manifests/${f}.json`, '--format', format).status, `${f} ${format}`).toBe(code);
      }
    }
  }, 30_000);
  it('an unknown or repeated --format is a usage error', () => {
    expect(run(['check', 'a.json', '--format', 'pdf']).exitCode).toBe(2);
    expect(run(['check', 'a.json', '--format']).exitCode).toBe(2);
    expect(run(['check', 'a.json', '--format', 'json', '--format', 'json']).exitCode).toBe(2);
  });
  it('the usage line names all four formats', () => {
    expect(run(['--help']).stdout).toContain('[--format terminal|markdown|json|html]');
  });
});

describe('--format html: the page renderHtml makes from the same document', () => {
  /** The page checks of core's html test: nothing loaded, and exactly one style element. */
  const pageProblems = (html: string) => [
    ...['<script', '<link', '<img', 'src=', 'href='].filter((t) => html.toLowerCase().includes(t)),
    ...(html.match(/<style>/g)?.length === 1 ? [] : ['style elements']),
  ];
  for (const [f, code] of [
    ['shared', 1],
    ['hd-per-resource', 0],
  ] as const) {
    it(`${f}.json: standard output is the page only, exit ${code}`, () => {
      const file = `fixtures/manifests/${f}.json`;
      const r = spawn('check', file, '--format', 'html');
      expect([r.status, r.stderr]).toEqual([code, '']);
      const loaded = loadManifest(join(root, file));
      if (!loaded.ok) throw new Error(`${f} did not load`);
      const report = analyse(loaded.manifest, { previous: [], previousUnreadable: 0 });
      const doc = buildStaticReportDocument(brand.productName, file, report, { read: [], unreadable: [] });
      expect(r.stdout).toBe(renderHtml(doc));
      expect(pageProblems(r.stdout)).toEqual([]);
    }, 30_000);
  }
});

describe('step 1.4: with --format json, standard output holds only the JSON document', () => {
  const onlyJson = (args: string[], code: number, kind: string) => {
    const r = spawn(...args, '--format', 'json');
    expect(r.status).toBe(code);
    expect(r.stderr).toBe('');
    expect(r.stdout.endsWith('}\n')).toBe(true);
    const doc = JSON.parse(r.stdout);
    expect(doc.formatVersion).toBe(4);
    expect(doc.kind).toBe(kind);
    expect(doc.exitCode).toBe(code);
  };
  it('a report', () => onlyJson(['check', 'fixtures/manifests/shared.json'], 1, 'report'), 30_000);
  it(
    'a report that found no problem',
    () => onlyJson(['check', 'fixtures/manifests/hd-per-resource.json'], 0, 'report'),
    30_000,
  );
  it('a usage error', () => onlyJson(['check'], 2, 'usage-error'), 30_000);
  it('a usage error with --format json first', () => {
    const r = spawn('--format', 'json', 'scan');
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout).kind).toBe('usage-error');
    expect(r.stderr).toBe('');
  }, 30_000);
  it(
    'a manifest that does not exist',
    () => onlyJson(['check', 'fixtures/manifests/no-such-file.json'], 2, 'refused'),
    30_000,
  );
  it('an environment file', () => onlyJson(['check', '.env'], 2, 'refused'), 30_000);
  it('an invalid manifest', () => onlyJson(['check', 'package.json'], 2, 'invalid-manifest'), 30_000);
});

describe('step 1.4: the CLI names manifests by file name only', () => {
  it('the main manifest, an earlier one and a refused one, in every format', () => {
    for (const format of ['terminal', 'markdown', 'json', 'html']) {
      const r = spawn(
        'check',
        './fixtures/manifests/stale-reuse.json',
        '--previous',
        'fixtures/manifests/stale-previous.json',
        '--format',
        format,
      );
      expect(r.stdout).toContain('stale-reuse.json');
      expect(r.stdout).toContain('stale-previous.json');
      expect(r.stdout).not.toContain('fixtures/');
    }
    const refused = JSON.parse(spawn('check', 'fixtures/manifests/no-such-file.json', '--format', 'json').stdout);
    expect(refused.manifest).toBe('no-such-file.json');
  }, 30_000);
});

describe('check-logs (X402-05.logging)', () => {
  const hex = (bytes: number) => randomBytes(bytes).toString('hex');
  const MARKER = 'paid-test-20260101';
  const CLEAN = `2026-01-01T00:00:00Z GET /api/paid?t=${MARKER} 200 payment=present length=812\n`;
  const ALL_FORMATS = ['terminal', 'markdown', 'json', 'html'];
  /** A payment built now, from random bytes; it is only ever held in memory. */
  const payment = () => ({
    x402Version: 2,
    accepted: {
      scheme: 'exact',
      network: 'eip155:84532',
      asset: `0x${hex(20)}`,
      amount: '1000',
      payTo: `0x${hex(20)}`,
    },
    payload: {
      signature: `0x${hex(65)}`,
      authorization: {
        from: `0x${hex(20)}`,
        to: `0x${hex(20)}`,
        value: '1000',
        validAfter: '0',
        validBefore: '1763400600',
        nonce: `0x${hex(32)}`,
      },
    },
  });
  /** True if the text shows any 8 characters in a row of the value, in any letter case. */
  const shows = (text: string, value: string) => {
    const [t, v] = [text.toLowerCase(), value.replace(/^0x/, '').toLowerCase()];
    for (let i = 0; i + 8 <= v.length; i++) if (t.includes(v.slice(i, i + 8))) return true;
    return false;
  };
  const inMemory = (text: string) => () => ({ ok: true as const, text });

  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'check-logs-'));
    writeFileSync(join(dir, 'clean.log'), CLEAN);
    writeFileSync(join(dir, 'other.log'), 'GET /api/other 200\n');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const clean = () => join(dir, 'clean.log');
  const other = () => join(dir, 'other.log');

  it('the built command: exit 0 with the marker, exit 2 without it or with a file it cannot read, in every format', () => {
    for (const format of ALL_FORMATS) {
      const ok = spawn('check-logs', other(), clean(), '--marker', MARKER, '--format', format);
      expect([ok.status, ok.stderr], format).toEqual([0, '']);
      expect(ok.stdout).toContain('clean.log');
      expect(ok.stdout).not.toContain(MARKER);
      expect(ok.stdout).not.toContain(dir);
      expect(spawn('check-logs', other(), '--marker', MARKER, '--format', format).status, format).toBe(2);
      const missing = spawn('check-logs', clean(), join(dir, 'none.log'), '--marker', MARKER, '--format', format);
      expect([missing.status, missing.stderr], format).toEqual([2, '']);
    }
  }, 30_000);

  it('the built command never reads an environment file, and says so', () => {
    const r = spawn('check-logs', '.env', '--marker', MARKER);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('Environment files are never read.');
  }, 30_000);

  it('a payment in the log exits 1, names the file and line, and shows no part of it, in every format', () => {
    const p = payment();
    const header = Buffer.from(JSON.stringify(p)).toString('base64');
    const { signature, authorization: a } = p.payload;
    for (const text of [`${CLEAN}h=${header}\n`, `${CLEAN}${JSON.stringify(p)}\n`, `${CLEAN}${inspect(p)}\n`]) {
      for (const format of ALL_FORMATS) {
        const r = run(['check-logs', 'logs/app.log', '--marker', MARKER, '--format', format], inMemory(text));
        expect([r.exitCode, r.stderr], format).toEqual([1, '']);
        expect(r.stdout).toContain('app.log');
        for (const v of [header, signature, a.nonce, a.from, a.to]) expect(shows(r.stdout, v), format).toBe(false);
      }
    }
    const json = JSON.parse(
      run(['check-logs', 'app.log', '--marker', MARKER, '--format', 'json'], inMemory(`${CLEAN}h=${header}\n`)).stdout,
    );
    expect([json.formatVersion, json.kind, json.checks[0].results[0].payments]).toEqual([
      4,
      'log-report',
      [{ file: 1, line: 2 }],
    ]);
  });

  it('a payment typed as a file name or as the marker is never repeated back', () => {
    const p = payment();
    const header = Buffer.from(JSON.stringify(p)).toString('base64');
    for (const format of ALL_FORMATS) {
      for (const args of [
        [header, '--marker', MARKER],
        [clean(), '--marker', header],
        [clean(), '--marker', p.payload.signature],
        [clean(), `--${header}`, '--marker', MARKER],
      ]) {
        const r = spawn('check-logs', ...args, '--format', format);
        expect(r.status, format).toBe(2);
        for (const v of [header, p.payload.signature]) expect(shows(r.stdout + r.stderr, v), format).toBe(false);
      }
    }
  }, 30_000);

  it('usage errors: no file, no marker, a marker under 8 characters or with other characters, two markers, an unknown option', () => {
    for (const args of [
      [],
      ['a.log'],
      ['--marker', MARKER],
      ['a.log', '--marker'],
      ['a.log', '--marker', 'short77'],
      ['a.log', '--marker', 'two words here'],
      ['a.log', '--marker', MARKER, '--marker', MARKER],
      ['a.log', '--marker', MARKER, '--route', '/api/paid'],
      ['a.log', '--marker', MARKER, '--format', 'pdf'],
    ]) {
      const r = run(['check-logs', ...args]);
      expect([r.exitCode, r.stdout], args.join(' ')).toEqual([2, '']);
      expect(r.stderr).toContain('check-logs <log-file>... --marker <word>');
      expect(r.stderr).toContain('at least 8 characters');
    }
    const json = run(['--format', 'json', 'check-logs', 'a.log', '--marker', 'short77']);
    expect([json.exitCode, json.stderr, JSON.parse(json.stdout).kind]).toEqual([2, '', 'usage-error']);
  });

  it('--help names all three commands, and the usage of check is unchanged', () => {
    const help = run(['--help']).stdout;
    expect(help).toContain(' check <manifest.json> [--previous');
    expect(help).toContain(' check-logs <log-file>... --marker <word>');
    expect(help).toContain(' check-code <source-file>... [--format');
    expect(run(['check']).stderr).not.toMatch(/check-(logs|code)/);
  });
});

describe('check-code (X402-06.facilitator-config-source)', () => {
  const ALL_FORMATS = ['terminal', 'markdown', 'json', 'html'];
  const IMPORT = "import { HTTPFacilitatorClient } from '@x402/core/server';\n";
  let dir = '';
  const file = (name: string) => join(dir, name);
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'check-code-'));
    writeFileSync(
      file('clean.ts'),
      `${IMPORT}const c: object = new HTTPFacilitatorClient({ url: process.env.PLOVER! });\n`,
    );
    writeFileSync(
      file('fault.js'),
      `${IMPORT}app.get('/api/paid', (req, res) => {\n  new HTTPFacilitatorClient({ url: req.query.plover });\n});\n`,
    );
    writeFileSync(file('none.js'), `${IMPORT}new HTTPFacilitatorClient();\n`);
    writeFileSync(file('deep.ts'), `const a = ${'['.repeat(50_000)}${']'.repeat(50_000)};\n`);
    writeFileSync(file('large.js'), ' '.repeat(1024 * 1024 + 1));
    const mark = JSON.stringify(file('mark'));
    const leaves = `import { writeFileSync } from 'node:fs';\nwriteFileSync(${mark}, 'ran');\nprocess.exit(9);\n`;
    for (const name of ['mark.mjs', 'mark.ts']) writeFileSync(file(name), leaves);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('the built command: exit 0, 1 and 2 in every format, with nothing on standard error, not even a warning', () => {
    for (const format of ALL_FORMATS) {
      for (const [name, code] of [
        ['clean.ts', 0],
        ['fault.js', 1],
        ['none.js', 2],
      ] as const) {
        const r = spawn('check-code', file(name), '--format', format);
        expect([r.status, r.stderr], `${name} ${format}`).toEqual([code, '']);
        expect(r.stdout).toContain(name);
        expect(r.stdout).not.toContain(dir);
        expect(r.stdout).not.toMatch(/plover|api\/paid/i);
      }
    }
  }, 30_000);

  it('names the file and the line of the fault, and nothing else from the file', () => {
    const json = JSON.parse(spawn('check-code', file('clean.ts'), file('fault.js'), '--format', 'json').stdout);
    expect([json.formatVersion, json.kind, json.places]).toEqual([4, 'code-report', 2]);
    const result = json.checks[0].results[0];
    expect(result.fromRequest).toEqual([{ file: 2, line: 3 }]);
    expect(result.emptySetting.places).toEqual([{ file: 1, line: 2 }]);
  }, 30_000);

  it('a file nested very deeply, one that is too large, an environment file and a missing one exit 2 with no crash', () => {
    for (const name of ['deep.ts', 'large.js', 'missing.js', '.env']) {
      const r = spawn('check-code', file('clean.ts'), file(name));
      expect([r.status, r.stderr], name).toEqual([2, '']);
      expect(r.stdout).toContain('could not verify');
    }
  }, 30_000);

  it('the files are read as text and never run', () => {
    const r = spawn('check-code', file('mark.mjs'), file('mark.ts'));
    expect([r.status, r.stderr]).toEqual([2, '']);
    expect(existsSync(file('mark'))).toBe(false);
  }, 30_000);

  it('usage errors: no file, or an unknown option; an argument is never repeated back', () => {
    for (const args of [[], ['--plover'], ['a.js', '--plover', 'b'], ['a.js', '--format', 'pdf'], ['']]) {
      const r = run(['check-code', ...args]);
      expect([r.exitCode, r.stdout], args.join(' ')).toEqual([2, '']);
      expect(r.stderr).toContain('check-code <source-file>...');
      expect(r.stderr).not.toContain('plover');
    }
    const json = run(['--format', 'json', 'check-code']);
    expect([json.exitCode, json.stderr, JSON.parse(json.stdout).kind]).toEqual([2, '', 'usage-error']);
  });
});
