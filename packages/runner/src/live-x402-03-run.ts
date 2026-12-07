// Runs the query check X402-03.query-variants on one route. runQueryCheck makes at most THREE separate
// payments, one value each, in a strict order, each with its own paid budget and its own authorisation:
// a baseline payment at path A; then, only if that was paid, a control payment at the same path A;
// then, only if that was paid too, one payment signed for A and sent to the variant path (A with a
// different query) through payThenReplay. After any step that is not paid, no further payment is made.
//
// The control exists so that content which changes by itself is never called a problem. A found
// problem means a payment signed for one query was accepted at another and different content was
// served there. query-ignored (the same content at the other query) is could-not-verify: not a problem
// and not a pass. An outage or a stopped run is could-not-verify, never a problem. "Paid" rests on the
// seller's receipt, not on the chain. From each payment this keeps only paid, status, the digest and its
// length; it reads no reply content of its own. It also passes on the payment step's unavailable flag,
// only when true; the judge does not use it yet. It never throws. Nothing calls this yet.
import {
  judgeQueryVariant,
  type Live03Note,
  type Live03Result,
  type PaidCopySummary,
  type VariantSummary,
} from './live-x402-03.js';
import { type PayInput, type PayResult, payOnce, payThenReplay, type ReplayResult } from './pay.js';
import { replyFacts } from './unpaid-get.js';

export interface QueryRunInput {
  baseline: PayInput;
  control: PayInput;
  variant: PayInput;
  /** Path A with a different query; payThenReplay checks it before anything is signed. */
  variantPath: string;
  /** The registry entry's version, passed in by the caller. */
  checkVersion: unknown;
}

export interface QueryRun {
  result: Live03Result;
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
 * The variant as the judge needs it: its one copy; a refusal before sending is not sent; a stop after
 * send-begin (stage send) may have sent, so it counts as sent with no status.
 */
export function summariseVariant(r: ReplayResult): VariantSummary & Flagged {
  if (!r.ok) {
    const left = r.stage === 'send';
    return { sent: left, status: null, bodySha256: null, bodyLength: null };
  }
  const copy = r.copies[0];
  if (copy === undefined) return { sent: false, status: null, bodySha256: null, bodyLength: null };
  const facts = replyFacts(copy.record);
  return {
    sent: copy.sent,
    status: copy.status,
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
 * The three inputs, checked before any payment: each an object, each with its own paid budget (one
 * budget for two payments would let the second be refused, or counted twice), and all three naming the
 * same target, route and path (exactly the same path string). The control must be a second payment at
 * the same path as the baseline, or it proves nothing about content that changes by itself; the variant
 * input names that path too, and only its signed copy goes to the variant path. Null if they pass;
 * else the refusal code.
 */
export function inputsProblem(baseline: unknown, control: unknown, variant: unknown): 'inputs-invalid' | null {
  if (!isPlain(baseline) || !isPlain(control) || !isPlain(variant)) return 'inputs-invalid';
  const budgets = [baseline.paidBudget, control.paidBudget, variant.paidBudget];
  if (new Set(budgets).size !== 3) return 'inputs-invalid';
  const originOf = (v: Record<string, unknown>) => (isPlain(v.target) ? v.target.origin : undefined);
  const origin = originOf(baseline);
  if (typeof origin !== 'string' || originOf(control) !== origin || originOf(variant) !== origin)
    return 'inputs-invalid';
  if (typeof baseline.route !== 'string' || control.route !== baseline.route || variant.route !== baseline.route) {
    return 'inputs-invalid';
  }
  if (typeof baseline.path !== 'string' || control.path !== baseline.path || variant.path !== baseline.path) {
    return 'inputs-invalid';
  }
  return null;
}

/** could-not-verify with a fixed note and zero counts, for a run that stopped or was refused. */
function stopped(checkVersion: number, label: PayResult['settlementPath'], note: Live03Note): Live03Result {
  return Object.freeze({
    checkId: 'X402-03',
    checkVersion,
    subCheckId: 'X402-03.query-variants',
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: label,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note,
  });
}

/** Up to three payments, in order, stopping after any that is not paid. Never throws. */
export async function runQueryCheck(input: QueryRunInput): Promise<QueryRun> {
  const spentSoFar: (string | null)[] = [];
  const journaledSoFar: boolean[] = [];
  let checkVersion = 0;
  try {
    // Every field read once, into copies the rest of the run uses.
    const fixed: Record<string, unknown> | null = isPlain(input) ? { ...input } : null;
    const part = (key: 'baseline' | 'control' | 'variant'): PayInput | null => {
      const v = fixed?.[key];
      return isPlain(v) ? ({ ...v } as unknown as PayInput) : null;
    };
    const version = fixed?.checkVersion;
    const baselineIn = part('baseline');
    const controlIn = part('control');
    const variantIn = part('variant');
    if (
      fixed === null ||
      !isVersion(version) ||
      baselineIn === null ||
      controlIn === null ||
      variantIn === null ||
      inputsProblem(baselineIn, controlIn, variantIn) !== null
    ) {
      // Refused before any payment: nothing is sent and nothing is spent.
      const result = judgeQueryVariant({
        checkVersion: version,
        settlementPath: baselineIn?.settlementPath ?? null,
        baseline: null,
        control: null,
        variant: null,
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
    let variant: VariantSummary | null = null;
    if (baseline.paid) {
      const c = await payOnce(controlIn);
      note(c);
      control = summarisePaid(c);
      if (control.paid) {
        const v = await payThenReplay(variantIn, { first: 1, later: 0 }, { firstPath: fixed.variantPath });
        // The variant input's own path is A; payThenReplay sends its one signed copy to the variant path.
        note(v);
        variant = summariseVariant(v);
      }
    }
    return {
      result: judgeQueryVariant({ checkVersion, settlementPath: b.settlementPath, baseline, control, variant }),
      spent: sumSpent(spentSoFar),
      journaled: journaledSoFar.every((j) => j),
      reason: reasons.find((r) => r !== null) ?? null,
    };
  } catch {
    // Not expected: every step above returns a value. What is known so far is passed on.
    return {
      result: stopped(checkVersion, null, 'not-run'),
      spent: spentSoFar.length === 0 ? null : sumSpent(spentSoFar),
      journaled: journaledSoFar.length > 0 && journaledSoFar.every((j) => j),
      reason: null,
    };
  }
}
