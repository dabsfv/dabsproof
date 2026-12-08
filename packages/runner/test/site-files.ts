// For tests only: a made-up authorisation file, signed with a throwaway key that is made here and kept in
// memory only, and the proof line for it, worked out without the code under test.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { brand } from '@dabsproof/brand';
import { STATEMENT } from '../src/site-authorisation.js';

export const HOST = 'staging.example.com';
export const PAID = `https://${HOST}/api/paid`;
export const BETA = `https://${HOST}/api/beta`;
export const PROOF_PATH = `/.well-known/${brand.wellKnownFile}`;
const seconds = (text: string) => Date.parse(text) / 1000;
export const STARTS = seconds('2026-12-08T09:00:00Z');
export const NOW = seconds('2026-12-09T09:00:00Z');
export const EXPIRES = seconds('2026-12-11T09:00:00Z');

/** Added to a made-up file, so that it allows bursts. */
export const BURST = { burstAllowed: true, facilitatorPermission: true };

export function signedFiles(
  method: 'file' | 'dns',
  change: Readonly<Record<string, unknown>> = {},
  signerNames: Readonly<Record<string, string>> = {},
) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const key = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url');
  const value = {
    version: 1,
    id: 'made-up-0001',
    starts: '2026-12-08T09:00:00Z',
    expires: '2026-12-11T09:00:00Z',
    host: HOST,
    routes: [PAID, BETA].map((url) => ({ url, payTo: `0x${'1'.repeat(40)}` })),
    network: 'eip155:84532',
    asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    checks: ['X402-01'],
    proof: method === 'file' ? { method, url: `https://${HOST}${PROOF_PATH}` } : { method },
    tester: 'A made-up tester',
    signer: {
      name: 'A made-up person',
      role: 'Owner',
      organisation: 'A made-up shop',
      ...signerNames,
      publicKey: key.toString('base64'),
    },
    statementVersion: 1,
    statement: STATEMENT,
    ...change,
  };
  const file = new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
  const signature = new TextEncoder().encode(`${sign(null, file, privateKey).toString('base64')}\n`);
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  return { file, signature, line: `site-authorisation-v1 file-sha256=${hash(file)} key-sha256=${hash(key)}` };
}
