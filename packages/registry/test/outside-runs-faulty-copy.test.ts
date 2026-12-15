// The record of the two outside runs on the deliberately faulty copy of our own test seller: it must say what it
// has to, and hold nothing that does not belong on a public page. The page is read as text. Its sentences wrap
// across lines, so each one is looked for with every run of white space read as one space.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));

const page = read('docs/outside-runs-faulty-copy-2026-12.md');
const flat = page.replace(/\s+/g, ' ');

// Built from parts so that this file does not hold the texts it looks for.
const copyName = ['pay', '402', 'faulty'].join('-');
const NOT_ON_THE_PAGE = [
  { name: 'the faulty copy host', text: [copyName, 'netlify', 'app'].join('.') },
  { name: 'the faulty copy name', text: copyName },
  { name: 'the public facilitator', text: ['x402', 'org'].join('.') },
  { name: 'the wallet tool', text: ['wallet', 'cli'].join('-') },
  { name: 'the live script', text: ['live', 'cli'].join('-') },
  { name: 'the product name', text: brand.productName },
  { name: 'the product slug', text: brand.slug },
  { name: 'an @ sign', text: '@' },
];

const MUST_SAY = [
  // The purpose.
  'The purpose was to see whether the checks find faults we planted ourselves, on a copy we own and labelled as faulty, with test money only.',
  'A "found a problem" on that copy is expected and is not a finding about any other service.',
  'Every result is labelled seller-facilitator.',
  // The planted faults.
  "- A public caching header on the first route's paid reply.",
  '- One shared receiving address for both routes, with different content on each.',
  '- The first route serving its content when the facilitator refuses a payment, with no receipt.',
  // The two runs.
  '## 14 December 2026, run 1',
  '## 14 December 2026, run 2',
  '5 payments of 0.001 test USDC were signed.',
  '| X402-01 late replay | Found a problem |',
  '| X402-01 burst | Could not verify | Left out: not run. |',
  '| X402-03 cross-route | Found a problem | A payment made for the first route was accepted by the second route, which served different content. |',
  '| X402-03 query variants | Could not verify | Left out: this part cannot run on an outside site. |',
  '| X402-04 paid headers | Could not verify | See the surprise below. |',
  '| X402-04 unpaid after paid | Found no problem | |',
  'One run of X402-04 alone, after the caching fault was made explicit. 1 payment of 0.001 test USDC was signed.',
  '| X402-04 paid headers | Found a problem |',
  '| X402-04 unpaid after paid | Found no problem |',
  // The surprise.
  'In run 1, the version of the copy that left out the caching header gave could not verify, not found a problem.',
  'The run keeps no raw header value, so the cause was not established.',
  'The fault was then made explicit, as a public caching header, and run 2 found it.',
  // The calls and payments, as the runs report them.
  'These figures are as the runs report them.',
  '- At most 7 verify and 7 settle calls in all, under a written cap of 16 of each.',
  '- Payments signed: 6 in all, 5 in run 1 and 1 in run 2, 0.006 test USDC.',
  // The owner's explorer check, kept apart.
  "These figures come from the owner's explorer check, a reading of a public block explorer, not from the tool. The tool did not look at the chain.",
  '- 6 outgoing transfers of 0.001 test USDC left the test wallet in the two runs, 5 in run 1 and 1 in run 2, all to one address.',
  '- That equals the number of payments signed in each run, so the replayed copy moved nothing. The payment sent to the other route was a new payment that settled, and it is among the 6.',
  "- The owner's explorer check did not read the wallet balance, so no balance is given here.",
  // The closing line.
  'These results cover only what was tried, in these two runs, on that copy, and show nothing about any other service.',
];

describe('the record of the outside runs on the faulty copy', () => {
  it.each(MUST_SAY)('says: %s', (text) => {
    expect(flat).toContain(text);
  });

  it('names no host, product, slug or tool, and has no @ sign', () => {
    for (const { name, text } of NOT_ON_THE_PAGE) {
      expect(text.length > 0 && page.toLowerCase().includes(text.toLowerCase()), name).toBe(false);
    }
  });

  it('holds no claim word', () => {
    for (const word of ['safe', 'secure', 'guarantee', 'audit', 'official', 'certified']) {
      expect(page.toLowerCase().includes(word), word).toBe(false);
    }
  });

  it('holds no run command and no fenced code block', () => {
    // No run command, even after a bullet, a prompt or a backtick.
    expect(/^[^A-Za-z0-9]*(?:pnpm|node|corepack|npx)\b/im.test(page)).toBe(false);
    expect(/^\s*(?:```|~~~)/m.test(page)).toBe(false);
  });

  it('states no balance, and holds no address, transaction hash or placeholder', () => {
    expect(/balance[^\n]*\d/i.test(page)).toBe(false);
    expect(/holds \d/i.test(page)).toBe(false);
    expect(/0x[0-9a-f]{8}/i.test(page)).toBe(false);
    expect(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(page)).toBe(false);
    expect(/TRANSFER_COUNT|BALANCE_AFTER|To be filled in/.test(page)).toBe(false);
  });
});
