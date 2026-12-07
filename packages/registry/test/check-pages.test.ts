// The public page of each check in docs/checks: its title line must match the registry's ID, title and
// version, and it must hold nothing that does not belong on a public page. The index must list every
// registry entry and link to every page, and the threat model must link to every page too. The security
// policy and the contributing page must say what they have to. The README is the one page that may carry
// the product name. The pages are read as text.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checks } from '../src/index.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));

const PAGES = ['X402-01', 'X402-02', 'X402-03', 'X402-04', 'X402-05', 'X402-06', 'X402-07'];
const NOT_TESTED = ['X402-05', 'X402-07'];
const fileOf = (id: string) => `${id.toLowerCase()}.md`;
// Built from parts so that this file does not hold the texts it looks for.
const NOT_ON_A_PAGE = [
  { name: 'the public facilitator', text: ['x402', 'org'].join('.') },
  { name: 'the wallet tool', text: ['wallet', 'cli'].join('-') },
  { name: 'the live script', text: ['live', 'cli'].join('-') },
  { name: 'the product name', text: brand.productName },
  { name: 'the product slug', text: brand.slug },
  { name: 'an @ sign', text: '@' },
];

/** The 64-hex values with no hash word in the 48 characters before them. */
const bareHex = (text: string) =>
  [...text.matchAll(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi)].filter(
    (m) => !/hash|sha-?256|digest/i.test(text.slice(Math.max(0, m.index - 48), m.index)),
  );

function expectNothingForbidden(page: string) {
  for (const { name, text } of NOT_ON_A_PAGE) {
    expect(text.length > 0 && page.toLowerCase().includes(text.toLowerCase()), name).toBe(false);
  }
  expect(bareHex(page).length).toBe(0);
}

describe('check pages', () => {
  it.each(PAGES)('%s: the title line matches the registry, and nothing private or forbidden is on the page', (id) => {
    const entry = checks.find((c) => c.id === id);
    if (entry === undefined) throw new Error(`${id} is not in the registry`);
    const page = read(`docs/checks/${fileOf(id)}`);
    expect(page.split('\n')[0]).toBe(`# ${entry.id}: ${entry.title} (version ${entry.version})`);
    expectNothingForbidden(page);
  });

  it.each(NOT_TESTED)('%s: says it is not tested in its first 6 lines', (id) => {
    const top = read(`docs/checks/${fileOf(id)}`)
      .split('\n')
      .slice(0, 6)
      .join('\n');
    expect(top.includes('This check is not tested.')).toBe(true);
  });

  it('the index has a row for every registry entry, with its title and version, and links to every page', () => {
    const index = read('docs/checks/index.md');
    const files = readdirSync(new URL('docs/checks/', ROOT)).filter((f) => f.endsWith('.md') && f !== 'index.md');
    expect(files.sort()).toEqual(PAGES.map(fileOf));
    for (const { id, title, version } of checks) {
      const cell = files.includes(fileOf(id)) ? `[${id}](${fileOf(id)})` : id;
      expect(index.includes(`\n| ${cell} | ${title} | ${version} | `), id).toBe(true);
    }
    expectNothingForbidden(index);
  });

  it('the threat model names every check that has a page, with a link to it, and holds nothing forbidden', () => {
    const page = read('docs/threat-model.md');
    for (const id of PAGES) expect(page.includes(`[${id}](checks/${fileOf(id)})`), id).toBe(true);
    expectNothingForbidden(page);
  });

  it('the security policy and the contributing page say what they must, and hold nothing forbidden', () => {
    const security = read('SECURITY.md');
    expect(security.includes('](docs/threat-model.md)')).toBe(true);
    expect(security.includes('Report a vulnerability')).toBe(true);
    const contributing = read('CONTRIBUTING.md');
    expect(contributing.includes('Outside contributions are not being accepted yet.')).toBe(true);
    for (const page of [security, contributing]) expectNothingForbidden(page);
  });

  it('the README may carry the product name and nothing else forbidden, lists every check, and holds no claim word or run command', () => {
    const readme = read('README.md');
    expect(readme.split('\n')[0]).toBe(`# ${brand.productName}`);
    // Only the exact product name is taken out, and only here: the slug and everything else still count.
    expectNothingForbidden(readme.split(brand.productName).join(''));
    for (const { id, title } of checks.filter((c) => PAGES.includes(c.id))) {
      const row = `\n| [${id}](docs/checks/${fileOf(id)}) | ${title} | ${NOT_TESTED.includes(id) ? 'Not tested |\n' : ''}`;
      expect(readme.includes(row), id).toBe(true);
    }
    for (const path of [
      'docs/checks/index.md',
      'docs/threat-model.md',
      'docs/public-run-2026-12-07.md',
      'packages/runner/docs/public-run.md',
      'SECURITY.md',
      'CONTRIBUTING.md',
    ]) {
      expect(readme.includes(`](${path})`), path).toBe(true);
    }
    expect(readme.includes('Outside contributions are not being accepted yet.')).toBe(true);
    for (const word of ['safe', 'secure', 'guarantee', 'official', 'certified']) {
      expect(readme.toLowerCase().includes(word), word).toBe(false);
    }
    // No run command, even after a bullet, a prompt or a backtick, and no fenced code block.
    expect(/^[^A-Za-z0-9]*(?:pnpm|node|corepack|npx)\b/im.test(readme)).toBe(false);
    expect(/^\s*(?:```|~~~)/m.test(readme)).toBe(false);
  });

  it('the 64-hex rule catches a bare value and allows one after a hash word', () => {
    const value = 'ab'.repeat(32);
    expect([bareHex(`a ${value}`).length, bareHex(`SHA-256 ${value}`).length]).toEqual([1, 0]);
  });
});
