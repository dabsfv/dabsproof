// Runs the replay check X402-01 on one route. runBurst and runLateReplay each make ONE signed payment
// through payThenReplay, so each call spends one payment's value, and each uses the budget and journal
// the caller passes in; this module keeps no state between calls, so it never reuses a budget or an
// authorisation. From each copy it keeps only wave, sent, code, status and paid, and judges them with
// live-x402-01.ts. It also passes on the payment step's unavailable flag, only when true; no judge uses
// it yet.
//
// A found problem means two 2xx replies to one payment (burst), or a 2xx to a replay after a paid first
// copy (late replay). A seller outage, a payment step that refused or stopped, or a run that sent
// nothing, is could-not-verify, never a problem. "Paid" and "settled" rest on the seller's receipt, not
// on the chain. The module never throws. Nothing calls these yet.
import {
  type CopySummary,
  judgeBurst,
  judgeLateReplay,
  LIVE_SETTLEMENT_PATHS,
  type LiveNote,
  type LiveResult,
  type LiveSettlementPath,
} from './live-x402-01.js';
import { type CopyResult, type PayInput, payThenReplay, type ReplayResult } from './pay.js';

/** The payment step's input, plus the registry entry's version, which the caller passes in. */
export type ReplayRunInput = PayInput & { checkVersion: unknown };

export interface ReplayRun {
  result: LiveResult;
  /** The payment step's spent value, unchanged; '0' if no payment was made; null only if the step threw. */
  spent: string | null;
  journaled: boolean;
  /** The payment step's reason code, unchanged, or this module's own refusal code. */
  reason: string | null;
}

export type ReplayKind = 'burst' | 'late-replay';
const SUB_CHECK = { burst: 'X402-01.burst', 'late-replay': 'X402-01.late-replay' } as const;
/** The burst: ten copies at once. The late replay: one copy, then one more after a paid first copy. */
const WAVES = { burst: { first: 10, later: 0 }, 'late-replay': { first: 1, later: 1 } } as const;
const JUDGE = { burst: judgeBurst, 'late-replay': judgeLateReplay } as const;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isLabel = (v: unknown): v is LiveSettlementPath =>
  typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);

/** The payment step's flag, there only when true. */
type Flagged = { unavailable?: true };

/** The five facts the judges need, in the same order, and the flag; nothing else is read from a copy. */
export function summariseCopies(copies: readonly CopyResult[]): (CopySummary & Flagged)[] {
  return copies.map(({ wave, sent, code, status, paid, unavailable }) => ({
    wave,
    sent,
    code,
    status,
    paid,
    ...(unavailable === true ? { unavailable } : {}),
  }));
}

/** could-not-verify with a fixed note and zero counts, for a run that did not happen or sent nothing. */
function stopped(kind: ReplayKind, checkVersion: number, label: LiveSettlementPath | null, note: LiveNote): LiveResult {
  return Object.freeze({
    checkId: 'X402-01',
    checkVersion,
    subCheckId: SUB_CHECK[kind],
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: label,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note,
  });
}

/**
 * The check's result for one payment step result: a null label is input-invalid; a refusal (ok false)
 * or a run where no copy left the machine is not-run with zero counts; otherwise the judge decides.
 * spent, journaled and reason are passed on unchanged. Pure; never throws.
 */
export function judgeReplay(kind: ReplayKind, checkVersion: number, r: ReplayResult): ReplayRun {
  try {
    const passOn = { spent: r.spent, journaled: r.journaled, reason: r.reason };
    if (r.settlementPath === null) {
      return { result: JUDGE[kind]({ checkVersion, settlementPath: null, copies: [] }), ...passOn };
    }
    if (!r.ok) return { result: stopped(kind, checkVersion, r.settlementPath, 'not-run'), ...passOn };
    const copies = summariseCopies(r.copies);
    if (!copies.some((c) => c.sent))
      return { result: stopped(kind, checkVersion, r.settlementPath, 'not-run'), ...passOn };
    return { result: JUDGE[kind]({ checkVersion, settlementPath: r.settlementPath, copies }), ...passOn };
  } catch {
    return { result: stopped(kind, checkVersion, null, 'not-run'), spent: null, journaled: false, reason: null };
  }
}

/** The label from the input, only to carry it on a refusal; null if it cannot be read or is not valid. */
function labelOf(input: unknown): LiveSettlementPath | null {
  try {
    const v = isPlain(input) ? input.settlementPath : undefined;
    return isLabel(v) ? v : null;
  } catch {
    return null;
  }
}

async function runReplay(kind: ReplayKind, input: ReplayRunInput): Promise<ReplayRun> {
  let checkVersion: unknown;
  try {
    checkVersion = isPlain(input) ? input.checkVersion : undefined;
  } catch {
    checkVersion = undefined;
  }
  // No payment is made when its result could not be reported against a check version.
  if (!isVersion(checkVersion)) {
    const result = JUDGE[kind]({ checkVersion, settlementPath: labelOf(input), copies: null });
    return { result, spent: '0', journaled: false, reason: 'check-version-invalid' };
  }
  let r: ReplayResult;
  try {
    r = await payThenReplay(input, WAVES[kind]);
  } catch {
    // Not expected: the payment step never throws. Whether anything was sent is not known here.
    return {
      result: stopped(kind, checkVersion, labelOf(input), 'not-run'),
      spent: null,
      journaled: false,
      reason: null,
    };
  }
  return judgeReplay(kind, checkVersion, r);
}

/** X402-01.burst: one payment, ten copies of its header at once. */
export function runBurst(input: ReplayRunInput): Promise<ReplayRun> {
  return runReplay('burst', input);
}

/** X402-01.late-replay: one payment, one copy, then one more copy only after a paid first copy. */
export function runLateReplay(input: ReplayRunInput): Promise<ReplayRun> {
  return runReplay('late-replay', input);
}
