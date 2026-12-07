// Runs the route check X402-03.cross-route on one seller. runCrossRouteCheck makes at most THREE
// separate payments, one value each, in a strict order, each with its own paid budget and its own
// authorisation: a baseline payment at route A; then, only if that was paid, a control payment at the
// same route A; then, only if that was paid too, one payment signed for route A and sent to the other
// route (crossRoute, at crossPath) through payThenReplay's firstRoute option. After any step that is
// not paid, no further payment is made.
//
// The control exists so that content which changes by itself is never called a problem. A found
// problem means a payment signed for one route was accepted, with a settled receipt, by another route
// that served different content. A 402 from the other route is found-no-problem for what this check
// tried only. Anything the payment step refuses for the other route (route-variant-invalid, a full
// budget) is could-not-verify with that reason, never a problem; so is an outage or a stopped run.
// "Paid" rests on the seller's receipt, not on the chain. From each payment this keeps only paid,
// status, the digest and its length; it reads no reply content of its own. It also passes on the payment
// step's unavailable flag, only when true; the judge does not use it yet. It never throws. Nothing
// calls this yet.
import type { PaidCopySummary } from './live-x402-03.js';
import {
  type CrossSummary,
  judgeCrossRoute,
  type Live03CrossNote,
  type Live03CrossResult,
} from './live-x402-03-cross.js';
import { type PayInput, type PayResult, payOnce, payThenReplay, type ReplayResult, sendablePath } from './pay.js';
import { replyFacts } from './unpaid-get.js';

export interface CrossRunInput {
  baseline: PayInput;
  control: PayInput;
  /** The payment signed for route A; its path is A's, and its first copy goes to crossPath on crossRoute. */
  cross: PayInput;
  crossRoute: string;
  crossPath: string;
  /** The registry entry's version, passed in by the caller. */
  checkVersion: unknown;
  /** The settlement path label; each of the three inputs must declare the same one. */
  settlementPath: unknown;
}

export interface CrossRun {
  result: Live03CrossResult;
  /** The payments' spent values added up; '0' if none was made; null if any step's spent is not known. */
  spent: string | null;
  /** True only if every step that ran wrote its journal lines. */
  journaled: boolean;
  /** The first reason a step gave, or this module's own refusal code. */
  reason: string | null;
}

const NOT_PAID: PaidCopySummary = { paid: false, status: null, bodySha256: null, bodyLength: null };
const DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const pathnameOf = (p: string): string => p.split('?')[0] ?? '';

/** The payment step's flag, there only when true. */
type Flagged = { unavailable?: true };

/** A payOnce result as the judge needs it: paid only if the outcome is paid. */
export function summarisePaid(r: PayResult): PaidCopySummary & Flagged {
  const facts = replyFacts(r.ok ? r.paidRecord : null);
  return {
    paid: r.ok && r.outcome === 'paid',
    status: r.ok ? r.status : null,
    bodySha256: facts.bodySha256,
    bodyLength: facts.bodyLength,
    ...(r.ok && r.unavailable === true ? { unavailable: r.unavailable } : {}),
  };
}

/**
 * The cross send as the judge needs it: its one copy, with the copy's own paid flag; a refusal before
 * sending is not sent; a stop at stage send may have sent, so it counts as sent with no status.
 */
export function summariseCross(r: ReplayResult): CrossSummary & Flagged {
  if (!r.ok) return { sent: r.stage === 'send', status: null, paid: false, bodySha256: null, bodyLength: null };
  const copy = r.copies[0];
  if (copy === undefined) return { sent: false, status: null, paid: false, bodySha256: null, bodyLength: null };
  const facts = replyFacts(copy.record);
  return {
    sent: copy.sent,
    status: copy.status,
    paid: copy.paid,
    bodySha256: facts.bodySha256,
    bodyLength: facts.bodyLength,
    ...(copy.unavailable === true ? { unavailable: copy.unavailable } : {}),
  };
}

/** The spent values added up as a decimal string; '0' for none; null if any is null or not a whole number. */
export function sumSpent(values: readonly (string | null)[]): string | null {
  let total = 0n;
  for (const v of values) {
    if (v === null || !DECIMAL.test(v)) return null;
    total += BigInt(v);
  }
  return total.toString(10);
}

/**
 * The inputs, checked before any payment: each an object with its own paid budget (one budget for two
 * payments would let the second be refused, or counted twice); all three naming the same target,
 * route, exact path and settlement path label (the control must repeat the baseline exactly, or it
 * proves nothing about content that changes by itself); crossRoute a route key other than A's; and
 * crossPath sendable on the same origin with a pathname other than A's. Null if they pass.
 */
