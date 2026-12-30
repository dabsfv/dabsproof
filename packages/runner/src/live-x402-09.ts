// The verdict for the bad-payment check's invalid-signature part (X402-09.invalid-signature), from the
// fixed facts of two requests and one ordinary payment: one request with no payment (which must be a 402
// with terms), then one request carrying a payment whose signature nobody made, then, only if that one
// was refused cleanly, one ordinary payment to the same route. Pure, no clock, no output, and it never
// throws (input of the wrong shape gives could-not-verify with the note input-invalid). It holds no
// wording a seller reads: the outcome words and labels come from live-x402-01.ts, every note is a fixed
// code, and the registry holds the texts.
//
// What the verdict means, and what it does not. A 2xx with content for the bad payment is a problem: the
// seller served a payment that was never going to settle. It counts first, whatever else happened,
// because it is hard evidence on its own. A 402 means something only if the route still takes good
// payments, so a clean 402 is no problem only when the ordinary payment after it was paid; if that one
// was not paid, a refusal cannot be told apart from an outage, and the result is could-not-verify
// (working-payment-failed). A 402 carrying the facilitator-unavailable code is an outage, never a pass.
// No terms first, a 5xx, a timeout, a lost reply or anything else unclear is could-not-verify. "Paid"
// for the ordinary payment rests on the seller's receipt, not on the chain. Only the X402-09 run modules
// call this.
//
// The own-terms part (X402-09.own-terms) is judged the same way, from the fixed facts of ONE payment
// correctly made for less than the route asks: a 2xx with content for it is a problem and counts first,
// with or without a receipt; a clean 402 is no problem only when the ordinary payment after it was paid;
// a 402 carrying the facilitator-unavailable code is an outage; a payment that was not sent (including
// one refused by the payment step before anything was made) is could-not-verify with payment-not-sent;
// anything else is reply-unclear.
//
// A payment whose receipt said its settlement was still pending, not final, is never paid and never a
// refusal, and never hides a problem proven without it. A pending lower payment gives could-not-verify
// (settlement-pending) before every other rule of own-terms, since its own reply is not final. A pending
// ordinary payment (working: pending) gives settlement-pending straight after the problem test of the
// part it reaches, so a served bad or lower payment is still a problem.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';

/** The fixed facts of the two requests, as the sender gives them. */
export interface BadPaymentFacts {
  unpaidSent: boolean;
  unpaidStatus: number | null;
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: the bad payment got a 402 carrying the facilitator-unavailable code. */
  unavailable?: true;
}

/**
 * The ordinary payment made afterwards: paid, made and not paid, not made at all, or made with a receipt
 * that said its settlement was still pending.
 */
export const WORKING_PAYMENT = ['paid', 'not-paid', 'not-made', 'pending'] as const;
export type WorkingPayment = (typeof WORKING_PAYMENT)[number];

export type Live09Note =
  | 'input-invalid'
  | 'not-a-paid-route'
  | 'reply-unclear'
  | 'facilitator-unavailable'
  | 'working-payment-failed'
  | 'not-run'
  | 'payment-not-sent'
  | 'settlement-pending';

export type Live09SubCheck = 'X402-09.invalid-signature' | 'X402-09.own-terms';

/** The fixed facts of the one lower payment, as the run module gives them from the payment step's result. */
export interface UnderpaymentFacts {
  /** False when the payment step refused before the paid request, or could not send it. */
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: the lower payment got a 402 carrying the facilitator-unavailable code. */
  unavailable?: true;
  /** Present only when true: the lower payment's receipt said its settlement was still pending, not final. */
  pending?: true;
}

export interface Live09Result {
  checkId: 'X402-09';
  checkVersion: number;
  subCheckId: Live09SubCheck;
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live09Note | null;
}

const SUB: Live09SubCheck = 'X402-09.invalid-signature';
const OWN: Live09SubCheck = 'X402-09.own-terms';
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLabel = (v: unknown): v is LiveSettlementPath =>
  typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isStatus = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599);
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isLengthOrNull = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
const isWorking = (v: unknown): v is WorkingPayment =>
  typeof v === 'string' && (WORKING_PAYMENT as readonly string[]).includes(v);
