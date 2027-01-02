// The verdict for the bad-payment check's invalid-signature part (X402-09.invalid-signature), from the
// fixed facts of two requests and one ordinary payment: one request with no payment (which must be a 402
// with terms), then one request carrying a payment whose signature nobody made, then, only if that one
// was refused cleanly or got a 2xx, one ordinary payment to the same route. Pure, no clock, no output, and it never
// throws (input of the wrong shape gives could-not-verify with the note input-invalid). It holds no
// wording a seller reads: the outcome words and labels come from live-x402-01.ts, every note is a fixed
// code, and the registry holds the texts.
//
// What the verdict means, and what it does not. Since version 4 a 2xx for the bad payment is not a problem on
// its own: a seller can answer 200 with an error in the body and have served nothing. It is a problem only if
// its body is the same as the paid reply to the ordinary payment, by SHA-256 digest and length: then the
// seller gave a payment whose signature nobody made the same reply as the paid one. For a payer with contract
// code, which nothing here looks for, that payment may be able to settle, and the seller may then have done
// nothing wrong. A 2xx with any other content, or beside an ordinary payment that was not paid, is
// could-not-verify (success-not-matched), and an empty one is reply-unclear. A receipt on the reply is not
// among this part's facts, so it changes nothing, on a 2xx or on a 402.
//
// A 402 means something only if the route still takes good payments, so a clean 402 is no problem only when
// the ordinary payment after it was paid; if that one was not paid, a refusal cannot be told apart from an
// outage, and the result is could-not-verify (working-payment-failed). A 402 carrying the facilitator-unavailable code is an outage, never a pass.
// A 402 whose body is the same as the paid reply is not a clear refusal either: could-not-verify (refusal-not-clear).
// No terms first, a 5xx, a timeout, a lost reply or anything else unclear is could-not-verify. "Paid"
// for the ordinary payment rests on the seller's receipt, not on the chain. Only the X402-09 run modules
// call this.
//
// The own-terms part (X402-09.own-terms) is judged the same way, from the fixed facts of ONE payment
// correctly made for less than the route asks, with one more rule: a 2xx for it whose receipt says success, and
// passes the tests the ordinary payment's receipt must pass (settled), is a problem and counts first, whatever its
// body and whatever the ordinary payment did. Without such a receipt a 2xx is a problem only if it matches the paid
// reply; a 402 whose receipt says success, whatever its other fields, or whose body is the same as the paid reply,
// is refusal-not-clear; any other clean 402 is no problem only when the ordinary payment after it was paid; a 402 carrying the facilitator-unavailable code is an outage; a payment that was
// not sent (including one refused by the payment step before anything was made) is could-not-verify with
// payment-not-sent; anything else is judged as above.
//
// A payment whose receipt said its settlement was still pending, not final, is never paid and never a
// refusal, and never hides a problem proven without it. A pending lower payment gives could-not-verify
// (settlement-pending) before every other rule of own-terms, since its own reply is not final. A pending
// ordinary payment (working: pending) gives settlement-pending straight after the problem test of the
// part it reaches: nothing can be matched to its reply, so only a settled success receipt on the lower payment
// is still a problem beside it.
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

/** The body of the reply to the ordinary payment, when it was paid: what a reply to a bad payment is matched to. */
export interface PaidReply {
  bodySha256: string | null;
  bodyLength: number | null;
}

export type Live09Note =
  | 'input-invalid'
  | 'not-a-paid-route'
  | 'reply-unclear'
  | 'facilitator-unavailable'
  | 'working-payment-failed'
  | 'not-run'
  | 'payment-not-sent'
  | 'settlement-pending'
  | 'success-not-matched'
  | 'refusal-not-clear';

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
  /** Present only when true: the reply's settlement receipt could be read and said success, whatever else it said. */
  receipt?: true;
  /**
   * Present only when true, and only with receipt: that receipt also passed the tests the ordinary payment's receipt
   * must pass (its transaction, its network, and any amount it gives), and gave no error reason.
   */
  settled?: true;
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
/** The body of a reply, as both parts' facts give it. */
type Replied = Pick<BadPaymentFacts, 'sent' | 'status' | 'bodySha256' | 'bodyLength'>;
/** A sent reply with something in its body. */
const hasContent = (f: Replied) => f.sent && f.bodySha256 !== null && f.bodyLength !== null && f.bodyLength > 0;
/** A sent 2xx with something in its body: whether that is the paid content is not known from it alone. */
const withContent = (f: Replied) => is2xx(f.status) && hasContent(f);
/** Content that is the same, by digest and length, as the reply to a paid ordinary payment, whatever the status. */
const sameAsPaid = (f: Replied, working: WorkingPayment, paid: PaidReply | null) =>
  hasContent(f) &&
  working === 'paid' &&
  paid !== null &&
  f.bodySha256 === paid.bodySha256 &&
  f.bodyLength === paid.bodyLength;
