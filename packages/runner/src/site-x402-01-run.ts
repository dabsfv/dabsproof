// The paid replay check X402-01 on an outside site, on the authorisation's first route. It runs one of its two
// parts: the late replay, or, only when the caller asks for it, the burst instead. Never both.
//
// Late replay: one payment, sent once, then the same payment sent once more after its first reply came back
// paid. Burst: one payment sent as ten copies at the same moment. Then the judge is asked once. Only if it gives
// found-no-problem is an ordinary payment made to the same route, to show the site still takes payments; if that
// one is not paid, the refusals could have been an outage, and the row says working-payment-failed, or
// settlement-pending if its receipt said its settlement was still pending, or facilitator-unavailable if its 402
// was marked. That is the only change made to the judge's verdict. Nothing is retried, so there are 2 payments at
// most.
//
// A burst runs only if the authorisation has both burstAllowed and facilitatorPermission. Ten copies at once
// mean extra calls to the facilitator the seller uses, so a burst on an outside site needs that operator's
// written yes, which facilitatorPermission records. Without both, a burst is refused and nothing is sent.
//
// The plan's rows for X402-01 alone. Without a burst: 6 requests to the first route (the preflight's one; for
// the replayed payment a request for the terms, the paid request and the later copy; for the ordinary payment a
// request for the terms and the paid request), 1 to each other listed route (its preflight request), and for a
// file proof 3 requests for the proof file (one when the site was opened, one before each payment). With a
// burst: 14 to the first route, as the ten copies take the place of the paid request and the later copy. The
// preflight and the first request for the proof come before this module.
//
// The payments use the journal numbers att and att + 1. The caller must pass numbers that no other payment of
// the run uses: the journal refuses a number that is used again, and the payment is then not made.
//
// It judges with the loopback check's own judges, from each copy's wave, whether the gate counted it, its
// status, its code, whether it was paid and, each only when true, the payment step's unavailable and pending flags.
// A 402 marked unavailable is never a refusal. No header is read and no body is kept. A payment that was not paid,
// an outage or anything unclear is could-not-verify with a code, never found-no-problem; found-a-problem comes only
// from the judge. Every row carries SITE_SETTLEMENT.
//
// Only the paid run calls this, and only the paid command reaches it.
import type { LiveCheckResult, RunContext } from '@dabsproof/core';
import type { JournalHandle } from './journal.js';
import { type CopySummary, judgeBurst, judgeLateReplay } from './live-x402-01.js';
import { authorisationOf, checkListed, requestsSent, type SiteTarget } from './site-gate.js';
import { paySite, SITE_SETTLEMENT, type SiteCopyResult, type SitePayResult } from './site-pay.js';

const CHECK = 'X402-01';
const BURST = 'X402-01.burst';
const LATE = 'X402-01.late-replay';
const NO_COUNTS = Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
/** The burst: ten copies at once. The late replay: one copy, then one more after a paid first copy. */
const WAVES = { burst: { first: 10, later: 0 }, late: { first: 1, later: 1 } } as const;

export interface SiteReplayInput {
  /** A target from the gate, after its preflight. */
  readonly target: SiteTarget;
  readonly payer: string;
  readonly home: string;
  readonly journal: JournalHandle;
  /** The journal number of the first payment. The two payments use att and att + 1, which must be free. */
  readonly att: number;
  readonly ctx: RunContext;
  /** The registry entry's version, which the caller passes in. */
  readonly checkVersion: number;
  /** True for the burst instead of the late replay. */
  readonly burst: boolean;
}

export interface SiteReplayRun {
  /** X402-01.burst or X402-01.late-replay, whichever ran. */
  readonly result: LiveCheckResult;
  /** The prices signed, as plain digits, one for each payment the payment step made. */
  readonly values: readonly string[];
  /** The number of signatures made. */
  readonly signed: number;
  /** The first code given, ours, the gate's or the payment step's; null if there was none. */
  readonly reason: string | null;
}

const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/**
 * The judges' copies, from the payment step's copy results. wave: the first `first` are the first wave, any
 * after them the later one. sent: a copy with a status was sent; of those without one, only as many as the gate
 * counted.
 */
export function copiesOf(copies: readonly SiteCopyResult[], first: number, counted: number): CopySummary[] {
  let uncounted = counted - copies.filter((c) => c.status !== null).length;
  return copies.map((c, i) => {
    let sent = c.status !== null;
    if (!sent && uncounted > 0) {
      sent = true;
      uncounted -= 1;
    }
    return {
      wave: i < first ? 'first' : 'later',
      sent,
      code: c.code,
      status: c.status,
      paid: c.outcome === 'paid',
      ...(c.unavailable === true ? { unavailable: c.unavailable } : {}),
      ...(c.pending === true ? { pending: c.pending } : {}),
    };
  });
}

