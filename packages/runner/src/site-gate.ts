// The gate: the only way to a target that an outside request can be sent to. It runs every check in a fixed
// order and stops at the first refusal: the authorisation with the real time, its signature, the URL rules,
// Node's settings and this computer's own addresses, one lookup with every address checked, the ownership
// proof, then the time again. Only then does it make a target.
//
// A target is an empty frozen object. What it stands for is kept in a private map in this file, so a copy, a
// cast or a hand-made object stands for nothing, and is refused before anything is counted or sent.
//
// A file proof has to be fetched before there is a target. That goes through getProof, which can only GET
// the proof URL and is never given out.
//
// Any reply or failure that is not ordinary stops the run for good. Requests already in flight finish, and
// nothing new starts. A refusal is a fixed code and sentence, and never shows a host, an address or a reply. The
// one exception is for the payment step only: see StoppedReply.
import { brand } from '@dabsproof/brand';
import { RunBudget } from './run-budget.js';
import { readSiteAuthorisation, SITE_CHECKS, SITE_SENTENCES, type SiteAuthorisation } from './site-authorisation.js';
import { realParts } from './site-parts.js';
import { checkSiteProof, MAX_PROOF_BYTES, type ProofReply } from './site-proof.js';
import { isStopStatus, type SiteAsk, type SiteSendResult, sendSiteGet } from './site-send.js';
import { checkSiteSignature } from './site-signature.js';
import { checkSiteUrl, lookUpSite } from './site-target.js';

/** So that a seller can find these requests in their logs. */
const USER_AGENT = `${brand.slug}-check/1`;

export const GATE_SENTENCES = Object.freeze({
  'gate-failed': 'Something went wrong, so it stopped.',
  'target-not-open': 'That target did not come from the checks, so nothing was sent.',
  'site-stopped': 'The run has already stopped, so nothing more was sent.',
  'url-not-listed': SITE_SENTENCES['url-not-listed'],
  'run-request-limit': SITE_SENTENCES['run-request-limit'],
  'authorisation-expired': SITE_SENTENCES['authorisation-expired'],
  'login-required': SITE_SENTENCES['login-required'],
  'site-busy': 'The site asked for fewer requests, so the run stopped.',
  'site-error': 'The site had an error of its own, so the run stopped.',
  'site-redirect': 'The site sent the request somewhere else, which is not allowed, so the run stopped.',
  'terms-changed': "The site's payment terms changed, so the run stopped.",
  'site-certificate':
    "The site's certificate or encryption failed a check, so no request was sent and the run stopped.",
  'site-connection': 'The connection to the site failed, so the run stopped.',
  'site-timeout': 'The site took too long, so the run stopped.',
  'site-reply-too-large': "The site's reply was too large, so the run stopped.",
  'site-cancelled': 'A request was cancelled, so the run stopped.',
  'no-permit': 'A request had not been counted, so it was not sent and the run stopped.',
  'no-payment': 'A payment did not belong to the request it was given for, so it was not sent and the run stopped.',
  'check-not-listed': 'That check is not in the authorisation, so nothing was sent and the run stopped.',
});
export type GateCode = keyof typeof GATE_SENTENCES;

type Step = 'authorisation' | 'signature' | 'target' | 'proof' | 'request';
export interface GateRefusal {
  readonly ok: false;
  readonly step: Step;
  readonly code: string;
  readonly sentence: string;
  /** From openSite only: the requests already sent for the proof, if any. */
  readonly requests?: number;
}
const refuse = (step: Step, { code, sentence }: { code: string; sentence: string }): GateRefusal =>
  Object.freeze({ ok: false, step, code, sentence });
const no = (code: GateCode, step: Step = 'request'): GateRefusal =>
  refuse(step, { code, sentence: GATE_SENTENCES[code] });

declare const marker: unique symbol;
/** Made by the gate only. It holds nothing: see the private map below. */
export interface SiteTarget {
  readonly [marker]: true;
}

