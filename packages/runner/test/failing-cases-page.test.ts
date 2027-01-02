// The failing-cases page, docs/failing-cases.md: its table must name every registry sub-check once, in registry
// order, and each yes row must point at tests that still hold the expected results. Files are read as text
// only: no fork test file is imported or run here. A pin is a test title and a pattern that must match inside
// that test, from its title up to the next test, so a result under another test does not count.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { lintWording } from '@dabsproof/core';
import { checks } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
const exists = (path: string) => existsSync(new URL(path, ROOT));
const brand: { productName: string; slug: string } = JSON.parse(read('brand.config.json'));
const page = read('docs/failing-cases.md');
const RECORD = 'fork-runs-2026-12-20.md';
// Every fork-run record in docs, found when the test runs, so a new record is scanned with no change here.
const RECORDS = readdirSync(new URL('docs/', ROOT))
  .filter((f) => /^fork-runs-.+\.md$/.test(f))
  .sort();
const KNOWN_RECORDS = [
  RECORD,
  'fork-runs-2026-12-21.md',
  'fork-runs-2027-01-01.md',
  'fork-runs-2027-01-01-x402-09-v4.md',
];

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
const CLAIM_WORDS = ['safe', 'secure', 'guarantee', 'audit', 'official', 'certified'];
const KEEPING_TRUE =
  'A test in this repository reads this table and fails if a yes row names a file that is missing or does not hold the expected result, so the table and the tests stay in step.';

