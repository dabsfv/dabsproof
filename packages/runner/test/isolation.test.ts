// The CLI promises it sends nothing anywhere, so it must not depend on or import the runner.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '@dabsproof/brand';
import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../../cli/', import.meta.url));
const NAME = '@dabsproof/runner';

/**
 * The pins on a fork test that spawns the built live script, one code per pin that does not hold; empty if
 * every pin holds. One import of spawn only; one spawn call, of the current node running SCRIPT with the
 * arguments as an array, an empty environment and no shell; no other way to start a process; SCRIPT defined
 * once, from the test file's own place only, ending in dist/live-cli.js, and never assigned again; and no
 * command built from text.
 */
function builtScriptSpawnProblems(source: string): string[] {
  const problems: string[] = [];
  const imports = source.match(/^import [^;]*? from ['"](?:node:)?child_process['"];$/gm) ?? [];
  if (JSON.stringify(imports) !== JSON.stringify(["import { spawn } from 'node:child_process';"])) {
    problems.push('child-process-import');
  }
  if ((source.match(/\bspawn\s*\(/g) ?? []).length !== 1) problems.push('spawn-count');
  if (!source.includes('spawn(process.execPath, [SCRIPT, ...args], { env: {}, shell: false,')) {
    problems.push('spawn-call');
  }
  if (/\bexec(?:File)?(?:Sync)?\s*\(|\bspawnSync\b|\bfork\s*\(/.test(source)) problems.push('other-process-call');
  const definitions = source.match(/^\s*(?:const|let|var)\s+SCRIPT\b[^\n]*$/gm) ?? [];
  if (
    JSON.stringify(definitions) !==
    JSON.stringify(["const SCRIPT = fileURLToPath(new URL('../dist/live-cli.js', import.meta.url));"])
  ) {
    problems.push('script-definition');
  }
  if ((source.match(/\bSCRIPT\s*=(?!=)/g) ?? []).length !== 1) problems.push('script-assigned');
  // The command is process.execPath itself: never a template, a quoted text or something joined with +.
  if (/\bspawn\s*\(\s*(?:[`'"]|[^,()]*\+)/.test(source)) problems.push('command-built');
  return problems;
}

describe('isolation', () => {
  it('the CLI does not depend on or import the runner', () => {
    const pkg = JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
    expect(Object.keys(deps).includes(NAME)).toBe(false);
    const src = join(CLI, 'src');
    const files = readdirSync(src, { recursive: true })
      .map((f) => join(src, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(files.length > 0).toBe(true);
    expect(files.filter((f) => readFileSync(f, 'utf8').includes(NAME)).length).toBe(0);
    // The runner's own source never reaches into the apps; only its tests may use the demo seller.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const ownFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(ownFiles.length > 0).toBe(true);
    expect(ownFiles.filter((f) => readFileSync(f, 'utf8').includes('apps/')).length).toBe(0);
    // The stand-in facilitator stays inside the runner: no tracked file elsewhere calls it, imports the
    // runner, or is named standin.ts, and the runner stays private (never published).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/'));
    expect(outside.length > 0).toBe(true);
    const IMPORTS_RUNNER = /(?:from|import\()\s*['"`][^'"`]*(?:@dabsproof\/runner|packages\/runner\/)/;
    const texts = outside.map((f) => readFileSync(join(root, f), 'utf8'));
    expect(texts.filter((t) => t.includes('startStandIn')).length).toBe(0);
    expect(texts.filter((t) => IMPORTS_RUNNER.test(t)).length).toBe(0);
    expect(outside.filter((f) => basename(f) === 'standin.ts').length).toBe(0);
    expect(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).private).toBe(true);
    // The wallet stays inside the runner: the CLI does not import it, no tracked file elsewhere names its
    // files, its source makes no network call, and its tests never read the real home folder.
    expect(files.filter((f) => /wallet(\.js|-cli|-path)/.test(readFileSync(f, 'utf8'))).length).toBe(0);
    expect(
      texts.filter((t) => t.includes('wallet.ts') || t.includes('wallet-cli') || t.includes('wallet-path')).length,
    ).toBe(0);
    const NETWORK_USE = /\bfetch\s*\(|['"`](?:node:)?(?:http|https|net|dns)['"`]/;
    for (const name of ['wallet.ts', 'wallet-cli.ts', 'wallet-path.ts']) {
      expect(NETWORK_USE.test(readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8'))).toBe(false);
    }
    const walletTest = readFileSync(new URL('./wallet.test.ts', import.meta.url), 'utf8');
    expect(walletTest.includes('process.env.HOME') || walletTest.includes('homedir(')).toBe(false);
  }, 30_000);

  it('the MCP package does not depend on or import the runner, directly or through another workspace package', () => {
    const packages = fileURLToPath(new URL('../../', import.meta.url));
    // Every workspace package it reaches, followed through each package.json.
    const reached = ['mcp'];
    for (const dir of reached) {
      const pkg = JSON.parse(readFileSync(join(packages, dir, 'package.json'), 'utf8'));
      const deps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      };
      for (const name of Object.keys(deps)) {
        const next = name.startsWith('@dabsproof/') ? name.slice('@dabsproof/'.length) : null;
        if (next !== null && !reached.includes(next)) reached.push(next);
      }
    }
    expect(reached.sort()).toEqual(['brand', 'core', 'evm', 'mcp', 'registry']);
    // No file of its own names the runner's package or folder, its config and tests included.
    const RUNNER_PATH = /(?:@dabsproof\/|packages\/|\.\.\/)runner\b/;
    const own = readdirSync(join(packages, 'mcp'), { recursive: true, encoding: 'utf8' })
      .filter((f) => !/^(?:node_modules|dist|\.turbo)(?:\/|$)/.test(f))
      .map((f) => join(packages, 'mcp', f))
      .filter((f) => statSync(f).isFile());
    expect(own.some((f) => f.endsWith('src/index.ts'))).toBe(true);
    expect(own.filter((f) => RUNNER_PATH.test(readFileSync(f, 'utf8')))).toEqual([]);
    // Nor does the source of any package it reaches import the runner.
    const IMPORTS_RUNNER =
      /(?:from|import|import\(|require\()\s*['"`][^'"`]*(?:@dabsproof\/|packages\/|\.\.\/)runner\b/;
    for (const dir of reached) {
      const src = join(packages, dir, 'src');
      const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
      expect(files.length > 0, dir).toBe(true);
      expect(files.filter((f) => IMPORTS_RUNNER.test(readFileSync(join(src, f), 'utf8')))).toEqual([]);
    }
  });

  it('chain.ts starts nothing, reads no environment, and stays inside the runner', async () => {
    const source = readFileSync(new URL('../src/chain.ts', import.meta.url), 'utf8');
    // (a) No module that starts a process or uses the network, no fetch, and nothing read from HOME or
    // the environment.
    const STARTS_OR_SENDS =
      /['"`](?:node:)?(?:child_process|net|http|https|http2|dns|tls|dgram|cluster|worker_threads)['"`]|\bfetch\s*\(|\bspawn|\bexec(?:File)?(?:Sync)?\s*\(|process\.env|homedir/;
    expect(STARTS_OR_SENDS.test(source)).toBe(false);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(specifiers.sort()).toEqual(['@dabsproof/brand', '@dabsproof/registry', 'node:path']);
    // (b) No tracked file outside the runner's src/ and test/ names chain.ts or any of its exports; the
    // CLI's source names none of them either.
    const chain = await import('../src/chain.js');
    const names = ['chain.ts', ...Object.keys(chain), 'ChainOptionsInput', 'ChainOptions', 'ChainReason'];
    expect(names.length > 4).toBe(true);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const elsewhere = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/src/') && !f.startsWith('packages/runner/test/'));
    expect(elsewhere.length > 0).toBe(true);
    const named = elsewhere.filter((f) => {
      const t = readFileSync(join(root, f), 'utf8');
      return names.some((n) => t.includes(n));
    });
    expect(named).toEqual([]);
    const cliSrc = join(CLI, 'src');
    const cliFiles = readdirSync(cliSrc, { recursive: true })
      .map((f) => join(cliSrc, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(cliFiles.filter((f) => names.some((n) => readFileSync(f, 'utf8').includes(n))).length).toBe(0);
  }, 30_000);

  it('chain-process.ts sends only through the runner, reads no environment, and stays inside the runner', async () => {
    const source = readFileSync(new URL('../src/chain-process.ts', import.meta.url), 'utf8');
    // No fetch of its own (it polls through sendLocalJson), no HOME and no environment value read at
    // all: process.env is allowed nowhere in this file. The child's environment is exactly the fixed
    // PATH below, and no state, funding or impersonation flag is named.
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    expect(source.includes('process.env')).toBe(false);
    expect(source.includes('homedir')).toBe(false);
    expect(source.includes("Object.freeze({ PATH: '/usr/bin:/bin' })")).toBe(true);
    for (const flag of [
      '--state',
      '--dump-state',
      '--load-state',
      '--fund-accounts',
      '--auto-impersonate',
      '--no-storage-caching',
      '--retries',
      '--timeout',
      '--fork-header',
    ]) {
      expect(source.includes(flag)).toBe(false);
    }
    expect(source.includes('shell: false')).toBe(true);
    // No tracked file outside the runner's src/ and test/ names chain-process.ts or its exports; the
    // CLI's source names none of them either.
    const mod = await import('../src/chain-process.js');
    const names = [
      'chain-process.ts',
      ...Object.keys(mod),
      'ChainProcessInput',
      'ChainProcessReason',
      'ChainProcess',
      'ChainStopResult',
    ];
    expect(names.length > 4).toBe(true);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const elsewhere = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/src/') && !f.startsWith('packages/runner/test/'));
    expect(elsewhere.length > 0).toBe(true);
    const named = elsewhere.filter((f) => {
      const t = readFileSync(join(root, f), 'utf8');
      return names.some((n) => t.includes(n));
    });
    expect(named).toEqual([]);
    const cliSrc = join(CLI, 'src');
    const cliFiles = readdirSync(cliSrc, { recursive: true })
      .map((f) => join(cliSrc, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(cliFiles.filter((f) => names.some((n) => readFileSync(f, 'utf8').includes(n))).length).toBe(0);
  }, 30_000);

  it('facilitator-local stays private and apart: the CLI and evm neither depend on nor import it, @x402/evm or viem', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const PKGS = ['@dabsproof/facilitator-local', '@x402/evm', 'viem'];
    // An import or require of one of these packages, or a subpath of one, by its specifier (a comment
    // that only names a package is not an import).
    const IMPORTS =
      /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"`](?:@dabsproof\/facilitator-local|@x402\/evm|viem)(?:\/[^'"`]*)?['"`]/m;
    const filesUnder = (dir: string) =>
      readdirSync(dir, { recursive: true })
        .map((f) => join(dir, String(f)))
        .filter((f) => statSync(f).isFile());
    for (const pkgDir of ['packages/cli', 'packages/evm']) {
      const pkg = JSON.parse(readFileSync(join(root, pkgDir, 'package.json'), 'utf8'));
      const deps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      };
      expect(Object.keys(deps).filter((d) => PKGS.includes(d))).toEqual([]);
      const src = filesUnder(join(root, pkgDir, 'src'));
      expect(src.length > 0).toBe(true);
      expect(src.filter((f) => IMPORTS.test(readFileSync(f, 'utf8'))).length).toBe(0);
    }
    // It stays private.
    const own = JSON.parse(readFileSync(join(root, 'packages/facilitator-local/package.json'), 'utf8'));
    expect(own.private).toBe(true);
    // Its start function is named only inside its own package and the runner's tests.
    const elsewhere = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(
        (f) => f !== '' && !f.startsWith('packages/facilitator-local/') && !f.startsWith('packages/runner/test/'),
      );
    expect(elsewhere.length > 0).toBe(true);
    expect(elsewhere.filter((f) => readFileSync(join(root, f), 'utf8').includes('startLocalFacilitator'))).toEqual([]);
    // Its source holds no URL, no host name and no environment read.
    const ownSrc = filesUnder(join(root, 'packages/facilitator-local/src'));
    expect(ownSrc.length > 0).toBe(true);
    const HOST_NAME = /\blocalhost\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|xyz|app|test|local|sh|co)\b/i;
    for (const f of ownSrc) {
      const t = readFileSync(f, 'utf8');
      expect(/https?:\/\//i.test(t)).toBe(false);
      expect(HOST_NAME.test(t)).toBe(false);
      expect(t.includes('process.env')).toBe(false);
    }
  }, 30_000);

  it('chain-process.ts builds only its loopback origin, touches state files by metadata only, and the fake anvil stays in its test', () => {
    const source = readFileSync(new URL('../src/chain-process.ts', import.meta.url), 'utf8');
    // The file builds its own loopback target text, so exactly one URL form is allowed, once:
    // http://127.0.0.1:<port>, written as http:// followed by ANVIL_HOST and the port. No https://.
    const ORIGIN = `http://${'$'}{ANVIL_HOST}:${'$'}{launch.port}`;
    expect(source.split('://').length - 1).toBe(1);
    expect(source.includes(`\`${ORIGIN}\``)).toBe(true);
    expect(/https:/i.test(source)).toBe(false);
    // No host name of any kind.
    const HOST_NAME = /\blocalhost\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|xyz|app|test|local|sh|co)\b/i;
    expect(HOST_NAME.test(source)).toBe(false);
    // node:fs is used for lstatSync only: nothing is read, written, created, moved or removed.
    expect(source.match(/^import [^;]*? from 'node:fs';$/gm)).toEqual(["import { lstatSync } from 'node:fs';"]);
    const FS_WRITES_OR_READS =
      /\b(?:readFile|readFileSync|writeFile|writeFileSync|appendFile|mkdir|mkdirSync|rmSync|rmdir|unlink|unlinkSync|openSync|createReadStream|createWriteStream|truncate|truncateSync|copyFile|rename|renameSync|symlink|readdir|readdirSync)\b/;
    expect(FS_WRITES_OR_READS.test(source)).toBe(false);
    // The fake anvil's text lives only in its own test file; the runner's source never names it.
    const BEGIN = ['// fake', 'anvil', 'begins'].join(' ');
    const END = ['// fake', 'anvil', 'ends'].join(' ');
    const fakeFile = readFileSync(new URL('./chain-process.fake.test.ts', import.meta.url), 'utf8');
    const start = fakeFile.indexOf(BEGIN);
    const end = fakeFile.indexOf(END);
    expect(start > 0 && end > start).toBe(true);
    const fakeText = fakeFile.slice(start, end);
    expect(/\bfetch\s*\(/.test(fakeText)).toBe(false);
    expect(/https?:\/\//i.test(fakeText)).toBe(false);
    expect(HOST_NAME.test(fakeText)).toBe(false);
    expect([...new Set(fakeText.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])]).toEqual(['127.0.0.1']);
    expect(fakeText.includes("listen(Number(flag('--port')), '127.0.0.1')")).toBe(true);
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(srcFiles.filter((f) => /fake[ -]anvil/i.test(readFileSync(f, 'utf8'))).length).toBe(0);
    // The four fork limits are named only in chain.ts, where buildAnvilArgs adds them; no other source
    // file builds them by hand.
    const FORK_LIMIT_FLAGS = ['--no-storage-caching', '--retries', '--timeout', '--fork-header'];
    const naming = srcFiles.filter((f) => FORK_LIMIT_FLAGS.some((flag) => readFileSync(f, 'utf8').includes(flag)));
    expect(naming.map((f) => basename(f))).toEqual(['chain.ts']);
  });

  it('no runner source file names the product, except as the npm scope in an import specifier', () => {
    // The brand rule: the product name and slugs live in brand.config.json and packages/brand only.
    // The names to look for come from the brand package, not from text written here.
    const names = [...new Set([brand.slug, brand.productName, brand.cliName].map((n) => n.toLowerCase()))];
    const scope = brand.npmScope.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A quoted specifier that begins with the npm scope and a slash, such as an import's from text.
    const SPECIFIER = new RegExp(`(['"\`])${scope}/[a-z0-9-]+(?:/[^'"\`]*)?\\1`, 'gi');
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && f.endsWith('.ts'));
    expect(srcFiles.length > 0).toBe(true);
    const naming = srcFiles.filter((f) => {
      const text = readFileSync(f, 'utf8').replace(SPECIFIER, '').toLowerCase();
      return names.some((n) => text.includes(n));
    });
    expect(naming.map((f) => basename(f))).toEqual([]);
  });

  it('fund.ts talks only to the local chain, owns the funding methods, and its fake stays in its test', () => {
    const source = readFileSync(new URL('../src/fund.ts', import.meta.url), 'utf8');
    // One URL form only, once: the loopback origin built from ANVIL_HOST and the chain's port.
    const ORIGIN = `http://${'$'}{ANVIL_HOST}:${'$'}{input.chain.port}`;
    expect(source.split('://').length - 1).toBe(1);
    expect(source.includes(`\`${ORIGIN}\``)).toBe(true);
    expect(/https:/i.test(source)).toBe(false);
    const HOST_NAME = /\blocalhost\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|xyz|app|test|local|sh|co)\b/i;
    expect(HOST_NAME.test(source)).toBe(false);
    // No environment, no file use, no fetch of its own, no anvil flag text; only the runner's own modules.
    expect(source.includes('process.env')).toBe(false);
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    expect(/['"`](?:node:)?fs['"`]/.test(source)).toBe(false);
    expect(/(?:^|[^A-Za-z0-9])--[a-z]/.test(source)).toBe(false);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.length > 0).toBe(true);
    expect(specifiers.every((s) => s.startsWith('./'))).toBe(true);
    // The state-changing funding methods are named in fund.ts only; no runner source file names a
    // balance-writing or storage-writing helper, or automatic impersonation.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const FUNDING = [
      'anvil_setBalance',
      'anvil_impersonateAccount',
      'anvil_stopImpersonatingAccount',
      'eth_sendTransaction',
      'eth_getTransactionReceipt',
    ];
    const naming = srcFiles.filter((f) => FUNDING.some((m) => readFileSync(f, 'utf8').includes(m)));
    expect(naming.map((f) => basename(f))).toEqual(['fund.ts']);
    const BANNED = ['anvil_dealERC20', 'anvil_setStorageAt', 'anvil_autoImpersonateAccount', 'auto-impersonate'];
    expect(srcFiles.filter((f) => BANNED.some((b) => readFileSync(f, 'utf8').includes(b))).length).toBe(0);
    // The funding fake's text lives only in its own test file, and stays on 127.0.0.1.
    const BEGIN = ['// fake', 'anvil', 'begins'].join(' ');
    const END = ['// fake', 'anvil', 'ends'].join(' ');
    const fakeFile = readFileSync(new URL('./fund.fake.test.ts', import.meta.url), 'utf8');
    const start = fakeFile.indexOf(BEGIN);
    const end = fakeFile.indexOf(END);
    expect(start > 0 && end > start).toBe(true);
    const fakeText = fakeFile.slice(start, end);
    expect(/\bfetch\s*\(/.test(fakeText)).toBe(false);
    expect(/https?:\/\//i.test(fakeText)).toBe(false);
    expect(HOST_NAME.test(fakeText)).toBe(false);
    expect([...new Set(fakeText.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])]).toEqual(['127.0.0.1']);
    expect(fakeText.includes("listen(Number(flag('--port')), '127.0.0.1')")).toBe(true);
  });

  it('only the opt-in fork tests name the public endpoint and each its own port, and each sends just its pin request', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Built from parts so that this file does not hold the texts it looks for.
    const HOST = ['sepolia', 'base', 'org'].join('.');
    const FORK_FILES = [
      {
        file: 'packages/runner/test/fund.fork.test.mjs',
        port: String(18549 + 1),
        switchLine: "const ASKED = process.env.DABSPROOF_FORK_TEST === '1';",
        // The endpoint, and the loopback origin on its own port.
        urls: [`https://${HOST}`, `http://127.0.0.1:${'$'}{PORT}`],
        // No file module at all: it reads and writes nothing.
        writesFiles: false,
      },
      {
        file: 'packages/runner/test/pay.fork.test.mjs',
        port: String(18549 + 2),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The endpoint, the fork's loopback origin (for its reads and for the facilitator), and the
        // demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // It writes only its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-01.fork.test.mjs',
        port: String(18549 + 3),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as pay.fork.test.mjs: the endpoint, the fork's loopback origin (for its reads
        // and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway keys and journal folders, under folders made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-04.fork.test.mjs',
        port: String(18549 + 4),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as pay.fork.test.mjs: the endpoint, the fork's loopback origin (for its reads
        // and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-04-serve-unpaid.fork.test.mjs',
        port: String(18549 + 12),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as pay.fork.test.mjs: the endpoint, the fork's loopback origin (for its reads
        // and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-03.fork.test.mjs',
        port: String(18549 + 5),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as pay.fork.test.mjs: the endpoint, the fork's loopback origin (for its reads
        // and for the facilitator), and the demo seller's loopback origin (named once, for all three
        // payments).
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and three journal folders, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-03-cross.fork.test.mjs',
        port: String(18549 + 7),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-03.fork.test.mjs: the endpoint, the fork's loopback origin (for its
        // reads and for the facilitator), and the demo seller's loopback origin (named once, for all
        // three payments). 18549 + 6 is the report test's, x402-report.fork.test.mjs below.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and three journal folders per run, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-02.fork.test.mjs',
        port: String(18549 + 8),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-03-cross.fork.test.mjs: the endpoint, the fork's loopback origin (for
        // its reads and for the facilitator), and the demo seller's loopback origin (named once, for both
        // payments).
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and two journal folders per run, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-report.fork.test.mjs',
        port: String(18549 + 6),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-03-cross.fork.test.mjs: the endpoint, the fork's loopback origin (for the
        // chain reads and for the facilitator), and the demo seller's loopback origin (named once, for
        // every check, including the second seller start for X402-06).
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its two throwaway keys and one journal folder per payment, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-live-script.fork.test.mjs',
        port: String(18549 + 10),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The endpoint, the fork's loopback origin (for the chain reads, the facilitator and --chain), and
        // the demo seller's loopback origin (for --target).
        urls: [`https://${HOST}`, `http://127.0.0.1:${'$'}{PORT}`, `http://127.0.0.1:${'$'}{SELLER_PORT}`],
        // Its two throwaway keys and one journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
        // It spawns the built live script, and nothing else.
        spawnsBuiltScript: true,
      },
      {
        file: 'packages/runner/test/x402-01-settle-after.fork.test.mjs',
        port: String(18549 + 11),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-01.fork.test.mjs: the endpoint, the fork's loopback origin (for its reads
        // and for the facilitator), and the demo seller's loopback origin. 18549 + 9 is not used: two
        // live script tests name it as a made-up chain origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-01-repeat-payment.fork.test.mjs',
        port: String(18549 + 13),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-01.fork.test.mjs: the endpoint, the fork's loopback origin (for its reads
        // and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-09-invalid-signature.fork.test.mjs',
        port: String(18549 + 14),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-01-repeat-payment.fork.test.mjs: the endpoint, the fork's loopback origin
        // (for its reads and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-09-own-terms.fork.test.mjs',
        port: String(18549 + 15),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-09-invalid-signature.fork.test.mjs: the endpoint, the fork's loopback
        // origin (for its reads and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-09-signature-form.fork.test.mjs',
        port: String(18549 + 16),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-09-invalid-signature.fork.test.mjs: the endpoint, the fork's loopback
        // origin (for its reads and for the facilitator), and the demo seller's loopback origin (named once,
        // for the check and for the test's own control request).
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
      {
        file: 'packages/runner/test/x402-01-settled-copies.fork.test.mjs',
        port: String(18549 + 17),
        switchLine: "const ASKED = process.env.DABSPROOF_PAID_E2E === '1';",
        // The same forms as x402-01-settle-after.fork.test.mjs: the endpoint, the fork's loopback origin (for
        // its reads and for the facilitator), and the demo seller's loopback origin.
        urls: [
          `https://${HOST}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{PORT}`,
          `http://127.0.0.1:${'$'}{SELLER_PORT}`,
        ],
        // Its throwaway key and journal folder, under a folder made by mkdtempSync.
        writesFiles: true,
      },
    ];
    // Tracked files and new files not yet committed (ignored files excluded), read as text.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
    const text = (f: string) => readFileSync(join(root, f), 'utf8');
    for (const spec of FORK_FILES) expect(files.includes(spec.file), spec.file).toBe(true);
    // The endpoint's host, with or without https://, appears in these two files only: no src/ file, no
    // other test, no tool and no workflow names it.
    expect(files.filter((f) => text(f).includes(HOST))).toEqual(FORK_FILES.map((x) => x.file).sort());

    for (const spec of FORK_FILES) {
      // Each port is named in its own file only (the lockfile is left out: its hashes are not text).
      expect(
        files.filter((f) => f !== 'pnpm-lock.yaml' && text(f).includes(spec.port)),
        spec.file,
      ).toEqual([spec.file]);
      const source = text(spec.file);
      const urls = source.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*/gi) ?? [];
      expect(urls, spec.file).toEqual(spec.urls);
      expect([...new Set(source.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])]).toEqual(['127.0.0.1']);
      expect(source.includes(`const PORT = ${spec.port};`), spec.file).toBe(true);
      // One fetch only, the pin request, with no credentials, no redirect followed and a deadline.
      expect(source.match(/\bfetch\s*\(/g)?.length, spec.file).toBe(1);
      expect(source.includes('fetch(FORK_URL, {')).toBe(true);
      for (const part of [
        "'User-Agent': 'repo-check'",
        "credentials: 'omit'",
        "redirect: 'manual'",
        'signal: AbortSignal.timeout(PIN_DEADLINE_MS)',
        'const PIN_DEADLINE_MS = 10_000;',
        'const PIN_MAX_BYTES = 64 * 1024;',
      ]) {
        expect(source.includes(part), `${spec.file}: ${part}`).toBe(true);
      }
      if (spec.writesFiles) {
        // The paid test names the token's AuthorizationUsed event and authorizationState call, so
        // here only an Authorization or Cookie header, or any cookie, is refused.
        expect(/['"`](?:authorization|cookie)['"`]\s*:|\bcookie\b/i.test(source), spec.file).toBe(false);
      } else {
        expect(/authorization|cookie/i.test(source), spec.file).toBe(false);
      }
      // It runs only when both variables are set, and is skipped otherwise.
      expect(source.includes(spec.switchLine), spec.file).toBe(true);
      expect(source.includes('const READY = ASKED && typeof BIN === ')).toBe(true);
      expect(source.includes('const run = READY ? describe : describe.skip;')).toBe(true);
      // No viem, no process started, and no anvil method of its own: those stay in fund.ts.
      const IMPORTS_VIEM =
        /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"`]viem(?:\/[^'"`]*)?['"`]/m;
      expect(IMPORTS_VIEM.test(source), spec.file).toBe(false);
      expect(/['"`](?:node:)?fs\/promises['"`]/.test(source), spec.file).toBe(false);
      if ('spawnsBuiltScript' in spec && spec.spawnsBuiltScript === true) {
        // One import of spawn only, one spawn call, of the current node running the built script with an
        // empty environment and no shell; no other way to start a process.
        expect(source.match(/^import [^;]*? from ['"](?:node:)?child_process['"];$/gm), spec.file).toEqual([
          "import { spawn } from 'node:child_process';",
        ]);
        expect(source.match(/\bspawn\s*\(/g)?.length, spec.file).toBe(1);
        expect(source.includes('spawn(process.execPath, [SCRIPT, ...args], { env: {}, shell: false,'), spec.file).toBe(
          true,
        );
        expect(/\bexec(?:File)?(?:Sync)?\s*\(|\bspawnSync\b|\bfork\s*\(/.test(source), spec.file).toBe(false);
        // And SCRIPT is defined once, from the file's own place only, and no command is built from text.
        expect(builtScriptSpawnProblems(source), spec.file).toEqual([]);
      } else {
        expect(/['"`](?:node:)?child_process['"`]/.test(source), spec.file).toBe(false);
      }
      expect(/\b(?:appendFile|appendFileSync|createWriteStream)\b/.test(source), spec.file).toBe(false);
      if (spec.writesFiles) {
        // Files only under a folder it made in the system temp folder; never the real home.
        expect(source.includes('mkdtempSync(join(tmpdir(), PREFIX))'), spec.file).toBe(true);
        expect(/homedir|process\.env\.HOME/.test(source), spec.file).toBe(false);
      } else {
        expect(/['"`](?:node:)?fs['"`]/.test(source), spec.file).toBe(false);
        expect(/\b(?:writeFile|writeFileSync|mkdir|mkdirSync)\b/.test(source), spec.file).toBe(false);
      }
      for (const m of [
        'anvil_setBalance',
        'anvil_impersonateAccount',
        'anvil_stopImpersonatingAccount',
        'eth_sendTransaction',
        'anvil_dealERC20',
        'anvil_setStorageAt',
      ]) {
        expect(source.includes(m), `${spec.file}: ${m}`).toBe(false);
      }
    }
  }, 30_000);

  it('only the demo seller’s facilitator module, its unit test, the two authorisation records, the live script and its runbook name the public facilitator', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Built from parts so that this file does not hold the text it looks for.
    const PUBLIC_HOST = ['x402', 'org'].join('.');
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
    expect(files.length > 0).toBe(true);
    expect(files.filter((f) => readFileSync(join(root, f), 'utf8').includes(PUBLIC_HOST)).sort()).toEqual([
      'apps/demo-seller/lib/facilitator.js',
      'apps/demo-seller/unit/facilitator.test.mjs',
      'docs/authorisations/x402-org-facilitator-staging-seller.md',
      'docs/authorisations/x402-org-facilitator.md',
      'packages/runner/docs/public-run.md',
      'packages/runner/src/live-cli.ts',
    ]);
  }, 30_000);

  it('the built-script spawn pins hold for the live script fork test, and catch a changed spawn, a second spawn or a moved SCRIPT', () => {
    const real = readFileSync(new URL('./x402-live-script.fork.test.mjs', import.meta.url), 'utf8');
    expect(builtScriptSpawnProblems(real)).toEqual([]);
    const CALL = 'spawn(process.execPath, [SCRIPT, ...args], { env: {}, shell: false,';
    const DEFINITION = "const SCRIPT = fileURLToPath(new URL('../dist/live-cli.js', import.meta.url));";
    const IMPORT = "import { spawn } from 'node:child_process';";
    const swap = (from: string, to: string) => {
      expect(real.includes(from), from).toBe(true);
      return real.replace(from, to);
    };
    const cases: { name: string; source: string; code: string }[] = [
      { name: 'a second spawn', source: `${real}\nspawn(process.execPath, [SCRIPT]);\n`, code: 'spawn-count' },
      {
        name: 'the environment passed on',
        source: swap(CALL, CALL.replace('env: {}', 'env: process.env')),
        code: 'spawn-call',
      },
      { name: 'a shell', source: swap(CALL, CALL.replace('shell: false', 'shell: true')), code: 'spawn-call' },
      {
        name: 'a command made from a template',
        source: swap(CALL, CALL.replace('spawn(process.execPath,', `spawn(\`${'$'}{process.execPath}\`,`)),
        code: 'command-built',
      },
      {
        name: 'a command joined from text',
        source: swap(CALL, CALL.replace('spawn(process.execPath,', "spawn(process.execPath + ' ' + SCRIPT,")),
        code: 'command-built',
      },
      { name: 'execFile as well', source: `${real}\nexecFile(process.execPath, []);\n`, code: 'other-process-call' },
      {
        name: 'another import from child_process',
        source: swap(IMPORT, "import { execFileSync, spawn } from 'node:child_process';"),
        code: 'child-process-import',
      },
      {
        name: 'SCRIPT from the environment',
        source: swap(DEFINITION, 'const SCRIPT = process.env.LIVE_SCRIPT;'),
        code: 'script-definition',
      },
      {
        name: 'SCRIPT from an argument',
        source: swap(DEFINITION, 'const SCRIPT = process.argv[2];'),
        code: 'script-definition',
      },
      {
        name: 'SCRIPT pointing at another built file',
        source: swap(DEFINITION, DEFINITION.replace('dist/live-cli.js', 'dist/wallet-cli.js')),
        code: 'script-definition',
      },
      { name: 'SCRIPT defined twice', source: `${real}\n${DEFINITION}\n`, code: 'script-definition' },
      {
        name: 'SCRIPT assigned again',
        source: `${real}\nSCRIPT = '/elsewhere/live-cli.js';\n`,
        code: 'script-assigned',
      },
    ];
    for (const c of cases) expect(builtScriptSpawnProblems(c.source), c.name).toContain(c.code);
  });

  it('typed-data.ts imports only hashing and the shared constants, does no input or output, and stays inside the runner', () => {
    const source = readFileSync(new URL('../src/typed-data.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.length > 0).toBe(true);
    const ALLOWED = ['@dabsproof/evm', '@dabsproof/registry', '@dabsproof/brand', 'node:buffer'];
    for (const s of specifiers) {
      const ok = ALLOWED.includes(s) || s === '@noble/hashes' || s.startsWith('@noble/hashes/') || s.startsWith('./');
      expect(ok, s).toBe(true);
    }
    // No dynamic import or require either, so the list above is the whole list.
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'node:fs',
      'node:child_process',
      'node:net',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // Nothing outside the runner names the file or its exports: tracked files and new files not yet
    // committed, ignored files left out.
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['typed-data', 'transferDigest', 'TRANSFER_DOMAIN_SEPARATOR', 'TRANSFER_DOMAIN'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('authorise.ts imports only the allowed modules, has no time, randomness or output of its own, and stays inside the runner', () => {
    const source = readFileSync(new URL('../src/authorise.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.length > 0).toBe(true);
    const ALLOWED = ['@dabsproof/registry', '@dabsproof/evm', '@dabsproof/brand'];
    for (const s of specifiers) expect(ALLOWED.includes(s) || s.startsWith('./'), s).toBe(true);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:crypto',
      'node:fs',
      'node:child_process',
      'node:net',
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'Date.now',
      'Math.random',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // The nonce and digest are read through readPlanForSigning only: no runner source file other than
    // authorise.ts and signer.ts names it.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(
      srcFiles
        .filter((f) => readFileSync(f, 'utf8').includes('readPlanForSigning'))
        .map((f) => basename(f))
        .sort(),
    ).toEqual(['authorise.ts', 'signer.ts']);
    // Nothing outside the runner names the file or its exports (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['authorise.ts', 'readPlanForSigning', 'isCheckedPlan', 'CheckedPlan', 'AuthoriseReason'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('journal-format.ts imports no node: module and only the allowed packages, has no time, randomness or output, and stays inside the runner', () => {
    const source = readFileSync(new URL('../src/journal-format.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.length > 0).toBe(true);
    const ALLOWED = ['@dabsproof/registry', '@dabsproof/evm'];
    for (const s of specifiers) expect(ALLOWED.includes(s) || s.startsWith('./'), s).toBe(true);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'Date.now',
      'Math.random',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // Nothing outside the runner names the file or its exports (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['journal-format', 'buildLine', 'parseJournal', 'findUnfinished', 'checkOrder', 'JournalEntry'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('journal.ts uses only the allowed file calls and modules, touches no key, has no output, and stays inside the runner', () => {
    const source = readFileSync(new URL('../src/journal.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './git-folder.js',
      './journal-format.js',
      '@dabsproof/brand',
      'node:fs',
      'node:path',
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // From node:fs, exactly these names: open, fstat, lstat, read, write, fsync, close and the flags.
    expect(source.match(/^import [^;]*? from 'node:fs';$/gm)).toEqual([
      "import {\n  closeSync,\n  constants,\n  fstatSync,\n  fsyncSync,\n  lstatSync,\n  openSync,\n  readSync,\n  realpathSync,\n  writeSync,\n} from 'node:fs';",
    ]);
    // No call that deletes, shortens, renames, links, copies, makes or changes the mode or owner of anything.
    const CHANGES =
      /\b(?:unlink|rm|rmdir|truncate|ftruncate|rename|copyFile|cp|symlink|link|chmod|lchmod|fchmod|chown|lchown|fchown|writeFile|appendFile|mkdir|mkdtemp|utimes|futimes|createWriteStream)(?:Sync)?\s*\(/;
    expect(CHANGES.test(source)).toBe(false);
    for (const banned of [
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'node:child_process',
      'node:net',
      'node:crypto',
      'Date.now',
      'Math.random',
      'typed-data',
      'authorise',
      'signer',
      'wallet',
      '@noble',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // Nothing outside the runner names the file or its exports (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = [
      'journal.ts',
      'journal.js',
      'openJournal',
      'JournalHandle',
      'MAX_JOURNAL_BYTES',
      'JOURNAL_FILE_NAME',
    ];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);
  it('signer.ts reads only, imports only the allowed modules, has no output, and is the one source that signs', () => {
    const source = readFileSync(new URL('../src/signer.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    // Exactly these modules: no journal, journal-format, send, fund or chain module, and no core.
    expect(specifiers.sort()).toEqual([
      './authorise.js',
      './wallet-path.js',
      '@dabsproof/evm',
      '@noble/curves/secp256k1.js',
      '@noble/hashes/utils.js',
      'node:fs',
      'node:path',
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // From node:fs, read-only calls only; from wallet-path.ts, the folder parts only (and nothing from
    // wallet.ts, which writes keys).
    expect(source.match(/^import [^;]*? from 'node:fs';$/gm)).toEqual([
      "import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';",
    ]);
    expect(source.match(/^import [^;]*? from '\.\/wallet-path\.js';$/gm)).toEqual([
      "import { walletFolderParts } from './wallet-path.js';",
    ]);
    const CHANGES =
      /\b(?:writeSync|write|writeFile|appendFile|unlink|rm|rmdir|rename|truncate|ftruncate|chmod|fchmod|lchmod|chown|fchown|lchown|copyFile|cp|symlink|link|mkdir|mkdtemp|utimes|futimes|createWriteStream|fsync)(?:Sync)?\s*\(/;
    expect(CHANGES.test(source)).toBe(false);
    for (const banned of [
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'node:child_process',
      'node:net',
      'node:crypto',
      'Date.now',
      'Math.random',
      '@dabsproof/core',
      'journal',
      'createWallets',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // The file's bytes are never made into text: the only toString is the label method and the one
    // that writes v as hex.
    const withoutAllowed = source.replace('toString(): string {', '').replace('(27 + recId).toString(16)', '');
    expect(/toString\(|TextDecoder|String\.fromCharCode|Buffer\./.test(withoutAllowed)).toBe(false);

    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const text = (f: string) => readFileSync(f, 'utf8');
    // (a) Only signer.ts, wallet.ts and wallet-cli.ts may name a key file, and the paid command, which only looks
    // at it by metadata: see its own pin.
    const KEY_FILE = /\.key\b|buyer\.key|relayer\.key/;
    const naming = srcFiles.filter((f) => KEY_FILE.test(text(f))).map((f) => basename(f));
    expect(
      naming.every((n) => ['signer.ts', 'site-check-cli.ts', 'wallet.ts', 'wallet-cli.ts'].includes(n)),
      naming.join(','),
    ).toBe(true);
    expect(naming.includes('signer.ts')).toBe(true);
    // (b) Only signer.ts imports the curve library.
    const CURVES = /(?:\bfrom\s*|\bimport\s*\(\s*)['"`]@noble\/curves(?:\/[^'"`]*)?['"`]/;
    expect(srcFiles.filter((f) => CURVES.test(text(f))).map((f) => basename(f))).toEqual(['signer.ts']);

    // (e) Nothing outside the runner names the file, its function or its key file name.
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['signer.ts', 'signer.js', 'signPlan', 'SignedPayment', 'SignReason', 'buyer.key', 'relayer.key'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);
  it('terms.ts imports nothing, uses no Node built-in, has no output, and stays inside the runner', () => {
    const source = readFileSync(new URL('../src/terms.ts', import.meta.url), 'utf8');
    // No import of any kind, static or dynamic.
    expect(/^\s*import\s/m.test(source)).toBe(false);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'Date.now',
      'Math.random',
      'Buffer',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // Nothing outside the runner names the file or its exports (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    // The file name as a whole word, so that names such as same-terms.json are not counted.
    const FILE_NAME = /(?:^|[^A-Za-z0-9_-])terms\.(?:ts|js)(?![A-Za-z0-9])/;
    const NAMES = ['parseRequiredHeader', 'TermsReason', 'RequiredEntry'];
    const named = outside.filter((f) => {
      const t = readFileSync(join(root, f), 'utf8');
      return FILE_NAME.test(t) || NAMES.some((n) => t.includes(n));
    });
    expect(named).toEqual([]);
  }, 30_000);
  it('payment-header.ts imports nothing, has no output, and only pay.ts, site-pay.ts and the tests may import it', () => {
    const source = readFileSync(new URL('../src/payment-header.ts', import.meta.url), 'utf8');
    expect(/^\s*import\s/m.test(source)).toBe(false);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.stdout',
      'process.stderr',
      'process.env',
      'Date.now',
      'Math.random',
      'Buffer',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // The module named as a whole word, so that codes such as payment-header-not-allowed are not counted.
    const NAME = /(?:^|[^A-Za-z0-9_-])payment-header(?:\.(?:ts|js))?(?![A-Za-z0-9_-])/;
    // In the runner's source, only pay.ts and site-pay.ts may name it, as well as the file itself.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const naming = srcFiles
      .filter((f) => basename(f) !== 'payment-header.ts' && NAME.test(readFileSync(f, 'utf8')))
      .map((f) => basename(f));
    expect(
      naming.every((n) => n === 'pay.ts' || n === 'site-pay.ts'),
      naming.join(','),
    ).toBe(true);
    // Nothing outside the runner names it (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['buildPaymentHeader', 'PaymentHeaderReason', 'PAYMENT_HEADER_NAME'];
    const named = outside.filter((f) => {
      const t = readFileSync(join(root, f), 'utf8');
      return NAME.test(t) || NAMES.some((n) => t.includes(n));
    });
    expect(named).toEqual([]);
  }, 30_000);
  it('pay.ts sends only through sendLocal, imports only the allowed modules, touches no key or file, and only the tests and the six named run modules import it', () => {
    const source = readFileSync(new URL('../src/pay.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './authorise.js',
      './budget.js',
      './journal.js',
      './payment-header.js',
      './send.js',
      './signer.js',
      './target.js',
      './terms.js',
      '@dabsproof/core',
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // journal.ts is imported for its type only: the journal handle comes from the caller.
    expect(source.includes("import type { JournalHandle } from './journal.js';")).toBe(true);
    for (const banned of [
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'readPlanForSigning',
      '@noble',
      'buyer.key',
      'relayer.key',
      'openJournal',
      'acknowledgeUnfinished',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // The file named as a whole word, so that names such as payment-header.ts are not counted.
    const NAME = /(?:^|[^A-Za-z0-9_-])pay\.(?:ts|js)(?![A-Za-z0-9])/;
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'pay.ts');
    const importing = srcFiles.filter((f) => {
      const t = readFileSync(f, 'utf8');
      return NAME.test(t) || t.includes('payOnce');
    });
    // Seven runner files may import it, each with exactly its import line below: live-x402-01-run.ts
    // (no payOnce), live-x402-02-run.ts (no payThenReplay), live-x402-03-run.ts,
    // live-x402-03-cross-run.ts, live-x402-04-run.ts (no payThenReplay), live-x402-09-run.ts (no
    // payThenReplay) and live-x402-09-own-run.ts (no payThenReplay). Every other runner source file still
    // names neither.
    expect(importing.map((f) => basename(f)).sort()).toEqual([
      'live-x402-01-run.ts',
      'live-x402-02-run.ts',
      'live-x402-03-cross-run.ts',
      'live-x402-03-run.ts',
      'live-x402-04-run.ts',
      'live-x402-09-own-run.ts',
      'live-x402-09-run.ts',
    ]);
    const badText = readFileSync(new URL('../src/live-x402-09-run.ts', import.meta.url), 'utf8');
    expect(badText.includes('payThenReplay')).toBe(false);
    expect(badText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce } from './pay.js';",
    ]);
    const ownText = readFileSync(new URL('../src/live-x402-09-own-run.ts', import.meta.url), 'utf8');
    expect(ownText.includes('payThenReplay')).toBe(false);
    expect(ownText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce, payUnderOnce } from './pay.js';",
    ]);
    const crossText = readFileSync(new URL('../src/live-x402-03-cross-run.ts', import.meta.url), 'utf8');
    expect(crossText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce, payThenReplay, type ReplayResult, sendablePath } from './pay.js';",
    ]);
    const queryText = readFileSync(new URL('../src/live-x402-03-run.ts', import.meta.url), 'utf8');
    expect(queryText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce, payThenReplay, type ReplayResult } from './pay.js';",
    ]);
    const runText = readFileSync(new URL('../src/live-x402-01-run.ts', import.meta.url), 'utf8');
    expect(runText.includes('payOnce')).toBe(false);
    expect(runText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type CopyResult, type PayInput, payThenReplay, type ReplayResult } from './pay.js';",
    ]);
    const cacheText = readFileSync(new URL('../src/live-x402-04-run.ts', import.meta.url), 'utf8');
    expect(cacheText.includes('payThenReplay')).toBe(false);
    expect(cacheText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce } from './pay.js';",
    ]);
    const raceText = readFileSync(new URL('../src/live-x402-02-run.ts', import.meta.url), 'utf8');
    expect(raceText.includes('payThenReplay')).toBe(false);
    expect(raceText.match(/^import [^;]*? from '\.\/pay\.js';$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce } from './pay.js';",
    ]);
    // Nothing outside the runner names it (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const named = outside.filter((f) => {
      const t = readFileSync(join(root, f), 'utf8');
      return (
        NAME.test(t) ||
        t.includes('payOnce') ||
        t.includes('PayResult') ||
        t.includes('payThenReplay') ||
        t.includes('ReplayResult')
      );
    });
    expect(named).toEqual([]);
  }, 30_000);
  it('payUnderOnce: only pay.ts names it in the runner source, nothing outside the runner names it, pay.ts signs and builds a header once, and the default entry points pass no underpay', () => {
    const source = readFileSync(new URL('../src/pay.ts', import.meta.url), 'utf8');
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const naming = (f: string) => readFileSync(f, 'utf8').includes('payUnderOnce');
    // Only pay.ts and the X402-09 run module for both parts, which imports it with exactly this line.
    expect(
      srcFiles
        .filter(naming)
        .map((f) => basename(f))
        .sort(),
    ).toEqual(['live-x402-09-own-run.ts', 'pay.ts']);
    const ownRun = readFileSync(new URL('../src/live-x402-09-own-run.ts', import.meta.url), 'utf8');
    expect(ownRun.match(/^import [^;]*?payUnderOnce[^;]*? from [^;]*;$/gm)).toEqual([
      "import { type PayInput, type PayResult, payOnce, payUnderOnce } from './pay.js';",
    ]);
    // Named here as well, so the rule stays plain if the list above grows: no outside-site file, no entry
    // builder, no command or live-script file, and no runner script.
    const entryFiles = srcFiles.filter((f) => {
      const n = basename(f);
      return (
        n.startsWith('site-') || n.includes('-cli') || ['live-entries.ts', 'live-run-all.ts', 'index.ts'].includes(n)
      );
    });
    expect(entryFiles.length > 0).toBe(true);
    expect(entryFiles.filter(naming).map((f) => basename(f))).toEqual([]);
    const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
    expect(
      readdirSync(scripts)
        .map((f) => join(scripts, f))
        .filter(naming),
    ).toEqual([]);
    // Nothing outside the runner names it (tracked and new files, ignored left out).
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    expect(outside.filter((f) => naming(join(root, f)))).toEqual([]);
    // One signature and one header per attempt: each named once in pay.ts.
    expect(source.match(/\bsignPlan\(/g)?.length).toBe(1);
    expect(source.match(/\bbuildPaymentHeader\(/g)?.length).toBe(1);
    // Every call of attempt, in file order: payOnce, payUnderOnce, payThenReplay, the route check. Only
    // payUnderOnce passes an underpay; every default entry point ends its call with null.
    const calls = [...source.matchAll(/\battempt\(([^()]*)\)/g)].map((m) => m[1] ?? '');
    expect(calls).toEqual([
      'input, 1, null, sendOne, null',
      'input, 1, problem, sendOne, under',
      'paths?.input ?? input, w.first, problem, sendWaves, null',
      'copy, 0, problem, sendFirstWave, null',
    ]);
    // The one context set: marked in one place, and the second authorise only behind underpay.
    expect(source.match(/\bunderpaid\.add\(/g)?.length).toBe(1);
    expect(source.match(/\bauthorise\(/g)?.length).toBe(2);
    expect(source.includes('    if (underpay !== null) {\n      // Underpay only, before any slot')).toBe(true);
  }, 30_000);
  it('the outage code: only pay.ts, the outside payment step and the bad-payment sender name core’s constant or read the error code, no source holds its text, and the run modules and judges copy the flag only', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const naming = (text: string) =>
      srcFiles
        .filter((f) => readFileSync(f, 'utf8').includes(text))
        .map((f) => basename(f))
        .sort();
    expect(naming('FACILITATOR_UNAVAILABLE')).toEqual(['bad-signature-get.ts', 'pay.ts', 'site-pay.ts']);
    expect(naming('errorCode')).toEqual(['bad-signature-get.ts', 'pay.ts', 'site-pay.ts']);
    expect(naming('facilitator_unavailable')).toEqual([]);
    expect(naming('demo-seller')).toEqual([]);
    expect(naming('unavailable === true')).toEqual([
      'live-x402-01-run.ts',
      'live-x402-01.ts',
      'live-x402-03-cross-run.ts',
      'live-x402-03-cross.ts',
      'live-x402-03-run.ts',
      'live-x402-03.ts',
      'live-x402-04-run.ts',
      'live-x402-04.ts',
      'live-x402-09-own-run.ts',
      'live-x402-09.ts',
      'pay.ts',
      'site-x402-01-run.ts',
      'site-x402-03-run.ts',
      'site-x402-04-run.ts',
    ]);
  });

  it('acknowledgeUnfinished is named only in journal.ts and ack-cli.ts among the runner sources, and nowhere outside the runner', () => {
    // A whole-word match, so that a longer name which merely contains acknowledgeUnfinished is not counted as naming it.
    const NAME = /(?<![A-Za-z0-9_$])acknowledgeUnfinished(?![A-Za-z0-9_$])/;
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    expect(
      srcFiles
        .filter((f) => NAME.test(readFileSync(f, 'utf8')))
        .map((f) => basename(f))
        .sort(),
    ).toEqual(['ack-cli.ts', 'journal.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    expect(outside.filter((f) => NAME.test(readFileSync(join(root, f), 'utf8')))).toEqual([]);
  }, 30_000);

  it('ack-cli.ts and its wrapper import only what they need, send nothing, read no environment or key, and stay inside the runner', () => {
    const specifiersOf = (s: string) => [...s.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const cli = readFileSync(new URL('../src/ack-cli.ts', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../src/ack-cli-main.ts', import.meta.url), 'utf8');
    // ack-cli.ts: the journal only, and no output, process, clock or randomness of its own.
    expect(specifiersOf(cli)).toEqual(['./journal.js']);
    for (const banned of ['node:', 'process.', 'console', 'Date.now', 'Math.random', 'fetch', '.key']) {
      expect(cli.includes(banned), `ack-cli.ts: ${banned}`).toBe(false);
    }
    // The wrapper: ack-cli.ts, one read-only call from node:fs, and node:url; no environment.
    expect(specifiersOf(main).sort()).toEqual(['./ack-cli.js', 'node:fs', 'node:url']);
    expect(main.match(/^import [^;]*? from 'node:fs';$/gm)).toEqual(["import { realpathSync } from 'node:fs';"]);
    for (const banned of ['process.env', 'homedir', 'console', 'fetch', 'child_process', '.key', 'journal']) {
      expect(main.includes(banned), `ack-cli-main.ts: ${banned}`).toBe(false);
    }
    for (const s of [cli, main]) expect(/\bimport\s*\(|\brequire\s*\(/.test(s)).toBe(false);
    // Nothing outside the runner names either file, and the CLI's source does not.
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    expect(outside.filter((f) => readFileSync(join(root, f), 'utf8').includes('ack-cli'))).toEqual([]);
  }, 30_000);

  it('live-x402-01-run.ts is the only runner file that imports pay.ts, reads no header, body or record, and only the entry builder names it', () => {
    const source = readFileSync(new URL('../src/live-x402-01-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual(['./live-x402-01.js', './pay.js']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // From each copy only wave, sent, code, status and paid; no registry, output, clock or network.
    for (const banned of [
      '.record',
      '.body',
      'receiptSuccess',
      'paidHeaders',
      '@dabsproof/registry',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'fetch',
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
    // Among the other runner source files only the entry builder names it, and nothing outside the runner does.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-01-run.ts');
    expect(
      srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-x402-01-run')).map((f) => basename(f)),
    ).toEqual(['live-entries.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-x402-01-run', 'runBurst', 'runLateReplay', 'judgeReplay', 'summariseCopies'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-x402-04-run.ts and unpaid-get.ts: their imports, no reply content or payment header, and only the listed files name them', () => {
    const specifiersOf = (s: string) =>
      [...s.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    const PAYMENT_HEADERS = ['payment-signature', 'x-payment', 'payment-required', 'payment-response', 'PAYMENT-'];
    const COMMON_BANS = ['node:', 'console', 'process.', 'Date.now', 'Math.random'];
    // The run module: the payment step, the judges and the helper only; it never reads reply content
    // or headers itself (body and record as whole words, and responseHeaders, do not appear).
    const run = readFileSync(new URL('../src/live-x402-04-run.ts', import.meta.url), 'utf8');
    expect(specifiersOf(run)).toEqual(['./live-x402-04.js', './pay.js', './unpaid-get.js']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(run)).toBe(false);
    expect(/\bbody\b|\brecord\b|responseHeaders|\bfetch\b/.test(run)).toBe(false);
    for (const banned of [...PAYMENT_HEADERS, ...COMMON_BANS, 'payThenReplay']) {
      expect(run.includes(banned), `live-x402-04-run.ts: ${banned}`).toBe(false);
    }
    // The helper: one GET through sendLocal; core keeps the reply; no payment header; the reply's bytes
    // go only to recordRequest, and the result holds only the fixed facts.
    const get = readFileSync(new URL('../src/unpaid-get.ts', import.meta.url), 'utf8');
    expect(specifiersOf(get)).toEqual(['./send.js', './target.js', '@dabsproof/core']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(get)).toBe(false);
    expect(/\bfetch\s*\(|sendLocalJson/.test(get)).toBe(false);
    expect(get.match(/sendLocal\(/g)?.length).toBe(1);
    expect(get.match(/reply\.body/g)).toEqual(['reply.body']);
    expect(get.includes('body: reply.body,')).toBe(true);
    for (const banned of [...PAYMENT_HEADERS, ...COMMON_BANS]) {
      expect(get.includes(banned), `unpaid-get.ts: ${banned}`).toBe(false);
    }
    // No other runner source file names either, except the entry builder importing the run module and the
    // run modules importing the helper.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const naming = (name: string, self: string) =>
      srcFiles.filter((f) => basename(f) !== self && readFileSync(f, 'utf8').includes(name)).map((f) => basename(f));
    expect(naming('live-x402-04-run', 'live-x402-04-run.ts')).toEqual(['live-entries.ts']);
    // The settlement, query and cross-route run modules, and the fake-payment and bad-payment helpers,
    // may also name the helper, for replyFacts only.
    expect(naming('unpaid-get', 'unpaid-get.ts').sort()).toEqual([
      'bad-signature-get.ts',
      'fake-payment-get.ts',
      'live-x402-02-run.ts',
      'live-x402-03-cross-run.ts',
      'live-x402-03-run.ts',
      'live-x402-04-run.ts',
      'live-x402-09-own-run.ts',
      'live-x402-09-run.ts',
    ]);
    const ownRun = readFileSync(new URL('../src/live-x402-09-own-run.ts', import.meta.url), 'utf8');
    expect(ownRun.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    const badRun = readFileSync(new URL('../src/live-x402-09-run.ts', import.meta.url), 'utf8');
    expect(badRun.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    const fakeGet = readFileSync(new URL('../src/fake-payment-get.ts', import.meta.url), 'utf8');
    expect(fakeGet.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    const badGet = readFileSync(new URL('../src/bad-signature-get.ts', import.meta.url), 'utf8');
    expect(badGet.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    const queryRun = readFileSync(new URL('../src/live-x402-03-run.ts', import.meta.url), 'utf8');
    expect(queryRun.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    const crossRun = readFileSync(new URL('../src/live-x402-03-cross-run.ts', import.meta.url), 'utf8');
    expect(crossRun.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    const raceRun = readFileSync(new URL('../src/live-x402-02-run.ts', import.meta.url), 'utf8');
    expect(raceRun.match(/^import [^;]*? from '\.\/unpaid-get\.js';$/gm)).toEqual([
      "import { replyFacts } from './unpaid-get.js';",
    ]);
    // Nothing outside the runner names them.
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-x402-04-run', 'unpaid-get', 'runCacheCheck', 'judgeCache', 'unpaidGet', 'replyFacts'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-x402-03-run.ts: its imports, no reply content, header or payment header of its own, and only the entry builder names it', () => {
    const source = readFileSync(new URL('../src/live-x402-03-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual(['./live-x402-03.js', './pay.js', './unpaid-get.js']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // No reply content and no header of any kind: body and header as whole words, responseHeaders and
    // the payment header names do not appear.
    expect(/\bbody\b|\bheaders?\b|responseHeaders|\bfetch\b/i.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'cache-control',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
    ]) {
      expect(source.includes(banned), `live-x402-03-run.ts: ${banned}`).toBe(false);
    }
    // A copy's record is only ever handed, unopened, to replyFacts: every whole-word use of record is
    // one such call.
    const records = source.match(/\brecord\b/g) ?? [];
    const handed = source.match(/replyFacts\([A-Za-z0-9_.]*\.record\)/g) ?? [];
    expect(records.length > 0 && records.length === handed.length).toBe(true);
    // Among the other runner source files only the entry builder names it, and nothing outside the runner does.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-03-run.ts');
    expect(
      srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-x402-03-run')).map((f) => basename(f)),
    ).toEqual(['live-entries.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-x402-03-run', 'runQueryCheck', 'summariseVariant', 'inputsProblem', 'sumSpent'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-x402-03-cross.ts is pure: its two imports, no time, randomness, output or payment code, and only its two run modules and the entry builder name it', () => {
    const source = readFileSync(new URL('../src/live-x402-03-cross.ts', import.meta.url), 'utf8');
    const lines = source.match(/^import [^;]*? from ['"][^'"]+['"];$/gm) ?? [];
    expect(lines).toEqual([
      "import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';",
      "import type { PaidCopySummary } from './live-x402-03.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'fetch',
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'sendLocal',
      'unpaid-get',
    ]) {
      expect(source.includes(banned), `live-x402-03-cross.ts: ${banned}`).toBe(false);
    }
    // Only its run module, the outside X402-03 run module, and the entry builder (whose import of the run module
    // holds this name), name it among the other runner source files. Sorted, as the folder's own order is not fixed.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const others = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-03-cross.ts');
    expect(
      others
        .filter((f) => readFileSync(f, 'utf8').includes('live-x402-03-cross'))
        .map((f) => basename(f))
        .sort(),
    ).toEqual(['live-entries.ts', 'live-x402-03-cross-run.ts', 'site-x402-03-run.ts']);
  });

  it('live-x402-03-cross-run.ts: its imports, no reply content, header or payment header of its own, and only the entry builder names it', () => {
    const source = readFileSync(new URL('../src/live-x402-03-cross-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual(['./live-x402-03-cross.js', './live-x402-03.js', './pay.js', './unpaid-get.js']);
    expect(source.includes("import type { PaidCopySummary } from './live-x402-03.js';")).toBe(true);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // No reply content and no header of any kind: body and header as whole words, responseHeaders and
    // the payment header names do not appear.
    expect(/\bbody\b|\bheaders?\b|responseHeaders|\bfetch\b/i.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'cache-control',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
    ]) {
      expect(source.includes(banned), `live-x402-03-cross-run.ts: ${banned}`).toBe(false);
    }
    // A copy's record is only ever handed, unopened, to replyFacts: every whole-word use of record is
    // one such call.
    const records = source.match(/\brecord\b/g) ?? [];
    const handed = source.match(/replyFacts\([A-Za-z0-9_.]*\.record\)/g) ?? [];
    expect(records.length > 0 && records.length === handed.length).toBe(true);
    // Among the other runner source files only the entry builder names it, and nothing outside the runner does.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-03-cross-run.ts');
    expect(
      srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-x402-03-cross-run')).map((f) => basename(f)),
    ).toEqual(['live-entries.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-x402-03-cross', 'runCrossRouteCheck', 'judgeCrossRoute', 'summariseCross'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('only these runner files import send.ts, and only these name the payment-signature header', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const text = (f: string) => readFileSync(f, 'utf8');
    expect(
      srcFiles
        .filter((f) => /from '\.\/send\.js'/.test(text(f)))
        .map((f) => basename(f))
        .sort(),
    ).toEqual([
      'bad-signature-get.ts',
      'chain-process.ts',
      'fake-payment-get.ts',
      'fund.ts',
      'index.ts',
      'live-cli.ts',
      'live-x402-05-run.ts',
      'pay.ts',
      'probe.ts',
      'unpaid-get.ts',
    ]);
    expect(
      srcFiles
        .filter((f) => /payment-signature/i.test(text(f)))
        .map((f) => basename(f))
        .sort(),
    ).toEqual([
      'bad-signature-get.ts',
      'fake-payment-get.ts',
      'live-x402-05-run.ts',
      'pay.ts',
      'payment-header.ts',
      'probe.ts',
      'site-payment.ts',
    ]);
  });

  it('a sealed outside payment: only the outside payment step may seal or drop one, and only the outside sender may open one', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const text = (f: string) => readFileSync(join(own, f), 'utf8');
    const others = readdirSync(own, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && f !== 'site-payment.ts');
    expect(others.length > 0).toBe(true);
    /** Every other source file that names this, apart from the ones allowed to. */
    const notAllowed = (pattern: RegExp, allowed: readonly string[]) =>
      others.filter((f) => pattern.test(text(f)) && !allowed.includes(f));
    expect(notAllowed(/sealPayment|dropPayment/, ['site-pay.ts'])).toEqual([]);
    expect(notAllowed(/openPayment/, ['site-send.ts'])).toEqual([]);
    // The gate may name the type only. No file may take the whole module, or pass it on, under another name.
    expect(notAllowed(/site-payment/, ['site-gate.ts', 'site-pay.ts', 'site-send.ts'])).toEqual([]);
    const gateImports = text('site-gate.ts').match(/^import .*site-payment.*$/gm) ?? [];
    expect(gateImports.filter((line) => line !== "import type { SitePayment } from './site-payment.js';")).toEqual([]);
    expect(notAllowed(/\*\s*(?:as \w+\s*)?from\s*['"]\.\/site-payment|export [^;]*site-payment/, [])).toEqual([]);
    expect(notAllowed(/(?:import|require)\s*\(\s*['"`][^'"`]*site-payment/, [])).toEqual([]);
  });

  it('fake-payment-get.ts: its imports, an unsigned fake only, one reply header read, no output, and only the facilitator check run module names it', () => {
    const source = readFileSync(new URL('../src/fake-payment-get.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    // No signer, typed data, payment step, authorise or payment-header module: the fake is built by hand.
    expect(specifiers).toEqual(['./send.js', './target.js', './terms.js', './unpaid-get.js', '@dabsproof/core']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'sendLocalJson',
      'x-payment',
      'buyer.key',
      'readPlanForSigning',
    ]) {
      expect(source.includes(banned), `fake-payment-get.ts: ${banned}`).toBe(false);
    }
    expect(/\bfetch\s*\(/.test(source)).toBe(false);
    // Unsigned: no signature or nonce field is ever built.
    expect(/\bsignature\s*:|\bnonce\s*:|\bfrom\s*:/.test(source)).toBe(false);
    // Exactly two sends; the only reply header read is the 402's PAYMENT-REQUIRED; the second reply's
    // headers and body go only to recordRequest.
    expect(source.match(/sendLocal\(/g)?.length).toBe(2);
    expect(source.match(/\b\w+\.headers\b/g)).toEqual(['unpaid.headers', 'reply.headers']);
    expect(source.includes("unpaid.headers['payment-required']")).toBe(true);
    expect(source.includes('responseHeaders: reply.headers,')).toBe(true);
    expect(source.match(/\.body\b/g)).toEqual(['.body']);
    expect(source.includes('body: reply.body,')).toBe(true);
    // Only the facilitator check's run module names it, with exactly this import line.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const others = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'fake-payment-get.ts');
    expect(others.filter((f) => readFileSync(f, 'utf8').includes('fake-payment-get')).map((f) => basename(f))).toEqual([
      'live-x402-06-run.ts',
    ]);
    const runText = readFileSync(new URL('../src/live-x402-06-run.ts', import.meta.url), 'utf8');
    expect(runText.match(/^import [^;]*? from '\.\/fake-payment-get\.js';$/gm)).toEqual([
      "import { type FakePaymentGetResult, fakePaymentGet } from './fake-payment-get.js';",
    ]);
  });

  it('live-x402-06.ts is pure: its one import, no time, randomness, output, sending or payment code, and only its run module names it', () => {
    const source = readFileSync(new URL('../src/live-x402-06.ts', import.meta.url), 'utf8');
    const lines = source.match(/^import [^;]*? from ['"][^'"]+['"];$/gm) ?? [];
    expect(lines).toEqual([
      "import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'fetch',
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'sendLocal',
      'unpaid-get',
      'fake-payment-get',
    ]) {
      expect(source.includes(banned), `live-x402-06.ts: ${banned}`).toBe(false);
    }
    // Only its run module names it among the other runner source files.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const others = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-06.ts');
    expect(others.filter((f) => readFileSync(f, 'utf8').includes('live-x402-06')).map((f) => basename(f))).toEqual([
      'live-x402-06-run.ts',
    ]);
  });

  it('live-x402-06-run.ts: its imports, no payment, key, journal, header or reply content, no facilitator package, and nothing else names it', () => {
    const source = readFileSync(new URL('../src/live-x402-06-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual(['./budget.js', './fake-payment-get.js', './live-x402-01.js', './live-x402-06.js']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // No reply content and no header of any kind: body, record and header as whole words, and
    // responseHeaders, do not appear.
    expect(/\bbody\b|\brecord\b|responseHeaders|\bfetch\b/.test(source)).toBe(false);
    expect(/\bheaders?\b/i.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'signer',
      'authorise',
      'payment-header',
      'openJournal',
      'journal.js',
      'buyer.key',
      'sendLocal',
      'standin.js',
      'startStandIn',
      '@x402',
      'facilitator-local',
    ]) {
      expect(source.includes(banned), `live-x402-06-run.ts: ${banned}`).toBe(false);
    }
    // No other runner source file names it, and nothing outside the runner does.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-06-run.ts');
    expect(srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-x402-06-run'))).toEqual([]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = [
      'live-x402-06',
      'runFacilitatorCheck',
      'judgeStandinAlwaysValid',
      'judgeFacilitatorError',
      'fakePaymentGet',
    ];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('bad-signature-get.ts: its imports, random bytes and no signing, key, wallet or payment code, two sends, no output, and only the X402-09 run module names it', () => {
    const source = readFileSync(new URL('../src/bad-signature-get.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './send.js',
      './target.js',
      './terms.js',
      './unpaid-get.js',
      '@dabsproof/core',
      '@dabsproof/evm',
      'node:crypto',
    ]);
    expect(source.match(/^import [^;]*? from 'node:crypto';$/gm)).toEqual([
      "import { randomBytes } from 'node:crypto';",
    ]);
    expect(source.match(/node:[a-z_]+/g)).toEqual(['node:crypto']);
    // One line from the evm package, for one name: whether a number is on the curve. The package is named
    // nowhere else in the file.
    expect(source.match(/^.*@dabsproof\/evm.*$/gm)).toEqual(["import { decompressPublicKey } from '@dabsproof/evm';"]);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'sendLocalJson',
      'x-payment',
      'signer',
      'authorise',
      'payment-header',
      "'./pay.js'",
      'payOnce',
      'wallet',
      'journal',
      'buyer.key',
      'readPlanForSigning',
      'typed-data',
      'secp256k1',
      'privateKey',
      '@noble',
      '@scure',
      'viem',
    ]) {
      expect(source.includes(banned), `bad-signature-get.ts: ${banned}`).toBe(false);
    }
    // Two requests, the random bytes made in one place, every part and the header registered, and the
    // reply's bytes go only to core.
    expect(source.match(/sendLocal\(/g)?.length).toBe(2);
    expect(source.match(/randomBytes\(/g)?.length).toBe(1);
    expect(source.includes('if (!ctx.registerSecret(part)) return null;')).toBe(true);
    expect(source.includes('return ctx.registerSecret(header) ? header : null;')).toBe(true);
    expect(source.match(/reply\.body/g)).toEqual(['reply.body']);
    // No other runner source names it but the two X402-09 run modules.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'bad-signature-get.ts');
    const naming = srcFiles.filter((f) => /bad-signature-get|badSignatureGet/.test(readFileSync(f, 'utf8')));
    expect(naming.map((f) => basename(f)).sort()).toEqual(['live-x402-09-own-run.ts', 'live-x402-09-run.ts']);
    // Each hands it these fields and no other: the payer's address and the policy, never the home folder or a key.
    for (const f of naming) {
      const call = /await badSignatureGet\(\{([^}]*)\}\)/.exec(readFileSync(f, 'utf8'))?.[1] ?? '';
      expect(
        call
          .split(',')
          .map((x) => x.trim())
          .filter((x) => x !== ''),
        basename(f),
      ).toEqual([
        'target: fixed.target',
        'budget: fixed.budget',
        'route: fixed.route',
        'path: fixed.path',
        'headers: fixed.headers',
        'payer: fixed.payer',
        'policy: fixed.policy',
        'ctx: fixed.ctx',
        'clock: fixed.clock',
      ]);
    }
  });

  it('live-x402-09.ts is pure: its one import, no time, randomness, output, sending or payment code, and only its run module names it', () => {
    const source = readFileSync(new URL('../src/live-x402-09.ts', import.meta.url), 'utf8');
    expect(source.match(/^import .*$/gm)).toEqual([
      "import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|setTimeout|\bDate\b/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.',
      'Math.random',
      'randomBytes',
      'sendLocal',
      'payOnce',
      'signer',
      'authorise',
      'journal',
      'wallet',
    ]) {
      expect(source.includes(banned), `live-x402-09.ts: ${banned}`).toBe(false);
    }
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-09.ts');
    const naming = srcFiles.filter((f) => readFileSync(f, 'utf8').includes("from './live-x402-09.js'"));
    expect(naming.map((f) => basename(f)).sort()).toEqual(['live-x402-09-own-run.ts', 'live-x402-09-run.ts']);
  });

  it('live-x402-09-run.ts: its imports, no reply content, header or payment header of its own, one payment only after a clean refusal or a 2xx, and nothing names it', () => {
    const source = readFileSync(new URL('../src/live-x402-09-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual(['./bad-signature-get.js', './live-x402-09.js', './pay.js', './unpaid-get.js']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    expect(/\bbody\b|\brecord\b|responseHeaders|\bfetch\b/.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'payThenReplay',
      'sendLocal',
      'signer',
      'authorise',
      'openJournal',
      'buyer.key',
      'wallet',
      'unpaidGet',
    ]) {
      expect(source.includes(banned), `live-x402-09-run.ts: ${banned}`).toBe(false);
    }
    expect(source.match(/badSignatureGet\(/g)?.length).toBe(1);
    expect(source.match(/payOnce\(/g)?.length).toBe(1);
    expect(source.match(/\breplyFacts\(/g)?.length).toBe(1);
    expect(source.includes('if (refusedCleanly(bad) || gotSuccess(bad)) r = await payOnce(fixed);')).toBe(true);
    // Not wired into any entry yet: no other runner source names it, and nothing outside the runner names
    // the new modules.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-09-run.ts');
    expect(srcFiles.filter((f) => /live-x402-09-run|runBadSignatureCheck/.test(readFileSync(f, 'utf8')))).toEqual([]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = [
      'live-x402-09',
      'bad-signature-get',
      'badSignatureGet',
      'runBadSignatureCheck',
      'judgeInvalidSignature',
    ];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-x402-09-own-run.ts: its imports, no reply content, header or payment header of its own, one call of each step, the ordinary payment only after a clean refusal or a 2xx, and nothing names it', () => {
    const source = readFileSync(new URL('../src/live-x402-09-own-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual(['./bad-signature-get.js', './live-x402-09.js', './pay.js', './unpaid-get.js']);
    expect(source.match(/^import [^;]*? from '\.\/bad-signature-get\.js';$/gm)).toEqual([
      "import { type BadSignatureGetResult, badSignatureGet } from './bad-signature-get.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    expect(/\bbody\b|\brecord\b|responseHeaders|\bfetch\b/.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'payThenReplay',
      'sendLocal',
      'signer',
      'authorise',
      'openJournal',
      'buyer.key',
      'wallet',
      'unpaidGet',
    ]) {
      expect(source.includes(banned), `live-x402-09-own-run.ts: ${banned}`).toBe(false);
    }
    expect(source.match(/\bbadSignatureGet\(/g)?.length).toBe(1);
    expect(source.match(/\bpayUnderOnce\(/g)?.length).toBe(1);
    expect(source.match(/\bpayOnce\(/g)?.length).toBe(1);
    // Once for the lower payment's reply and once for the ordinary payment's.
    expect(source.match(/\breplyFacts\(/g)?.length).toBe(2);
    expect(source.includes('const u = await payUnderOnce({ ...fixed, underpay: OWN_TERMS_UNDERPAY });')).toBe(true);
    expect(source.includes('const refused = refusedCleanly(bad) || underpaymentRefusedCleanly(under);')).toBe(true);
    expect(source.includes('const succeeded = gotSuccess(bad) || underpaymentGotSuccess(under);')).toBe(true);
    expect(source.includes('if (refused || succeeded) {')).toBe(true);
    expect(source.includes('closing = await payOnce({ ...fixed, att, policy });')).toBe(true);
    expect(source.includes("export const OWN_TERMS_UNDERPAY = '500';")).toBe(true);
    // Not wired into any entry yet: no other runner source names it, and nothing outside the runner names
    // it or its names.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-09-own-run.ts');
    const NAMES = /live-x402-09-own-run|runBadPaymentCheck|OWN_TERMS_UNDERPAY|BAD_PAYMENT_RUN_/;
    expect(srcFiles.filter((f) => NAMES.test(readFileSync(f, 'utf8')))).toEqual([]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    expect(
      outside.filter((f) => {
        const t = readFileSync(join(root, f), 'utf8');
        return NAMES.test(t) || t.includes('judgeOwnTerms') || t.includes('payUnderOnce');
      }),
    ).toEqual([]);
  }, 30_000);

  it('live-x402-02.ts is pure: its one import, no time, randomness, output, sending, payment, chain or wallet code, and only its run module and the entry builder name it', () => {
    const source = readFileSync(new URL('../src/live-x402-02.ts', import.meta.url), 'utf8');
    const lines = source.match(/^import [^;]*? from ['"][^'"]+['"];$/gm) ?? [];
    expect(lines).toEqual([
      "import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'fetch',
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'sendLocal',
      'unpaid-get',
      'fake-payment-get',
      'balanceOf',
      'eth_',
      'fundBuyer',
      'fund.js',
      'chain.js',
      'chain-process',
      'wallet-path',
      'signer',
      'journal',
      'viem',
      '@x402',
    ]) {
      expect(source.includes(banned), `live-x402-02.ts: ${banned}`).toBe(false);
    }
    // Only its run module, and the entry builder (whose import of the run module holds this name), name it
    // among the other runner source files, and nothing outside the runner does. Sorted, as the folder's own
    // order is not fixed.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const others = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-02.ts');
    expect(
      others
        .filter((f) => readFileSync(f, 'utf8').includes('live-x402-02'))
        .map((f) => basename(f))
        .sort(),
    ).toEqual(['live-entries.ts', 'live-x402-02-run.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-x402-02', 'judgeBalanceRace'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-x402-02-run.ts: its imports, no reply content, header, payment header, clock, timer, chain or wallet code of its own, and only the entry builder names it', () => {
    const source = readFileSync(new URL('../src/live-x402-02-run.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual(['./live-x402-01.js', './live-x402-02.js', './pay.js', './unpaid-get.js']);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // No reply content and no header of any kind: body and header as whole words, responseHeaders and
    // the payment header names do not appear, and record never appears as a whole word (case-sensitive,
    // so the type Record is not counted).
    expect(/\bbody\b|\bheaders?\b|responseHeaders|\bfetch\b/i.test(source)).toBe(false);
    expect(/\brecord\b/.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'cache-control',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'setTimeout',
      'setInterval',
      'payThenReplay',
      'sendLocal',
      'signer',
      'openJournal',
      'journal.js',
      'buyer.key',
      'balanceOf',
      'eth_',
      'fundBuyer',
      'fund.js',
      'chain.js',
      'chain-process',
      'viem',
      '@x402',
    ]) {
      expect(source.includes(banned), `live-x402-02-run.ts: ${banned}`).toBe(false);
    }
    // The paid reply's kept record is only ever handed, unopened, to replyFacts, once.
    expect(source.match(/paidRecord/g)).toEqual(['paidRecord']);
    expect(source.includes('replyFacts(r.ok ? r.paidRecord : null)')).toBe(true);
    // Among the other runner source files only the entry builder names it, and nothing outside the runner does.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-x402-02-run.ts');
    expect(
      srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-x402-02-run')).map((f) => basename(f)),
    ).toEqual(['live-entries.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-x402-02-run', 'runBalanceRace', 'summarisePayment', 'settledCount'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  // live-report.ts writes out the registry sub-check id 'X402-04.paid-headers', which names a check, not a
  // read. That exact quoted string, and nothing wider, is removed before the content scan.
  const LIVE_REPORT_READS = /\bbody\b|\bheaders?\b|responseHeaders|\bfetch\b/i;
  const liveReportReads = (s: string) => LIVE_REPORT_READS.test(s.split("'X402-04.paid-headers'").join(''));

  it('the live-report.ts content scan exempts only the exact sub-check id, and still catches a real read', () => {
    expect(liveReportReads("'X402-04.paid-headers'")).toBe(false);
    for (const sample of [
      'const h = res.headers;',
      "const v = reply.headers['x'];",
      'const b = reply.body;',
      'BODY',
      'await fetch(url)',
      'r.responseHeaders',
      "'X402-04.paid-headers', res.headers",
      "'X402-04.paid-headers', reply.body",
      'X402-04.paid-headers',
      "'x402-04.paid-headers'",
      "'X402-05.paid-headers'",
    ]) {
      expect(liveReportReads(sample), sample).toBe(true);
    }
  });

  it('live-report.ts: imports core only, is pure, reads no reply content or payment, names no live module or chain code, and only the entry builder and the outside results collector name it', () => {
    const source = readFileSync(new URL('../src/live-report.ts', import.meta.url), 'utf8');
    const lines = source.match(/^import [^;]*? from ['"][^'"]+['"];$/gm) ?? [];
    expect(lines).toEqual([
      "import { LIVE_SETTLEMENT_LABELS, type LiveCheckResult, LiveCheckResultSchema } from '@dabsproof/core';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // No reply content and no header of any kind (the one sub-check id above aside); record never as a
    // whole word (case-sensitive, so a type named Record is not counted).
    expect(liveReportReads(source)).toBe(false);
    expect(/\brecord\b/.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'setTimeout',
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'sendLocal',
      'send.js',
      'unpaid-get',
      'fake-payment-get',
      'signer',
      'openJournal',
      'journal.js',
      'buyer.key',
      'live-x402-',
      'balanceOf',
      'eth_',
      'fundBuyer',
      'fund.js',
      'chain.js',
      'chain-process',
      'viem',
      '@x402',
    ]) {
      expect(source.includes(banned), `live-report.ts: ${banned}`).toBe(false);
    }
    // Among the other runner source files only the entry builder and the outside results collector name it, and
    // nothing outside the runner names its functions.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-report.ts');
    expect(srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-report')).map((f) => basename(f))).toEqual([
      'live-entries.ts',
      'site-results.ts',
    ]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = [
      'fromReplayRun',
      'fromBalanceRaceRun',
      'fromQueryRun',
      'fromCrossRouteRun',
      'fromCacheRun',
      'fromFacilitatorRun',
      'LiveReportPart',
    ];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-run-all.ts: imports only core types and the budget module, sends nothing, names no check, converter or payment module, and only the entry builder names it', () => {
    const source = readFileSync(new URL('../src/live-run-all.ts', import.meta.url), 'utf8');
    const lines = source.match(/^import [^;]*? from ['"][^'"]+['"];$/gm) ?? [];
    expect(lines).toEqual([
      "import type { LiveCheckResult } from '@dabsproof/core';",
      "import { type BudgetLimits, budgetFor, clampLimits, RequestBudget } from './budget.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // No reply content and no header of any kind; record never as a whole word (case-sensitive).
    expect(/\bbody\b|\bheaders?\b|responseHeaders|\bfetch\b/i.test(source)).toBe(false);
    expect(/\brecord\b/.test(source)).toBe(false);
    for (const banned of [
      'payment-signature',
      'x-payment',
      'payment-required',
      'payment-response',
      'PAYMENT-',
      'node:',
      'console',
      'process.',
      'Date.now',
      'Math.random',
      'setTimeout',
      'setInterval',
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'sendLocal',
      'send.js',
      'unpaid-get',
      'fake-payment-get',
      'signer',
      'openJournal',
      'journal.js',
      'buyer.key',
      'live-x402-',
      'live-report',
      'standin',
      'balanceOf',
      'eth_',
      'fundBuyer',
      'fund.js',
      'chain.js',
      'chain-process',
      'viem',
      '@x402',
    ]) {
      expect(source.includes(banned), `live-run-all.ts: ${banned}`).toBe(false);
    }
    // Among the other runner source files only the entry builder names it, and nothing outside the runner
    // names it or its exports.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-run-all.ts');
    expect(
      srcFiles
        .filter((f) => readFileSync(f, 'utf8').includes('live-run-all'))
        .map((f) => basename(f))
        .sort(),
    ).toEqual(['live-cli.ts', 'live-entries.ts']);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-run-all', 'runLiveChecks', 'LiveRunEntry', 'LiveRunContext', 'LiveRunAll', 'ConvertedRun'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-entries.ts: its imports, no payment step, signer, wallet file, environment, home folder or command line of its own, and only the live script names it', () => {
    const source = readFileSync(new URL('../src/live-entries.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual([
      './budget.js',
      './live-report.js',
      './live-run-all.js',
      './live-x402-01-run.js',
      './live-x402-02-run.js',
      './live-x402-03-cross-run.js',
      './live-x402-03-run.js',
      './live-x402-04-run.js',
      '@dabsproof/core',
      '@dabsproof/registry',
    ]);
    // From the run-all module, its types only.
    expect(source.match(/^import [^;]*? from '\.\/live-run-all\.js';$/gm)).toEqual([
      "import type { ConvertedRun, LiveRunEntry, LiveRunPair } from './live-run-all.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    for (const banned of [
      'pay.js',
      'pay.ts',
      'payOnce',
      'payThenReplay',
      'signer',
      'signPlan',
      '.key',
      'process.',
      'homedir',
      'argv',
      'node:',
      'console',
      'fetch',
      'sendLocal',
      'send.js',
      'Date.now',
      'Math.random',
      'setTimeout',
      'openJournal',
      'journal.js',
      'acknowledgeUnfinished',
      'standin',
      'live-x402-06',
      'unpaid-get',
      'fake-payment-get',
      'payment-signature',
      'balanceOf',
      'eth_',
      'fundBuyer',
      'chain.js',
      'viem',
      '@x402',
    ]) {
      expect(source.includes(banned), `live-entries.ts: ${banned}`).toBe(false);
    }
    // Among the other runner source files only the live script names it, and nothing outside the runner
    // names it or its exports.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-entries.ts');
    expect(srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-entries')).map((f) => basename(f))).toEqual([
      'live-cli.ts',
    ]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = [
      'live-entries',
      'buildLiveEntries',
      'leftOutResults',
      'LIVE_PAYMENT_NAMES',
      'LIVE_ENTRY_CHECKS',
      'LiveEntriesInput',
    ];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-cli.ts: its imports, sends nothing, reads no setting, home folder, wallet or command line of its own, and only its wrapper names it', () => {
    const source = readFileSync(new URL('../src/live-cli.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual([
      './ack-cli.js',
      './authorise.js',
      './budget.js',
      './fund.js',
      './journal.js',
      './live-entries.js',
      './live-run-all.js',
      './send.js',
      './target.js',
      '@dabsproof/brand',
      '@dabsproof/core',
      'node:path',
    ]);
    // From each module only these names: the journal's open step (never the closing route), the ack
    // command's text, the two hard caps, the request budget, the token address and selectors (no funding
    // call), the entry builder, its lists and left-out rows (never its run functions input), the run-all
    // function and its entry type, the local JSON sender (never the GET sender), and path joining.
    expect(source.match(/^import [^;]*? from '(?:\.\/[a-z-]+\.js|node:path)';$/gm)?.sort()).toEqual([
      "import {\n  buildLiveEntries,\n  LIVE_ENTRY_CHECKS,\n  LIVE_PAYMENT_NAMES,\n  type LiveEntryCheck,\n  type LivePaymentName,\n  leftOutResults,\n} from './live-entries.js';",
      "import { ACK_COMMAND } from './ack-cli.js';",
      "import { FUND_SELECTORS, FUND_USDC_ADDRESS } from './fund.js';",
      "import { MAX_PER_RUN_UNITS, MAX_PER_SIGNATURE_UNITS } from './authorise.js';",
      "import { RequestBudget } from './budget.js';",
      "import { checkTarget, type LocalTarget } from './target.js';",
      "import { join } from 'node:path';",
      "import { sendLocalJson } from './send.js';",
      "import { type JournalHandle, openJournal } from './journal.js';",
      "import { type LiveRunEntry, runLiveChecks } from './live-run-all.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // The GET sender, as a whole word, is never named (the JSON sender is).
    expect(/\bsendLocal\b/.test(source)).toBe(false);
    for (const banned of [
      'process.',
      'homedir',
      'argv',
      'env',
      'fetch',
      'signer',
      'pay.js',
      'pay.ts',
      '.key',
      'runners',
      'standin',
      'live-x402-06',
      'acknowledgeUnfinished',
      'node:fs',
      'node:net',
      'node:http',
      'child_process',
      'console',
      'Date.now',
      'Math.random',
      '@noble',
    ]) {
      expect(source.includes(banned), `live-cli.ts: ${banned}`).toBe(false);
    }
    // Among the other runner source files only its wrapper names it, and nothing outside the runner names it
    // or its exports.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-cli.ts');
    expect(srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-cli')).map((f) => basename(f))).toEqual([
      'live-cli-main.ts',
    ]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    const NAMES = ['live-cli', 'parseLiveArgs', 'prepareLiveRun', 'LivePrepareDeps', 'LiveArgsCode'];
    expect(outside.filter((f) => NAMES.some((n) => readFileSync(join(root, f), 'utf8').includes(n)))).toEqual([]);
  }, 30_000);

  it('live-cli-main.ts: the only live file that touches the process, its pinned imports, runLiveCli only, no environment, home folder or key, and nothing imports or names it', () => {
    const source = readFileSync(new URL('../src/live-cli-main.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(specifiers).toEqual(['./live-cli.js', 'node:crypto', 'node:fs', 'node:url']);
    // From each module only these names: the three folder helpers' calls and realpath, the random source,
    // file URLs, and from the live script runLiveCli and its deps type only.
    expect(source.match(/^import [^;]*? from ['"][^'"]+['"];$/gm)?.sort()).toEqual([
      "import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';",
      "import { fileURLToPath } from 'node:url';",
      "import { randomBytes } from 'node:crypto';",
      "import { type LiveRunDeps, runLiveCli } from './live-cli.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(/.test(source)).toBe(false);
    // The senders, as whole words, are never named.
    for (const word of [/\bsend\.js\b/, /\bsendLocal\b/, /\bsendLocalJson\b/]) {
      expect(word.test(source), `live-cli-main.ts: ${word}`).toBe(false);
    }
    for (const banned of [
      'process.env',
      'homedir',
      'HOME',
      'USERPROFILE',
      '.key',
      'fetch',
      'pay.js',
      'pay.ts',
      'signer',
      'runners',
      'raceReader',
      'runPreparedEntries',
      'liveRunEntries',
      'buildLiveEntries',
      'standin',
      'live-x402-06',
      'node:net',
      'node:http',
      'node:https',
      'child_process',
      'console',
      '@noble',
    ]) {
      expect(source.includes(banned), `live-cli-main.ts: ${banned}`).toBe(false);
    }
    // No runner source file imports or names it, and nothing outside the runner names it.
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile() && basename(f) !== 'live-cli-main.ts');
    expect(srcFiles.filter((f) => readFileSync(f, 'utf8').includes('live-cli-main'))).toEqual([]);
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const outside = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(outside.length > 0).toBe(true);
    expect(outside.filter((f) => readFileSync(join(root, f), 'utf8').includes('live-cli-main'))).toEqual([]);
  }, 30_000);

  it('outside sites: only the listed files can open a connection, only the gate uses the outside sender and the real parts, and only the preflight, the unpaid run, the spending limits and the payment step use the gate', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const srcFiles = readdirSync(own, { recursive: true })
      .map((f) => join(own, String(f)))
      .filter((f) => statSync(f).isFile());
    const text = (name: string) => readFileSync(join(own, name), 'utf8');
    const naming = (pattern: RegExp) =>
      srcFiles
        .filter((f) => pattern.test(readFileSync(f, 'utf8')))
        .map((f) => basename(f))
        .sort();
    const NETWORK =
      /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"`](?:node:)?(?:http|https|http2|net|tls|dns|dgram)(?:\/promises)?['"`]/;
    expect(naming(NETWORK)).toEqual([
      'chain-process.ts',
      'send-lines.ts',
      'site-parts.ts',
      'site-send.ts',
      'standin.ts',
    ]);
    expect(naming(/\bfetch\s*\(/)).toEqual(['send.ts']);
    expect(naming(/site-send|sendSiteGet/)).toEqual(['site-gate.ts', 'site-send.ts']);
    expect(naming(/site-parts|realParts/)).toEqual(['site-gate.ts', 'site-parts.ts']);
    expect(naming(/site-gate|openSite/)).toEqual([
      'site-check-cli.ts',
      'site-gate.ts',
      'site-paid-run.ts',
      'site-pay.ts',
      'site-policy.ts',
      'site-preflight.ts',
      'site-run.ts',
      'site-x402-01-run.ts',
      'site-x402-03-run.ts',
      'site-x402-04-run.ts',
    ]);
    // Opening a site starts a run with fresh limits, so two places do it, once each: the unpaid run and the paid run.
    expect(naming(/\bopenSite\(/)).toEqual(['site-paid-run.ts', 'site-run.ts']);
    expect(text('site-run.ts').match(/\bopenSite\(/g)?.length).toBe(1);
    expect(text('site-paid-run.ts').match(/\bopenSite\(/g)?.length).toBe(1);
    // Only the payment step can send an outside payment, and nothing uses it yet: see its own test below.
    expect(naming(/sendPayment/)).toEqual(['site-gate.ts', 'site-pay.ts']);
    expect(naming(/preflightSite|checkTermsAgain/)).toEqual([
      'site-paid-run.ts',
      'site-pay.ts',
      'site-preflight.ts',
      'site-run.ts',
    ]);
    expect(naming(/createBundleFile/)).toEqual(['site-bundle.ts', 'site-check-cli.ts', 'site-run.ts']);
    expect(naming(/site-run|runSitePreflight/)).toEqual(['site-cli.ts', 'site-run.ts']);
    expect(naming(/site-cli|siteCli/)).toEqual(['site-check-cli.ts', 'site-cli-main.ts', 'site-cli.ts']);
    // The functions that take replaceable parts are for tests only.
    expect(naming(/sendSiteGetVia|SendVia/)).toEqual(['site-send.ts']);
    expect(naming(/newStepOn/)).toEqual(['site-parts.ts']);
    expect(naming(/openSiteWith/)).toEqual(['site-gate.ts']);
    const importsOf = (name: string) =>
      [...text(name).matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(importsOf('site-send.ts')).toEqual(['./run-budget.js', './site-payment.js', 'node:https', 'node:tls']);
    expect(importsOf('site-parts.ts')).toEqual(['node:dns/promises', 'node:os']);
    expect(importsOf('site-gate.ts')).toEqual([
      './run-budget.js',
      './site-authorisation.js',
      './site-parts.js',
      './site-proof.js',
      './site-send.js',
      './site-signature.js',
      './site-target.js',
      '@dabsproof/brand',
    ]);
    expect(importsOf('site-preflight.ts')).toEqual([
      './site-authorisation.js',
      './site-gate.js',
      './site-plan.js',
      './terms.js',
      'node:crypto',
    ]);
    expect(importsOf('site-run.ts')).toEqual([
      './site-authorisation.js',
      './site-bundle.js',
      './site-gate.js',
      './site-plan.js',
      './site-preflight.js',
      './site-signature.js',
      'node:crypto',
    ]);
    // The bundle takes one type from the preflight, and can make one new file: it cannot read, delete, rename
    // or replace anything.
    expect(importsOf('site-bundle.ts')).toEqual([
      './git-folder.js',
      './site-authorisation.js',
      './site-preflight.js',
      '@dabsproof/registry',
      'node:crypto',
      'node:fs',
      'node:path',
    ]);
    const bundle = text('site-bundle.ts');
    expect(bundle.includes("import type { RouteFacts } from './site-preflight.js';")).toBe(true);
    expect(bundle.match(/^import \{[^;]*\} from 'node:fs';$/m)?.[0].match(/\w+(?=,\n)/g)).toEqual([
      'closeSync',
      'constants',
      'fchmodSync',
      'fsyncSync',
      'ftruncateSync',
      'lstatSync',
      'openSync',
      'realpathSync',
      'writeSync',
    ]);
    expect(bundle.match(/openSync\([^)]*\)/g)).toEqual([
      'openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)',
    ]);
    for (const name of [
      'site-send.ts',
      'site-parts.ts',
      'site-gate.ts',
      'site-preflight.ts',
      'site-bundle.ts',
      'site-run.ts',
    ]) {
      expect(/\bimport\s*\(|\brequire\s*\(|console|process\.std/.test(text(name)), name).toBe(false);
    }
    // From the process, the settings and the startup flags only. The DNS servers are never changed.
    expect(text('site-parts.ts').match(/process\.\w+/g)).toEqual(['process.env', 'process.execArgv']);
    expect(text('site-parts.ts').includes('setServers')).toBe(false);
    const send = text('site-send.ts');
    expect(send.match(/rejectUnauthorized: \w+/g)).toEqual(['rejectUnauthorized: true']);
    expect(/checkServerIdentity|insecureHTTPParser|setHeader|process\./.test(send)).toBe(false);
    expect(/cookie|\bauthorization\b|x-forwarded|proxy-|payment-/i.test(send)).toBe(false);
  });

  it('the outside preflight command loads no wallet, key, journal, payment or signing code, directly or through any file it loads', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const text = (name: string) => readFileSync(join(own, name), 'utf8');
    // Every runner file the command's entry leads to, types included, and every module from outside the runner.
    const files = new Set<string>();
    const outside = new Set<string>();
    const visit = (name: string) => {
      if (files.has(name)) return;
      files.add(name);
      for (const [, from = ''] of text(name).matchAll(/^import (?:[^;]*? from )?['"]([^'"]+)['"];$/gm)) {
        if (from.startsWith('./')) visit(from.slice(2).replace(/\.js$/, '.ts'));
        else outside.add(from);
      }
    };
    visit('site-cli-main.ts');
    expect([...files].sort()).toEqual([
      'budget.ts',
      'git-folder.ts',
      'run-budget.ts',
      'site-authorisation.ts',
      'site-bundle.ts',
      'site-cli-main.ts',
      'site-cli.ts',
      'site-gate.ts',
      'site-parts.ts',
      // The holder for a sealed payment, which imports nothing. Nothing in a preflight can fill it.
      'site-payment.ts',
      'site-plan.ts',
      'site-preflight.ts',
      'site-proof.ts',
      'site-run.ts',
      'site-send.ts',
      'site-signature.ts',
      'site-target.ts',
      'terms.ts',
    ]);
    // No curve library, and no package that loads one: evm does.
    expect([...outside].sort()).toEqual([
      '@dabsproof/brand',
      '@dabsproof/registry',
      'node:crypto',
      'node:dns/promises',
      'node:fs',
      'node:https',
      'node:os',
      'node:path',
      'node:tls',
    ]);
    // From node:crypto, hashing, random bytes and checking a signature only: nothing that signs or reads a key.
    const crypto = [...files].flatMap((f) => text(f).match(/^import .* from 'node:crypto';$/gm) ?? []);
    expect([...new Set(crypto)].sort()).toEqual([
      "import { createHash } from 'node:crypto';",
      "import { createPublicKey, verify } from 'node:crypto';",
      "import { randomBytes } from 'node:crypto';",
    ]);
    for (const name of files) {
      expect(/\bimport\s*\(|\brequire\s*\(|homedir|\.key\b|child_process/.test(text(name)), name).toBe(false);
    }
    // Only the entry prints, once, and the command reads no setting.
    expect([...files].filter((f) => /process\.std(?:out|err)|console/.test(text(f)))).toEqual(['site-cli-main.ts']);
    expect(
      text('site-cli-main.ts')
        .match(/process\.\w+/g)
        ?.sort(),
    ).toEqual(['process.argv', 'process.exit', 'process.exitCode', 'process.on', 'process.stderr', 'process.stdout']);
    expect(text('site-cli.ts').includes('process.')).toBe(false);
  });

  it('the outside spending limits: only the payment step uses them, and they load no wallet, key, journal, payment or signing code and cannot send', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const text = (name: string) => readFileSync(join(own, name), 'utf8');
    const naming = (pattern: RegExp) =>
      readdirSync(own)
        .filter((f) => f.endsWith('.ts') && pattern.test(text(f)))
        .sort();
    expect(naming(/site-policy|reserveSpend|useReservation|reservedSpend/)).toEqual(['site-pay.ts', 'site-policy.ts']);
    expect(naming(/spend-budget|SpendBudget/)).toEqual(['site-policy.ts', 'spend-budget.ts']);
    expect(naming(/authorisationOf/)).toEqual([
      'site-gate.ts',
      'site-paid-run.ts',
      'site-pay.ts',
      'site-policy.ts',
      'site-x402-01-run.ts',
      'site-x402-03-run.ts',
      'site-x402-04-run.ts',
    ]);
    expect(readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8')).not.toMatch(/site-policy|spend-budget/);
    // From the gate, nothing that opens a site or sends.
    const policy = text('site-policy.ts');
    expect(policy.match(/^import .*$/gm)).toEqual([
      "import { authorisationOf, type SiteTarget, stopSite } from './site-gate.js';",
      "import { SpendBudget, type SpendCode } from './spend-budget.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|process\.|console|Date|Math\.random/.test(policy)).toBe(false);
    // Every runner file it leads to, types included, and every module from outside the runner.
    const files = new Set<string>();
    const outside = new Set<string>();
    const visit = (name: string) => {
      if (files.has(name)) return;
      files.add(name);
      for (const [, from = ''] of text(name).matchAll(/^import (?:[^;]*? from )?['"]([^'"]+)['"];$/gm)) {
        if (from.startsWith('./')) visit(from.slice(2).replace(/\.js$/, '.ts'));
        else outside.add(from);
      }
    };
    visit('site-policy.ts');
    expect([...files].sort()).toEqual([
      'budget.ts',
      'run-budget.ts',
      'site-authorisation.ts',
      'site-gate.ts',
      'site-parts.ts',
      'site-payment.ts',
      'site-policy.ts',
      'site-proof.ts',
      'site-send.ts',
      'site-signature.ts',
      'site-target.ts',
      'spend-budget.ts',
    ]);
    expect([...outside].sort()).toEqual([
      '@dabsproof/brand',
      '@dabsproof/registry',
      'node:crypto',
      'node:dns/promises',
      'node:https',
      'node:os',
      'node:tls',
    ]);
    // From node:crypto, hashing and checking a signature only.
    const crypto = [...files].flatMap((f) => text(f).match(/^import .* from 'node:crypto';$/gm) ?? []);
    expect([...new Set(crypto)].sort()).toEqual([
      "import { createHash } from 'node:crypto';",
      "import { createPublicKey, verify } from 'node:crypto';",
    ]);
  });

  it('the outside payment step: only the paid command reaches it, and it has no clock, setting, file or output of its own', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const source = readFileSync(join(own, 'site-pay.ts'), 'utf8');
    const NAMES = /site-pay(?!ment)|paySite/;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(files.filter((f) => NAMES.test(readFileSync(join(root, f), 'utf8'))).sort()).toEqual([
      'packages/runner/src/site-check-cli.ts',
      'packages/runner/src/site-pay.ts',
      'packages/runner/src/site-results.ts',
      'packages/runner/src/site-x402-01-run.ts',
      'packages/runner/src/site-x402-03-run.ts',
      'packages/runner/src/site-x402-04-run.ts',
    ]);
    // The results collector takes the settlement label from the payment step, and nothing else.
    expect(
      readFileSync(join(root, 'packages/runner/src/site-results.ts'), 'utf8').match(/^import .*site-pay.*$/gm),
    ).toEqual(["import { SITE_SETTLEMENT } from './site-pay.js';"]);
    // Built only into the paid command: no other build entry reaches it.
    expect(entriesReaching('site-pay.ts')).toEqual(['site-check-cli-main.ts']);
    // The build has a fixed list of entries, with no pattern that could take in another file.
    const entries = readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8').match(/'src\/[^']*'/g) ?? [];
    expect(entries.length > 0 && entries.every((e) => /^'src\/[a-z-]+\.ts'$/.test(e))).toBe(true);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './authorise.js',
      './journal.js',
      './live-x402-04.js',
      './payment-header.js',
      './signer.js',
      './site-gate.js',
      './site-payment.js',
      './site-policy.js',
      './site-preflight.js',
      './terms.js',
      '@dabsproof/core',
      'node:crypto',
    ]);
    expect(source.includes("import { randomBytes } from 'node:crypto';")).toBe(true);
    expect(source.includes("import type { JournalHandle } from './journal.js';")).toBe(true);
    expect(
      /\bimport\s*\(|\brequire\s*\(|\bfetch\b|process\.|console|Date\b|Math\.random|setTimeout|homedir|@noble|\.key\b/.test(
        source,
      ),
    ).toBe(false);
    // From using the reservation, the first wait is for the first copies, which all start together, and the only
    // other one is for the later copy. The proof is checked once, before both, and one price and one signature
    // cover every copy.
    const run = source.slice(source.indexOf('const used = useReservation('), source.indexOf('function cheapestOf('));
    expect(run.match(/await [^(]*\(/g)).toEqual(['await Promise.all(', 'await sendPayment(']);
    expect(run).toContain(
      'await Promise.all(Array.from({ length: first }, () => sendPayment(target, sends.url, payment)));',
    );
    for (const once of ['recheckSite(', 'reserveSpend(', 'useReservation(', 'signPlan(', 'sealPayment(']) {
      expect(source.split(once).length - 1, once).toBe(1);
    }
    expect(run.includes('recheckSite')).toBe(false);
  }, 30_000);

  it('the outside X402-04 run module: only the paid run reaches it, it is built only into the paid command and not exported, and it reads no header and keeps no body', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const source = readFileSync(join(own, 'site-x402-04-run.ts'), 'utf8');
    const NAMES = /site-x402-04-run|runSiteCacheCheck/;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(files.filter((f) => NAMES.test(readFileSync(join(root, f), 'utf8')))).toEqual([
      'packages/runner/src/site-paid-run.ts',
      'packages/runner/src/site-x402-04-run.ts',
    ]);
    // Built only into the paid command: no other build entry reaches it, or the payment step.
    expect(readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8')).not.toMatch(/site-x402-04|site-pay/);
    expect(entriesReaching('site-x402-04-run.ts')).toEqual(['site-check-cli-main.ts']);
    expect(readFileSync(join(own, 'index.ts'), 'utf8')).not.toMatch(/site-/);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './journal.js',
      './live-x402-04.js',
      './site-gate.js',
      './site-pay.js',
      '@dabsproof/core',
    ]);
    expect(source.includes("import type { JournalHandle } from './journal.js';")).toBe(true);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|process\.|console|Date\b|Math\.random/.test(source)).toBe(false);
    // The unpaid reply's body goes only to core's digest, and no header is read.
    expect(source.match(/reply\.body/g)).toEqual(['reply.body']);
    expect(source).toContain('bodyDigest(reply.body)');
    // The judge's own sub-check ID, X402-04.paid-headers, is a name, not a header read.
    expect(/\bheaders\b|cache-control/i.test(source.replaceAll('X402-04.paid-headers', ''))).toBe(false);
    for (const name of ['sendPayment', 'sealPayment', 'preflightSite', 'openSite', 'stopSite', 'recheckSite']) {
      expect(source.includes(name), name).toBe(false);
    }
    // One payment and one request without payment, each written once, and the check asked for first.
    expect(source.split('paySite(').length - 1).toBe(1);
    expect(source.split('getFromSite(').length - 1).toBe(1);
    expect(source.indexOf('checkListed(target, CHECK)')).toBeLessThan(source.indexOf('paySite('));
  }, 30_000);

  it('the outside X402-03 run module: only the paid run reaches it, it is built only into the paid command and not exported, and it reads no header and keeps no body', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const source = readFileSync(join(own, 'site-x402-03-run.ts'), 'utf8');
    const NAMES = /site-x402-03-run|runSiteRouteCheck/;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(files.filter((f) => NAMES.test(readFileSync(join(root, f), 'utf8')))).toEqual([
      'packages/runner/src/site-paid-run.ts',
      'packages/runner/src/site-x402-03-run.ts',
    ]);
    // Built only into the paid command: no other build entry reaches it, or the payment step.
    expect(readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8')).not.toMatch(/site-x402-03|site-pay/);
    expect(entriesReaching('site-x402-03-run.ts')).toEqual(['site-check-cli-main.ts']);
    expect(readFileSync(join(own, 'index.ts'), 'utf8')).not.toMatch(/site-/);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './journal.js',
      './live-x402-03-cross.js',
      './live-x402-03.js',
      './site-gate.js',
      './site-pay.js',
      './site-plan.js',
      './site-preflight.js',
      '@dabsproof/core',
    ]);
    for (const typeOnly of [
      "import type { LiveCheckResult, RunContext } from '@dabsproof/core';",
      "import type { JournalHandle } from './journal.js';",
      "import type { PaidCopySummary } from './live-x402-03.js';",
    ]) {
      expect(source.includes(typeOnly), typeOnly).toBe(true);
    }
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|process\.|console|Date\b|Math\.random/.test(source)).toBe(false);
    // No header is read and no body is kept: the copy results already hold the digests.
    expect(/\bheaders\b|cache-control|\.body\b/i.test(source)).toBe(false);
    const banned = [
      'getFromSite',
      'sendPayment',
      'sealPayment',
      'preflightSite',
      'openSite',
      'stopSite',
      'recheckSite',
    ];
    for (const name of banned) expect(source.includes(name), name).toBe(false);
    // Every payment goes through one helper, and the check and the prices are asked for first.
    expect(source.split('paySite(').length - 1).toBe(1);
    expect(source.indexOf('checkListed(target, CHECK)')).toBeLessThan(source.indexOf('paySite('));
    expect(source.indexOf('lowestPricesOf(target)')).toBeLessThan(source.indexOf('paySite('));
    // Four payments at most: the helper is called for (a), (b), (c) and (d), each once.
    expect(source.split('await pay(').length - 1).toBe(4);
  }, 30_000);

  it('the outside X402-01 run module: only the paid run reaches it, it is built only into the paid command and not exported, it reads no header and keeps no body, and a burst needs both permissions first', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const source = readFileSync(join(own, 'site-x402-01-run.ts'), 'utf8');
    const NAMES = /site-x402-01-run|runSiteReplayCheck/;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(files.filter((f) => NAMES.test(readFileSync(join(root, f), 'utf8')))).toEqual([
      'packages/runner/src/site-paid-run.ts',
      'packages/runner/src/site-x402-01-run.ts',
    ]);
    // Built only into the paid command: no other build entry reaches it, or the payment step.
    expect(readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8')).not.toMatch(/site-x402-01|site-pay/);
    expect(entriesReaching('site-x402-01-run.ts')).toEqual(['site-check-cli-main.ts']);
    expect(readFileSync(join(own, 'index.ts'), 'utf8')).not.toMatch(/site-/);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './journal.js',
      './live-x402-01.js',
      './site-gate.js',
      './site-pay.js',
      '@dabsproof/core',
    ]);
    for (const typeOnly of [
      "import type { LiveCheckResult, RunContext } from '@dabsproof/core';",
      "import type { JournalHandle } from './journal.js';",
    ]) {
      expect(source.includes(typeOnly), typeOnly).toBe(true);
    }
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|process\.|console|Date\b|Math\.random/.test(source)).toBe(false);
    // No header is read and no body is kept: the copy results already hold what the judges need.
    expect(/\bheaders\b|cache-control|\.body\b/i.test(source)).toBe(false);
    const banned = [
      'getFromSite',
      'sendPayment',
      'sealPayment',
      'preflightSite',
      'openSite',
      'stopSite',
      'recheckSite',
    ];
    for (const name of banned) expect(source.includes(name), name).toBe(false);
    // Every payment goes through one helper, called twice: the replayed or burst payment, then the ordinary one.
    expect(source.split('paySite(').length - 1).toBe(1);
    expect(source.split('await pay(').length - 1).toBe(2);
    // The check is asked for, and a burst's two permissions are checked, before any payment.
    const burstCheck = 'burst && !(authorisation.burstAllowed && authorisation.facilitatorPermission)';
    expect(source.split(burstCheck).length - 1).toBe(1);
    expect(source.indexOf('checkListed(target, CHECK)')).toBeLessThan(source.indexOf('paySite('));
    expect(source.indexOf(burstCheck)).toBeLessThan(source.indexOf('paySite('));
  }, 30_000);

  it('the outside results collector: only the paid command reaches it, it is not exported, and it names no run module and nothing that sends', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const source = readFileSync(join(own, 'site-results.ts'), 'utf8');
    const NAMES = /site-results|collectSiteResults/;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(files.filter((f) => NAMES.test(readFileSync(join(root, f), 'utf8')))).toEqual([
      'packages/runner/src/site-check-cli.ts',
      'packages/runner/src/site-results.ts',
    ]);
    // Built only into the paid command: no other build entry reaches it.
    expect(readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8')).not.toMatch(/site-results/);
    expect(entriesReaching('site-results.ts')).toEqual(['site-check-cli-main.ts']);
    expect(readFileSync(join(own, 'index.ts'), 'utf8')).not.toMatch(/site-/);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './live-report.js',
      './site-authorisation.js',
      './site-pay.js',
      '@dabsproof/core',
      '@dabsproof/registry',
    ]);
    expect(siteResultsSendsOrRuns(source)).toBe(false);
  }, 30_000);

  it('the outside paid run: only the paid command reaches it, it is not exported, it opens the site and runs each check once, and only after the typed number is checked', () => {
    const own = fileURLToPath(new URL('../src/', import.meta.url));
    const source = readFileSync(join(own, 'site-paid-run.ts'), 'utf8');
    const NAMES = /site-paid-run|runSitePaidChecks/;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    expect(files.filter((f) => NAMES.test(readFileSync(join(root, f), 'utf8')))).toEqual([
      'packages/runner/src/site-check-cli.ts',
      'packages/runner/src/site-paid-run.ts',
    ]);
    // Built only into the paid command: no other build entry reaches it.
    expect(readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8')).not.toMatch(/site-paid-run/);
    expect(entriesReaching('site-paid-run.ts')).toEqual(['site-check-cli-main.ts']);
    expect(readFileSync(join(own, 'index.ts'), 'utf8')).not.toMatch(/site-/);
    const specifiers = [...source.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '');
    expect(specifiers.sort()).toEqual([
      './journal.js',
      './site-authorisation.js',
      './site-gate.js',
      './site-plan.js',
      './site-preflight.js',
      './site-x402-01-run.js',
      './site-x402-03-run.js',
      './site-x402-04-run.js',
      '@dabsproof/core',
      '@dabsproof/registry',
    ]);
    expect(source).toContain("import type { JournalHandle } from './journal.js';");
    expect(source).toContain("import type { RunContext } from '@dabsproof/core';");
    expect(paidRunBreaksRules(source)).toBe(false);
  }, 30_000);

  it('the paid command: only its own build entry loads it, nothing else imports it, it reads no key, setting or environment, only its entry prints, and nothing can answer for the person', () => {
    const cli = readSource('site-check-cli.ts');
    const main = readSource('site-check-cli-main.ts');
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    // Tracked files and new files not yet committed, tests left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && !f.startsWith('packages/runner/test/') && existsSync(join(root, f)))
      .filter((f) => statSync(join(root, f)).isFile());
    const naming = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(join(root, f), 'utf8')));
    expect(naming(/site-check-cli-main|runPaidCli/)).toEqual([
      'packages/runner/src/site-check-cli-main.ts',
      'packages/runner/src/site-check-cli.ts',
      'packages/runner/tsup.config.ts',
    ]);
    expect(naming(/site-paid-bundle|buildPaidBundle/)).toEqual([
      'packages/runner/src/site-check-cli.ts',
      'packages/runner/src/site-paid-bundle.ts',
    ]);
    expect(readSource('index.ts')).not.toMatch(/site-/);
    // Only its own build entry reaches it, or anything that can pay; the unpaid and loopback commands do not.
    for (const name of ['site-check-cli.ts', 'site-paid-bundle.ts', 'site-paid-run.ts', 'site-pay.ts']) {
      expect(entriesReaching(name), name).toEqual(['site-check-cli-main.ts']);
    }
    for (const entry of ['site-cli-main.ts', 'live-cli-main.ts']) {
      const graph = graphOf(entry);
      expect(
        ['site-check-cli.ts', 'site-paid-run.ts', 'site-pay.ts'].filter((f) => graph.has(f)),
        entry,
      ).toEqual([]);
    }
    const importsOf = (text: string) =>
      [...text.matchAll(/^import [^;]*? from ['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? '').sort();
    expect(importsOf(main)).toEqual(['./site-check-cli.js', 'node:fs', 'node:readline', 'node:url']);
    expect(importsOf(cli)).toEqual([
      './journal.js',
      './report-file.js',
      './site-authorisation.js',
      './site-bundle.js',
      './site-cli.js',
      './site-gate.js',
      './site-paid-bundle.js',
      './site-paid-run.js',
      './site-pay.js',
      './site-plan.js',
      './site-preflight.js',
      './site-results.js',
      './wallet-path.js',
      '@dabsproof/brand',
      '@dabsproof/core',
      'node:crypto',
      'node:fs',
      'node:path',
    ]);
    expect(importsOf(readSource('site-paid-bundle.ts'))).toEqual([
      './site-bundle.js',
      './site-plan.js',
      '@dabsproof/core',
    ]);
    // The key is never read here, and nothing comes from the environment: only the entry touches the process,
    // and only for its arguments, user id, terminal, output and exit code.
    for (const name of ['site-check-cli.ts', 'site-paid-bundle.ts', 'site-paid-run.ts']) {
      expect(paidSourceTouchesProcess(readSource(name)), name).toBe(false);
    }
    expect([...new Set(main.match(/process\.\w+/g))].sort()).toEqual([
      'process.argv',
      'process.exit',
      'process.exitCode',
      'process.getuid',
      'process.on',
      'process.stderr',
      'process.stdin',
      'process.stdout',
    ]);
    expect(/console|\bimport\s*\(|\brequire\s*\(/.test(main)).toBe(false);
    expect(cli.match(/^import \{[^}]*\} from 'node:fs';$/m)?.[0]).toBe(
      "import { lstatSync, readdirSync } from 'node:fs';",
    );
    expect(cli.split("'buyer.key'").length - 1).toBe(1);
    // Of every file the paid command loads, only its entry prints.
    const loaded = [...graphOf('site-check-cli-main.ts')];
    expect(loaded.filter((f) => /process\.std(?:out|err)|console/.test(readSource(f)))).toEqual([
      'site-check-cli-main.ts',
    ]);
    // Only these flags, so none can answer the question or skip it; and only a person at a terminal can answer.
    expect(paidFlagsOf(cli)).toEqual([
      '--authorisation',
      '--bundle',
      '--burst',
      '--check',
      '--home',
      '--journal',
      '--payer',
      '--report',
      '--signature',
    ]);
    expect(askChecksBothTerminals(main)).toBe(true);
    expect(main.split('ask:').length - 1).toBe(1);
    expect(main).toContain('ask: askAtTerminal,');
  }, 30_000);
});

/**
 * True if the paid run's source could send or print other than through the gate and the run modules, opens the
 * site or runs a check more than once, or checks the typed number only after opening the site.
 */
function paidRunBreaksRules(source: string): boolean {
  if (/\bimport\s*\(|\brequire\s*\(|['"`]node:|\bfetch\b|console|process\.|Date\b|Math\.random/.test(source)) {
    return true;
  }
  const named = ['paySite(', 'sendPayment', 'getFromSite', 'openSiteWith', 'recheckSite', 'sealPayment'];
  if (named.some((name) => source.includes(name))) return true;
  const once = ['openSite(', 'preflightSite(', 'runSiteReplayCheck(', 'runSiteRouteCheck(', 'runSiteCacheCheck('];
  if (once.some((call) => source.split(call).length !== 2)) return true;
  const typed = source.indexOf('typed !== total');
  return typed < 0 || typed > source.indexOf('openSite(');
}

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const readSource = (name: string): string => readFileSync(join(SRC, name), 'utf8');

/** The runner source files one file leads to through its imports, types included, itself first. */
function graphOf(entry: string, read: (name: string) => string = readSource): Set<string> {
  const files = new Set<string>();
  const visit = (name: string) => {
    if (files.has(name)) return;
    files.add(name);
    for (const [, from = ''] of read(name).matchAll(/^import (?:[^;]*? from )?['"]([^'"]+)['"];$/gm)) {
      if (from.startsWith('./')) visit(from.slice(2).replace(/\.js$/, '.ts'));
    }
  };
  visit(entry);
  return files;
}

/** The build entries, as their source files, whose graph holds this runner source file. */
function entriesReaching(name: string, read: (name: string) => string = readSource): string[] {
  const config = readFileSync(new URL('../tsup.config.ts', import.meta.url), 'utf8');
  const entries = (config.match(/'src\/[^']*'/g) ?? []).map((e) => e.slice(5, -1));
  return entries.filter((entry) => graphOf(entry, read).has(name)).sort();
}

/** The flags the paid command's parser knows. */
function paidFlagsOf(source: string): string[] {
  return [...new Set((source.match(/'--[a-z-]+'/g) ?? []).map((f) => f.slice(1, -1)))].sort();
}

/** True only if the question function refuses unless both stdin and stderr are a terminal. */
function askChecksBothTerminals(main: string): boolean {
  const ask = main.slice(main.indexOf('function askAtTerminal('), main.indexOf('function repoRoot('));
  return ask.includes(
    "if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) return Promise.resolve({ kind: 'no-terminal' });",
  );
}

/** True if a paid command source file other than its entry reads the process or prints. */
function paidSourceTouchesProcess(source: string): boolean {
  return /process\.|console|\bimport\s*\(|\brequire\s*\(|\bfetch\b/.test(source);
}

/** True if the results collector's source could send, print or reach a run module. */
function siteResultsSendsOrRuns(source: string): boolean {
  if (/\bimport\s*\(|\brequire\s*\(|['"`]node:|\bfetch\b|console|process\.|Date\b/.test(source)) return true;
  return ['site-x402-0', 'runSite', 'paySite(', 'getFromSite', 'sendPayment', 'openSite'].some((name) =>
    source.includes(name),
  );
}

describe('isolation: the bench stand-in', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const STANDIN = 'packages/runner/test/bench/behaviour-standin.mjs';
  const ITS_TEST = 'packages/runner/test/bench-behaviour-standin.test.mjs';
  const text = (f: string) => readFileSync(join(root, f), 'utf8');

  it('no src file, package script, workflow or other file outside the runner’s tests names it', () => {
    // Tracked files and new files not yet committed (ignored files excluded). Written pages are left out.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
    for (const f of [STANDIN, ITS_TEST]) expect(files.includes(f), f).toBe(true);
    const others = files.filter((f) => !f.startsWith('packages/runner/test/') && !f.endsWith('.md'));
    for (const f of ['packages/runner/src/index.ts', 'packages/runner/package.json', '.github/workflows/ci.yml']) {
      expect(others.includes(f), f).toBe(true);
    }
    expect(others.filter((f) => /behaviour-standin|startBehaviourStandIn/.test(text(f)))).toEqual([]);
  }, 30_000);

  it('the stand-in and its test name no address but 127.0.0.1, and no public host', () => {
    const HOST_NAME = /\blocalhost\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|xyz|app|test|local|sh|co)\b/i;
    // Built from parts so that this file does not hold the text it looks for.
    const PUBLIC_HOST = ['x402', 'org'].join('.');
    // The test's one list of hosts the stand-in must refuse, pinned here word for word. Nothing is sent to them.
    const REFUSED =
      "const REFUSED_HOSTS = ['localhost', '0.0.0.0', '127.0.0.2', '::1', '::', ' 127.0.0.1', '', 2130706433, null, undefined];";
    const test = text(ITS_TEST);
    expect(test.split(REFUSED).length - 1).toBe(1);
    expect(test.match(/\bREFUSED_HOSTS\b/g)?.length).toBe(2);
    expect(test.includes('for (const host of REFUSED_HOSTS) {')).toBe(true);
    for (const [name, source] of [
      [STANDIN, text(STANDIN)],
      [ITS_TEST, test.replace(REFUSED, '')],
    ] as const) {
      expect([...new Set(source.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])], name).toEqual(['127.0.0.1']);
      const urls = source.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*/gi) ?? [];
      expect(urls.length, name).toBe(1);
      expect(urls[0]?.startsWith(`http://127.0.0.1:${'$'}{`), name).toBe(true);
      expect(HOST_NAME.test(source), name).toBe(false);
      expect(source.includes('::'), name).toBe(false);
      expect(source.toLowerCase().includes(PUBLIC_HOST), name).toBe(false);
    }
    // The stand-in listens once, on that address, and sends no request; its test sends only to a stand-in.
    expect(text(STANDIN).match(/\.listen\([^)]*/g)).toEqual(['.listen(0, HOST, (']);
    expect(text(STANDIN).includes("const HOST = '127.0.0.1';")).toBe(true);
    expect(/\bfetch\b|\brequest\s*\(|\bconnect\s*\(/.test(text(STANDIN))).toBe(false);
    const calls = test.match(/\bfetch\s*\(/g)?.length ?? 0;
    expect(calls > 0).toBe(true);
    expect(test.match(/\bfetch\(`\$\{s\.origin\}(?:\/|\$\{path\})/g)?.length).toBe(calls);
  });

  it('they import only these modules, so no payment, signing, wallet, journal, authorisation or outside-site code', () => {
    const importsOf = (f: string) =>
      [...text(f).matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '').sort();
    expect(importsOf(STANDIN)).toEqual(['node:crypto', 'node:http']);
    expect(importsOf(ITS_TEST)).toEqual(['./bench/behaviour-standin.mjs', 'node:crypto', 'vitest']);
    for (const f of [STANDIN, ITS_TEST]) {
      expect(/\bimport\s*\(|\brequire\b|\bprocess\.(?!stdout\b|stderr\b)/.test(text(f)), f).toBe(false);
      expect(/\.key\b|\bmnemonic\b|\bxprv\b|homedir/i.test(text(f)), f).toBe(false);
    }
    // The stand-in itself prints nothing and touches neither the process nor a file.
    expect(/console|process\b|node:fs/.test(text(STANDIN))).toBe(false);
  });

  // The seller on the published Express middleware, and the opt-in harness that starts it.
  const SELLER = 'packages/runner/test/bench/express-seller.mjs';
  const HARNESS = 'packages/runner/test/bench-express.e2e.test.mjs';
  const countIn = (source: string, part: string) => source.split(part).length - 1;

  it('the Express bench: no file outside the runner’s tests names it, and only the harness names its port', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter((f) => f !== '' && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
    for (const f of [SELLER, HARNESS]) expect(files.includes(f), f).toBe(true);
    const others = files.filter((f) => !f.startsWith('packages/runner/test/') && !f.endsWith('.md'));
    expect(others.includes('packages/runner/package.json')).toBe(true);
    expect(others.filter((f) => /express-seller|bench-express|BENCH_EXPRESS/.test(text(f)))).toEqual([]);
    // Built from parts so that this file does not name the port. The lockfile's hashes are left out.
    const PORT = new RegExp(['(?<![0-9a-zA-Z])185', '70(?![0-9a-zA-Z])'].join(''));
    expect(files.filter((f) => f !== 'pnpm-lock.yaml' && PORT.test(text(f)))).toEqual([HARNESS]);
  }, 30_000);

  it('the Express bench: off unless asked for, and one start of this Node with a fixed environment', () => {
    const harness = text(HARNESS);
    for (const once of [
      "const ASKED = process.env.BENCH_EXPRESS_RUN === '1';",
      'const run = ASKED ? describe : describe.skip;',
      "run('the Express bench (opt-in)', () => {",
      'spawn(process.execPath, [file, ...args], {',
      "env: { NODE_ENV: 'production' },",
      'shell: false,',
      'const MAX_REQUESTS = 20;',
      'new RequestBudget({ requestsPerRoute: MAX_REQUESTS, burst: 1 })',
      'console.log(',
    ]) {
      expect(countIn(harness, once), once).toBe(1);
    }
    expect(harness.match(/\bspawn\s*\(/g)?.length).toBe(1);
    expect(/\bexec(?:File)?(?:Sync)?\s*\(|\bspawnSync\b|\bfork\s*\(/.test(harness)).toBe(false);
    expect(harness.match(/console\.\w+/g)).toEqual(['console.log']);
    // Its settings are the only thing read from the environment.
    expect([...new Set(harness.match(/process\.env[.\w]*/g))].sort()).toEqual([
      'process.env.BENCH_EXPRESS_DIR',
      'process.env.BENCH_EXPRESS_GROUP',
      'process.env.BENCH_EXPRESS_RUN',
    ]);
    // The real seller is started only in the opt-in part, after the folder checks and the guard's self-test.
    const optIn = harness.slice(harness.indexOf("run('the Express bench (opt-in)'"));
    expect(countIn(harness, 'sellerIn(dir)')).toBe(1);
    const order = ['checkBench(', 'selfTest(', "'guard-self-test-failed'", 'sellerIn(dir)'].map((s) =>
      optIn.indexOf(s),
    );
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the Express bench: no address but 127.0.0.1, bar the names it must refuse, and no public host', () => {
    const HOST_NAME = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|xyz|app|local|sh|co)\b/i;
    const PUBLIC_HOST = ['x402', 'org'].join('.');
    // The harness's settings that the seller must refuse, pinned word for word. Nothing is sent to them.
    const REFUSED = [
      "const facilitators = ['', 'localhost:1', 'http://localhost:1', 'https://127.0.0.1:1', 'http://127.0.0.1'];",
      "facilitators.push('http://127.0.0.1:1/', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:01');",
      "const good = ['--facilitator=http://127.0.0.1:1', '--port=2', '--description=yes'];",
    ];
    // The seller's self-test asks for this name only to see the guard refuse it.
    const BY_NAME = [`const byName = \`http://localhost:${'$'}{port}\`;`, "const NAME = 'localhost';"];
    for (const [name, pinned] of [
      [HARNESS, REFUSED],
      [SELLER, BY_NAME],
    ] as const) {
      let source = text(name);
      for (const p of pinned) {
        expect(countIn(source, p), p).toBe(1);
        source = source.replace(p, '');
      }
      expect([...new Set(source.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])], name).toEqual(['127.0.0.1']);
      const urls = source.match(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]*/gi) ?? [];
      // The fake seller in the harness names itself in its terms, from the request it was sent.
      const away = urls.filter((u) => !u.startsWith(`http://127.0.0.1:${'$'}{`));
      expect(away, name).toEqual(name === HARNESS ? [`http://${'$'}{req.headers.host}${'$'}{req.url}`] : []);
      expect(/\blocalhost\b|::/.test(source), name).toBe(false);
      expect(HOST_NAME.exec(source)?.[0], name).toBe(undefined);
      expect(source.toLowerCase().includes(PUBLIC_HOST), name).toBe(false);
    }
    // Both listen on that address only; the harness's own fetches go to the stand-in it was given.
    expect(text(SELLER).includes("const HOST = '127.0.0.1';")).toBe(true);
    expect(text(HARNESS).includes("const HOST = '127.0.0.1';")).toBe(true);
    expect(text(SELLER).match(/\.listen\([^,]*, \w+/g)).toEqual(['.listen(0, HOST', '.listen(port, HOST']);
    expect(text(HARNESS).match(/\.listen\([^,]*, \w+/g)).toEqual(['.listen(0, HOST']);
    const fetches = text(HARNESS).match(/\bfetch\([^)]{0,15}/g) ?? [];
    expect(fetches.length).toBe(2);
    expect(fetches.every((f) => f === `fetch(\`${'$'}{facilitator}`)).toBe(true);
  });

  it('the Express bench: only these modules, the packages only after the guard, and no payment or wallet code', () => {
    const importsOf = (f: string) =>
      [...text(f).matchAll(/\b(?:from|import)\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '').sort();
    expect(importsOf(SELLER)).toEqual([
      'node:dgram',
      'node:dns',
      'node:fs',
      'node:http',
      'node:module',
      'node:net',
      'node:tls',
    ]);
    expect(importsOf(HARNESS)).toEqual([
      '../src/index.ts',
      '../src/live-x402-05-run.ts',
      '../src/live-x402-06-run.ts',
      '../src/terms.ts',
      './bench/behaviour-standin.mjs',
      '@dabsproof/core',
      '@dabsproof/registry',
      'node:child_process',
      'node:crypto',
      'node:fs',
      'node:http',
      'node:net',
      'node:os',
      'node:path',
      'node:url',
      'vitest',
    ]);
    const seller = text(SELLER);
    // The packages load in one place, after the guard is in; the seller writes only to its own output.
    expect([...seller.matchAll(/\bimport\(([^)]*)\)/g)].map((m) => m[1])).toEqual([
      "'express'",
      "'@x402/core/server'",
      "'@x402/evm/exact/server'",
      "'@x402/express'",
    ]);
    const guard = seller.indexOf('installGuard().allow(facilitatorPort);');
    expect(guard > 0 && guard < seller.indexOf('import(')).toBe(true);
    expect(seller.includes("import { writeSync } from 'node:fs';")).toBe(true);
    expect(seller.match(/\bwriteSync\([^,]*/g)).toEqual(['writeSync(1']);
    expect(/process\.env|console/.test(seller)).toBe(false);
    expect(/\bimport\s*\(/.test(text(HARNESS))).toBe(false);
    for (const f of [SELLER, HARNESS]) {
      expect(/\brequire\s*\(|\.key\b|\bmnemonic\b|\bxprv\b|homedir|privateKey|signTypedData/i.test(text(f)), f).toBe(
        false,
      );
    }
  });
});

describe('isolation: the log check and the code check', () => {
  const core = new URL('../../core/src/', import.meta.url);
  const source = (f: string) => readFileSync(new URL(f, core), 'utf8');
  const importsOf = (f: string) =>
    [...source(f).matchAll(/\b(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '').sort();
  const PINNED: Record<string, string[]> = {
    'material/log-payments.ts': ['../evidence/limits.js', 'node:util'],
    'material/read-text.ts': ['node:fs', 'node:path'],
    'material/check-logs.ts': [
      '../evidence/limits.js',
      '../evidence/logger.js',
      '../evidence/run-context.js',
      '../static/analyse.js',
      './log-payments.js',
      './read-text.js',
      '@dabsproof/registry',
    ],
    'report/material.ts': ['../material/check-logs.js', './document.js', './text.js', '@dabsproof/registry'],
    'material/parse-source.ts': ['acorn', 'acorn', 'node:module'],
    'material/facilitator-source.ts': ['./parse-source.js'],
    'material/check-code.ts': [
      '../evidence/logger.js',
      '../evidence/run-context.js',
      '../static/analyse.js',
      './check-logs.js',
      './facilitator-source.js',
      './parse-source.js',
      './read-text.js',
      '@dabsproof/registry',
    ],
    'report/code.ts': [
      '../material/check-code.js',
      '../material/check-logs.js',
      './document.js',
      './material.js',
      './text.js',
      '@dabsproof/registry',
    ],
  };

  it('their files import only these modules: one reads files, and none can write, send, start a program or print', () => {
    for (const [file, imports] of Object.entries(PINNED)) {
      expect(importsOf(file), file).toEqual(imports);
      // Code only: a comment may say console.log.
      let text = source(file).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      // The finder looks for these words in a seller's code, so it holds them, but only inside quotes and patterns.
      if (file === 'material/facilitator-source.ts') {
        text = text.replaceAll('/^(?:node:)?process$/', '').replace(/'[^'\n]*'/g, "''");
      }
      // The parser step holds back one warning of Node's while it removes types, and puts the function back.
      if (file === 'material/parse-source.ts') {
        expect(text.match(/\bprocess\b[.\w]*/g)).toEqual([
          'process.emitWarning',
          'process.emitWarning',
          'process',
          'process.emitWarning',
          'process.emitWarning',
        ]);
        text = text.replace(/\bprocess\b/g, '');
      }
      expect(
        /\bimport\s*\(|\brequire\b|\beval\b|\bnew Function\b|\bprocess\b|\bconsole\b|\bfetch\b|\bglobalThis\b/.test(
          text,
        ),
        file,
      ).toBe(false);
    }
    expect(source('material/read-text.ts')).toContain(
      "import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';",
    );
    expect(source('material/read-text.ts').match(/\bopenSync\([^)]*\)/g)).toEqual(["openSync(real, 'r')"]);
  });

  it('one file names the parser and the type remover, and no core file loads code by a name it is given', () => {
    const files = readdirSync(core, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(20);
    const naming = files.filter((f) => /'acorn'|stripTypeScriptTypes/.test(source(f)));
    expect(naming).toEqual(['material/parse-source.ts']);
    expect(source('material/parse-source.ts')).toContain("import { stripTypeScriptTypes } from 'node:module';");
    expect(source('material/parse-source.ts')).toContain("{ mode: 'strip' }");
    // import type { ... } from is fine; import( and node:vm would run something.
    for (const f of files) expect(/\bimport\((?!\) gives)|node:vm|createRequire/.test(source(f)), f).toBe(false);
  });

  it('the command itself always reads the files named: only tests hand run a reader', () => {
    const bin = readFileSync(join(CLI, 'src/bin.ts'), 'utf8');
    expect(bin.match(/\brun\([^;]*;/g)).toEqual(['run(process.argv.slice(2));']);
  });
});