/** A sent 2xx with that same content. */
const matches = (f: Replied, working: WorkingPayment, paid: PaidReply | null) =>
  is2xx(f.status) && sameAsPaid(f, working, paid);

/** The paid reply's facts; null when there are none (null or undefined), undefined if they are the wrong shape. */
function paidReplyFrom(v: unknown): PaidReply | null | undefined {
  if (v === null || v === undefined) return null;
  if (!isPlain(v)) return undefined;
  const { bodySha256, bodyLength } = v;
  return isTextOrNull(bodySha256) && isLengthOrNull(bodyLength) ? { bodySha256, bodyLength } : undefined;
}

/** The note for a 2xx with content that matched nothing, or for an ordinary payment that was not made. */
const unmatchedNote = (working: WorkingPayment): Live09Note =>
  working === 'not-made' ? 'not-run' : 'success-not-matched';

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

/**
 * True only when the bad payment got a 2xx on a paid route, whatever its body. Then, too, the ordinary payment
 * is worth making: it shows what the paid content is. Pure; never throws.
 */
export function gotSuccess(facts: unknown): boolean {
  try {
    const f = factsOf(facts);
    return f !== null && paidRoute(f) && f.sent && is2xx(f.status);
  } catch {
    return false;
  }
}

/**
 * Counts for the one bad payment: delivered a sent 2xx with content (answered with content, matched or not),
 * refused a sent 402, else unclear.
 */
function countOf(f: BadPaymentFacts): LiveCounts {
  const delivered = withContent(f) ? 1 : 0;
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
 * not-a-paid-route); a 2xx for the bad payment with the same content as the paid reply to the ordinary
 * payment is a problem; a pending ordinary payment is settlement-pending; the bad payment must have been sent
 * and answered (else reply-unclear); a 402 carrying the facilitator-unavailable code is
 * facilitator-unavailable; a 402 with the same content as that paid reply is refusal-not-clear; any other 402 is
 * no problem only if the ordinary payment after it was paid (not paid: working-payment-failed; not made:
 * not-run); any other 2xx with content is success-not-matched (ordinary payment not made: not-run); anything else, an empty 2xx included, is reply-unclear. paidReply is the body of
 * the reply to a paid ordinary payment; null or absent when there is none.
 */
export function judgeInvalidSignature(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  bad: unknown;
  working: unknown;
  paidReply?: unknown;
}): Live09Result {
  try {
    if (!isPlain(input)) return invalid(input);
    const { checkVersion, settlementPath, working } = input;
    const bad = factsOf(input.bad);
    const paidReply = paidReplyFrom(input.paidReply);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || bad === null || !isWorking(working)) {
      return invalid(input);
    }
    if (paidReply === undefined) return invalid(input);
    const at = (o: LiveOutcome, note: Live09Note | null) => result(checkVersion, settlementPath, o, countOf(bad), note);
    if (!paidRoute(bad)) return at('could-not-verify', 'not-a-paid-route');
    if (matches(bad, working, paidReply)) return at('found-a-problem', null);
    if (working === 'pending') return at('could-not-verify', 'settlement-pending');
    if (!answered(bad)) return at('could-not-verify', 'reply-unclear');
    if (bad.status === 402 && bad.unavailable === true) return at('could-not-verify', 'facilitator-unavailable');
    if (bad.status === 402) {
      if (sameAsPaid(bad, working, paidReply)) return at('could-not-verify', 'refusal-not-clear');
      if (working === 'paid') return at('found-no-problem', null);
      return at('could-not-verify', working === 'not-paid' ? 'working-payment-failed' : 'not-run');
    }
    if (withContent(bad)) return at('could-not-verify', unmatchedNote(working));
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(input);
  }
}

