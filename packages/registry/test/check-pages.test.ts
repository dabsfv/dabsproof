// The public page of each check in docs/checks: its title line must match the registry's ID, title and
// version, and it must hold nothing that does not belong on a public page. The index must list every
// registry entry and link to every page, and the threat model must link to every page too. The security
// policy, the contributing page and the record of the outside runs must say what they have to. The README is
// the one page that may carry the product name. The pages are read as text.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checks } from '../src/index.js';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));

const PAGES = ['X402-01', 'X402-02', 'X402-03', 'X402-04', 'X402-05', 'X402-06', 'X402-07', 'X402-09'];
const NOT_TESTED = ['X402-07'];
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

  it('the README and the threat model say of X402-09 exactly what the index says, with the version', () => {
    /** The last cell of the one table row that links to the check's page. */
    const tested = (path: string) => {
      const rows = read(path)
        .split('\n')
        .filter((l) => l.startsWith('|') && l.includes('x402-09.md)'));
      expect(rows.length, path).toBe(1);
      return rows[0]?.split('|').at(-2)?.trim();
    };
    const said = tested('docs/checks/index.md');
    expect(said).toContain('Live-tested at version ');
    for (const path of ['README.md', 'docs/threat-model.md']) expect(tested(path), path).toBe(said);
  });

  it('the X402-09 page says what a problem means, when a 402 is not clear, and what is not covered', () => {
    const page = read('docs/checks/x402-09.md').replace(/\s+/g, ' ');
    for (const text of [
      'the seller returned the same reply as to the paid ordinary request',
      'names a transaction on the right network, gives no amount other than the one the lower payment signed, and gives no error reason',
      'A 402 is not a clear refusal if its content is the same as the paid reply, or, in the own-terms part, if it carries a receipt that says success',
      'Version 4 does not count it, on a success reply or on a 402.',
      'A seller that answers everything with the same error body, and sends a success receipt only on the ordinary payment, is reported as a problem',
      'A seller that sends no receipts and serves any payment cannot be told apart from one that refuses with a 200',
    ]) {
      expect(page.includes(text), text).toBe(true);
    }
    expect(page.includes('the seller returned the paid content')).toBe(false);
  });

  it('the X402-09 page says what may go wrong when the test wallet has contract code', () => {
    const page = read('docs/checks/x402-09.md').replace(/\s+/g, ' ');
    for (const text of [
      'no contract code at its address, and it does not look',
      'With a wallet that has contract code, a result may be wrong either way',
      'may find a problem on a seller that did nothing wrong, or find no problem although the fault is there',
      'The payment with the made-up signature may also be able to settle',
      'the run would not count it as spent and would not write it to its journal',
      'None of this has been run',
      'use a fresh wallet with no contract code',
    ]) {
      expect(page.includes(text), text).toBe(true);
    }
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
      'docs/failing-cases.md',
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

  it('the record of the outside runs says what it must, and holds nothing forbidden or claimed', () => {
    const page = read('docs/outside-runs-2026-12.md');
    for (const text of [
      'These runs say nothing about any service except our own test seller.',
      'Each "found no problem" covers only what\nthat check tried, in that run, on that seller.',
      'No run produced a result of found a problem.',
      'Every result is labelled\nseller-facilitator.',
      'At about 01:02, 01:20 and 01:33 UTC, three runs of X402-04 alone were made.',
      'the first payment was not accepted and settled, so the rest of the check could not run.',
      'which is not a finding about the seller or the facilitator.',
      'issue 4589. The cause is not confirmed.',
      'One payment was signed, and 7 requests were counted as an upper bound.',
      '7 payments were signed, and 26 requests were\ncounted as an upper bound.',
      '| X402-01 burst | Could not verify | Left out: not run. |',
      '| X402-03 query variants | Could not verify | This part cannot run on an outside site. |',
      'The burst part was not run. The explanation text on the late-replay row',
      '- 10 December: at most 3 verify and 3 settle calls in all.',
      '- 14 December, the run of X402-04 alone: at most 1 verify and 1 settle call.',
      '- 14 December, the run of all three checks: at most 7 verify and 7 settle calls.',
      'These figures were read from a public block explorer by the project owner on 14 December 2026, not by the\ntool. The tool did not look at the chain.',
      'Across all these runs, 11 payments were signed: 3 on 10 December, then 1 in the run of X402-04 alone and 7',
      'Exactly 7 transfers of 0.001 test USDC each left the test wallet, 0.007 in all',
      "Six of the seven went to the first route's receiving address,\n  and one to the second route's.",
      'The three runs on 10 December moved nothing.',
      'the replayed payment and the\n  cross-route copy were refused and moved nothing.',
      'The test wallet started with 20 test USDC and now holds 19.993.',
    ]) {
      expect(page).toContain(text);
    }
    expectNothingForbidden(page);
    for (const word of ['safe', 'secure', 'guarantee', 'audit', 'official', 'certified']) {
      expect(page.toLowerCase().includes(word), word).toBe(false);
    }
    // "found a problem" only in the one sentence that says no run produced it.
    expect(page.toLowerCase().split('found a problem').length - 1).toBe(1);
    // The placeholder has been filled in, and no address or transaction hash is on the page.
    expect(page.includes('To be filled in')).toBe(false);
    expect(/0x[0-9a-f]{8}/i.test(page)).toBe(false);
  });

  it('the 64-hex rule catches a bare value and allows one after a hash word', () => {
    const value = 'ab'.repeat(32);
    expect([bareHex(`a ${value}`).length, bareHex(`SHA-256 ${value}`).length]).toEqual([1, 0]);
  });
});
