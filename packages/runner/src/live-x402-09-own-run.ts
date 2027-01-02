// Runs both parts of the bad-payment check X402-09 on one loopback route, in this order, on the caller's
// budget and paid budget:
//   1. the two requests of badSignatureGet: one without payment for the terms, then one carrying a
//      payment that names the run's own payer address and whose signature has the right form but was
//      made by nobody (the sender gets that address and the policy, never a key; the policy lets it name
//      the entry the ordinary payment would choose; nothing is signed for these two; for a payer with
//      contract code, which this run does not look for, that payment may be able to settle, and it would
//      then not be counted as spent or journalled);
//   2. payUnderOnce: its own request without payment, then ONE payment correctly made for
//      OWN_TERMS_UNDERPAY base units, less than the route asks;
//   3. only if at least one of those two payments was refused cleanly (a 402 without the
//      facilitator-unavailable code) or got a 2xx (a lower payment still pending left out), ONE ordinary
//      payment through payOnce: after a refusal, to see that the route still takes good payments; after a
//      2xx, to see what the paid content is, so that the replies can be matched.
// Requests per run: at most BAD_PAYMENT_RUN_REQUESTS under the route, one at a time (burst 0); payments
// per run: at most BAD_PAYMENT_RUN_PAYMENTS. The ordinary payment's spent-so-far includes the lower
// payment's spent value, so the run cap holds across both, and each payment has its own attempt number
// (the caller's, then the next).
//
// The judges in live-x402-09.ts give both results by their own rules only, each given the ordinary
// payment's outcome. All the payments name the same payer, so what a seller does about one can change its
// answer to the next. An outage, a reply that did not come, or a stopped run is could-not-verify, never a
// problem. The target must be a loopback address: the sender and both payment steps check it, with
// nothing sent otherwise. This module reads no reply content, no header and no payment of its own (only
// the fixed facts core keeps: status, digest, length, and whether a settlement receipt said success and passed the
// payment step's tests), keeps no state between calls, and never throws.
import { type BadSignatureGetResult, badSignatureGet } from './bad-signature-get.js';
import {
  gotSuccess,
  judgeInvalidSignature,
  judgeOwnTerms,
  type Live09Result,
  notRun,
  type PaidReply,
  refusedCleanly,
  type UnderpaymentFacts,
  underpaymentGotSuccess,
  underpaymentRefusedCleanly,
  type WorkingPayment,
} from './live-x402-09.js';
import { type PayInput, type PayResult, payOnce, payUnderOnce } from './pay.js';
import { replyFacts } from './unpaid-get.js';

/** Requests per run under the route: two for each part, two for the ordinary payment. */
export const BAD_PAYMENT_RUN_REQUESTS = 6;
/** Payments per run: the lower payment and the ordinary payment. */
export const BAD_PAYMENT_RUN_PAYMENTS = 2;
/**
 * The lower payment's amount in base units, for local use only (127.0.0.1 or a local fork). Before any
 * outside use it must become a rule of half the terms, worked out in pay.ts.
 */
export const OWN_TERMS_UNDERPAY = '500';

/** The payment step's input, plus the registry entry's version, which the caller passes in. */
export type BadPaymentRunInput = PayInput & { checkVersion: unknown };

export interface BadPaymentRun {
  invalidSignature: Live09Result;
  ownTerms: Live09Result;
  /** Both payment steps' spent values added up; '0' if none was made; null only if a step threw. */
  spent: string | null;
  /** True only if every payment made was journalled in full; false if none was made. */
  journaled: boolean;
  /** The first payment step's reason code, unchanged, or this module's own refusal code. */
  reason: string | null;
}

const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/** The ordinary payment for the judges: pending if its receipt said so, else paid only if the step says paid. */
export function closingOf(r: PayResult | null): WorkingPayment {
  if (r === null) return 'not-made';
  if (r.ok && r.pending === true) return 'pending';
  return r.ok && r.outcome === 'paid' ? 'paid' : 'not-paid';
}

/** The digest and length of the reply to the ordinary payment, only if closingOf says it was paid; else null. */
export function paidReplyOf(r: PayResult | null): PaidReply | null {
  if (r === null || !r.ok || closingOf(r) !== 'paid') return null;
  const { bodySha256, bodyLength } = replyFacts(r.paidRecord);
  return { bodySha256, bodyLength };
}

/**
 * The lower payment as the judge needs it. A refusal before the paid request is not sent; a stop at
 * stage send may have sent, so it counts as sent with no status. receipt is the seller's own word, that its
 * settlement receipt said success, whatever else it said. settled is that receipt passing the tests the ordinary
 * payment's must pass, which is the payment step saying paid: a transaction, the signed network, and no amount other
 * than the one this lower payment signed. It must also give no error reason, which the payment step does not ask.
 */
