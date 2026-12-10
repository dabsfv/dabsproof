// The unpaid-only command for an outside site. It takes one form, with three full paths:
//
//   preflight AUTHORISATION_FILE SIGNATURE_FILE BUNDLE_FILE
//
// It reads the two files, hands their bytes to the unpaid run, and gives back the lines to print. Every line
// is a fixed sentence, filled in only from the bundle the run hands back. No paid check, wallet or signing
// code is loaded.
//
// Exit code 0 means every listed route asked for payment as authorised, and the bundle was written. It is not
// a check result. Exit code 2 means anything else. 1 means "found a problem" elsewhere, and is never used
// here, because no check is run.
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { SiteBundle } from './site-bundle.js';
import { runSitePreflight } from './site-run.js';

/** Words in capitals are filled in. */
export const CLI_SENTENCES = Object.freeze({
  usage: 'Use: preflight AUTHORISATION_FILE SIGNATURE_FILE BUNDLE_FILE. Every path must be a full path.',
  'authorisation-not-read': 'The authorisation file could not be read, so nothing was sent.',
  'signature-not-read': 'The signature file could not be read, so nothing was sent.',
  failed: 'Something went wrong, so it stopped.',
  heading: 'Preflight of HOST',
  'proof-matched': 'Ownership proof: matched (METHOD)',
  'proof-not-matched': 'Ownership proof: not matched',
  'proof-not-checked': 'Ownership proof: not checked',
  'route-matched': 'PATH: asks for PRICE test USDC on Base Sepolia, as authorised',
  'route-stopped': 'PATH: the run stopped here',
  'left-out': 'CHECKS: left out. They need a payment.',
  counts: 'Requests sent: COUNT. Payments: none.',
  'not-a-finding': 'This is not a finding about the site.',
  'no-check': 'No check was run.',
});
const T = CLI_SENTENCES;

/** One byte over the reader's own limit, so that the reader is the one to refuse a file that is too large. */
const MAX_READ_BYTES = 16 * 1024 + 1;

const isFullPath = (p: unknown): p is string =>
  typeof p === 'string' && !p.includes('\0') && isAbsolute(p) && resolve(p) === p;

/** Up to MAX_READ_BYTES of an ordinary file, or null. */
export function readSmall(path: string): Uint8Array | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return null;
    const buffer = Buffer.alloc(MAX_READ_BYTES);
    let total = 0;
    for (let n = -1; n !== 0 && total < MAX_READ_BYTES; total += n) {
      n = readSync(fd, buffer, total, MAX_READ_BYTES - total, total);
    }
    return Uint8Array.from(buffer.subarray(0, total));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Whole units of test USDC, which has 6 decimals, as a plain number: 10000 is 0.01. */
const priceOf = (amount: string): string => {
  const digits = amount.padStart(7, '0');
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`.replace(/\.?0+$/, '');
};

function linesOf(bundle: SiteBundle, sentence: string, good: boolean): string[] {
  const proof = bundle.proof.checks[0];
  const { method } = bundle.proof;
  return [
    T.heading.replace('HOST', bundle.host),
    proof === undefined
      ? T['proof-not-checked']
      : proof.code === 'proof-matched'
        ? T['proof-matched'].replace('METHOD', method)
        : T['proof-not-matched'],
    ...bundle.routes.map(({ path, terms }) => {
      const prices = [...new Set(terms?.map((t) => priceOf(t.amount)))].join(' or ');
      return (terms === null ? T['route-stopped'] : T['route-matched'].replace('PRICE', prices)).replace('PATH', path);
    }),
    ...(good ? [] : [sentence, T['not-a-finding']]),
    T['left-out'].replace('CHECKS', bundle.checks.map((c) => c.id).join(', ')),
    T.counts.replace('COUNT', String(bundle.requests.total)),
    ...(good ? [bundle.coverage] : []),
    T['no-check'],
  ];
}

export interface SiteCliResult {
  readonly exitCode: 0 | 2;
  readonly lines: readonly string[];
}
const stop = (line: string): SiteCliResult => ({ exitCode: 2, lines: [line] });

/** args: what follows the script's own name. Never throws. */
export async function siteCli(args: readonly string[]): Promise<SiteCliResult> {
  try {
    const [command, authorisationPath, signaturePath, bundlePath, ...rest] = args;
    if (command !== 'preflight' || rest.length > 0) return stop(T.usage);
    if (!isFullPath(authorisationPath) || !isFullPath(signaturePath) || !isFullPath(bundlePath)) return stop(T.usage);
    const authorisation = readSmall(authorisationPath);
    if (authorisation === null) return stop(T['authorisation-not-read']);
    const signature = readSmall(signaturePath);
    if (signature === null) return stop(T['signature-not-read']);
    const { exitCode, sentence, bundle } = await runSitePreflight(authorisation, signature, bundlePath);
    if (bundle === null) return stop(sentence);
    return { exitCode, lines: linesOf(bundle, sentence, exitCode === 0) };
  } catch {
    return stop(T.failed);
  }
}
