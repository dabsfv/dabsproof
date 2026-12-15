// The journal page, docs/journal.md: it holds every fixed line the close command can show or print when it
// closes, every refusal code, and the two lines of the paid command that send a person to the journal. It has no
// code fence and no run command, and nothing that does not belong on a public page. The shown and closed lines
// come from the command's own text functions, given one attempt in a journal in a temporary folder that is
// removed afterwards, so a changed sentence fails here. No key, signature or nonce; the page is read as text.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintWording } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { ACK_COMMAND, closedText, shownText } from '../src/ack-cli.js';
import { acknowledgeUnfinished, JOURNAL_FILE_NAME } from '../src/journal.js';
import { buildLine } from '../src/journal-format.js';
import { PAID_CLI_SENTENCES as T } from '../src/site-check-cli.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';

const ROOT = new URL('../../../', import.meta.url);
const REPO = realpathSync(fileURLToPath(ROOT)).replace(/\/$/, '');
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));
const page = read('packages/runner/docs/journal.md');

// One attempt's values, each swapped for the word in capitals the page uses in its place.
const T0 = 1_700_000_000;
const SAMPLE = {
  asset: TRANSFER_DOMAIN.verifyingContract,
  payTo: `0x${'5'.repeat(40)}`,
  fp: `fp1:${'S'.repeat(43)}`,
  route: '/sample-route',
  network: 'eip155:84532',
  validBefore: String(T0 + 300),
  run: 'run-sample',
  value: '4242',
  att: 4321,
};
const PLACEHOLDERS: [string, string][] = [
  [SAMPLE.asset, 'ASSET'],
  [SAMPLE.payTo, 'ADDRESS'],
  [SAMPLE.fp, 'FP'],
  [SAMPLE.route, 'ROUTE'],
  [SAMPLE.network, 'NETWORK'],
  [SAMPLE.validBefore, 'TIME'],
  [SAMPLE.run, 'RUN'],
  [SAMPLE.value, 'VALUE'],
  [String(SAMPLE.att), 'ATT'],
];
const asOnPage = (line: string, last: string) =>
  PLACEHOLDERS.reduce((s, [from, to]) => s.replaceAll(from, to), line.trim())
    .replace(`last event: ${last}`, 'last event: EVENT')
    .replace(`(last event ${last})`, '(last event EVENT)');

/** The attempt's lines up to the given event, as the journal writes them. */
function attempt(upTo: 'intent' | 'send-begin'): string {
  const { run, att, fp, route, network, asset, payTo, value, validBefore } = SAMPLE;
  const all: Record<string, unknown>[] = [
    { ev: 'intent', network, asset, payTo, value, validBefore, route, fp },
    { ev: 'signed', fp },
    { ev: 'send-begin', fp },
  ];
  return all
    .slice(0, upTo === 'intent' ? 1 : 3)
    .map((x, seq) => {
      const r = buildLine({ ...x, v: 1, run, att, seq, t: T0 + seq });
      if (!r.ok) throw new Error(r.reason);
      return r.line;
    })
    .join('');
}

/** What the command shows for the attempt, then what it prints once the attempt is closed. */
function shownAndClosed(upTo: 'intent' | 'send-begin'): { shown: string; closed: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'journal-page-test-')));
  try {
    const dir = join(root, 'journal');
    mkdirSync(dir);
    chmodSync(dir, 0o700);
    const file = join(dir, JOURNAL_FILE_NAME);
    writeFileSync(file, attempt(upTo));
    chmodSync(file, 0o600);
    const clock = () => T0 + 99;
    const seen = acknowledgeUnfinished({ dir, repoRoot: REPO, clock });
    if (seen.ok || seen.reason !== 'confirmation-required') throw new Error('not shown');
    const { run, att, fp } = SAMPLE;
    const done = acknowledgeUnfinished({ dir, repoRoot: REPO, clock, confirm: { run, att, fp, noRunActive: true } });
    if (!done.ok) throw new Error(done.reason);
    return { shown: shownText(seen), closed: closedText(done) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Every code the command can print: its own three for the arguments, and the journal's for the rest.
const REFUSAL_CODES = [
  'args-invalid',
  'confirm-invalid',
  'no-run-active-required',
  'journal-nothing-unfinished',
  'journal-several-unfinished',
  'confirmation-mismatch',
  'confirmation-invalid',
  'journal-dir-invalid',
  'journal-in-repo',
  'journal-unwritable',
  'journal-full',
  'journal-corrupt',
  'journal-write-failed',
  'key-not-allowed',
  'value-not-allowed',
  'event-invalid',
  'line-too-long',
  'order-invalid',
  'unexpected',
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

describe('the journal page', () => {
  it.each(['intent', 'send-begin'] as const)(
    'after %s: every line shown, and the closed line, as the page has them',
    (last) => {
      const { shown, closed } = shownAndClosed(last);
      const lines = shown.trimEnd().split('\n');
      // The one line with the command itself stays off the page; every other line is there, in backticks.
      expect(lines.filter((l) => l.trim().startsWith(ACK_COMMAND)).length).toBe(1);
      for (const line of lines.filter((l) => !l.trim().startsWith(ACK_COMMAND))) {
        expect(page).toContain(`\`${asOnPage(line, last)}\``);
      }
      expect(page).toContain(`\`${asOnPage(closed, last)}\``);
    },
  );

  it('names every refusal code, and the two paid-command lines that send a person to the journal', () => {
    for (const code of REFUSAL_CODES) expect(page, code).toContain(`\`${code}\``);
    for (const key of ['payments-unknown', 'paid-over'] as const) expect(page).toContain(`\`${T[key]}\``);
  });

  it('says that the next run is never blocked, and that the command has not been run on a paid-command journal', () => {
    for (const text of [
      '**The next run is never blocked by an old journal.**',
      'needs a new, empty journal folder for every run',
      'The close command and the steps below do not look at the chain: you check the chain yourself',
      'It has not yet been run on a journal made by the paid command for an outside site.',
    ]) {
      expect(page).toContain(text);
    }
  });

  it('is linked from the paid command page and the public-run page, and links back', () => {
    for (const path of ['packages/runner/docs/site-check.md', 'packages/runner/docs/public-run.md']) {
      expect(read(path).includes('](journal.md)'), path).toBe(true);
    }
    expect(page.includes('](site-check.md)')).toBe(true);
  });

  it('has no code fence, no run command and nothing that does not belong on a public page', () => {
    expect(/```|~~~/.test(page)).toBe(false);
    // As for the README: no line that starts with a run command, even after a bullet, a prompt or a backtick.
    expect(/^[^A-Za-z0-9]*(?:pnpm|node|corepack|npx)\b/im.test(page)).toBe(false);
    expect(page.includes(ACK_COMMAND)).toBe(false);
    for (const { name, text } of NOT_ON_THE_PAGE) {
      expect(text.length > 0 && page.toLowerCase().includes(text.toLowerCase()), name).toBe(false);
    }
    for (const word of CLAIM_WORDS) {
      expect(new RegExp(`\\b${word}\\b`, 'i').test(page), word).toBe(false);
    }
    expect(lintWording(page)).toEqual([]);
  });
});
