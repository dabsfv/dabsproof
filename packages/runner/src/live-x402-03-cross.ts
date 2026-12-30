// The verdict for the route check X402-03.cross-route, from three summaries: a baseline payment at the
// route it was made for (A), a control payment at the same route A, and one payment signed for A but
// sent to another route on the same seller (the cross send). Pure, no clock, no output, and it never
// throws (input of the wrong shape gives could-not-verify with the note input-invalid). It holds no
// wording a seller reads: the outcome words and labels come from live-x402-01.ts, every note is a fixed
// code, and the registry holds the texts.
//
// What the verdicts mean, and what they do not. found-a-problem means a payment signed for one route
// was accepted, with a settled receipt, by another route, and content different from the first
// route's was served there. A 402 from the other route is found-no-problem, and that covers only what
// this check tried: it does not say why the payment was refused. same-content (the other route served
// the first route's own content) is not harm by itself and not proof of safety, so it is
// could-not-verify; the control exists so that content which changes by itself is never called a
// problem (content-varies). A 2xx without a settled receipt is no-receipt, never a problem: the other
// route may be free. An outage is could-not-verify. A digest is a hash of the body, never the body.
// "Paid" rests on the seller's receipt, not on the chain. A marked request (unavailable) is one whose 402
// said the seller's payment service gave no usable answer: it counts as unclear, and as a verdict needs
// all three requests, any marked one gives could-not-verify (facilitator-unavailable). A pending request
// is one whose receipt said its settlement was still pending, not final: any pending one gives
// could-not-verify (settlement-pending) before every other rule. The judge never gives not-applicable:
// that is decided before a run.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';
import type { PaidCopySummary } from './live-x402-03.js';

/** The payment signed for route A, sent to the other route. paid: a 2xx with a settled receipt, by the payment step's rule. */
export interface CrossSummary {
  sent: boolean;
  status: number | null;
  paid: boolean;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: a 402 in which the seller said its payment service gave no usable answer. */
  unavailable?: true;
  /** Present only when true: the receipt said its settlement was still pending, not final. */
  pending?: true;
}

export type Live03CrossNote =
  | 'input-invalid'
  | 'baseline-not-paid'
  | 'control-not-paid'
  | 'no-reply'
  | 'content-varies'
  | 'cross-not-sent'
  | 'same-content'
  | 'no-receipt'
  | 'cross-unclear'
  | 'facilitator-unavailable'
  | 'settlement-pending'
  | 'not-run';

export interface Live03CrossResult {
  checkId: 'X402-03';
  checkVersion: number;
  subCheckId: 'X402-03.cross-route';
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live03CrossNote | null;
}

const SUB = 'X402-03.cross-route';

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

/** The cross send: undefined or null when there is none; false if present but of the wrong shape. */
function crossOf(v: unknown): CrossSummary | null | false {
  if (v === undefined || v === null) return null;
  if (!isPlain(v)) return false;
  const { sent, status, paid, bodySha256, bodyLength, unavailable, pending } = v;
  if (typeof sent !== 'boolean' || typeof paid !== 'boolean' || !isStatus(status)) return false;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength) || !isFlag(unavailable)) return false;
  if (!isFlag(pending)) return false;
  return { sent, status, paid, bodySha256, bodyLength, ...flagOf(unavailable), ...pendingOf(pending) };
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
  note: Live03CrossNote | null,
): Live03CrossResult {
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
function invalid(input: unknown): Live03CrossResult {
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
 * X402-03.cross-route, in this order: no request may be pending (settlement-pending); no request may be
 * marked (facilitator-unavailable); the
 * baseline and the control must both be paid and have a reply
 * with a digest and length; they must match each other (else content-varies); the cross send must have
 * been sent. A 402 from the other route is no problem. A 2xx with a settled receipt and content
 * different from the baseline is a problem; with the baseline's own content it is same-content. A 2xx
 * without a settled receipt is no-receipt; anything else is cross-unclear.
 */
export function judgeCrossRoute(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  baseline: unknown;
  control: unknown;
  cross: unknown;
}): Live03CrossResult {
  try {
    if (!isPlain(input)) return invalid(input);
    const { checkVersion, settlementPath } = input;
    const baseline = paidOf(input.baseline);
    const control = paidOf(input.control);
    const cross = crossOf(input.cross);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || baseline === null || control === null) {
      return invalid(input);
    }
    if (cross === false) return invalid(input);
    const requests = [asRequest(baseline), asRequest(control), ...(cross === null ? [] : [cross])];
    const at = (o: LiveOutcome, note: Live03CrossNote | null) =>
      result(checkVersion, settlementPath, o, countOf(requests), note);
    if ([baseline, control, ...(cross === null ? [] : [cross])].some(isPending)) {
      return at('could-not-verify', 'settlement-pending');
    }
    if (requests.some(isMarked)) return at('could-not-verify', 'facilitator-unavailable');
    if (!baseline.paid) return at('could-not-verify', 'baseline-not-paid');
    if (!control.paid) return at('could-not-verify', 'control-not-paid');
    if (baseline.bodySha256 === null || baseline.bodyLength === null) return at('could-not-verify', 'no-reply');
    if (control.bodySha256 === null || control.bodyLength === null) return at('could-not-verify', 'no-reply');
    if (!sameContent(control, baseline)) return at('could-not-verify', 'content-varies');
    if (cross === null || !cross.sent) return at('could-not-verify', 'cross-not-sent');
    if (cross.status === 402) return at('found-no-problem', null);
    if (is2xx(cross.status)) {
      if (!cross.paid) return at('could-not-verify', 'no-receipt');
      if (cross.bodySha256 === null || cross.bodyLength === null) return at('could-not-verify', 'cross-unclear');
      return sameContent(cross, baseline) ? at('could-not-verify', 'same-content') : at('found-a-problem', null);
    }
    return at('could-not-verify', 'cross-unclear');
  } catch {
    return invalid(input);
  }
}
