// The verdict for the query check X402-03.query-variants, from three summaries: a baseline payment at
// query A, a control payment at the same query A, and a payment signed for A but sent to query B (the
// variant). Pure, no clock, no output, and it never throws (input of the wrong shape gives
// could-not-verify with the note input-invalid). It holds no wording a seller reads: the outcome words
// and labels come from live-x402-01.ts, every note is a fixed code, and the registry holds the texts.
//
// What the verdicts mean, and what they do not. found-a-problem means the payment signed for one query
// was accepted at another and different content was served there. query-ignored means the seller
// served the same content at the other query: that is not harm by itself, and it is not proof of
// safety either, so it is could-not-verify. The control exists so that content which changes by itself
// (between two paid requests at the same query) is never called a problem: that gives content-varies.
// "Found no problem" covers only what this check tried. A digest is a hash of the body, never the body.
// "Paid" rests on the seller's receipt, not on the chain. A marked request (unavailable) is one whose 402
// said the seller's payment service gave no usable answer: it counts as unclear, and as a verdict needs
// all three requests, any marked one gives could-not-verify (facilitator-unavailable). A pending request
// is one whose receipt said its settlement was still pending, not final: any pending one gives
// could-not-verify (settlement-pending) before every other rule. Nothing calls this yet.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';

/** A paid request at query A: the baseline, or the control. status null means no reply. */
export interface PaidCopySummary {
  paid: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: a 402 in which the seller said its payment service gave no usable answer. */
  unavailable?: true;
  /** Present only when true: the receipt said its settlement was still pending, not final. */
  pending?: true;
}

/** The payment signed for query A, sent to query B. */
export interface VariantSummary {
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: a 402 in which the seller said its payment service gave no usable answer. */
  unavailable?: true;
  /** Present only when true: the receipt said its settlement was still pending, not final. */
  pending?: true;
}

export type Live03Note =
  | 'input-invalid'
  | 'baseline-not-paid'
  | 'control-not-paid'
  | 'content-varies'
  | 'no-reply'
  | 'variant-not-sent'
  | 'query-ignored'
  | 'variant-unclear'
  | 'facilitator-unavailable'
  | 'settlement-pending'
  | 'not-run';

export interface Live03Result {
  checkId: 'X402-03';
  checkVersion: number;
  subCheckId: 'X402-03.query-variants';
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live03Note | null;
}

const SUB = 'X402-03.query-variants';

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
/** A marked copy: counted as unclear, and never part of a proof. */
const isMarked = (v: { unavailable?: true }) => v.unavailable === true;
const isFlag = (v: unknown): v is true | undefined => v === undefined || v === true;
const flagOf = (unavailable: true | undefined): { unavailable?: true } => (unavailable ? { unavailable } : {});
/** A pending request: its settlement was not final, so nothing about it can be judged. */
const isPending = (v: { pending?: true }) => v.pending === true;
const pendingOf = (pending: true | undefined): { pending?: true } => (pending ? { pending } : {});

/** A paid summary, every field checked; null if any is the wrong shape. */
function paidOf(v: unknown): PaidCopySummary | null {
  if (!isPlain(v)) return null;
  const { paid, status, bodySha256, bodyLength, unavailable, pending } = v;
  if (typeof paid !== 'boolean' || !isStatus(status) || !isFlag(unavailable)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength) || !isFlag(pending)) return null;
  return { paid, status, bodySha256, bodyLength, ...flagOf(unavailable), ...pendingOf(pending) };
}

/** The variant: undefined or null when there is none; false if present but of the wrong shape. */
function variantOf(v: unknown): VariantSummary | null | false {
  if (v === undefined || v === null) return null;
  if (!isPlain(v)) return false;
  const { sent, status, bodySha256, bodyLength, unavailable, pending } = v;
  if (typeof sent !== 'boolean' || !isStatus(status) || !isFlag(unavailable)) return false;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength) || !isFlag(pending)) return false;
  return { sent, status, bodySha256, bodyLength, ...flagOf(unavailable), ...pendingOf(pending) };
}

/** Counts for the requests described: a paid request with no reply counts as not sent; delivered 2xx, refused 402, the rest unclear. */
function countOf(requests: readonly { sent: boolean; status: number | null; unavailable?: true }[]): LiveCounts {
  const sent = requests.filter((r) => r.sent);
  const clear = sent.filter((r) => !isMarked(r));
  const delivered = clear.filter((r) => is2xx(r.status)).length;
  const refused = clear.filter((r) => r.status === 402).length;
  return {
    copies: requests.length,
    sent: sent.length,
    delivered,
    refused,
    unclear: requests.length - delivered - refused,
  };
}
const asRequest = (p: PaidCopySummary) => ({ sent: p.status !== null, status: p.status, ...flagOf(p.unavailable) });
const sameContent = (a: { bodySha256: string | null; bodyLength: number | null }, b: PaidCopySummary) =>
  a.bodySha256 === b.bodySha256 && a.bodyLength === b.bodyLength;

function result(
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: Live03Note | null,
): Live03Result {
  return Object.freeze({
    checkId: 'X402-03',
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
function invalid(input: unknown): Live03Result {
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
 * X402-03.query-variants, in this order: no request may be pending (settlement-pending); no request may
 * be marked (facilitator-unavailable); the
 * baseline and the control must both be paid and have a reply with a digest and length; they must match each other (else content-varies); the variant must
 * have been sent. A 402 at the variant is no problem. A 2xx with the baseline's content is
 * query-ignored; a 2xx with different content is a problem; anything else is variant-unclear.
 */
export function judgeQueryVariant(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  baseline: unknown;
  control: unknown;
  variant: unknown;
}): Live03Result {
  try {
    if (!isPlain(input)) return invalid(input);
    const { checkVersion, settlementPath } = input;
    const baseline = paidOf(input.baseline);
    const control = paidOf(input.control);
    const variant = variantOf(input.variant);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || baseline === null || control === null) {
      return invalid(input);
    }
    if (variant === false) return invalid(input);
    const requests = [asRequest(baseline), asRequest(control), ...(variant === null ? [] : [variant])];
    const at = (o: LiveOutcome, note: Live03Note | null) =>
      result(checkVersion, settlementPath, o, countOf(requests), note);
    if ([baseline, control, ...(variant === null ? [] : [variant])].some(isPending)) {
      return at('could-not-verify', 'settlement-pending');
    }
    if (requests.some(isMarked)) return at('could-not-verify', 'facilitator-unavailable');
    if (!baseline.paid) return at('could-not-verify', 'baseline-not-paid');
    if (!control.paid) return at('could-not-verify', 'control-not-paid');
    if (baseline.bodySha256 === null || baseline.bodyLength === null) return at('could-not-verify', 'no-reply');
    if (control.bodySha256 === null || control.bodyLength === null) return at('could-not-verify', 'no-reply');
    if (!sameContent(control, baseline)) return at('could-not-verify', 'content-varies');
    if (variant === null || !variant.sent) return at('could-not-verify', 'variant-not-sent');
    if (variant.status === 402) return at('found-no-problem', null);
    if (is2xx(variant.status)) {
      if (variant.bodySha256 === null || variant.bodyLength === null) return at('could-not-verify', 'variant-unclear');
      return sameContent(variant, baseline) ? at('could-not-verify', 'query-ignored') : at('found-a-problem', null);
    }
    return at('could-not-verify', 'variant-unclear');
  } catch {
    return invalid(input);
  }
}
