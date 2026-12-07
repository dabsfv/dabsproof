// Runs the cache check X402-04 on one route. runCacheCheck makes ONE paid request through payOnce, so
// each call spends one payment's value, then, only if that request was paid, sends ONE request without
// payment to the same URL through unpaid-get.ts, on the caller's budget (three requests in all, within
// the check's six). It keeps no state between calls.
//
// A found problem is a paid reply that a shared cache could store (no no-store or private in its
// Cache-Control), or the paid content served again to the request without payment (the same digest and
// length). Locally there is no shared cache, so this judges the seller's own headers and replies. An
// outage, a reply that did not come, or a stopped run is could-not-verify, never a problem. "Paid" rests
// on the seller's receipt, not on the chain. Duplicate Cache-Control headers need no join here: the
// Headers object the sender reads joins them with ", ", and the judge splits on commas. A digest is a
// hash, never the content.
// This module reads no reply content and no header other than what unpaid-get.ts hands it. It also
// passes on the payment step's unavailable flag, only when true; no judge uses it yet. Nothing calls
// this yet.
import {
  judgePaidHeaders,
  judgeUnpaidAfterPaid,
  type Live04Note,
  type Live04Result,
  type PaidSummary,
  type UnpaidSummary,
} from './live-x402-04.js';
import { type PayInput, type PayResult, payOnce } from './pay.js';
import { replyFacts, type UnpaidGetResult, unpaidGet } from './unpaid-get.js';

/** The payment step's input, plus the registry entry's version, which the caller passes in. */
export type CacheRunInput = PayInput & { checkVersion: unknown };

export interface CacheRun {
  paidHeaders: Live04Result;
  unpaidAfterPaid: Live04Result;
  /** The payment step's spent value, unchanged; '0' if no payment was made; null only if the step threw. */
  spent: string | null;
  journaled: boolean;
  /** The payment step's reason code, unchanged, or this module's own refusal code. */
  reason: string | null;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/** The payment step's flag, there only when true. */
type Flagged = { unavailable?: true };

/** The paid request's facts: paid only if the outcome is paid; the rest from what the payment step kept. */
export function summarisePaid(r: PayResult): PaidSummary & Flagged {
  const facts = replyFacts(r.ok ? r.paidRecord : null);
  return {
    paid: r.ok && r.outcome === 'paid',
    status: r.ok ? r.status : null,
    cacheControl: facts.cacheControl,
    cacheUnreadable: facts.cacheUnreadable,
    bodySha256: facts.bodySha256,
    bodyLength: facts.bodyLength,
    ...(r.ok && r.unavailable === true ? { unavailable: r.unavailable } : {}),
  };
}

/** The request without payment: sent, status and the digest only. */
export function summariseUnpaid(u: UnpaidGetResult): UnpaidSummary {
  return { sent: u.sent, status: u.status, bodySha256: u.bodySha256, bodyLength: u.bodyLength };
}

/** Both verdicts for one payment step result and, if one was sent, the request without payment. Pure. */
export function judgeCache(checkVersion: number, r: PayResult, u: UnpaidGetResult | null): CacheRun {
  const paid = summarisePaid(r);
  const unpaid = u === null ? undefined : summariseUnpaid(u);
  const settlementPath = r.settlementPath;
  return {
    paidHeaders: judgePaidHeaders({ checkVersion, settlementPath, paid }),
    unpaidAfterPaid: judgeUnpaidAfterPaid({ checkVersion, settlementPath, paid, unpaid }),
    spent: r.spent,
    journaled: r.journaled,
    reason: r.reason,
  };
}

/** could-not-verify with a fixed note and zero counts, for a run that stopped; the label as the payment step gave it. */
function stopped(
  subCheckId: Live04Result['subCheckId'],
  checkVersion: number,
  label: PayResult['settlementPath'],
  note: Live04Note,
): Live04Result {
  return Object.freeze({
    checkId: 'X402-04',
    checkVersion,
    subCheckId,
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: label,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note,
  });
}

/** One payment; then, only if it was paid, one request without payment. Never throws. */
export async function runCacheCheck(input: CacheRunInput): Promise<CacheRun> {
  // Every field read once, into a copy the rest of the run uses.
  let fixed: CacheRunInput | null = null;
  try {
    fixed = isPlain(input) ? ({ ...input } as CacheRunInput) : null;
  } catch {
    fixed = null;
  }
  const checkVersion = fixed?.checkVersion;
  const label = fixed?.settlementPath;
  // No payment is made when its result could not be reported against a check version.
  if (fixed === null || !isVersion(checkVersion)) {
    const refused = { checkVersion, settlementPath: label, paid: null, unpaid: null };
    return {
      paidHeaders: judgePaidHeaders(refused),
      unpaidAfterPaid: judgeUnpaidAfterPaid(refused),
      spent: '0',
      journaled: false,
      reason: 'check-version-invalid',
    };
  }
  let r: PayResult | null = null;
  try {
    r = await payOnce(fixed);
    const paid = summarisePaid(r);
    const u = paid.paid
      ? await unpaidGet({
          target: fixed.target,
          budget: fixed.budget,
          route: fixed.route,
          path: fixed.path,
          ctx: fixed.ctx,
        })
      : null;
    return judgeCache(checkVersion, r, u);
  } catch {
    // Not expected: every step above returns a value. The payment step's result, if any, is passed on.
    const known = r === null ? null : r.settlementPath;
    return {
      paidHeaders: stopped('X402-04.paid-headers', checkVersion, known, 'not-run'),
      unpaidAfterPaid: stopped('X402-04.unpaid-after-paid', checkVersion, known, 'not-run'),
      spent: r === null ? null : r.spent,
      journaled: r === null ? false : r.journaled,
      reason: r === null ? null : r.reason,
    };
  }
}