export type GateParts = typeof realParts & { readonly send: (ask: SiteAsk) => Promise<SiteSendResult> };
const REAL: GateParts = Object.freeze({ ...realParts, send: sendSiteGet });

interface Run {
  readonly file: Uint8Array;
  readonly authorisation: SiteAuthorisation;
  readonly address: string;
  readonly budget: RunBudget;
  readonly parts: GateParts;
  stopped: boolean;
}
const runs = new WeakMap<object, Run>();

const inTime = ({ authorisation, parts }: Run): boolean => {
  const now = parts.now();
  return now >= authorisation.starts && now < authorisation.expires;
};
function stop(run: Run, refusal: GateRefusal): GateRefusal {
  run.stopped = true;
  return refusal;
}
/** The run behind a target, if it may still send; or the refusal. */
function openRun(target: SiteTarget): Run | GateRefusal {
  const run = runs.get(target);
  if (run === undefined) return no('target-not-open');
  if (run.stopped) return no('site-stopped');
  return inTime(run) ? run : stop(run, no('authorisation-expired'));
}

/** One counted GET to the checked address. */
async function send(
  run: Run,
  path: string,
  purpose: SiteAsk['purpose'],
  signal: AbortSignal,
  payment?: SiteAsk['payment'],
): Promise<SiteSendResult | { readonly ok: false; readonly code: 'run-request-limit' }> {
  const { host } = run.authorisation;
  const ask = { host, address: run.address, path, purpose, userAgent: USER_AGENT, signal };
  const paid = payment === undefined ? {} : { payment };
  try {
    const sent = await run.budget.send(path, (permit) => run.parts.send({ ...ask, ...paid, permit }));
    return sent.ok ? sent.value : { ok: false, code: 'run-request-limit' };
  } catch {
    return { ok: false, code: 'site-connection' };
  }
}

const pathOf = (url: string, { host }: SiteAuthorisation): string => url.slice(`https://${host}`.length);
async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

/** GETs the authorisation's own proof URL, and can GET nothing else. */
async function getProof(run: Run, signal: AbortSignal): Promise<ProofReply> {
  const { url } = run.authorisation.proof;
  if (url === null) throw new Error('site-proof-not-a-file');
  const reply = await send(run, pathOf(url, run.authorisation), 'proof', signal);
  if (reply.ok) {
    return { status: reply.status, encoding: reply.headers['content-encoding'] ?? null, body: once(reply.body) };
  }
  // The sender reads a proof's body only after a 200. One byte over the limit makes the check say "too long".
  if (reply.code === 'site-reply-too-large') {
    return { status: 200, encoding: null, body: once(new Uint8Array(MAX_PROOF_BYTES + 1)) };
  }
  throw Object.assign(new Error('site-proof-not-fetched'), { code: reply.code });
}

/** A fresh proof check, with a resolver and a signal of its own. Then the time, as the check can be slow. */
async function proofProblem(run: Run): Promise<GateRefusal | null> {
  const step = run.parts.newStep();
  const proof = await checkSiteProof(run.file, run.authorisation, {
    ...step,
    get: () => getProof(run, step.signal),
    startTimer: run.parts.startTimer,
  });
  if (!proof.ok) return refuse('proof', proof);
  return inTime(run) ? null : no('authorisation-expired', 'authorisation');
}

export type OpenResult =
  | { readonly ok: true; readonly target: SiteTarget; readonly authorisation: SiteAuthorisation }
  | GateRefusal;

const copyOf = (bytes: unknown): Uint8Array | null => (bytes instanceof Uint8Array ? Uint8Array.from(bytes) : null);

