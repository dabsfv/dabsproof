// The paid route check X402-03 on an outside site, on the authorisation's first two routes. Only its
// cross-route part runs. The query-variants part cannot run on an outside site, so its row always says so
// (could-not-verify, outside-no-query) and nothing is sent for it.
//
// Before anything is sent, the gate is asked whether X402-03 is listed, the authorisation must list two
// routes, and the two routes' lowest prices must be known from a finished preflight. With no finished
// preflight the prices are not known: the row is could-not-verify, not-run, and nothing is sent. If the
// lowest prices differ, a refusal at the second route would say nothing, so the check is not applicable:
// nothing is sent and no payment is made.
//
// Then, in order, each only if the one before it was paid: (a) a payment to the first route; (b) a second
// payment to the first route; and (c) a payment signed for the first route and sent to the second. The judge
// is then asked once. Only if it gives found-no-problem (the second route refused (c) with a 402, and nothing
// before that was unclear) is (d) sent: an ordinary payment to the second route. That verdict stays only if
// (d) is paid; otherwise the refusal could have been an outage, and the row says working-payment-failed, or
// settlement-pending if (d)'s receipt said its settlement was still pending, or facilitator-unavailable if (d)'s
// 402 was marked. That is the only change made to the judge's verdict. Nothing is retried, so there are 4 payments
// at most.
//
// The plan's X402-03 row counts, for a run of this check alone: 6 requests to the first route (the
// preflight's one, then for (a) and (b) each a request for the terms and the paid request, then for (c) the
// request for the terms); 4 to the second route (the preflight's one, the copy of (c), then for (d) a request
// for the terms and the paid request); and, for a file proof, 5 requests for the proof file (one when the site
// was opened, one before each payment). The preflight and the first request for the proof come before this
// module.
//
// The payments use the journal numbers att to att + 3. The caller must pass four numbers that no other
// payment of the run uses: the journal refuses a number that is used again, and the payment is then not made.
//
// It judges with the loopback check's own cross-route judge, from the copy results' status, paid outcome, body
// digest and, each only when true, the payment step's unavailable and pending flags. A 402 marked unavailable is
// never a refusal. No header is read here. A payment that was not paid, an outage or anything unclear is
// could-not-verify with a code, never found-no-problem; found-a-problem comes only from the judge. Every row
// carries SITE_SETTLEMENT.
//
// Only the paid run calls this, and only the paid command reaches it.
import type { LiveCheckResult, RunContext } from '@dabsproof/core';
import type { JournalHandle } from './journal.js';
import type { PaidCopySummary } from './live-x402-03.js';
import { type CrossSummary, judgeCrossRoute } from './live-x402-03-cross.js';
import { authorisationOf, checkListed, requestsSent, type SiteTarget } from './site-gate.js';
import { paySite, SITE_SETTLEMENT, type SitePayResult } from './site-pay.js';
import { notApplicable } from './site-plan.js';
import { lowestPricesOf } from './site-preflight.js';

const CHECK = 'X402-03';
const CROSS = 'X402-03.cross-route';
const QUERY = 'X402-03.query-variants';
const NO_COUNTS = Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
const NOT_PAID: PaidCopySummary = { paid: false, status: null, bodySha256: null, bodyLength: null };

export interface SiteRouteInput {
  /** A target from the gate, after its preflight. */
  readonly target: SiteTarget;
  readonly payer: string;
  readonly home: string;
  readonly journal: JournalHandle;
  /** The journal number of the first payment. The four payments use att to att + 3, which must be free. */
  readonly att: number;
  readonly ctx: RunContext;
  /** The registry entry's version, which the caller passes in. */
  readonly checkVersion: number;
}

export interface SiteRouteRun {
  /** X402-03.cross-route. */
  readonly crossRoute: LiveCheckResult;
  /** X402-03.query-variants: never run on an outside site. */
  readonly queryVariants: LiveCheckResult;
  /** The prices signed, as plain digits, one for each payment the payment step made. */
  readonly values: readonly string[];
  /** The number of signatures made. */
  readonly signed: number;
  /** The first code given, ours, the gate's or the payment step's; null if there was none. */
  readonly reason: string | null;
}

const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

function row(
  checkVersion: number,
  subCheckId: string,
  outcome: LiveCheckResult['outcome'],
  note: LiveCheckResult['note'],
): LiveCheckResult {
  return Object.freeze({
    checkId: CHECK,
    checkVersion,
    subCheckId,
    outcome,
    verifiedBy: 'run',
    settlementPath: SITE_SETTLEMENT,
    counts: NO_COUNTS,
    note,
  });
}
const queryLeftOut = (v: number) => row(v, QUERY, 'could-not-verify', 'outside-no-query');
const notRun = (v: number) => row(v, CROSS, 'could-not-verify', 'not-run');

/** A run that judged nothing: the cross row as given, and the query row left out. */
function without(crossRoute: LiveCheckResult, reason: string, values: readonly string[] = [], signed = 0) {
  return Object.freeze({
    crossRoute,
    queryVariants: queryLeftOut(crossRoute.checkVersion),
    values: Object.freeze([...values]),
    signed,
    reason,
  });
}