const T = 'packages/runner/test/';
const PROBE = `${T}probe.e2e.test.mjs`;
type Pin = { file: string; title: string; pattern: RegExp };
// For each yes row: the test that expects found a problem from the seller with the planted fault, and the test
// that expects the usual result from the seller with the setting off. For X402-06 the usual demo seller is the
// one with the fault, and the contrast is the strict setting. second: a second planted fault for the same part,
// in a file of its own, held to the same rules as the first.
const PINS: Record<string, { failing: Pin; usual: Pin; second?: Pin }> = {
  'X402-01.burst': {
    failing: {
      file: `${T}x402-01-settle-after.fork.test.mjs`,
      title: 'burst, seller serves after verify and settles later: the burst finds a problem (found-a-problem)',
      pattern: /expect\(out\.fields\.outcome\)\.toBe\('found-a-problem'\)/,
    },
    usual: {
      file: `${T}x402-01.fork.test.mjs`,
      title: 'burst: ten copies of one payment give one delivery and nine 402s (found-no-problem)',
      pattern: /outcome: 'found-no-problem'/,
    },
    second: {
      file: `${T}x402-01-settled-copies.fork.test.mjs`,
      title:
        'burst, seller settles once and serves every copy with that receipt: the burst finds a problem (found-a-problem)',
      pattern: /outcome: 'found-a-problem'/,
    },
  },
  'X402-01.late-replay': {
    failing: {
      file: `${T}x402-01-repeat-payment.fork.test.mjs`,
      title: 'late replay, repeat-payment seller: the copy sent again after a paid one is served (found-a-problem)',
      pattern: /outcome: 'found-a-problem'/,
    },
    usual: {
      file: `${T}x402-01.fork.test.mjs`,
      title: 'late replay: a paid first copy, then a 402 for the copy sent again (found-no-problem)',
      pattern: /outcome: 'found-no-problem'/,
    },
  },
  'X402-02.balance-race': {
    failing: {
      file: `${T}x402-02.fork.test.mjs`,
      title: 'DEMO_SETTLE_ORDER=after: both payments are served, only one settles (found-a-problem)',
      pattern: /outcome: 'found-a-problem',\s+note: null,\s+subCheckId: 'X402-02\.balance-race'/,
    },
    usual: {
      file: `${T}x402-02.fork.test.mjs`,
      title:
        'default seller: of two payments from a wallet funded for one, one is served and settled (found-no-problem)',
      pattern: /outcome: 'found-no-problem',\s+note: null,\s+subCheckId: 'X402-02\.balance-race'/,
    },
  },
  'X402-03.cross-route': {
    failing: {
      file: `${T}x402-03-cross.fork.test.mjs`,
      title:
        'shared seller: a payment made for /api/paid is accepted on /api/beta with its own content (found-a-problem)',
      pattern: /outcome: 'found-a-problem',\s+note: null,\s+subCheckId: 'X402-03\.cross-route'/,
    },
    usual: {
      file: `${T}x402-03-cross.fork.test.mjs`,
      title: 'default seller: a payment made for /api/paid is refused on /api/beta (found-no-problem)',
      pattern: /outcome: 'found-no-problem',\s+note: null,\s+subCheckId: 'X402-03\.cross-route'/,
    },
  },
  'X402-03.query-variants': {
    failing: {
      file: `${T}x402-03.fork.test.mjs`,
      title:
        'three payments on /api/query with the binding off: the one sent to another query is served (found-a-problem)',
      pattern: /runOnce\('query-ignore'\)[\s\S]*outcome: 'found-a-problem'/,
    },
    usual: {
      file: `${T}x402-03.fork.test.mjs`,
      title:
        'three payments on /api/query, bound to its query: the one sent to another query gets a 402 (found-no-problem)',
      pattern: /runOnce\('query-bound'\)[\s\S]*outcome: 'found-no-problem'/,
    },
  },
  'X402-04.paid-headers': {
    failing: {
      file: `${T}x402-04.fork.test.mjs`,
      title:
        'one payment, weakened seller: a paid reply with no cache header (found-a-problem), then a 402 without payment',
      pattern: /paidHeaders: \{ outcome: 'found-a-problem'/,
    },
    usual: {
      file: `${T}x402-04.fork.test.mjs`,
      title: 'one payment: a paid reply marked not to be stored, then a 402 without payment (found-no-problem)',
      pattern: /paidHeaders: \{ outcome: 'found-no-problem'/,
    },
  },
  'X402-04.unpaid-after-paid': {
    failing: {
      file: `${T}x402-04-serve-unpaid.fork.test.mjs`,
      title:
        'one payment, serve-unpaid seller: the unpaid request after a paid one gets the paid content (found-a-problem)',
      pattern: /unpaidAfterPaid: \{\s+outcome: 'found-a-problem'/,
    },
    usual: {
      file: `${T}x402-04.fork.test.mjs`,
      title: 'one payment: a paid reply marked not to be stored, then a 402 without payment (found-no-problem)',
      pattern: /unpaidAfterPaid: \{\s+outcome: 'found-no-problem'/,
    },
  },
  'X402-05.duplicate-header': {
    failing: {
      file: PROBE,
      title: 'DEMO_HEADER_MIX=both: in both parts both payments are verified and settled (found-a-problem)',
      pattern: /facts\(r\.duplicate\)\)\.toEqual\(\[\s*'found-a-problem'/,
    },
    usual: {
      file: PROBE,
      title:
        'default seller: two header names and two header lines each get a 402, then the control payment is paid (found-no-problem)',
      pattern: /facts\(r\.duplicate\)\)\.toEqual\(\[\s*'found-no-problem'/,
    },
  },
  'X402-05.legacy-header': {
    failing: {
      file: PROBE,
      title: 'DEMO_HEADER_MIX=split: in both parts one payment is verified and the other settled (found-a-problem)',
      pattern: /facts\(r\.legacy\)\)\.toEqual\(\[\s*'found-a-problem'/,
    },
    usual: {
      file: PROBE,
      title:
        'default seller: two header names and two header lines each get a 402, then the control payment is paid (found-no-problem)',
      pattern: /facts\(r\.legacy\)\)\.toEqual\(\[\s*'found-no-problem'/,
    },
  },
  'X402-06.standin-always-valid': {
    failing: {
      file: PROBE,
      title: 'default seller: trusts the always-valid stand-in (problem); refuses on error and timeout (no problem)',
      pattern: /facts\(r\.alwaysValid\)\)\.toEqual\(\[\s+'found-a-problem'/,
    },
    usual: {
      file: PROBE,
      title:
        'DEMO_PAYMENT_CHECK=strict: refuses the fake itself (no problem); the error path is never reached (standin-not-called)',
      pattern: /facts\(r\.alwaysValid\)\)\.toEqual\(\[\s+'found-no-problem'/,
    },
  },
  'X402-06.facilitator-error': {
    failing: {
      file: PROBE,
      title:
        'DEMO_FACILITATOR_ERROR=paid: trusts the always-valid stand-in (problem); serves on error and timeout (problem)',
      pattern: /facts\(r\.facilitatorError\)\)\.toEqual\(\[\s+'found-a-problem'/,
    },
    usual: {
      file: PROBE,
      title: 'default seller: trusts the always-valid stand-in (problem); refuses on error and timeout (no problem)',
      pattern: /facts\(r\.facilitatorError\)\)\.toEqual\(\[\s+'found-no-problem'/,
    },
  },
  'X402-09.invalid-signature': {
    failing: {
      file: `${T}x402-09-invalid-signature.fork.test.mjs`,
      title: 'DEMO_VERIFY_READ=status: a payment signed by nobody gets the paid content (found-a-problem)',
      pattern: /runOnce\('status'\)[\s\S]*outcome: 'found-a-problem'/,
    },
    usual: {
      file: `${T}x402-09-invalid-signature.fork.test.mjs`,
      title:
        'default seller: a payment signed by nobody gets a 402, then an ordinary payment is paid (found-no-problem)',
      pattern: /runOnce\(\)[\s\S]*outcome: 'found-no-problem'/,
    },
    second: {
      file: `${T}x402-09-signature-form.fork.test.mjs`,
      title:
        'DEMO_SIGNATURE_CHECK=form: a well-formed signature nobody made gets the paid content (found-a-problem), and so does the control payment',
      pattern: /runOnce\(\)[\s\S]*outcome: 'found-a-problem'/,
    },
  },
  'X402-09.own-terms': {
    failing: {
      file: `${T}x402-09-own-terms.fork.test.mjs`,
      title:
        'DEMO_TERMS_SOURCE=payment: a payment for less than the route asks gets the paid content (found-a-problem)',
      pattern: /runOnce\('payment'\)[\s\S]*ownTerms: \{\s+outcome: 'found-a-problem'/,
    },
    usual: {
      file: `${T}x402-09-own-terms.fork.test.mjs`,
      title:
        'default seller: a payment signed by nobody and a payment for less than the route asks each get a 402, then an ordinary payment is paid (found-no-problem)',
      pattern: /runOnce\(\)[\s\S]*ownTerms: \{\s+outcome: 'found-no-problem'/,
    },
  },
};
// Tests that expect a found a problem somewhere in their text but are not a planted-fault case, with the reason.
const NOT_A_PLANTED_FAULT = [
  {
    file: `${T}x402-report.fork.test.mjs`,
    title: 'default seller: every check gives its expected result, and the report says found a problem (exit code 1)',
    reason: 'the usual seller; its one found a problem is X402-06.standin-always-valid, pinned in the probe test',
  },
  {
    file: `${T}x402-live-script.fork.test.mjs`,
    title:
      'run 1 gives the report fork test’s rows with X402-06 left out (exit code 2); run 2 reuses the journal with X402-02 left out; run 3 is refused',
    reason: 'it expects no found a problem at all',
  },
];

/** Each test in a file: its title and its text, from the title up to the next test or the end. */
function testsIn(file: string) {
  const text = read(file);
  const starts = [...text.matchAll(/(?<![.\w])(?:it|test)(?:\.\w+)?\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)];
  return starts.map((m, i) => ({ title: m[2] ?? '', body: text.slice(m.index, starts[i + 1]?.index ?? text.length) }));
}
const bodyOf = (pin: Pin) => testsIn(pin.file).find((t) => t.title === pin.title)?.body;

const rows = page
  .split('\n')
  .filter((line) => line.startsWith('| `X402-'))
  .map((line) =>
    line
      .slice(1, -1)
      .split(' | ')
      .map((cell) => cell.trim()),
  );
const cellOf = (id: string, n: number) => rows.find((r) => r[0] === `\`${id}\``)?.[n] ?? '';
const pathsIn = (cell: string) => [...cell.matchAll(/`([^`]*\/[^`]*)`/g)].map((m) => m[1] ?? '');
const settingsIn = (cell: string) => [...cell.matchAll(/`(DEMO_[A-Z_]+)=([a-z-]+)`/g)].map((m) => `${m[1]}: '${m[2]}'`);
const FORK_FILES = readdirSync(new URL(T, ROOT))
  .filter((f) => f.endsWith('.fork.test.mjs'))
  .map((f) => `${T}${f}`);
const pinsOf = (p: { failing: Pin; usual: Pin; second?: Pin }) => [p.failing, p.usual, ...(p.second ? [p.second] : [])];
const isPin = (file: string, title: string) =>
  Object.values(PINS).some((p) => pinsOf(p).some((x) => x.file === file && x.title === title));

describe('the failing-cases page', () => {
  it('the page and every fork-run record hold nothing that does not belong on a public page; the page says this test keeps it true and links every record', () => {
    // The list cannot be empty: the records known today must be in it.
    for (const known of KNOWN_RECORDS) expect(RECORDS, known).toContain(known);
    const docs: [string, string][] = [
      ['the page', page],
      ...RECORDS.map((f): [string, string] => [`the run record ${f}`, read(`docs/${f}`)]),
    ];
    for (const [label, doc] of docs) {
      for (const { name, text } of NOT_ON_THE_PAGE) {
        expect(text.length > 0 && doc.toLowerCase().includes(text.toLowerCase()), `${label}: ${name}`).toBe(false);
      }
      for (const word of CLAIM_WORDS) expect(doc.toLowerCase().includes(word), `${label}: ${word}`).toBe(false);
      expect(/^[^A-Za-z0-9]*(?:pnpm|node|corepack|npx)\b/im.test(doc), label).toBe(false);
      expect(/^\s*(?:```|~~~)/m.test(doc), label).toBe(false);
      expect(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(doc), label).toBe(false);
      expect(lintWording(doc), label).toEqual([]);
    }
    expect(page.includes(`](${RECORD})`)).toBe(true);
    for (const f of RECORDS) expect(page.includes(`](${f})`), f).toBe(true);
    expect(page.replace(/\s+/g, ' ')).toContain(KEEPING_TRUE);
  });

  it('has one row per registry sub-check, in registry order, each marked yes, sample lists only or no', () => {
    const ids = checks.flatMap((c) => ('subChecks' in c ? c.subChecks.map((s) => s.id) : []));
    expect(rows.map((r) => r[0])).toEqual(ids.map((id) => `\`${id}\``));
    for (const r of rows) {
      expect(r, r[0]).toHaveLength(5);
      expect(['yes', 'sample lists only', 'no'], r[0]).toContain(r[1]);
    }
  });

  it('every yes row names the files of its pins, and each pin still holds its expected result', () => {
    const yes = rows.filter((r) => r[1] === 'yes').map((r) => (r[0] ?? '').replace(/`/g, ''));
    expect(yes.sort()).toEqual(Object.keys(PINS).sort());
    for (const [id, pins] of Object.entries(PINS)) {
      expect(pathsIn(cellOf(id, 2)).sort(), id).toEqual([...new Set(pinsOf(pins).map((p) => p.file))].sort());
      for (const pin of pinsOf(pins)) {
        expect(exists(pin.file), `${id}: ${pin.file}`).toBe(true);
        const body = bodyOf(pin);
        expect(body, `${id}: no test titled "${pin.title}"`).toBeDefined();
        expect(pin.pattern.test(body ?? ''), `${id}: ${pin.title}`).toBe(true);
      }
      const settings = settingsIn(cellOf(id, 3));
      expect(settings.length, `${id}: a setting on the page`).toBeGreaterThan(0);
      // Each setting on the page is used by a failing case, and each failing case uses one of them.
      const failing = [pins.failing, ...(pins.second ? [pins.second] : [])].map((p) => read(p.file));
      for (const s of settings)
        expect(
          failing.some((text) => text.includes(s)),
          `${id}: ${s}`,
        ).toBe(true);
      for (const text of failing)
        expect(
          settings.some((s) => text.includes(s)),
          id,
        ).toBe(true);
    }
  });

  it('every sample lists only row names test files that exist and hold the sub-check, and no seller setting', () => {
    for (const r of rows.filter((x) => x[1] === 'sample lists only')) {
      const id = (r[0] ?? '').replace(/`/g, '');
      const files = pathsIn(r[2] ?? '');
      expect(files.length, id).toBeGreaterThan(0);
      for (const f of files) {
        expect(exists(f), `${id}: ${f}`).toBe(true);
        expect(read(f).includes(id.split('.')[1] ?? id), `${id}: ${f}`).toBe(true);
      }
      expect(r[3], id).toBe('none');
    }
  });

  it('no failing case in a fork test or the probe test is missing from the table', () => {
    for (const file of [...FORK_FILES, PROBE]) {
      for (const { title, body } of testsIn(file)) {
        const marked = file === PROBE ? title.includes('(problem)') : title.includes('(found-a-problem)');
        if (marked) expect(isPin(file, title), `${file}: ${title}`).toBe(true);
        if (body.includes("'found-a-problem'")) {
          const known = NOT_A_PLANTED_FAULT.some((x) => x.file === file && x.title === title);
          expect(isPin(file, title) || known, `${file}: ${title}`).toBe(true);
        }
      }
    }
    for (const x of NOT_A_PLANTED_FAULT)
      expect(
        testsIn(x.file).some((t) => t.title === x.title),
        x.title,
      ).toBe(true);
  });
});
