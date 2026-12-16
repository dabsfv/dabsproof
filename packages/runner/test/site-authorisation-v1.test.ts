// Pins version 1 of the authorisation file, exactly as it is read today, so that any later version is a
// deliberate, visible change and every version 1 file already signed still reads, verifies and plans the same.
// Made-up files only, built and signed in memory by the shared test builder: nothing is read from disk but this
// repo's own source, no key is kept and nothing is sent.
import { describe, expect, it } from 'vitest';
import {
  readSiteAuthorisation,
  type SiteAuthorisation,
  STATEMENT,
  STATEMENT_SENTENCES,
  STATEMENT_STATUS,
  STATEMENT_VERSION,
} from '../src/site-authorisation.js';
import { type PlanChoice, planRequests } from '../src/site-plan.js';
import { checkSiteSignature } from '../src/site-signature.js';
import { BURST, NOW, signedFiles } from './site-files.js';

const ALL = ['X402-01', 'X402-03', 'X402-04'];
/** A version 1 file shaped like the fill-in template: all three checks, its limits and one run. */
const TEMPLATE_SHAPED = {
  checks: ALL,
  limits: { perSignature: '1000', perRun: '7000', requests: 26 },
  maxRuns: 1,
};

/** Reads and checks the signature of a version 1 file from the shared builder; gives the authorisation. */
function readAndVerify(change: Readonly<Record<string, unknown>> = {}): SiteAuthorisation {
  const { file, signature } = signedFiles('file', change);
  const read = readSiteAuthorisation(file, NOW);
  if (!read.ok) throw new Error(read.code);
  const signed = checkSiteSignature(file, signature, read.authorisation);
  if (!signed.ok) throw new Error(signed.code);
  return read.authorisation;
}
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
const choice = (checks: readonly string[], burst = false): PlanChoice => ({ checks, burst });

describe('version 1: a signed file reads and verifies', () => {
  it('a template-shaped version 1 file and its signature read and verify, with all three checks', () => {
    const a = readAndVerify(TEMPLATE_SHAPED);
    expect([a.checks, a.limits, a.maxRuns]).toEqual([ALL, TEMPLATE_SHAPED.limits, 1]);
    expect([a.burstAllowed, a.facilitatorPermission]).toEqual([false, false]);
    expect([a.statementVersion, a.statementStatus]).toEqual([1, 'draft']);
  });
  it('a run allowance of 2 reads and verifies the same way', () => {
    expect(readAndVerify({ ...TEMPLATE_SHAPED, maxRuns: 2 }).maxRuns).toBe(2);
  });
  it('the signature covers the exact bytes: one byte changed is refused', () => {
    const { file, signature } = signedFiles('file', TEMPLATE_SHAPED);
    const read = readSiteAuthorisation(file, NOW);
    if (!read.ok) throw new Error(read.code);
    const other = Uint8Array.from(file);
    // The id's last digit, inside the text, so that the layout still holds.
    const at = new TextDecoder().decode(file).indexOf('made-up-0001') + 11;
    other[at] = '2'.charCodeAt(0);
    expect(codeOf(checkSiteSignature(other, signature, read.authorisation))).toBe('signature-mismatch');
  });
});

describe('version 1: the plan for all three checks', () => {
  it('plans X402-01, X402-03 and X402-04 exactly as before: 26 requests and 7 payments', () => {
    const r = planRequests(readAndVerify(TEMPLATE_SHAPED), choice(ALL));
    if (!r.ok) throw new Error(r.code);
    expect(r.plan).toEqual({
      routes: [14, 4],
      proof: 8,
      total: 26,
      payments: [6, 1],
      perCheck: [
        { check: 'X402-01', payments: 2 },
        { check: 'X402-03', payments: 4 },
        { check: 'X402-04', payments: 1 },
      ],
    });
  });
  it('each check on its own plans as before, and one request fewer than 26 is refused', () => {
    const a = readAndVerify(TEMPLATE_SHAPED);
    const payments = (checks: string[]) => {
      const r = planRequests(a, choice(checks));
      return r.ok ? r.plan.perCheck.map((c) => [c.check, c.payments]) : r.code;
    };
    expect(payments(['X402-01'])).toEqual([['X402-01', 2]]);
    expect(payments(['X402-03'])).toEqual([['X402-03', 4]]);
    expect(payments(['X402-04'])).toEqual([['X402-04', 1]]);
    const tight = readAndVerify({ ...TEMPLATE_SHAPED, limits: { ...TEMPLATE_SHAPED.limits, requests: 25 } });
    expect(codeOf(planRequests(tight, choice(ALL)))).toBe('plan-total');
  });
});