export function inputsProblem(
  baseline: unknown,
  control: unknown,
  cross: unknown,
  crossRoute: unknown,
  crossPath: unknown,
  settlementPath: unknown,
): 'inputs-invalid' | null {
  if (!isPlain(baseline) || !isPlain(control) || !isPlain(cross)) return 'inputs-invalid';
  if (new Set([baseline.paidBudget, control.paidBudget, cross.paidBudget]).size !== 3) return 'inputs-invalid';
  const originOf = (v: Record<string, unknown>) => (isPlain(v.target) ? v.target.origin : undefined);
  const origin = originOf(baseline);
  if (typeof origin !== 'string' || originOf(control) !== origin || originOf(cross) !== origin) return 'inputs-invalid';
  const { route, path } = baseline;
  if (typeof route !== 'string' || typeof path !== 'string') return 'inputs-invalid';
  for (const v of [control, cross]) if (v.route !== route || v.path !== path) return 'inputs-invalid';
  for (const v of [baseline, control, cross]) if (v.settlementPath !== settlementPath) return 'inputs-invalid';
  if (typeof crossRoute !== 'string' || !crossRoute.startsWith('/') || crossRoute === route) return 'inputs-invalid';
  if (typeof crossPath !== 'string' || pathnameOf(crossPath) === pathnameOf(path)) return 'inputs-invalid';
  if (!sendablePath(origin, crossPath)) return 'inputs-invalid';
  return null;
}

/** could-not-verify with a fixed note and zero counts, for a run that stopped. */
function stopped(checkVersion: number, note: Live03CrossNote): Live03CrossResult {
  return Object.freeze({
    checkId: 'X402-03',
    checkVersion,
    subCheckId: 'X402-03.cross-route',
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: null,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note,
  });
}

/** Up to three payments, in order, stopping after any that is not paid. Never throws. */
export async function runCrossRouteCheck(input: CrossRunInput): Promise<CrossRun> {
  const spentSoFar: (string | null)[] = [];
  const journaledSoFar: boolean[] = [];
  let checkVersion = 0;
  try {
    // Every field read once, into copies the rest of the run uses.
    const fixed: Record<string, unknown> | null = isPlain(input) ? { ...input } : null;
    const part = (key: 'baseline' | 'control' | 'cross'): PayInput | null => {
      const v = fixed?.[key];
      return isPlain(v) ? ({ ...v } as unknown as PayInput) : null;
    };
    const version = fixed?.checkVersion;
    const label = fixed?.settlementPath;
    const crossRoute = fixed?.crossRoute;
    const crossPath = fixed?.crossPath;
    const baselineIn = part('baseline');
    const controlIn = part('control');
    const crossIn = part('cross');
    if (
      fixed === null ||
      !isVersion(version) ||
      baselineIn === null ||
      controlIn === null ||
      crossIn === null ||
      inputsProblem(baselineIn, controlIn, crossIn, crossRoute, crossPath, label) !== null
    ) {
      // Refused before any payment: nothing is sent and nothing is spent.
      const result = judgeCrossRoute({
        checkVersion: version,
        settlementPath: label,
        baseline: null,
        control: null,
        cross: null,
      });
      return { result, spent: '0', journaled: false, reason: 'inputs-invalid' };
    }
    checkVersion = version;
    const reasons: (string | null)[] = [];
    const note = (r: { spent: string; journaled: boolean; reason: string | null }) => {
      spentSoFar.push(r.spent);
      journaledSoFar.push(r.journaled);
      reasons.push(r.reason);
    };

    const b = await payOnce(baselineIn);
    note(b);
    const baseline = summarisePaid(b);
    let control = NOT_PAID;
    let cross: CrossSummary | null = null;
    if (baseline.paid) {
      const c = await payOnce(controlIn);
      note(c);
      control = summarisePaid(c);
      if (control.paid) {
        // The cross input's own path is A's; its one signed copy goes to crossPath on crossRoute.
        const x = await payThenReplay(
          crossIn,
          { first: 1, later: 0 },
          { firstRoute: crossRoute as string, firstPath: crossPath as string },
        );
        note(x);
        cross = summariseCross(x);
      }
    }
    return {
      result: judgeCrossRoute({ checkVersion, settlementPath: label, baseline, control, cross }),
      spent: sumSpent(spentSoFar),
      journaled: journaledSoFar.every((j) => j),
      reason: reasons.find((r) => r !== null) ?? null,
    };
  } catch {
    // Not expected: every step above returns a value. What is known so far is passed on.
    return {
      result: stopped(checkVersion, 'not-run'),
      spent: spentSoFar.length === 0 ? null : sumSpent(spentSoFar),
      journaled: journaledSoFar.length > 0 && journaledSoFar.every((j) => j),
      reason: null,
    };
  }
}
