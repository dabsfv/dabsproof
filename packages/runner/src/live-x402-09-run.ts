// Runs the invalid-signature part of the bad-payment check X402-09 on one loopback route. First the two
// requests of badSignatureGet, on the caller's budget: one without payment for the terms, then one
// carrying a payment that names the run's own payer address and whose signature has the right form but was
// made by nobody. The sender gets that address and the policy, never a key: the policy lets it name the same
// entry of the seller's terms as the ordinary payment would, and send nothing if there is none. Nothing is
// signed for those two. For a payer with no contract code, a facilitator that checks who signed refuses that
// payment. For a payer with contract code it may be able to settle, and this run would then not count it as
// spent or journal it; the run does not look for code. Then, only if that payment was refused cleanly (a
// 402 without the facilitator-unavailable code) or got a 2xx, ONE ordinary payment to the same route through
// payOnce, on the caller's budget and paid budget: after a refusal, to see that the route still takes good
// payments, as the outside runs do; after a 2xx, to see what the paid content is, so that the two replies can
// be matched. That is the only payment, so each call spends at most one payment's value. Requests per run: at most
// BAD_SIGNATURE_RUN_REQUESTS under the route, one at a time (two for the check, two for the ordinary
// payment); burst 0.
//
// The judge in live-x402-09.ts gives the result by its own rules only. An outage, a reply that did not
// come, or a stopped run is could-not-verify, never a problem. The target must be a loopback address:
// both the sender and the payment step check it, with nothing sent otherwise. This module reads no
// reply content, no header and no payment of its own (only the fixed facts core keeps: a digest and a length),
// keeps no state between calls, and never throws.
import { type BadSignatureGetResult, badSignatureGet } from './bad-signature-get.js';
import {
  gotSuccess,
  judgeInvalidSignature,
  type Live09Result,
  notRun,
  type PaidReply,
  refusedCleanly,
  type WorkingPayment,
} from './live-x402-09.js';
import { type PayInput, type PayResult, payOnce } from './pay.js';
import { replyFacts } from './unpaid-get.js';

/** Requests per run under the route: two for the check, two for the ordinary payment. */
export const BAD_SIGNATURE_RUN_REQUESTS = 4;
/** Payments per run: the ordinary payment only. */
export const BAD_SIGNATURE_RUN_PAYMENTS = 1;

/** The payment step's input, plus the registry entry's version, which the caller passes in. */
export type BadSignatureRunInput = PayInput & { checkVersion: unknown };

export interface BadSignatureRun {
  invalidSignature: Live09Result;
  /** The payment step's spent value, unchanged; '0' if no payment was made; null only if the step threw. */
  spent: string | null;
  journaled: boolean;
  /** The payment step's reason code, unchanged, or this module's own refusal code. */
  reason: string | null;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/** The ordinary payment for the judge: pending if its receipt said so, else paid only if the step says paid. */
export function workingOf(r: PayResult | null): WorkingPayment {
  if (r === null) return 'not-made';
  if (r.ok && r.pending === true) return 'pending';
  return r.ok && r.outcome === 'paid' ? 'paid' : 'not-paid';
}

/** The digest and length of the reply to the ordinary payment, only if workingOf says it was paid; else null. */
export function paidReplyOf(r: PayResult | null): PaidReply | null {
  if (r === null || !r.ok || workingOf(r) !== 'paid') return null;
  const { bodySha256, bodyLength } = replyFacts(r.paidRecord);
  return { bodySha256, bodyLength };
}

/** The bad payment, then, only if it was refused cleanly or got a 2xx, one ordinary payment. Never throws. */
export async function runBadSignatureCheck(input: BadSignatureRunInput): Promise<BadSignatureRun> {
  // Every field read once, into a copy the rest of the run uses.
  let fixed: BadSignatureRunInput | null = null;
  try {
    fixed = isPlain(input) ? ({ ...input } as BadSignatureRunInput) : null;
  } catch {
    fixed = null;
  }
  const checkVersion = fixed?.checkVersion;
  const label = fixed?.settlementPath;
  // Nothing is sent when the result could not be reported against a check version.
  if (fixed === null || !isVersion(checkVersion)) {
    return {
      invalidSignature: judgeInvalidSignature({ checkVersion, settlementPath: label, bad: null, working: null }),
      spent: '0',
      journaled: false,
      reason: 'check-version-invalid',
    };
  }
  let r: PayResult | null = null;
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
    if (refusedCleanly(bad) || gotSuccess(bad)) r = await payOnce(fixed);
    const ordinary = { working: workingOf(r), paidReply: paidReplyOf(r) };
    return {
      invalidSignature: judgeInvalidSignature({ checkVersion, settlementPath: label, bad, ...ordinary }),
      spent: r === null ? '0' : r.spent,
      journaled: r === null ? false : r.journaled,
      reason: r === null ? null : r.reason,
    };
  } catch {
    // Not expected: every step above returns a value. The payment step's result, if any, is passed on.
    return {
      invalidSignature: notRun(checkVersion, label),
      spent: r === null ? null : r.spent,
      journaled: r === null ? false : r.journaled,
      reason: r === null ? null : r.reason,
    };
  }
}