const paidOf = (r: SitePayResult): boolean => r.ok && r.copies[0]?.outcome === 'paid';
/** The note when the ordinary payment was not paid: a pending one, or a marked one, is not a plain refusal. */
const workingNote = (r: SitePayResult) => {
  const copy = r.ok ? r.copies[0] : undefined;
  if (copy?.pending === true) return 'settlement-pending';
  return copy?.unavailable === true ? 'facilitator-unavailable' : 'working-payment-failed';
};

/** could-not-verify, not-run, with zero counts: nothing was judged. */
function notRun(v: number, sub: string, reason: string, values: readonly string[] = [], signed = 0): SiteReplayRun {
  const result: LiveCheckResult = Object.freeze({
    checkId: CHECK,
    checkVersion: v,
    subCheckId: sub,
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: SITE_SETTLEMENT,
    counts: NO_COUNTS,
    note: 'not-run',
  });
  return Object.freeze({ result, values: Object.freeze([...values]), signed, reason });
}

/** X402-01 on the first listed route: the late replay, or the burst instead. Never throws. */
export async function runSiteReplayCheck(input: SiteReplayInput): Promise<SiteReplayRun> {
  let given: SiteReplayInput;
  try {
    // Each field is read once, so that it cannot change after it is checked.
    const { target, payer, home, journal, att, ctx, checkVersion, burst } = input;
    given = { target, payer, home, journal, att, ctx, checkVersion, burst };
  } catch {
    return refusedInput(undefined, LATE);
  }
  const { target, checkVersion: v, att, burst } = given;
  const sub = burst === true ? BURST : LATE;
  // No payment is made when its result could not be reported against a check version, or the part is unclear.
  if (!isVersion(v) || typeof burst !== 'boolean') return refusedInput(v, sub);
  const values: string[] = [];
  const reasons: (string | null)[] = [];
  let signed = 0;
  try {
    const listed = checkListed(target, CHECK);
    if (!listed.ok) return notRun(v, sub, listed.code);
    const authorisation = authorisationOf(target);
    if ('ok' in authorisation) return notRun(v, sub, authorisation.code);
    const route = authorisation.routes[0];
    if (route === undefined) return notRun(v, sub, 'route-count-invalid');
    // The gate's own view of the authorisation. Without both, a burst is refused before anything is sent.
    if (burst && !(authorisation.burstAllowed && authorisation.facilitatorPermission)) {
      return notRun(v, sub, 'plan-burst');
    }

    const { payer, home, journal, ctx } = given;
    const pay = async (n: number, sends?: { url: string; first: number; later: 0 | 1 }) => {
      const r = await paySite({
        target,
        url: route.url,
        payer,
        home,
        journal,
        att: att + n,
        ctx,
        ...(sends ? { sends } : {}),
      });
      if (r.ok) values.push(r.value);
      if (r.ok || r.signed) signed += 1;
      reasons.push(r.ok ? (r.copies.find((c) => c.code !== null)?.code ?? null) : r.code);
      return r;
    };
    const waves = burst ? WAVES.burst : WAVES.late;
    const before = requestsSent(target, route.path);
    const replayed = await pay(0, { url: route.url, ...waves });
    if (!replayed.ok) return notRun(v, sub, replayed.code, values, signed);
    // The payment step's request for the terms is counted too, and is not a copy.
    const counted = requestsSent(target, route.path) - before - 1;
    const copies = copiesOf(replayed.copies, waves.first, counted);
    const reason = () => reasons.find((r) => r !== null) ?? null;
    if (!copies.some((c) => c.sent)) return notRun(v, sub, reason() ?? 'not-sent', values, signed);
    // One verdict, used both to decide on the ordinary payment and for the row.
    const judge = burst ? judgeBurst : judgeLateReplay;
    const judged = judge({ checkVersion: v, settlementPath: SITE_SETTLEMENT, copies });
    let result: LiveCheckResult = judged;
    // Only this verdict rests on the working payment: an outage can look like a refusal.
    if (judged.outcome === 'found-no-problem') {
      const working = await pay(1);
      if (!paidOf(working)) {
        result = Object.freeze({ ...judged, outcome: 'could-not-verify', note: workingNote(working) });
      }
    }
    return Object.freeze({ result, values: Object.freeze(values), signed, reason: reason() });
  } catch {
    // Not expected: every step above returns a value. What is known so far is passed on.
    return notRun(v, sub, 'run-failed', values, signed);
  }
}

/** Input of the wrong shape: the judge's own input-invalid, version 0, nothing sent. */
function refusedInput(checkVersion: unknown, sub: string): SiteReplayRun {
  const judge = sub === BURST ? judgeBurst : judgeLateReplay;
  const result = judge({ checkVersion, settlementPath: SITE_SETTLEMENT, copies: null });
  return Object.freeze({ result, values: Object.freeze([]), signed: 0, reason: 'check-version-invalid' });
}
