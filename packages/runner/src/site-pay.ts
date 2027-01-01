// One payment to an outside site, sent once or as deliberate copies. It takes only a target that came from the
// gate, after its preflight. The caller gives no URL outside the authorisation, no price, no pay-to address, no
// clock and no random bytes: the time is the gate's, and the rest comes from the authorisation, the terms the
// preflight saw and Node.
//
// Copies are for the replay checks. There is one reservation and one signature, however many copies are sent, so
// the price is counted once. The first copies all start together, which needs burst permission if there is more
// than one. One later copy can follow, but only once every first reply is in, one of them was paid, the run is
// still open and the payment has not expired. There are 10 copies at most, the later one included. They can go to
// another route in the authorisation. The proof is checked once, before the first copy, and never between copies.
//
// The order: the input and the room; one unpaid GET; the same terms as the preflight; the price reserved; the
// time and the proof again; the reservation used; an unsigned plan; its expiry, which must be before the
// authorisation ends; the intent line; the signature; the signed line; the sealed header; the send-begin line;
// the paid GETs; one outcome line. Nothing waits between using the reservation and sending, so no other request
// can come in between. One payment at a time for each run, with nothing else in flight.
//
// Any refusal stops the run for good. A reserved price stays counted, whatever happens. After send-begin the
// payment may have left, so anything but a clear answer is could-not-verify. Paid means the same as for a
// loopback payment: a 2xx reply whose receipt says success, names a transaction on the signed network, and gives
// no other amount. That is the seller's word, not checked against the chain.
//
// A reply whose receipt gives core's SETTLEMENT_PENDING reason code, exactly, is never paid and never a refusal,
// whatever its status or its success field, as in the loopback payment step. The copy is could-not-verify with
// the code settlement-pending and pending: true, and its price stays counted. That includes a reply whose status
// stopped the run, and the run still stops.
//
// A 402 to a paid copy whose payment terms carry core's FACILITATOR_UNAVAILABLE code, exactly, gets unavailable:
// true on its copy, as in the loopback payment step. It is the seller's word that its payment service failed. It
// changes no outcome, price or journal line here: the judges read the flag, and never count that copy as refused.
//
// The signature, the nonce and the header are never in a result, a journal line or an error, and nothing is
// printed. Nothing from the site is in a result but a status number, the body's length and SHA-256, and one
// of our own words for its Cache-Control header. The header itself is never kept.
//
// Only the outside X402-01, X402-03 and X402-04 run modules use this file, only the paid run calls those,
// and only the paid command reaches them.
import { randomBytes } from 'node:crypto';
import {
  FACILITATOR_UNAVAILABLE,
  type LiveSettlementLabel,
  RunContext,
  recordRequest,
  SETTLEMENT_PENDING,
} from '@dabsproof/core';
import { authorise } from './authorise.js';
import type { JournalHandle } from './journal.js';
import { cacheKind } from './live-x402-04.js';
import { buildPaymentHeader } from './payment-header.js';
import { planFingerprint, signPlan } from './signer.js';
import {
  authorisationOf,
  getFromSite,
  recheckSite,
  requestsSent,
  roomFor,
  type SiteReply,
  type SiteTarget,
  sendPayment,
  stopSite,
  timeOf,
} from './site-gate.js';
import { dropPayment, sealPayment } from './site-payment.js';
import { reserveSpend, useReservation } from './site-policy.js';
import { checkTermsAgain } from './site-preflight.js';
import { type ParsedRequired, parseRequiredHeader, type RequiredEntry } from './terms.js';

export const PAY_TEXT = Object.freeze({
  'pay-input': 'The payment was not set up correctly, so the run stopped.',
  'pay-overlap': 'Another payment was still under way, so the run stopped.',
  'pay-route': 'A payment was asked for on an address that is not in the authorisation, so the run stopped.',
  'pay-room': 'There was no room for the requests a payment needs, so nothing was signed and the run stopped.',
  'pay-terms': 'The payment terms failed a last check, so nothing was signed and the run stopped.',
  'pay-outlives': 'The payment would outlast the authorisation, so nothing was signed and the run stopped.',
  'pay-journal': 'The payment journal could not be written, so nothing was sent and the run stopped.',
  'pay-not-signed': 'The payment could not be signed, so the run stopped.',
  'pay-header': 'The signed payment could not be made ready, so it was not sent and the run stopped.',
  'pay-failed': 'Something went wrong with a payment, so the run stopped.',
});
export type PayCode = keyof typeof PAY_TEXT;