/** The judge's baseline or control, from one payment's copy result. */
export function paidOf(r: SitePayResult): PaidCopySummary {
  const copy = r.ok ? r.copies[0] : undefined;
  if (copy === undefined) return NOT_PAID;
  return {
    paid: copy.outcome === 'paid',
    status: copy.status,
    bodySha256: copy.bodySha256,
    bodyLength: copy.bodyLength,
    ...(copy.unavailable === true ? { unavailable: copy.unavailable } : {}),
    ...(copy.pending === true ? { pending: copy.pending } : {}),
  };
}

/** The judge's cross send. sent: whether the gate counted a request to the second route for it. */
export function crossOf(r: SitePayResult, sent: boolean): CrossSummary {
  const copy = r.ok ? r.copies[0] : undefined;
  return {
    sent,
    status: copy?.status ?? null,
    paid: copy?.outcome === 'paid',
    bodySha256: copy?.bodySha256 ?? null,
    bodyLength: copy?.bodyLength ?? null,
    ...(copy?.unavailable === true ? { unavailable: copy.unavailable } : {}),
    ...(copy?.pending === true ? { pending: copy.pending } : {}),
  };
}

/** X402-03 on the first two listed routes. Never throws. */
export async function runSiteRouteCheck(input: SiteRouteInput): Promise<SiteRouteRun> {
  let given: SiteRouteInput;
  try {
    // Each field is read once, so that it cannot change after it is checked.
    const { target, payer, home, journal, att, ctx, checkVersion } = input;
    given = { target, payer, home, journal, att, ctx, checkVersion };
  } catch {
    return refusedInput(undefined);
  }
  const { target, checkVersion: v, att } = given;
  // No payment is made when its result could not be reported against a check version.
  if (!isVersion(v)) return refusedInput(v);
  const values: string[] = [];
  const reasons: (string | null)[] = [];
  let signed = 0;
  try {
    const listed = checkListed(target, CHECK);
    if (!listed.ok) return without(notRun(v), listed.code);
    const authorisation = authorisationOf(target);
    if ('ok' in authorisation) return without(notRun(v), authorisation.code);
    const [first, second] = authorisation.routes;
    if (first === undefined || second === undefined) return without(notRun(v), 'check-needs-two-routes');
    // Nothing is sent before this. Unknown prices are not a reason to call the check not applicable.
    const lowest = lowestPricesOf(target);
    if (lowest === null) return without(notRun(v), 'prices-unknown');
    if (notApplicable({ checks: [CHECK], burst: false }, lowest).length > 0) {
      return without(row(v, CROSS, 'not-applicable', null), 'prices-differ');
    }

    const { payer, home, journal, ctx } = given;
    const pay = async (url: string, n: number, sends?: { url: string; first: 1; later: 0 }) => {
      const r = await paySite({ target, url, payer, home, journal, att: att + n, ctx, ...(sends ? { sends } : {}) });
      if (r.ok) values.push(r.value);
      if (r.ok || r.signed) signed += 1;
      reasons.push(r.ok ? (r.copies[0]?.code ?? null) : r.code);
      return r;
    };
    const baseline = paidOf(await pay(first.url, 0));
    let control = NOT_PAID;
    let cross: CrossSummary | null = null;
    if (baseline.paid) {
      control = paidOf(await pay(first.url, 1));
      if (control.paid) {
        const before = requestsSent(target, second.path);
        const c = await pay(first.url, 2, { url: second.url, first: 1, later: 0 });
        cross = crossOf(c, requestsSent(target, second.path) > before);
      }
    }
    // One verdict, used both to decide on (d) and for the row.
    const judged = judgeCrossRoute({ checkVersion: v, settlementPath: SITE_SETTLEMENT, baseline, control, cross });
    let crossRoute: LiveCheckResult = judged;
    // Only this verdict rests on the working payment: an outage can look like a refusal.
    if (judged.outcome === 'found-no-problem') {
      const working = paidOf(await pay(second.url, 3));
      // A pending payment is not a failed one, and not a paid one. A marked one is not a plain refusal.
      const failed = working.unavailable === true ? 'facilitator-unavailable' : 'working-payment-failed';
      const note = working.pending === true ? 'settlement-pending' : failed;
      if (!working.paid) crossRoute = Object.freeze({ ...judged, outcome: 'could-not-verify', note });
    }
    return Object.freeze({
      crossRoute,
      queryVariants: queryLeftOut(v),
      values: Object.freeze(values),
      signed,
      reason: reasons.find((r) => r !== null) ?? null,
    });
  } catch {
    // Not expected: every step above returns a value. What is known so far is passed on.
    return without(notRun(v), 'run-failed', values, signed);
  }
}

/** Input of the wrong shape: both rows input-invalid, version 0, nothing sent. */
function refusedInput(checkVersion: unknown): SiteRouteRun {
  const refused = { checkVersion, settlementPath: SITE_SETTLEMENT, baseline: null, control: null, cross: null };
  return Object.freeze({
    crossRoute: judgeCrossRoute(refused),
    queryVariants: row(0, QUERY, 'could-not-verify', 'input-invalid'),
    values: Object.freeze([]),
    signed: 0,
    reason: 'check-version-invalid',
  });
}
