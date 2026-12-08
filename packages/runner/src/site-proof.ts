// The ownership proof: one line that the site, or its DNS, publishes to show that whoever controls it has
// agreed to one exact authorisation file. The line holds the SHA-256 of that file's bytes and the SHA-256
// of the signer's public key, so a proof for one file can never be used for another.
//
// This file connects to nothing. The HTTP get, the DNS lookups and the timer are passed in. The get must be
// the gate's own sender, so that it goes to the pinned address and is counted. Only the gate uses this
// file, and the signing script its proofLine.
//
// The file method is the stronger one, because the site's certificate protects it. DNS answers can be
// forged on the way, and stay cached after a record is removed. Nothing is remembered here: every call
// fetches again. It is meant to be called before the first request and again before each payment.
//
// "refused" means there was an answer and it was not good enough. "could-not-verify" means there was no
// usable answer. Neither is a finding, and nothing more may be sent after either. A refusal never shows a
// hash, a host or any part of a reply. The hashes are public, so a plain comparison is enough.
import { createHash } from 'node:crypto';
import { brand } from '@dabsproof/brand';
import { SITE_SENTENCES, type SiteAuthorisation } from './site-authorisation.js';

export const MAX_PROOF_BYTES = 256;
export const PROOF_FILE_TIMEOUT_MS = 10_000;
export const PROOF_DNS_TIMEOUT_MS = 5000;
const MAX_NAME_CHARS = 253;
const START = 'site-authorisation-v1';
const LINE = /^site-authorisation-v1 file-sha256=[0-9a-f]{64} key-sha256=[0-9a-f]{64}$/;

type Kind = 'refused' | 'could-not-verify';
const OUTCOMES = {
  'proof-mismatch': ['refused', 'The proof on the site is for a different authorisation.'],
  'proof-not-found': ['refused', 'No ownership proof was found.'],
  'proof-redirect': ['refused', 'The proof address sends visitors somewhere else, which is not allowed.'],
  'proof-too-large': ['refused', 'The ownership proof is too long.'],
  'proof-form': ['refused', 'The ownership proof is not in the expected form.'],
  'proof-several': ['refused', 'There is more than one ownership proof. Remove the old one.'],
  'proof-alias': ['refused', 'The DNS proof must not be an alias.'],
  'login-required': ['refused', SITE_SENTENCES['login-required']],
  'proof-forbidden': ['refused', 'The site would not give out the proof file.'],
  'run-request-limit': ['refused', SITE_SENTENCES['run-request-limit']],
  'proof-timeout': ['could-not-verify', 'Checking the ownership proof took too long.'],
  'proof-lookup-failed': ['could-not-verify', 'The DNS proof could not be looked up.'],
  'proof-unavailable': ['could-not-verify', 'The site could not give the ownership proof just now.'],
  'proof-connection': ['could-not-verify', 'A checked connection to the site could not be made.'],
} as const satisfies Record<string, readonly [Kind, string]>;
export type ProofCode = keyof typeof OUTCOMES;
export const PROOF_CODES = Object.freeze(Object.keys(OUTCOMES)) as readonly ProofCode[];

export interface ProofRefusal {
  readonly ok: false;
  readonly code: ProofCode;
  readonly kind: Kind;
  readonly sentence: string;
}
export const proofRefusal = (code: ProofCode): ProofRefusal =>
  Object.freeze({ ok: false, code, kind: OUTCOMES[code][0], sentence: OUTCOMES[code][1] });

/** What the get gives back. Redirects must not be followed, and the body must not be unpacked. */
export interface ProofReply {
  readonly status: number;
  /** The Content-Encoding header, or null. */
  readonly encoding: string | null;
  readonly body: AsyncIterable<Uint8Array>;
}
export interface ProofDeps {
  /** One counted GET. It may refuse with code run-request-limit; any other refusal is a failed connection. */
  readonly get: (url: string) => Promise<ProofReply>;
  /** Each asks once. A refusal with code ENODATA or ENOTFOUND means there is no such record. */
  readonly resolveTxt: (name: string) => Promise<unknown>;
  readonly resolveCname: (name: string) => Promise<unknown>;
  /** Stops any request or lookup still going. */
  readonly cancel: () => void;
  /** Calls back once after this many milliseconds, unless the returned function is called first. */
  readonly startTimer: (ms: number, done: () => void) => () => void;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The one line that proves this exact file: its bytes, and the public key it names. */
export const proofLine = (file: Uint8Array, authorisation: SiteAuthorisation): string =>
  `${START} file-sha256=${sha256(file)} key-sha256=${sha256(Buffer.from(authorisation.publicKey, 'base64'))}`;

/** 'match', or what is wrong with this text. */
const compare = (text: string, expected: string): 'match' | ProofCode =>
  text === expected ? 'match' : LINE.test(text) ? 'proof-mismatch' : 'proof-form';

const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null | undefined)?.code;