async function open(file: Uint8Array | null, signature: Uint8Array | null, parts: GateParts): Promise<OpenResult> {
  const read = readSiteAuthorisation(file, parts.now());
  if (!read.ok || file === null) return refuse('authorisation', read.ok ? no('gate-failed') : read);
  const { authorisation } = read;

  const signed = checkSiteSignature(file, signature, authorisation);
  if (!signed.ok) return refuse('signature', signed);

  const { routes, proof } = authorisation;
  for (const url of [...routes.map((r) => r.url), ...(proof.url === null ? [] : [proof.url])]) {
    const allowed = checkSiteUrl(url, authorisation);
    if (!allowed.ok) return refuse('target', allowed);
  }

  // The settings, the startup flags and this computer's own addresses are checked before the lookup starts.
  const found = await lookUpSite(authorisation, {
    ...parts.newStep(),
    startTimer: parts.startTimer,
    ownAddresses: parts.ownAddresses(),
    settings: parts.settings(),
    startupFlags: parts.startupFlags(),
  });
  if (!found.ok) return refuse('target', found);

  const paths = routes.map((r) => r.path);
  if (proof.url !== null) paths.push(pathOf(proof.url, authorisation));
  const { address } = found.address;
  const budget = new RunBudget(paths, {
    requests: authorisation.limits.requests,
    burstAllowed: authorisation.burstAllowed,
  });
  const run: Run = { file, authorisation, address, budget, parts, stopped: false };
  const problem = await proofProblem(run);
  if (problem !== null) return Object.freeze({ ...problem, requests: budget.sent() });

  const target = Object.freeze({}) as SiteTarget;
  runs.set(target, run);
  return Object.freeze({ ok: true, target, authorisation });
}

/** For tests only: openSite with other parts. */
export async function openSiteWith(
  authorisationFile: Uint8Array,
  signatureFile: Uint8Array,
  parts: GateParts,
): Promise<OpenResult> {
  try {
    // One copy of each, so that every check sees the same bytes.
    return await open(copyOf(authorisationFile), copyOf(signatureFile), parts);
  } catch {
    return no('gate-failed', 'target');
  }
}

/** Runs every check on the two files' bytes, and gives a target or the first refusal. Never throws. */
export const openSite = (authorisationFile: Uint8Array, signatureFile: Uint8Array): Promise<OpenResult> =>
  openSiteWith(authorisationFile, signatureFile, REAL);

/**
 * To be called before each payment is signed: the time and the proof again, with the same address and no new
 * lookup of it. A refusal stops the run. Never throws.
 */
export async function recheckSite(target: SiteTarget): Promise<{ readonly ok: true } | GateRefusal> {
  const run = openRun(target);
  if ('ok' in run) return run;
  const problem = await proofProblem(run).catch(() => no('gate-failed', 'proof'));
  if (problem !== null) return stop(run, problem);
  // Another request may have stopped the run while the proof was being fetched.
  return run.stopped ? no('site-stopped') : Object.freeze({ ok: true });
}

/**
 * The authorisation this target was opened with, so that no caller can bring another. A run that has stopped
 * or ended gives its refusal instead. It sends nothing.
 */
export function authorisationOf(target: SiteTarget): SiteAuthorisation | GateRefusal {
  const run = openRun(target);
  return 'ok' in run ? run : run.authorisation;
}

export type SiteTime = { readonly ok: true; readonly now: number; readonly expires: number } | GateRefusal;
/**
 * The gate's own time and the end of the authorisation, in whole seconds, so that a payment never uses a
 * caller's clock. The time given is always before the end. It sends nothing and counts nothing.
 */
export function timeOf(target: SiteTarget): SiteTime {
  const run = openRun(target);
  if ('ok' in run) return run;
  const { starts, expires } = run.authorisation;
  const now = run.parts.now();
  if (!(now >= starts && now < expires)) return stop(run, no('authorisation-expired'));
  return Object.freeze({ ok: true, now, expires });
}

/**
 * True if the run is open, nothing is in flight, and this many more requests to this listed route would all
 * fit, with atOnce of them at the same moment. It sends nothing, counts nothing and holds no place.
 */