export function underpaymentFacts(r: PayResult): UnderpaymentFacts {
  if (!r.ok) return { sent: r.stage === 'send', status: null, bodySha256: null, bodyLength: null };
  const facts = replyFacts(r.paidRecord);
  const settlement = r.paidRecord?.settlement;
  const receipt = settlement?.decoded === true && settlement.success === true;
  const settled = receipt && r.outcome === 'paid' && settlement.errorReason === undefined;
  return {
    sent: r.outcome !== 'send-failed',
    status: r.status,
    bodySha256: facts.bodySha256,
    bodyLength: facts.bodyLength,
    ...(r.unavailable === true ? { unavailable: r.unavailable } : {}),
    ...(receipt ? { receipt } : {}),
    ...(settled ? { settled } : {}),
    ...(r.pending === true ? { pending: r.pending } : {}),
  };
}

/** The spent values added up as a decimal string; '0' for none; null if any is not a whole number. */
export function sumSpent(values: readonly string[]): string | null {
  let total = 0n;
  for (const v of values) {
    if (!DECIMAL.test(v)) return null;
    total += BigInt(v);
  }
  return total.toString(10);
}

/**
 * The policy for the ordinary payment: the caller's, with the lower payment's spent value added to
 * spentSoFar. Unchanged when nothing was spent; null if it cannot be added up.
 */
export function policyAfter(policy: unknown, spent: string): unknown | null {
  if (spent === '0') return policy;
  if (!isPlain(policy) || typeof policy.spentSoFar !== 'string') return null;
  const total = sumSpent([policy.spentSoFar, spent]);
  return total === null ? null : { ...policy, spentSoFar: total };
}

/** The bad-signature payment, the lower payment, then at most one ordinary payment. Never throws. */
export async function runBadPaymentCheck(input: BadPaymentRunInput): Promise<BadPaymentRun> {
  // Every field read once, into a copy the rest of the run uses.
  let fixed: BadPaymentRunInput | null = null;
  try {
    fixed = isPlain(input) ? ({ ...input } as BadPaymentRunInput) : null;
  } catch {
    fixed = null;
  }
  const checkVersion = fixed?.checkVersion;
  const label = fixed?.settlementPath;
  // Nothing is sent when the results could not be reported against a check version.
  if (fixed === null || !isVersion(checkVersion)) {
    const none = { checkVersion, settlementPath: label, working: null };
    return {
      invalidSignature: judgeInvalidSignature({ ...none, bad: null }),
      ownTerms: judgeOwnTerms({ ...none, under: null }),
      spent: '0',
      journaled: false,
      reason: 'check-version-invalid',
    };
  }
  const made: PayResult[] = [];
  const total = () => sumSpent(made.map((r) => r.spent));
  try {
    const bad: BadSignatureGetResult = await badSignatureGet({
      target: fixed.target,
      budget: fixed.budget,
      route: fixed.route,
      path: fixed.path,
      headers: fixed.headers,
      payer: fixed.payer,
      policy: fixed.policy,
      ctx: fixed.ctx,
      clock: fixed.clock,
    });
    const u = await payUnderOnce({ ...fixed, underpay: OWN_TERMS_UNDERPAY });
    made.push(u);
    const under = underpaymentFacts(u);
    let closing: PayResult | null = null;
    let reason: string | null = null;
    const refused = refusedCleanly(bad) || underpaymentRefusedCleanly(under);
    const succeeded = gotSuccess(bad) || underpaymentGotSuccess(under);
    if (refused || succeeded) {
      const policy = policyAfter(fixed.policy, u.spent);
      if (policy === null) {
        reason = 'spent-not-added';
      } else {
        const att = typeof fixed.att === 'number' ? fixed.att + 1 : fixed.att;
        closing = await payOnce({ ...fixed, att, policy });
        made.push(closing);
      }
    }
    const ordinary = { working: closingOf(closing), paidReply: paidReplyOf(closing) };
    return {
      invalidSignature: judgeInvalidSignature({ checkVersion, settlementPath: label, bad, ...ordinary }),
      ownTerms: judgeOwnTerms({ checkVersion, settlementPath: label, under, ...ordinary }),
      spent: total(),
      journaled: made.every((r) => r.journaled),
      reason: made.map((r) => r.reason).find((r) => r !== null) ?? reason,
    };
  } catch {
    // Not expected: every step above returns a value. What is known so far is passed on.
    return {
      invalidSignature: notRun(checkVersion, label),
      ownTerms: notRun(checkVersion, label, 'X402-09.own-terms'),
      spent: made.length === 0 ? null : total(),
      journaled: made.length > 0 && made.every((r) => r.journaled),
      reason: null,
    };
  }
}
