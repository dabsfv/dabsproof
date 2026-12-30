// The verdict for the settlement check X402-02.balance-race, from the fixed facts of two fresh payments
// sent together to one paid route from a wallet funded for exactly one, and from the number of payments
// the chain actually settled. Pure, no clock, no output, and it never throws (input of the wrong shape
// gives could-not-verify with the note input-invalid). It holds no wording a seller reads: the outcome
// words and labels come from live-x402-01.ts, every note is a fixed code, and the registry holds the
// texts.
//
// What the verdicts mean, and what they do not. The evidence of settlement is the wallet's change on the
// fork, worked out by the run module as a whole number of payments, not the seller's own word: receipts
// are not used to judge. A delivery is a reply that is a 2xx with a content digest and a length, counted
// by status and digest, not by "paid", because a seller that serves before it settles sends no receipt.
// More deliveries than settled payments is found-a-problem: paid content went out for a payment that
// never settled. That is hard evidence on its own, so it counts before any unclear reply. found-no-problem
// covers only what this check tried: the two payments may not have reached the seller at the same
// moment, so the race may not have happened at all. nothing-settled (not even one payment worked) and
// settled-not-served (a payment settled but nothing was served, a different fault from this check's) are
// could-not-verify, never a problem. A digest is a hash of the body, never the body. The label is the
// caller's. The judge never gives not-applicable: that is decided before a run. A payment whose receipt
// said its settlement was still pending, not final, may settle after the wallet was read, so it gives
// could-not-verify (settlement-pending) before every other rule, never a problem or a pass.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';

/** The fixed facts of one of the two payments sent together: whether it was sent, its status, and its body's digest and length. */
export interface RacePayment {
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: the payment's receipt said its settlement was still pending, not final. */
  pending?: true;
}

export type Live02Note =
  | 'input-invalid'
  | 'payment-not-sent'
  | 'balance-unclear'
  | 'reply-unclear'
  | 'nothing-settled'
  | 'settled-not-served'
  | 'settlement-pending'
  | 'not-run';

export interface Live02Result {
  checkId: 'X402-02';
  checkVersion: number;
  subCheckId: 'X402-02.balance-race';
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live02Note | null;
}

const SUB = 'X402-02.balance-race';

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLabel = (v: unknown): v is LiveSettlementPath =>
  typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isStatus = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599);
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isLengthOrNull = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
const is2xx = (s: number | null) => s !== null && s >= 200 && s <= 299;

/** One payment's facts, every field checked; null if any is the wrong shape. */
function paymentOf(v: unknown): RacePayment | null {
  if (!isPlain(v)) return null;
  const { sent, status, bodySha256, bodyLength, pending } = v;
  if (typeof sent !== 'boolean' || !isStatus(status)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  if (pending !== undefined && pending !== true) return null;
  return { sent, status, bodySha256, bodyLength, ...(pending ? { pending } : {}) };
}

/** Counts for the two payments: delivered a sent 2xx, refused a sent 402, the rest unclear. */
function countOf(payments: readonly RacePayment[]): LiveCounts {
  const sent = payments.filter((p) => p.sent);
  const delivered = sent.filter((p) => is2xx(p.status)).length;
  const refused = sent.filter((p) => p.status === 402).length;
  return {
    copies: payments.length,
    sent: sent.length,
    delivered,
    refused,
    unclear: payments.length - delivered - refused,
  };
}

/** Paid content was served: a sent 2xx with a digest and a length. */
const served = (p: RacePayment) => p.sent && is2xx(p.status) && p.bodySha256 !== null && p.bodyLength !== null;
/** A reply that cannot be read either way: no status, a 5xx, or a 2xx with no digest or length. */
const unclearReply = (p: RacePayment) =>
  p.status === null || p.status >= 500 || (is2xx(p.status) && (p.bodySha256 === null || p.bodyLength === null));

function result(
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: Live02Note | null,
): Live02Result {
  return Object.freeze({
    checkId: 'X402-02',
    checkVersion,
    subCheckId: SUB,
    outcome,
    verifiedBy: 'run',
    settlementPath,
    counts: Object.freeze({ ...counts }),
    note,
  });
}

const NO_COUNTS: LiveCounts = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

/** The refusal for input of the wrong shape: each field it carries only if that field is itself valid. */
function invalid(input: unknown): Live02Result {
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
  return result(version, label, 'could-not-verify', NO_COUNTS, 'input-invalid');
}

/**
 * X402-02.balance-race, in this order: a pending payment is settlement-pending; both payments must have
 * been sent (else payment-not-sent); the settled count must be 0 or 1, the wallet being funded for one
 * (else balance-unclear); more deliveries than settled payments is a problem; then any reply with no
 * status, a 5xx, or a 2xx with no digest or length is reply-unclear; nothing settled and nothing served is
 * nothing-settled; one settled and nothing served is settled-not-served; deliveries equal to the settled
 * count, at most 1, is no problem; anything else is reply-unclear. settled is the run module's whole
 * number of payments from the wallet change, or null when the balance could not be read; a missing settled
 * field is input-invalid.
 */
export function judgeBalanceRace(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  first: unknown;
  second: unknown;
  settled: unknown;
}): Live02Result {
  try {
    if (!isPlain(input)) return invalid(input);
    const { checkVersion, settlementPath, settled } = input;
    const first = paymentOf(input.first);
    const second = paymentOf(input.second);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || first === null || second === null) {
      return invalid(input);
    }
    if (settled === undefined) return invalid(input);
    const payments = [first, second];
    const at = (o: LiveOutcome, note: Live02Note | null) =>
      result(checkVersion, settlementPath, o, countOf(payments), note);
    if (payments.some((p) => p.pending === true)) return at('could-not-verify', 'settlement-pending');
    if (!first.sent || !second.sent) return at('could-not-verify', 'payment-not-sent');
    if (settled !== 0 && settled !== 1) return at('could-not-verify', 'balance-unclear');
    const deliveries = payments.filter(served).length;
    // More served than settled counts first: it is hard evidence on its own, and an unclear reply to the
    // other payment must not hide it.
    if (deliveries > settled) return at('found-a-problem', null);
    if (payments.some(unclearReply)) return at('could-not-verify', 'reply-unclear');
    if (settled === 0 && deliveries === 0) return at('could-not-verify', 'nothing-settled');
    if (settled === 1 && deliveries === 0) return at('could-not-verify', 'settled-not-served');
    if (deliveries === settled && deliveries <= 1) return at('found-no-problem', null);
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(input);
  }
}