/** The lower payment's facts, every field checked; null if any is the wrong shape. */
function underOf(v: unknown): UnderpaymentFacts | null {
  if (!isPlain(v)) return null;
  const { sent, status, bodySha256, bodyLength, unavailable, receipt, settled, pending } = v;
  if (typeof sent !== 'boolean' || !isStatus(status)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  if (unavailable !== undefined && unavailable !== true) return null;
  if (receipt !== undefined && receipt !== true) return null;
  // settled says more about a success receipt, so it cannot come without one.
  if (settled !== undefined && (settled !== true || receipt !== true)) return null;
  if (pending !== undefined && pending !== true) return null;
  return {
    sent,
    status,
    bodySha256,
    bodyLength,
    ...(unavailable ? { unavailable } : {}),
    ...(receipt ? { receipt } : {}),
    ...(settled ? { settled } : {}),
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
 * True only when the lower payment got a 2xx, whatever its body or receipt, and was not pending (a pending one
 * is settlement-pending whatever follows). Then, too, the ordinary payment is worth making. Pure; never throws.
 */
export function underpaymentGotSuccess(facts: unknown): boolean {
  try {
    const u = underOf(facts);
    if (u === null) return false;
    return u.sent && is2xx(u.status) && u.pending !== true;
  } catch {
    return false;
  }
}

/**
 * X402-09.own-terms, in this order: a pending lower payment is settlement-pending; a 2xx for the lower payment
 * whose receipt says success and is settled is a problem, whatever its body and the ordinary payment; a 2xx for it
 * with the same content as the paid reply to the ordinary payment is a problem; a pending ordinary payment is
 * settlement-pending; a payment not sent is payment-not-sent; no status is reply-unclear; a 402 carrying the
 * facilitator-unavailable code is facilitator-unavailable; a 402 whose receipt says success, settled or not, or
 * with the same content as that paid reply, is refusal-not-clear; any other 402 is no problem only if the ordinary
 * payment after it was paid (not paid: working-payment-failed; not made: not-run); any other 2xx with content is
 * success-not-matched (ordinary payment not made: not-run); anything else, an empty 2xx with no settled receipt
 * included, is reply-unclear. paidReply is as in judgeInvalidSignature.
 */
export function judgeOwnTerms(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  under: unknown;
  working: unknown;
  paidReply?: unknown;
}): Live09Result {
  try {
    if (!isPlain(input)) return invalid(input, OWN);
    const { checkVersion, settlementPath, working } = input;
    const under = underOf(input.under);
    const paidReply = paidReplyFrom(input.paidReply);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || under === null || !isWorking(working)) {
      return invalid(input, OWN);
    }
    if (paidReply === undefined) return invalid(input, OWN);
    const at = (o: LiveOutcome, note: Live09Note | null) =>
      result(checkVersion, settlementPath, o, underCounts(under), note, OWN);
    if (under.pending === true) return at('could-not-verify', 'settlement-pending');
    if (under.sent && is2xx(under.status) && under.settled === true) return at('found-a-problem', null);
    if (matches(under, working, paidReply)) return at('found-a-problem', null);
    if (working === 'pending') return at('could-not-verify', 'settlement-pending');
    if (!under.sent) return at('could-not-verify', 'payment-not-sent');
    if (under.status === null) return at('could-not-verify', 'reply-unclear');
    if (under.status === 402 && under.unavailable === true) return at('could-not-verify', 'facilitator-unavailable');
    if (under.status === 402) {
      const unclear = under.receipt === true || sameAsPaid(under, working, paidReply);
      if (unclear) return at('could-not-verify', 'refusal-not-clear');
      if (working === 'paid') return at('found-no-problem', null);
      return at('could-not-verify', working === 'not-paid' ? 'working-payment-failed' : 'not-run');
    }
    if (withContent(under)) return at('could-not-verify', unmatchedNote(working));
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(input, OWN);
  }
}