const is2xx = (s: number | null) => s !== null && s >= 200 && s <= 299;

/** The sender's facts, every field checked; null if any is the wrong shape. */
function factsOf(v: unknown): BadPaymentFacts | null {
  if (!isPlain(v)) return null;
  const { unpaidSent, unpaidStatus, sent, status, bodySha256, bodyLength, unavailable } = v;
  if (typeof unpaidSent !== 'boolean' || typeof sent !== 'boolean') return null;
  if (!isStatus(unpaidStatus) || !isStatus(status)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  if (unavailable !== undefined && unavailable !== true) return null;
  return { unpaidSent, unpaidStatus, sent, status, bodySha256, bodyLength, ...(unavailable ? { unavailable } : {}) };
}

/** A paid route answered: the request without payment was sent and got a 402. */
const paidRoute = (f: BadPaymentFacts) => f.unpaidSent && f.unpaidStatus === 402;
/** The bad payment was sent and got a status. */
const answered = (f: BadPaymentFacts) => f.sent && f.status !== null;
/** Paid content was served: a 2xx with a digest and a length. */
const served = (f: BadPaymentFacts) => is2xx(f.status) && f.bodySha256 !== null && f.bodyLength !== null;

/**
 * True only when the bad payment was refused cleanly on a paid route: a 402 without the
 * facilitator-unavailable code. Only then is the ordinary payment worth making. Pure; never throws.
 */
export function refusedCleanly(facts: unknown): boolean {
  try {
    const f = factsOf(facts);
    return f !== null && paidRoute(f) && answered(f) && f.status === 402 && f.unavailable !== true;
  } catch {
    return false;
  }
}

/** Counts for the one bad payment: delivered a sent 2xx with content, refused a sent 402, else unclear. */
function countOf(f: BadPaymentFacts): LiveCounts {
  const delivered = f.sent && served(f) ? 1 : 0;
  const refused = f.sent && f.status === 402 ? 1 : 0;
  return { copies: 1, sent: f.sent ? 1 : 0, delivered, refused, unclear: 1 - delivered - refused };
}

const NO_COUNTS: LiveCounts = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

function result(
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: Live09Note | null,
  sub: Live09SubCheck = SUB,
): Live09Result {
  return Object.freeze({
    checkId: 'X402-09',
    checkVersion,
    subCheckId: sub,
    outcome,
    verifiedBy: 'run',
    settlementPath,
    counts: Object.freeze({ ...counts }),
    note,
  });
}

/** The refusal for input of the wrong shape: each field it carries only if that field is itself valid. */
function invalid(input: unknown, sub: Live09SubCheck = SUB): Live09Result {
  let version = 0;
  let label: LiveSettlementPath | null = null;
  try {
    if (isPlain(input)) {
      const { checkVersion, settlementPath } = input;
      if (isVersion(checkVersion)) version = checkVersion;
      if (isLabel(settlementPath)) label = settlementPath;
    }
  } catch {
    // A getter that throws: nothing more is carried.
  }
  return result(version, label, 'could-not-verify', NO_COUNTS, 'input-invalid', sub);
}

/**
 * could-not-verify with the note not-run and zero counts, for a run that stopped; each field only if
 * valid. The sub-check is the invalid-signature part unless the caller names the own-terms part.
 */
export function notRun(checkVersion: unknown, settlementPath: unknown, sub: Live09SubCheck = SUB): Live09Result {
  const version = isVersion(checkVersion) ? checkVersion : 0;
  const label = isLabel(settlementPath) ? settlementPath : null;
  return result(version, label, 'could-not-verify', NO_COUNTS, 'not-run', sub === OWN ? OWN : SUB);
}

/**
 * X402-09.invalid-signature, in this order: the route must answer 402 without payment (else
 * not-a-paid-route); a 2xx with content for the bad payment is a problem; a pending ordinary payment is
 * settlement-pending; the bad payment must have been sent and answered (else reply-unclear); a 402
 * carrying the facilitator-unavailable code is facilitator-unavailable; a 402 is no problem only if the
 * ordinary payment after it was paid (not paid: working-payment-failed; not made: not-run); anything else
 * is reply-unclear.
 */
export function judgeInvalidSignature(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  bad: unknown;
  working: unknown;
}): Live09Result {
  try {
    if (!isPlain(input)) return invalid(input);
    const { checkVersion, settlementPath, working } = input;
    const bad = factsOf(input.bad);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || bad === null || !isWorking(working)) {
      return invalid(input);
    }
    const at = (o: LiveOutcome, note: Live09Note | null) => result(checkVersion, settlementPath, o, countOf(bad), note);
    if (!paidRoute(bad)) return at('could-not-verify', 'not-a-paid-route');
    if (served(bad)) return at('found-a-problem', null);
    if (working === 'pending') return at('could-not-verify', 'settlement-pending');
    if (!answered(bad)) return at('could-not-verify', 'reply-unclear');
    if (bad.status === 402 && bad.unavailable === true) return at('could-not-verify', 'facilitator-unavailable');
    if (bad.status === 402) {
      if (working === 'paid') return at('found-no-problem', null);
      return at('could-not-verify', working === 'not-paid' ? 'working-payment-failed' : 'not-run');
    }
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(input);
  }
}