export function roomFor(target: SiteTarget, url: string, atOnce: number, total: number): boolean {
  const run = openRun(target);
  if ('ok' in run) return false;
  const route = run.authorisation.routes.find((r) => r.url === url);
  return route !== undefined && run.budget.room(route.path, atOnce, total);
}

/**
 * To be called before a check starts. A check that is not one of the three outside checks, or is not in this
 * target's authorisation, stops the run. It sends nothing and counts nothing. Never throws. Only the outside
 * X402-01, X402-03 and X402-04 run modules call it, and only the paid command reaches those.
 */
export function checkListed(target: SiteTarget, check: string): { readonly ok: true } | GateRefusal {
  const run = openRun(target);
  if ('ok' in run) return run;
  const known: readonly string[] = SITE_CHECKS;
  const listed: readonly string[] = run.authorisation.checks;
  if (known.includes(check) && listed.includes(check)) return Object.freeze({ ok: true });
  return stop(run, no('check-not-listed'));
}

/** Read-only: the requests counted so far, to one path or in all. */
export const requestsSent = (target: SiteTarget, path?: string): number => runs.get(target)?.budget.sent(path) ?? 0;

/** Stops the run for good, for a reason the caller gives itself. */
export function stopSite(target: SiteTarget): void {
  const run = runs.get(target);
  if (run !== undefined) run.stopped = true;
}

/** Stops the run because a route now asks for other payment terms. */
export function stopForChangedTerms(target: SiteTarget): GateRefusal {
  const run = openRun(target);
  return 'ok' in run ? run : stop(run, no('terms-changed'));
}

function stopCode(status: number): GateCode {
  if (status === 429) return 'site-busy';
  if (status === 401 || status === 407) return 'login-required';
  return status >= 500 ? 'site-error' : 'site-redirect';
}

/**
 * One GET to a URL the authorisation lists as a route. Anything but an ordinary reply stops the run. A URL
 * that is not listed, or a full request count, is refused without stopping it. Never throws.
 */
export async function getFromSite(
  target: SiteTarget,
  url: string,
): Promise<Extract<SiteSendResult, { ok: true }> | GateRefusal> {
  const run = openRun(target);
  if ('ok' in run) return run;
  const route = run.authorisation.routes.find((r) => r.url === url);
  if (route === undefined) return no('url-not-listed');
  const reply = await send(run, route.path, 'page', new AbortController().signal);
  if (!reply.ok) return reply.code === 'run-request-limit' ? no(reply.code) : stop(run, no(reply.code));
  return isStopStatus(reply.status) ? stop(run, no(stopCode(reply.status))) : reply;
}

/**
 * A reply to a paid request that stopped the run: its status and headers, so that the payment step can read the
 * receipt. Its body was never read. The payment step passes on neither the headers nor this.
 */
export type StoppedReply = Pick<Extract<SiteSendResult, { ok: true }>, 'status' | 'headers'>;
export type SiteReply =
  | Extract<SiteSendResult, { ok: true }>
  | (GateRefusal & {
      /** Only when a reply came and its status stopped the run. */
      readonly stopped?: StoppedReply;
    });
/**
 * The same GET, carrying a sealed payment. It is never sent without one. Any refusal stops the run, an address
 * that is not listed and a full request count included. For the payment step only. Never throws.
 */
export async function sendPayment(
  target: SiteTarget,
  url: string,
  payment: NonNullable<SiteAsk['payment']>,
): Promise<SiteReply> {
  const run = openRun(target);
  if ('ok' in run) return run;
  const route = run.authorisation.routes.find((r) => r.url === url);
  if (route === undefined) return stop(run, no('url-not-listed'));
  if (payment === undefined) return stop(run, no('no-payment'));
  const reply = await send(run, route.path, 'page', new AbortController().signal, payment);
  if (!reply.ok) return stop(run, no(reply.code));
  const { status, headers } = reply;
  if (!isStopStatus(status)) return reply;
  return Object.freeze({ ...stop(run, no(stopCode(status))), stopped: Object.freeze({ status, headers }) });
}
