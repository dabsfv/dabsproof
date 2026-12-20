// The page for sellers, packages/runner/docs/for-sellers.md: it keeps its DRAFT banner and its nine sections in
// order, has no code fence, and holds nothing that does not belong on a public page. Modelled on the check-pages
// test in the registry package; it sits here because the registry cannot import the wording lint. The page is
// read as text.
import { readFileSync } from 'node:fs';
import { lintWording } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));
const page = read('packages/runner/docs/for-sellers.md');

const BANNER =
  "**DRAFT.** The staging statement in the authorisation file is a draft. Run this on a real site only for the owner's own staging site, until a solicitor's wording replaces it.";
const SECTIONS = [
  '## 1. What we do and do not do',
  '## 2. What you need ready',
  '## 3. What you sign',
  '## 4. Where to publish the proof',
  '## 5. The permission window and the limits',
  '## 6. What a run does',
  '## 7. What you get back and what we keep',
  '## 8. How to withdraw',
  '## 9. Still to be decided',
];
// Built from parts so that this file does not hold the texts it looks for.
const NOT_ON_THE_PAGE = [
  { name: 'the public facilitator', text: ['x402', 'org'].join('.') },
  { name: 'the wallet tool', text: ['wallet', 'cli'].join('-') },
  { name: 'the live script', text: ['live', 'cli'].join('-') },
  { name: 'the product name', text: brand.productName },
  { name: 'the product slug', text: brand.slug },
  { name: 'an @ sign', text: '@' },
];
const CLAIM_WORDS = ['secure', 'safe', 'guarantee', 'official', 'certified', 'audit'];

describe('the page for sellers', () => {
  it('keeps the DRAFT banner and the nine sections, in order', () => {
    expect(page.split('\n')).toContain(BANNER);
    expect(page.split('\n').filter((line) => line.startsWith('## '))).toEqual(SECTIONS);
  });

  it('has no code fence and nothing that does not belong on a public page', () => {
    expect(/```|~~~/.test(page)).toBe(false);
    for (const { name, text } of NOT_ON_THE_PAGE) {
      expect(text.length > 0 && page.toLowerCase().includes(text.toLowerCase()), name).toBe(false);
    }
    for (const word of CLAIM_WORDS) {
      expect(new RegExp(`\\b${word}\\b`, 'i').test(page), word).toBe(false);
    }
    expect(lintWording(page)).toEqual([]);
  });
});
