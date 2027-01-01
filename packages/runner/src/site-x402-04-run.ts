// The paid cache check X402-04 on an outside site, on the authorisation's first route: the check is asked for
// at the gate, then one payment goes through the payment step, then, only if it was paid, one request without
// payment goes through the gate. Nothing else is sent, and there is 1 payment.
//
// The plan's X402-04 row counts, for a run of this check alone: 4 requests to the first route (the preflight's
// one, the payment step's unpaid request for the terms, the paid request, and the request without payment
// after it); 1 to each other listed route (its preflight request); and, for a file proof, 2 requests for the
// proof file (one when the site was opened, one before the payment). The preflight and the first request for
// the proof come before this module. It sends the rest: 3 requests to the first route and 1 request for the
// proof. A payment that was not paid has no request without payment after it, so that run sends one fewer.
//
// It judges with the loopback check's own judge, from what the payment step's copy result already holds: the
// status, the body's SHA-256 and length, the cache word and, each only when true, the unavailable and pending
// flags. No header is read here, and the unpaid reply's body goes only to core's digest. The payment step reads
// whether the unpaid reply was a 402 marked unavailable, which is never a refusal. A payment that was not paid, an
// outage or anything unclear is could-not-verify with a code, never found-no-problem. Every row carries
// SITE_SETTLEMENT.
//
// Only the paid run calls this, and only the paid command reaches it.
import { bodyDigest, type RunContext } from '@dabsproof/core';
import type { JournalHandle } from './journal.js';
import {
  judgePaidHeaders,
  judgeUnpaidAfterPaid,
  type Live04Result,
  type PaidSummary,
  type UnpaidSummary,
} from './live-x402-04.js';
import { authorisationOf, checkListed, getFromSite, requestsSent, type SiteTarget } from './site-gate.js';
import { markOfUnpaid, paySite, SITE_SETTLEMENT, type SiteCopyResult } from './site-pay.js';

const CHECK = 'X402-04';

export interface SiteCacheInput {
  /** A target from the gate, after its preflight. */
  readonly target: SiteTarget;
  readonly payer: string;
  readonly home: string;
  readonly journal: JournalHandle;
  /** This payment's number in the journal. */
  readonly att: number;
  readonly ctx: RunContext;
  /** The registry entry's version, which the caller passes in. */
  readonly checkVersion: number;
}

export interface SiteCacheRun {
  readonly paidHeaders: Live04Result;
  readonly unpaidAfterPaid: Live04Result;
  /** The price that was signed, as plain digits, or null if the payment step gave none. */
  readonly value: string | null;
  /** True if a signature was made. */
  readonly signed: boolean;
  /** Our own code, the gate's or the payment step's, when something did not go as planned; otherwise null. */
  readonly reason: string | null;
}

const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/**
 * The judge's paid request, from a copy result. Our words no-store, private and no-cache are plain directives the
 * judge reads back as the same kind (no-cache also stands for a no-store with an argument: both need review).
 * other is none of them; none and unreadable give it no value to read.
 */
export function paidSummaryOf(copy: SiteCopyResult | undefined): PaidSummary {
  if (copy === undefined) return { paid: false, status: null, cacheControl: null, bodySha256: null, bodyLength: null };
  const { cache } = copy;
  return {
    paid: copy.outcome === 'paid',
    status: copy.status,
    cacheControl: cache === 'none' || cache === 'unreadable' ? null : cache,
    cacheUnreadable: cache === 'unreadable',
    bodySha256: copy.bodySha256,
    bodyLength: copy.bodyLength,
    ...(copy.unavailable === true ? { unavailable: copy.unavailable } : {}),
    ...(copy.pending === true ? { pending: copy.pending } : {}),
  };
}

/** Both rows as could-not-verify, not-run: nothing was judged. */
function notRun(checkVersion: number, reason: string, signed: boolean): SiteCacheRun {
  const row = (subCheckId: Live04Result['subCheckId']): Live04Result =>
    Object.freeze({
      checkId: CHECK,
      checkVersion,
      subCheckId,
      outcome: 'could-not-verify',
      verifiedBy: 'run',
      settlementPath: SITE_SETTLEMENT,
      counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
      note: 'not-run',
    });
  return Object.freeze({
    paidHeaders: row('X402-04.paid-headers'),
    unpaidAfterPaid: row('X402-04.unpaid-after-paid'),
    value: null,
    signed,
    reason,
  });
}

/** The one request without payment, through the gate. Sent only if the gate counted it. */
async function askUnpaid(
  target: SiteTarget,
  url: string,
  ctx: RunContext,
): Promise<{ unpaid: UnpaidSummary; code: string | null }> {
  const before = requestsSent(target);
  const reply = await getFromSite(target, url);
  if (!reply.ok) {
    const unpaid = { sent: requestsSent(target) > before, status: null, bodySha256: null, bodyLength: null };
    return { unpaid, code: reply.code };
  }
  const { sha256, length } = bodyDigest(reply.body);
  const facts = { sent: true, status: reply.status, bodySha256: sha256, bodyLength: length };
  return { unpaid: { ...facts, ...markOfUnpaid(reply, url, ctx) }, code: null };
}

/** X402-04 on the first listed route. Never throws. */
export async function runSiteCacheCheck(input: SiteCacheInput): Promise<SiteCacheRun> {
  let given: SiteCacheInput;
  try {
    // Each field is read once, so that it cannot change after it is checked.
    const { target, payer, home, journal, att, ctx, checkVersion } = input;
    given = { target, payer, home, journal, att, ctx, checkVersion };
  } catch {
    return refusedInput(undefined);
  }
  const { target, checkVersion } = given;
  // No payment is made when its result could not be reported against a check version.
  if (!isVersion(checkVersion)) return refusedInput(checkVersion);
  try {
    const listed = checkListed(target, CHECK);
    if (!listed.ok) return notRun(checkVersion, listed.code, false);
    const authorisation = authorisationOf(target);
    if ('ok' in authorisation) return notRun(checkVersion, authorisation.code, false);
    // The authorisation always lists a first route. Without one, the payment step refuses an empty address.
    const url = authorisation.routes[0]?.url ?? '';
    const { payer, home, journal, att, ctx } = given;
    const paid = await paySite({ target, url, payer, home, journal, att, ctx });
    if (!paid.ok) return notRun(checkVersion, paid.code, paid.signed);
    const copy = paid.copies[0];
    const summary = paidSummaryOf(copy);
    const after = summary.paid ? await askUnpaid(target, url, ctx) : null;
    const facts = { checkVersion, settlementPath: SITE_SETTLEMENT, paid: summary };
    return Object.freeze({
      paidHeaders: judgePaidHeaders(facts),
      unpaidAfterPaid: judgeUnpaidAfterPaid({ ...facts, unpaid: after?.unpaid }),
      value: paid.value,
      signed: true,
      reason: copy?.code ?? after?.code ?? null,
    });
  } catch {
    // Not expected: every step above returns a value.
    return notRun(checkVersion, 'run-failed', false);
  }
}

/** The judges' own refusal for input of the wrong shape: input-invalid, version 0, nothing sent. */
function refusedInput(checkVersion: unknown): SiteCacheRun {
  const refused = { checkVersion, settlementPath: SITE_SETTLEMENT, paid: null, unpaid: null };
  return Object.freeze({
    paidHeaders: judgePaidHeaders(refused),
    unpaidAfterPaid: judgeUnpaidAfterPaid(refused),
    value: null,
    signed: false,
    reason: 'check-version-invalid',
  });
}