describe('version 1: the statement and the fields', () => {
  it('the statement is version 1, a draft, and these 12 sentences exactly', () => {
    // Written out here, not taken from the source, so that any change to the wording fails this test.
    const SENTENCES = [
      'The site at the host named in this file is a staging site, used only for testing.',
      'It does not serve real customers, hold real customer data or take real money.',
      'I own this site, or I am allowed to authorise testing of it for the organisation named in this file.',
      'I authorise the tester named in this file to send requests to the listed addresses only, between the start and end times, within the limits in this file.',
      'This includes sending the same test payment more than once, and sending a payment made for one listed address to another.',
      'It includes up to ten copies at the same moment only if this file says bursts are allowed.',
      'I have any permission needed from the companies that host this site or carry its traffic.',
      'If this file allows bursts, the operator of the facilitator this site uses allows the extra calls they cause.',
      'All payments are test USDC on Base Sepolia, which is not real money.',
      'I understand that testing may slow the site down, and may leave log entries and test records on it.',
      'I can withdraw this permission at any time by telling the tester, who will then stop.',
      'The results cover only what was tried, and do not show that the site has no problems.',
    ];
    expect([STATEMENT_VERSION, STATEMENT_STATUS]).toEqual([1, 'draft']);
    expect([...STATEMENT_SENTENCES]).toEqual(SENTENCES);
    expect(STATEMENT).toBe(SENTENCES.join('\n'));
  });

  // The builder's file holds the required fields only. Each one is refused when left out (the reader's own test
  // goes through every field), so these two lists are the whole of version 1.
  const REQUIRED = [
    'version',
    'id',
    'starts',
    'expires',
    'host',
    'routes',
    'network',
    'asset',
    'checks',
    'proof',
    'tester',
    'signer',
    'statementVersion',
    'statement',
  ];
  const OPTIONAL = ['burstAllowed', 'facilitatorPermission', 'limits', 'maxRuns'];
  const keysOf = (change: Readonly<Record<string, unknown>> = {}) =>
    Object.keys(JSON.parse(new TextDecoder().decode(signedFiles('file', change).file)));

  it('a file with the required fields only reads and verifies, and those are exactly the version 1 list', () => {
    expect(keysOf()).toEqual(REQUIRED);
    expect(readAndVerify().checks).toEqual(['X402-01']);
  });
  it('every optional field is accepted, and those are exactly the version 1 list', () => {
    const every = { ...BURST, limits: { perSignature: '1000', perRun: '7000', requests: 26 }, maxRuns: 1 };
    expect(keysOf(every).filter((k) => !REQUIRED.includes(k))).toEqual(OPTIONAL);
    expect(readAndVerify(every).limits.requests).toBe(26);
  });
  it('a field that version 1 does not have is refused as unknown, at the top and inside each part', () => {
    const tops = ['facilitator', 'operator', 'plan', 'hosting', 'permission', 'operatorPermission'];
    for (const name of tops) {
      const r = readSiteAuthorisation(signedFiles('file', { [name]: true }).file, NOW);
      expect(codeOf(r), name).toBe('field-unknown');
    }
    const parts = [
      { proof: { method: 'file', url: 'x', facilitator: 'x' } },
      { limits: { requests: 26, facilitator: 1 } },
    ];
    for (const change of parts)
      expect(codeOf(readSiteAuthorisation(signedFiles('file', change).file, NOW))).toBe('field-unknown');
  });
});

describe('version 2 is refused today', () => {
  it('a signed file that says version 2 is refused as a version, with or without new fields', () => {
    for (const change of [{ version: 2 }, { version: 2, facilitator: { operator: 'seller' } }]) {
      const r = readSiteAuthorisation(signedFiles('file', { ...TEMPLATE_SHAPED, ...change }).file, NOW);
      expect(r.ok ? 'ok' : `${r.code} ${r.sentence}`).toBe(
        'version-not-supported This tool does not support this version of the authorisation file.',
      );
    }
  });
});

describe('version 1: a burst needs both burstAllowed and facilitatorPermission', () => {
  it('the reader refuses burstAllowed without facilitatorPermission', () => {
    for (const change of [{ burstAllowed: true }, { burstAllowed: true, facilitatorPermission: false }]) {
      const r = readSiteAuthorisation(signedFiles('file', { ...TEMPLATE_SHAPED, ...change }).file, NOW);
      expect(codeOf(r)).toBe('burst-needs-facilitator-permission');
    }
  });
  it('facilitatorPermission on its own allows no burst, and plans the late replay as before', () => {
    const a = readAndVerify({ ...TEMPLATE_SHAPED, facilitatorPermission: true });
    expect([a.burstAllowed, a.facilitatorPermission]).toEqual([false, true]);
    expect(codeOf(planRequests(a, choice(['X402-01'], true)))).toBe('plan-burst');
    expect(codeOf(planRequests(a, choice(['X402-01'])))).toBe('ok');
  });
  it('with neither flag, a burst is refused and the late replay plans', () => {
    const a = readAndVerify(TEMPLATE_SHAPED);
    expect(codeOf(planRequests(a, choice(['X402-01'], true)))).toBe('plan-burst');
    expect(codeOf(planRequests(a, choice(ALL)))).toBe('ok');
  });
  it('with both flags, a burst plans: X402-01 still makes 2 payments, with 14 requests to the first route', () => {
    const a = readAndVerify({ ...TEMPLATE_SHAPED, ...BURST, limits: { ...TEMPLATE_SHAPED.limits, requests: 100 } });
    const r = planRequests(a, choice(['X402-01'], true));
    if (!r.ok) throw new Error(r.code);
    expect([r.plan.routes, r.plan.perCheck]).toEqual([[14, 1], [{ check: 'X402-01', payments: 2 }]]);
  });
});