/** The settlement path of every result from an outside site. This is the only place it is written. */
export const SITE_SETTLEMENT = 'seller-facilitator' as const satisfies LiveSettlementLabel;

/** Our own words for what a reply told caches. Only the word is kept, never the header. */
export const CACHE_WORDS = ['no-store', 'private', 'no-cache', 'other', 'none', 'unreadable'] as const;
export type CacheWord = (typeof CACHE_WORDS)[number];

export interface SitePayInput {
  readonly target: SiteTarget;
  /** A route in the authorisation, exactly as it is written there. */
  readonly url: string;
  /** The buyer's address. The signer checks it against the key. */
  readonly payer: string;
  /** The folder that holds the wallet's own folder. */
  readonly home: string;
  readonly journal: JournalHandle;
  /** This payment's number in the journal. Each payment of a run has its own. */
  readonly att: number;
  readonly ctx: RunContext;
  /** Left out: one copy, to url. */
  readonly sends?: SiteSends;
}

/** Where the signed payment goes, and how many times: 10 at most in all. */
export interface SiteSends {
  /** The route to send it to, which is in the authorisation too. The payment is still signed for input.url. */
  readonly url: string;
  /** Copies that start together, from 1 to 10. */
  readonly first: number;
  /** One more copy once those are answered and one was paid. */
  readonly later: 0 | 1;
}

export interface SiteCopyResult {
  readonly outcome: 'paid' | 'payment-refused' | 'could-not-verify';
  readonly status: number | null;
  /** One of our own codes, or null when paid or refused with a 402. */
  readonly code: string | null;
  readonly bodySha256: string | null;
  readonly bodyLength: number | null;
  /** What the reply told caches, as one of CACHE_WORDS. Never the header itself. */
  readonly cache: CacheWord;
  /** Always SITE_SETTLEMENT. */
  readonly settlementPath: typeof SITE_SETTLEMENT;
  /** Present only when true: this copy got a 402 with the FACILITATOR_UNAVAILABLE code. */
  readonly unavailable?: true;
  /** Present only when true: this copy's receipt gave the SETTLEMENT_PENDING reason code. */
  readonly pending?: true;
}

export type SitePayResult =
  /** The payment may have left this computer. */
  | {
      readonly ok: true;
      /** The salted fingerprint, as in the journal. */
      readonly fp: string;
      /** The price that was signed, in whole units of test USDC, as plain digits: '1000' is 0.001. */
      readonly value: string;
      /** False if the outcome line could not be written. The run has then stopped. */
      readonly journaled: boolean;
      /** The first copies, then the later one. The later one is missing if it was not sent. */
      readonly copies: readonly SiteCopyResult[];
    }
  /** The run has stopped. Nothing paid was sent, unless the code is pay-failed: then it may have been. */
  | {
      readonly ok: false;
      readonly code: string;
      readonly sentence: string;
      /** True if a signature was made. */
      readonly signed: boolean;
    };

type Reason = { readonly code: string; readonly sentence: string };
const own = (code: PayCode): Reason => ({ code, sentence: PAY_TEXT[code] });

/** The targets with a payment under way. */
const paying = new WeakSet<object>();

const MAX_COPIES = 10;
const NO_BODY = new Uint8Array(0);
type Given = Omit<SitePayInput, 'sends'> & { readonly sends: SiteSends | null };

/** A copy of what was asked for, each field read once; or null if it is not allowed. */
function sendsOf(sends: unknown, url: string): SiteSends | null {
  if (sends === undefined) return { url, first: 1, later: 0 };
  try {
    const { url: to, first, later } = sends as SiteSends;
    if (typeof to !== 'string' || !Number.isInteger(first) || first < 1) return null;
    if ((later !== 0 && later !== 1) || first + later > MAX_COPIES) return null;
    return { url: to, first, later };
  } catch {
    return null;
  }
}