/** The lower payment's facts, every field checked; null if any is the wrong shape. */
function underOf(v: unknown): UnderpaymentFacts | null {
  if (!isPlain(v)) return null;
  const { sent, status, bodySha256, bodyLength, unavailable, pending } = v;
  if (typeof sent !== 'boolean' || !isStatus(status)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  if (unavailable !== undefined && unavailable !== true) return null;
  if (pending !== undefined && pending !== true) return null;
  return {
    sent,
    status,
    bodySha256,
    bodyLength,
    ...(unavailable ? { unavailable } : {}),
    ...(pending ? { pending } : {}),
  };
}

/** Counts for the one lower payment: the same rule as for the bad payment. */
const underCounts = (u: UnderpaymentFacts): LiveCounts => countOf({ unpaidSent: true, unpaidStatus: 402, ...u });

/**
 * True only when the lower payment was refused cleanly: sent, and a 402 without the
 * facilitator-unavailable code and not pending. Pure; never throws.
 */
export function underpaymentRefusedCleanly(facts: unknown): boolean {
  try {
    const u = underOf(facts);
    if (u === null) return false;
    return u.sent && u.status === 402 && u.unavailable !== true && u.pending !== true;
  } catch {
    return false;
  }
}

/**
 * X402-09.own-terms, in this order: a pending lower payment is settlement-pending; a 2xx with content for
 * the lower payment is a problem; a pending ordinary payment is settlement-pending; a payment not sent is
 * payment-not-sent; no status is reply-unclear; a 402 carrying the facilitator-unavailable code is
 * facilitator-unavailable; a 402 is no problem only if the ordinary payment after it was paid (not paid:
 * working-payment-failed; not made: not-run); anything else is reply-unclear.
 */
export function judgeOwnTerms(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  under: unknown;
  working: unknown;
}): Live09Result {
  try {
    if (!isPlain(input)) return invalid(input, OWN);
    const { checkVersion, settlementPath, working } = input;
    const under = underOf(input.under);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || under === null || !isWorking(working)) {
      return invalid(input, OWN);
    }
    const at = (o: LiveOutcome, note: Live09Note | null) =>
      result(checkVersion, settlementPath, o, underCounts(under), note, OWN);
    if (under.pending === true) return at('could-not-verify', 'settlement-pending');
    if (under.sent && is2xx(under.status) && under.bodySha256 !== null && under.bodyLength !== null) {
      return at('found-a-problem', null);
    }
    if (working === 'pending') return at('could-not-verify', 'settlement-pending');
    if (!under.sent) return at('could-not-verify', 'payment-not-sent');
    if (under.status === null) return at('could-not-verify', 'reply-unclear');
    if (under.status === 402 && under.unavailable === true) return at('could-not-verify', 'facilitator-unavailable');
    if (under.status === 402) {
      if (working === 'paid') return at('found-no-problem', null);
      return at('could-not-verify', working === 'not-paid' ? 'working-payment-failed' : 'not-run');
    }
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(input, OWN);
  }
}