function statusProblem(status: number): ProofCode | null {
  if (status === 200) return null;
  if (status === 404 || status === 410) return 'proof-not-found';
  if (status === 401) return 'login-required';
  if (status === 403) return 'proof-forbidden';
  // 304 sends nobody anywhere: it is a reply to a question that was not asked.
  if (status >= 300 && status < 400 && status !== 304) return 'proof-redirect';
  return 'proof-unavailable';
}

async function fromFile(url: string, expected: string, deps: ProofDeps): Promise<'match' | ProofCode> {
  const parts: Uint8Array[] = [];
  try {
    const { status, encoding, body } = await deps.get(url);
    const problem = statusProblem(status);
    if (problem !== null) return problem;
    if (encoding !== null && encoding.toLowerCase() !== 'identity') return 'proof-form';
    let total = 0;
    for await (const part of body) {
      total += part.byteLength;
      if (total > MAX_PROOF_BYTES) return 'proof-too-large';
      parts.push(part);
    }
  } catch (e) {
    return codeOf(e) === 'run-request-limit' ? 'run-request-limit' : 'proof-connection';
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(parts));
  } catch {
    return 'proof-form';
  }
  // One newline at the end is allowed, because many editors and hosts add it.
  return compare(text.endsWith('\n') ? text.slice(0, -1) : text, expected);
}

/** The records of one lookup: an empty list if there are none, or null if it failed. */
async function records(ask: (name: string) => Promise<unknown>, name: string): Promise<readonly unknown[] | null> {
  try {
    const got = await ask(name);
    return Array.isArray(got) ? got : null;
  } catch (e) {
    return codeOf(e) === 'ENODATA' || codeOf(e) === 'ENOTFOUND' ? [] : null;
  }
}

async function fromDns(host: string, expected: string, deps: ProofDeps): Promise<'match' | ProofCode> {
  // This exact host only: a parent domain's record never counts.
  const name = `${brand.dnsLabel}.${host}`;
  if (name.length > MAX_NAME_CHARS) return 'proof-lookup-failed';
  const [aliases, txt] = await Promise.all([records(deps.resolveCname, name), records(deps.resolveTxt, name)]);
  if (aliases === null) return 'proof-lookup-failed';
  if (aliases.length > 0) return 'proof-alias';
  if (txt === null) return 'proof-lookup-failed';
  // One record can come in several pieces. Records that are not ours are left alone.
  const texts = txt.map((record) => (Array.isArray(record) ? record.join('') : String(record)));
  const [ours, ...more] = texts.filter((text) => text.startsWith(START));
  if (ours === undefined) return 'proof-not-found';
  if (more.length > 0) return 'proof-several';
  return ours.length > MAX_PROOF_BYTES ? 'proof-too-large' : compare(ours, expected);
}

/**
 * Fetches the proof the authorisation names and compares it. file: the authorisation file's exact bytes,
 * whose signature has been checked. Never throws.
 */
export async function checkSiteProof(
  file: Uint8Array,
  authorisation: SiteAuthorisation,
  deps: ProofDeps,
): Promise<{ readonly ok: true } | ProofRefusal> {
  let stopTimer = (): void => {};
  try {
    const expected = proofLine(file, authorisation);
    const { method, url } = authorisation.proof;
    const timeUp = new Promise<ProofCode>((done) => {
      const ms = method === 'file' ? PROOF_FILE_TIMEOUT_MS : PROOF_DNS_TIMEOUT_MS;
      stopTimer = deps.startTimer(ms, () => done('proof-timeout'));
    });
    const work = method === 'file' ? fromFile(url, expected, deps) : fromDns(authorisation.host, expected, deps);
    const outcome = await Promise.race([work, timeUp]);
    return outcome === 'match' ? Object.freeze({ ok: true }) : proofRefusal(outcome);
  } catch {
    return proofRefusal('proof-connection');
  } finally {
    try {
      stopTimer();
      deps.cancel();
    } catch {
      // Nothing more to do: a late reply is ignored.
    }
  }
}