/** Makes one payment, and sends it once or as the copies asked for. Never throws. */
export async function paySite(input: SitePayInput): Promise<SitePayResult> {
  const state = { signed: false };
  const refuse = (target: SiteTarget | null, { code, sentence }: Reason): SitePayResult => {
    if (target !== null) stopSite(target);
    return Object.freeze({ ok: false, code, sentence, signed: state.signed });
  };
  let given: Given;
  try {
    // Each field is read once, so that it cannot change after it is checked. Any other field is left behind.
    const { target, url, payer, home, journal, att, ctx, sends } = input;
    given = { target, url, payer, home, journal, att, ctx, sends: sendsOf(sends, url) };
  } catch {
    return refuse(null, own('pay-input'));
  }
  const { target } = given;
  const open = authorisationOf(target);
  if ('ok' in open) return refuse(target, open);
  if (paying.has(target)) return refuse(target, own('pay-overlap'));
  paying.add(target);
  try {
    return await pay(given, state, (reason) => refuse(target, reason));
  } catch {
    return refuse(target, own('pay-failed'));
  } finally {
    paying.delete(target);
  }
}

async function pay(
  given: Given,
  state: { signed: boolean },
  refuse: (reason: Reason) => SitePayResult,
): Promise<SitePayResult> {
  const { target, url, payer, home, journal, att, ctx, sends } = given;
  const isText = typeof url === 'string' && typeof payer === 'string' && typeof home === 'string';
  if (!isText || typeof journal?.append !== 'function' || !Number.isSafeInteger(att) || !(ctx instanceof RunContext)) {
    return refuse(own('pay-input'));
  }
  if (sends === null) return refuse(own('pay-input'));
  const authorisation = authorisationOf(target);
  if ('ok' in authorisation) return refuse(authorisation);
  const { host, limits, proof, routes } = authorisation;
  const route = routes.find((r) => r.url === url);
  const sendRoute = routes.find((r) => r.url === sends.url);
  if (route === undefined || sendRoute === undefined) return refuse(own('pay-route'));
  const { path } = route;
  const { first, later } = sends;
  const total = first + later;
  // The unpaid request, every copy, and one for a proof file.
  const fits =
    route === sendRoute
      ? roomFor(target, url, first, total + 1)
      : roomFor(target, url, 1, 1) && roomFor(target, sends.url, first, total);
  const needed = 1 + total + (proof.method === 'file' ? 1 : 0);
  if (!fits || requestsSent(target) + needed > limits.requests) return refuse(own('pay-room'));

  const unpaid = await getFromSite(target, url);
  if (!unpaid.ok) return refuse(unpaid);
  const same = checkTermsAgain(target, url, unpaid);
  if (!same.ok) return refuse(same);
  const chosen = cheapestOf(unpaid.headers['payment-required']);
  if (chosen === null) return refuse(own('pay-terms'));
  const { terms, accepted } = chosen.entry;

  const reserved = reserveSpend(target, url, terms.amount);
  if (!reserved.ok) return refuse(reserved);
  const again = await recheckSite(target);
  if (!again.ok) return refuse(again);

  // From here until the payment is sent, nothing waits.
  const used = useReservation(target, url, reserved.reservation);
  if (!used.ok) return refuse(used);
  const time = timeOf(target);
  if (!time.ok) return refuse(time);
  const made = authorise({
    requirements: terms,
    payer,
    policy: used.policy,
    clock: () => time.now,
    random: (n) => new Uint8Array(randomBytes(n)),
  });
  if (!made.ok) return refuse(own('pay-terms'));
  const { plan } = made;
  if (!(Number(plan.validBefore) < time.expires)) return refuse(own('pay-outlives'));
  if (!roomFor(target, sends.url, first, total)) return refuse(own('pay-room'));

  // Core's own function, whatever the context given has in its place: it is handed the nonce.
  const fingerprint = (p: string, n: string, v: string) => RunContext.prototype.fingerprint.call(ctx, p, n, v);
  const printed = planFingerprint(plan, fingerprint);
  if (!printed.ok) return refuse(own('pay-failed'));
  const { fp } = printed;

  let t = time.now;
  /** One journal line, with the gate's time, or the last one it gave. */
  const line = (entry: Record<string, unknown>): boolean => {
    const now = timeOf(target);
    if (now.ok) t = now.now;
    try {
      return journal.append({ ...entry, att, t }).ok;
    } catch {
      return false;
    }
  };
  /** A refusal after the intent line and before send-begin: one line closes the attempt, if it can be written. */
  const close = (reason: Reason, detail = reason.code): SitePayResult => {
    line({ ev: 'refused', reason: detail, route: path });
    return refuse(reason);
  };

  const { network, asset, to, value, validBefore } = plan;
  if (!line({ ev: 'intent', network, asset, payTo: to, value, validBefore, route: path, fp })) {
    return refuse(own('pay-journal'));
  }
  // Writing a line can be slow, so the run must still be open and in time.
  const before = timeOf(target);
  if (!before.ok) return close(before);
  const signed = signPlan({ home, plan, fingerprint });
  if (!signed.ok) return close(own('pay-not-signed'), signed.reason);
  state.signed = true;
  if (!line({ ev: 'signed', fp })) return refuse(own('pay-journal'));

  const taken = signed.payment.take();
  const built = buildPaymentHeader({ taken, accepted, resource: chosen.resource });
  const header = built.ok ? built.header.take() : null;
  const payment = typeof header === 'string' ? sealPayment(header, host, sendRoute.path, total) : null;
  if (payment === null) return close(own('pay-header'));
  try {
    const last = timeOf(target);
    if (!last.ok) return close(last);
    if (!line({ ev: 'send-begin', fp })) return refuse(own('pay-journal'));
    const facts = { url: sends.url, network, value, ctx };
    // Every first copy starts before any reply can be read. One that stops the run does not cut off the others.
    const replies = await Promise.all(Array.from({ length: first }, () => sendPayment(target, sends.url, payment)));
    const copies = replies.map((reply) => judge(reply, facts));
    if (later === 1 && copies.some((c) => c.outcome === 'paid')) {
      const now = timeOf(target);
      if (now.ok && now.now < Number(validBefore)) {
        copies.push(judge(await sendPayment(target, sends.url, payment), facts));
      }
    }
    const { outcome, status, code } = combine(copies);
    const journaled = line({
      ev: 'outcome',
      fp,
      result: outcome,
      ...(status === null ? {} : { status }),
      ...(code === null ? {} : { reason: code }),
    });
    if (!journaled) stopSite(target);
    return Object.freeze({ ok: true, fp, value, journaled, copies: Object.freeze(copies) });
  } finally {
    dropPayment(payment);
  }
}

