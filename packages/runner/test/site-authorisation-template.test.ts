// The fill-in template for an authorisation file, docs/site-authorisation-template.json. As it stands the reader
// refuses it; with made-up values in place of its placeholders the reader accepts it. Its statement is the
// runner's own, its layout is exact, and it names no product, slug or public facilitator. Made-up values only,
// as in the signing script's test: no key is made, no file is written and nothing is sent.
import { readFileSync } from 'node:fs';
import { brand } from '@dabsproof/brand';
import { describe, expect, it } from 'vitest';
import { hasRepeatedKey, readSiteAuthorisation, STATEMENT, STATEMENT_VERSION } from '../src/site-authorisation.js';

const template = readFileSync(new URL('../../../docs/site-authorisation-template.json', import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-09T09:00:00Z') / 1000;
const HOST = 'staging.example.com';
/** Each placeholder, and the made-up value that fills it. */
const FILLED: Readonly<Record<string, string>> = {
  FILL_IN_ID: 'made-up-0001',
  FILL_IN_STARTS_UTC: '2026-12-08T09:00:00Z',
  FILL_IN_EXPIRES_UTC: '2026-12-11T09:00:00Z',
  FILL_IN_STAGING_HOST: HOST,
  FILL_IN_FIRST_ROUTE_URL: `https://${HOST}/api/first`,
  FILL_IN_FIRST_PAY_TO_ADDRESS: `0x${'1'.repeat(40)}`,
  FILL_IN_SECOND_ROUTE_URL: `https://${HOST}/api/second`,
  FILL_IN_SECOND_PAY_TO_ADDRESS: `0x${'2'.repeat(40)}`,
  FILL_IN_PROOF_URL: `https://${HOST}/.well-known/${brand.wellKnownFile}`,
  FILL_IN_TESTER: 'A made-up tester',
  FILL_IN_SIGNER_NAME: 'A made-up person',
  FILL_IN_SIGNER_ROLE: 'Owner',
  FILL_IN_SIGNER_ORGANISATION: 'A made-up shop',
  FILL_IN_SIGNER_PUBLIC_KEY: Buffer.alloc(32, 7).toString('base64'),
};
/** The template with each quoted placeholder swapped for its made-up value. */
const filled = template.replace(/"(FILL_IN_[A-Z_]+)"/g, (whole, name: string) =>
  name in FILLED ? JSON.stringify(FILLED[name]) : whole,
);
// Built from parts so that this file does not hold the texts it looks for.
const NOT_IN_THE_TEMPLATE = [
  { name: 'the public facilitator', text: ['x402', 'org'].join('.') },
  { name: 'the product name', text: brand.productName },
  { name: 'the product slug', text: brand.slug },
  { name: 'the command name', text: brand.cliName },
];

describe('the authorisation file template', () => {
  it('is refused as it stands, and holds exactly these placeholders', () => {
    expect(readSiteAuthorisation(template, NOW).ok).toBe(false);
    expect([...new Set(template.match(/FILL_IN_[A-Z_]+/g))].sort()).toEqual(Object.keys(FILLED).sort());
  });

  it('holds the runner’s own statement and statement version', () => {
    const value = JSON.parse(template);
    expect(value.statement).toBe(STATEMENT);
    expect(value.statementVersion).toBe(STATEMENT_VERSION);
  });

  it('is laid out as two-space JSON with a newline at the end, and has no field twice', () => {
    expect(template).toBe(`${JSON.stringify(JSON.parse(template), null, 2)}\n`);
    expect(hasRepeatedKey(template)).toBe(false);
  });

  it('names no product, slug or public facilitator', () => {
    for (const { name, text } of NOT_IN_THE_TEMPLATE) {
      expect(text.length > 0 && template.toLowerCase().includes(text.toLowerCase()), name).toBe(false);
    }
  });

  it('with made-up values in place of its placeholders, is accepted as written', () => {
    expect(filled).not.toContain('FILL_IN_');
    const read = readSiteAuthorisation(filled, NOW);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.authorisation.checks).toEqual(['X402-01', 'X402-03', 'X402-04']);
    expect(read.authorisation.proof.method).toBe('file');
    expect(read.authorisation.limits).toEqual({ perSignature: '1000', perRun: '7000', requests: 26 });
    expect(read.authorisation.maxRuns).toBe(1);
  });
});
