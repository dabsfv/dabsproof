// The plan check. Nothing is sent here: it is all sums. Every row of the table is also on the page.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readSiteAuthorisation, type SiteAuthorisation } from '../src/site-authorisation.js';
import { checkSpending, type PlanChoice, planRequests } from '../src/site-plan.js';
import { BURST, HOST, NOW, signedFiles } from './site-files.js';

const ALL = { checks: ['X402-01', 'X402-03', 'X402-04'] };
function authorised(change: Readonly<Record<string, unknown>> = {}, method: 'file' | 'dns' = 'file') {
  const read = readSiteAuthorisation(signedFiles(method, { ...ALL, ...BURST, ...change }).file, NOW);
  if (!read.ok) throw new Error(read.code);
  return read.authorisation;
}
const choose = (text: string): PlanChoice => ({
  checks: ['X402-01', 'X402-03', 'X402-04'].filter((c) => text.includes(c)),
  burst: text.includes('with a burst'),
});
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
const CENT = 10_000n;

/** The checks, then requests to the first route, the second, the proof and in all, then test USDC at 0.01 each. */
const FITS: [string, number, number, number, number, string][] = [
  ['Preflight only', 1, 1, 1, 3, '0'],
  ['X402-04', 4, 1, 2, 7, '0.01'],
  ['X402-01', 6, 1, 3, 10, '0.02'],
  ['X402-01 with a burst', 17, 1, 4, 22, '0.03'],
  ['X402-03', 6, 4, 5, 15, '0.04'],
  ['X402-01 and X402-04', 9, 1, 4, 14, '0.03'],
  ['X402-01 with a burst, and X402-04', 20, 1, 5, 26, '0.04'],
  ['X402-01 and X402-03', 11, 4, 7, 22, '0.06'],
  ['X402-03 and X402-04', 9, 4, 6, 19, '0.05'],
  ['X402-01, X402-03 and X402-04', 14, 4, 8, 26, '0.07'],
];
const TOO_MANY: [string, number, number, number, number, string][] = [
  ['X402-01 with a burst, and X402-03', 22, 4, 8, 34, '0.07'],
  ['X402-01 with a burst, X402-03 and X402-04', 25, 4, 9, 38, '0.08'],
];

describe('the plan table', () => {
  it.each(FITS)('%s fits', (name, first, second, proof, total, spend) => {
    const r = planRequests(authorised(), choose(name));
    if (!r.ok) throw new Error(r.code);
    const payments = r.plan.payments[0] + r.plan.payments[1];
    expect([r.plan.routes, r.plan.proof, r.plan.total]).toEqual([[first, second], proof, total]);
    expect([String(payments / 100), proof]).toEqual([spend, payments + 1]);
    expect(checkSpending(authorised(), r.plan, [CENT, CENT])).toEqual({ ok: true });
    // The same total is enough, and one less is not.
    const within = (requests: number) => codeOf(planRequests(authorised({ limits: { requests } }), choose(name)));
    expect([within(total), within(total - 1)]).toEqual(['ok', 'plan-total']);
    // With a DNS proof, nothing is fetched for it.
    const dns = planRequests(authorised({}, 'dns'), choose(name));
    expect(dns.ok && [dns.plan.proof, dns.plan.total]).toEqual([0, total - proof]);
  });
  it.each(TOO_MANY)('%s needs more than 20 requests to one route', (name) => {
    expect(codeOf(planRequests(authorised(), choose(name)))).toBe('plan-route');
  });
  it('the page has every row', () => {
    const page = readFileSync(new URL('../docs/site-authorisation.md', import.meta.url), 'utf8').replace(/ +/g, ' ');
    for (const row of FITS) expect(page).toContain(`| ${row.join(' | ')} | Yes |`);
    for (const row of TOO_MANY) expect(page).toContain(`| ${row.join(' | ')} | No |`);
  });
});

describe('refusals', () => {
  it('a check that is not in the authorisation, not known, or chosen twice', () => {
    const only04 = authorised({ checks: ['X402-04'] });
    expect(codeOf(planRequests(only04, choose('X402-04')))).toBe('ok');
    for (const checks of [
      ['X402-01'],
      ['X402-04', 'X402-01'],
      ['X402-02'],
      ['x402-04'],
      [''],
      ['X402-04', 'X402-04'],
    ]) {
      expect(codeOf(planRequests(only04, { checks, burst: false }))).toBe('plan-check');
    }
    const oneRoute = { ...authorised(), routes: authorised().routes.slice(0, 1) } as SiteAuthorisation;
    expect(codeOf(planRequests(oneRoute, choose('X402-03')))).toBe('plan-check');
  });
  it('a burst the authorisation does not allow', () => {
    const none = authorised({ burstAllowed: false });
    expect(codeOf(planRequests(none, choose('X402-01')))).toBe('ok');
    expect(codeOf(planRequests(none, choose('X402-01 with a burst')))).toBe('plan-burst');
  });
  it('each extra listed route adds one request', () => {
    const routes = ['a', 'b', 'c', 'd', 'e'].map((p) => ({
      url: `https://${HOST}/${p}`,
      payTo: `0x${'1'.repeat(40)}`,
    }));
    const r = planRequests(authorised({ routes }), choose('X402-01 with a burst, and X402-04'));
    expect(r.ok && [r.plan.routes, r.plan.total]).toEqual([[20, 1, 1, 1, 1], 29]);
  });
  it('spending: exactly the cap is allowed, and one unit over it is not', () => {
    const spend = (name: string, perRun: string, prices: bigint[]) => {
      const authorisation = authorised({ limits: { perSignature: '1', perRun } });
      const r = planRequests(authorisation, choose(name));
      return r.ok ? codeOf(checkSpending(authorisation, r.plan, prices)) : r.code;
    };
    // X402-03 pays the first route's price three times and the second route's once.
    expect([spend('X402-03', '37', [10n, 7n]), spend('X402-03', '36', [10n, 7n])]).toEqual(['ok', 'plan-spend']);
    expect([spend('X402-04', '10', [10n, 99n]), spend('X402-04', '9', [10n, 99n])]).toEqual(['ok', 'plan-spend']);
    expect(spend('Preflight only', '1', [10_000n, 10_000n])).toBe('ok');
  });
  it('the source can send nothing: it imports the limits and one type', () => {
    const source = readFileSync(new URL('../src/site-plan.ts', import.meta.url), 'utf8');
    expect(source.match(/^import .*$/gm)).toEqual([
      "import { HARD_LIMITS } from './budget.js';",
      "import type { SiteAuthorisation } from './site-authorisation.js';",
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|['"`]node:|process\.|console|Date\b/.test(source)).toBe(false);
  });
});