/** The cheapest option, or the first of equal ones. checkTermsAgain has already checked every option. */
function cheapestOf(header: string | undefined): { entry: RequiredEntry; resource: ParsedRequired['resource'] } | null {
  const parsed = parseRequiredHeader(header);
  if (!parsed.ok) return null;
  const { entries, resource } = parsed.required;
  const [first, ...more] = entries;
  if (first === undefined) return null;
  const entry = more.reduce((best, e) => (BigInt(e.terms.amount) < BigInt(best.terms.amount) ? e : best), first);
  return { entry, resource };
}

/** For the one outcome line: paid if any copy was, refused if every copy was, otherwise the first unclear one. */
function combine(copies: readonly SiteCopyResult[]): Pick<SiteCopyResult, 'outcome' | 'status' | 'code'> {
  const found =
    copies.find((c) => c.outcome === 'paid') ?? copies.find((c) => c.outcome === 'could-not-verify') ?? copies[0];
  return found ?? { outcome: 'could-not-verify', status: null, code: null };
}

interface Signed {
  readonly url: string;
  readonly network: string;
  readonly value: string;
  readonly ctx: RunContext;
}

type Recorded = ReturnType<typeof recordRequest>;
/** What core keeps of a reply, or null if it cannot be recorded. */
function recordOf(
  asked: Pick<Signed, 'url' | 'ctx'>,
  status: number,
  responseHeaders: Readonly<Record<string, string>>,
  body: Uint8Array,
) {
  try {
    return recordRequest(asked.ctx, { method: 'GET', url: asked.url, status, responseHeaders, body });
  } catch {
    // The payment has left, so the attempt still closes, with nothing read from the reply.
    return null;
  }
}

