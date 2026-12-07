// The public page of each check in docs/checks: its title line must match the registry's ID, title and
// version, and it must hold nothing that does not belong on a public page. The pages are read as text.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checks } from '../src/index.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));

const PAGES = ['X402-01', 'X402-02', 'X402-03', 'X402-04'];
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

describe('check pages', () => {
  it.each(PAGES)('%s: the title line matches the registry, and nothing private or forbidden is on the page', (id) => {
    const entry = checks.find((c) => c.id === id);
    if (entry === undefined) throw new Error(`${id} is not in the registry`);
    const page = read(`docs/checks/${id.toLowerCase()}.md`);
    expect(page.split('\n')[0]).toBe(`# ${entry.id}: ${entry.title} (version ${entry.version})`);
    for (const { name, text } of NOT_ON_A_PAGE) {
      expect(text.length > 0 && page.toLowerCase().includes(text.toLowerCase()), name).toBe(false);
    }
    expect(bareHex(page).length).toBe(0);
  });

  it('the 64-hex rule catches a bare value and allows one after a hash word', () => {
    const value = 'ab'.repeat(32);
    expect([bareHex(`a ${value}`).length, bareHex(`SHA-256 ${value}`).length]).toEqual([1, 0]);
  });
});
