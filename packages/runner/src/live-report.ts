// Turns the return of each live check run into results for the live report, with no caller yet. Pure: it
// sends nothing, reads no file and never throws. It imports only core, and reads each run by field name
// (result, or the two results a run carries), so it names no live module.
//
// From each judge result it copies only the fixed fields the report shows: checkId, checkVersion,
// subCheckId, outcome, verifiedBy, settlementPath, counts and note. A run's spent value, journal flag and
// reason code are not copied: they are not part of the report. A result whose settlement label is
// missing gets the label the caller declared for the run only when its note is not-run; with input-invalid
// it stays missing. Every result is then checked against core's LiveCheckResultSchema, and also against
// the sub-checks this run can give. A result that fails is never dropped and never repaired: it goes to
// rejects, which the report shows as results that could not be read.
import { LIVE_SETTLEMENT_LABELS, type LiveCheckResult, LiveCheckResultSchema } from '@dabsproof/core';

export interface LiveReportPart {
  /** The results that passed, each frozen. */
  results: readonly LiveCheckResult[];
  /** Everything that could not be turned into a result, exactly as it was given. */
  rejects: readonly unknown[];
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLabel = (v: unknown): v is LiveCheckResult['settlementPath'] =>
  typeof v === 'string' && (LIVE_SETTLEMENT_LABELS as readonly string[]).includes(v);
const part = (results: LiveCheckResult[], rejects: unknown[]): LiveReportPart =>
  Object.freeze({ results: Object.freeze(results), rejects: Object.freeze(rejects) });

/** One judge result: copied field by field, the label filled for not-run only, then checked. Null if it fails. */
function convertOne(value: unknown, declared: unknown, subCheckIds: readonly string[]): LiveCheckResult | null {
  try {
    if (!isPlain(value)) return null;
    const r = { ...value };
    const counts = isPlain(r.counts) ? { ...r.counts } : r.counts;
    const fill = r.settlementPath === null && r.note === 'not-run';
    if (fill && !isLabel(declared)) return null;
    const copy = {
      checkId: r.checkId,
      checkVersion: r.checkVersion,
      subCheckId: r.subCheckId,
      outcome: r.outcome,
      verifiedBy: r.verifiedBy,
      settlementPath: fill ? declared : r.settlementPath,
      counts,
      note: r.note,
    };
    const parsed = LiveCheckResultSchema.safeParse(copy);
    if (!parsed.success || !subCheckIds.includes(parsed.data.subCheckId)) return null;
    return Object.freeze({ ...parsed.data, counts: Object.freeze({ ...parsed.data.counts }) });
  } catch {
    return null;
  }
}

/** Reads the named fields of a run and converts each; a run that cannot be read is one reject. */
function convertRun(
  run: unknown,
  declared: unknown,
  fields: readonly string[],
  subCheckIds: readonly string[],
): LiveReportPart {
  try {
    if (!isPlain(run)) return part([], [run]);
    const fixed = { ...run };
    const results: LiveCheckResult[] = [];
    const rejects: unknown[] = [];
    for (const field of fields) {
      const value = fixed[field];
      const converted = convertOne(value, declared, subCheckIds);
      if (converted === null) rejects.push(value);
      else results.push(converted);
    }
    return part(results, rejects);
  } catch {
    return part([], [run]);
  }
}

/** X402-01: the burst run and the late-replay run each carry one result. */
export const fromReplayRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(run, declared, ['result'], ['X402-01.burst', 'X402-01.late-replay']);

/** X402-02: the balance race carries one result. */
export const fromBalanceRaceRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(run, declared, ['result'], ['X402-02.balance-race']);

/** X402-03: the query-variant run carries one result. */
export const fromQueryRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(run, declared, ['result'], ['X402-03.query-variants']);

/** X402-03: the cross-route run carries one result. */
export const fromCrossRouteRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(run, declared, ['result'], ['X402-03.cross-route']);

/** X402-03 on an outside site: the cross-route result, and the query-variants part that cannot run there. */
export const fromSiteRouteRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(run, declared, ['crossRoute', 'queryVariants'], ['X402-03.cross-route', 'X402-03.query-variants']);

/** X402-04: the cache run carries two results, the paid reply's and the one sent after it without payment. */
export const fromCacheRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(run, declared, ['paidHeaders', 'unpaidAfterPaid'], ['X402-04.paid-headers', 'X402-04.unpaid-after-paid']);

/** X402-06: the facilitator run carries two results, one per stand-in mode group. */
export const fromFacilitatorRun = (run: unknown, declared: unknown): LiveReportPart =>
  convertRun(
    run,
    declared,
    ['alwaysValid', 'facilitatorError'],
    ['X402-06.standin-always-valid', 'X402-06.facilitator-error'],
  );