/** The receipt was decoded and gave the SETTLEMENT_PENDING reason code exactly: the settlement is not final. */
function isPendingReceipt(record: Recorded | null): boolean {
  const s = record?.settlement;
  if (s?.decoded !== true || s.errorReason === undefined || !('code' in s.errorReason)) return false;
  return s.errorReason.code === SETTLEMENT_PENDING;
}
const PENDING = { outcome: 'could-not-verify', code: 'settlement-pending', pending: true } as const;

/** The unavailable field to spread into a result: there only for a 402 whose terms gave the code exactly. */
const markOf = (record: Recorded | null): { readonly unavailable?: true } =>
  record?.status === 402 && record.paymentRequired?.errorCode === FACILITATOR_UNAVAILABLE ? { unavailable: true } : {};

/**
 * The same field for an ordinary reply to a request without payment, for X402-04. Only the field is given back,
 * never anything from the reply.
 */
export const markOfUnpaid = (
  reply: Extract<SiteReply, { ok: true }>,
  url: string,
  ctx: RunContext,
): { readonly unavailable?: true } => markOf(recordOf({ url, ctx }, reply.status, reply.headers, NO_BODY));

/** The reply to a paid request, by the loopback payment step's rule. A test compares the two. */
function judge(reply: SiteReply, signed: Signed): SiteCopyResult {
  const unknown = {
    status: null,
    bodySha256: null,
    bodyLength: null,
    cache: 'unreadable' as const,
    settlementPath: SITE_SETTLEMENT,
  };
  if (!reply.ok) {
    // The status may have stopped the run, but the receipt can still say the settlement is pending. No body was read.
    const { stopped } = reply;
    if (stopped !== undefined && isPendingReceipt(recordOf(signed, stopped.status, stopped.headers, NO_BODY))) {
      return Object.freeze({ ...unknown, status: stopped.status, ...PENDING });
    }
    return Object.freeze({ outcome: 'could-not-verify', code: reply.code, ...unknown });
  }
  const { status, headers, body } = reply;
  const record = recordOf(signed, status, headers, body);
  const facts = {
    status,
    bodySha256: record?.body?.sha256 ?? null,
    bodyLength: record?.body?.length ?? null,
    cache: cacheWordOf(record),
    settlementPath: SITE_SETTLEMENT,
    ...markOf(record),
  };
  // A pending settlement first: never paid and never a refusal, whatever the status or success field says.
  if (isPendingReceipt(record)) return Object.freeze({ ...facts, ...PENDING });
  if (status === 402) return Object.freeze({ outcome: 'payment-refused', code: null, ...facts });
  const code = record === null ? 'record-failed' : receiptProblem(status, record.settlement, signed);
  return Object.freeze({ outcome: code === null ? 'paid' : 'could-not-verify', code, ...facts });
}

/**
 * The cache word for a reply core has kept, or unreadable for none. It reads only core's Cache-Control entry, as
 * the X402-04 judge does, with the judge's own reading (cacheKind). Unreadable if core did not keep the value:
 * too long, not text, or holding a registered secret. Duplicate headers arrive joined with ", ". no-store wins
 * over private, and each counts only on its own, with no argument: a qualified private="field" never gives the
 * word private, and a no-store with an argument gives no-cache, the word for "needs review".
 */
export function cacheWordOf(record: Pick<Recorded, 'responseHeaders'> | null): CacheWord {
  if (record === null) return 'unreadable';
  const entry = record.responseHeaders.find((h) => h.name === 'cache-control');
  if (entry === undefined) return 'none';
  if (entry.value === undefined) return 'unreadable';
  return cacheKind(entry.value);
}

function receiptProblem(status: number, receipt: Recorded['settlement'], signed: Signed): string | null {
  if (status < 200 || status >= 300) return 'unexpected-status';
  if (receipt?.decoded !== true || receipt.success !== true) return 'no-settlement-receipt';
  if (receipt.transactionHash === undefined) return 'receipt-no-transaction';
  if (receipt.network !== signed.network) return 'receipt-network-mismatch';
  return receipt.amount !== undefined && receipt.amount !== signed.value ? 'receipt-amount-mismatch' : null;
}
