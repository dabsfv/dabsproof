// The results of the outside paid checks, as their run modules give them, shaped for the live report and the
// evidence bundle. Pure: it sends nothing, reads no file, calls no run module and never throws. It names no run
// module: it reads each run by field name, through the loopback report's own converters, so every row it keeps
// has passed core's LiveCheckResultSchema, whose fields are all fixed codes, numbers or registry IDs. A run or
// row that cannot be read is counted, never kept, so nothing else a run holds can reach the bundle or the report.
// A row with any field besides the eight a result has is refused whole, never trimmed.
//
// A check that was not run gets one left-out row for each of its live parts. X402-01 runs one part only, the
// burst or the late replay. The other part gets one row with the note other-part-ran only when the part that
// ran has a judged result. If that part came back not-run or input-invalid (a gate refusal, a burst that was
// not allowed, a check that was not listed, nothing sent) or its row could not be read, neither part ran, and
// the other part gets a left-out row instead. Every row must carry SITE_SETTLEMENT; one that does not is counted
// as unreadable.
//
// The payments are the signatures each run made, and the prices the payment step gave back, added up. If any
// run's cannot be read, or a run made more than the plan allows for its check, they are not known (null): they
// are never guessed.
//
// Nothing calls this yet, and it is not built.
import { type LiveCheckResult, LiveCheckResultSchema } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { fromCacheRun, fromReplayRun, fromSiteRouteRun, type LiveReportPart } from './live-report.js';
import { SITE_CHECKS, type SiteCheck } from './site-authorisation.js';
import { SITE_SETTLEMENT } from './site-pay.js';

/** The plan's payments for each check, at most. */
const MOST: Readonly<Record<SiteCheck, number>> = Object.freeze({ 'X402-01': 2, 'X402-03': 4, 'X402-04': 1 });
const DIGITS = /^(?:0|[1-9][0-9]*)$/;
const NO_COUNTS = Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
const BURST = 'X402-01.burst';
const LATE = 'X402-01.late-replay';
/** Notes on a row whose part was never judged: nothing was sent for it. */
const NOT_JUDGED: readonly (string | null)[] = ['not-run', 'input-invalid'];

export interface SiteRuns {
  /** X402-01's run, if it ran, and which part it ran. */
  readonly replay?: { readonly run: unknown; readonly burst: boolean };
  /** X402-03's run, if it ran. */
  readonly route?: unknown;
  /** X402-04's run, if it ran. */
  readonly cache?: unknown;
}

export interface SiteResults {
  /** For the live report: every row, in check order. */
  readonly results: readonly LiveCheckResult[];
  /** For the bundle: the same rows, by check, with the check's version. */
  readonly checks: readonly {
    readonly id: SiteCheck;
    readonly version: number;
    readonly rows: readonly LiveCheckResult[];
  }[];
  /** Runs and rows that could not be read: counted only, never kept. */
  readonly unreadable: number;
  /** The signatures made and the prices signed, added up, as plain digits; null if not known. */
  readonly payments: { readonly count: number; readonly spent: string } | null;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The eight fields a result row may have. A row with any other field is refused whole, never trimmed. */
const ROW_FIELDS: readonly string[] = [
  'checkId',
  'checkVersion',
  'subCheckId',
  'outcome',
  'verifiedBy',
  'settlementPath',
  'counts',
  'note',
];
const onlyRowFields = (v: unknown): boolean => isPlain(v) && Object.keys(v).every((k) => ROW_FIELDS.includes(k));

/** The run, with any row that has another field replaced by null, which the converter refuses and counts. */
function strict(run: unknown, fields: readonly string[]): unknown {
  if (!isPlain(run)) return run;
  const copy: Record<string, unknown> = { ...run };
  for (const f of fields) if (!onlyRowFields(copy[f])) copy[f] = null;
  return copy;
}

/** Rows for parts that were not tried: every live part of the check, or only the one named. */
function untried(id: SiteCheck, note: 'left-out' | 'other-part-ran', only?: string) {
  const rows: LiveCheckResult[] = [];
  let bad = 0;
  const entry = getCheck(id);
  const version = entry !== undefined && 'version' in entry ? entry.version : 0;
  for (const sub of entry !== undefined && 'subChecks' in entry ? entry.subChecks : []) {
    if (sub.kind === 'static' || (only !== undefined && sub.id !== only)) continue;
    const row = {
      checkId: id,
      checkVersion: version,
      subCheckId: sub.id,
      outcome: 'could-not-verify',
      verifiedBy: 'run',
      settlementPath: SITE_SETTLEMENT,
      counts: NO_COUNTS,
      note,
    };
    const parsed = LiveCheckResultSchema.safeParse(row);
    if (parsed.success) rows.push(Object.freeze({ ...parsed.data, counts: Object.freeze({ ...parsed.data.counts }) }));
    else bad += 1;
  }
  return { rows, bad };
}

/** One run's signatures and prices. many: a count and a list of prices; otherwise true or false and one price. */
function paymentsOf(run: unknown, many: boolean, most: number): { count: number; spent: bigint } | null {
  try {
    if (!isPlain(run)) return null;
    const { signed, values, value } = run;
    if (many) {
      if (typeof signed !== 'number' || !Number.isSafeInteger(signed) || signed < 0 || signed > most) return null;
      if (!Array.isArray(values) || !values.every((v) => typeof v === 'string' && DIGITS.test(v))) return null;
      return { count: signed, spent: values.reduce((sum: bigint, v: string) => sum + BigInt(v), 0n) };
    }
    if (typeof signed !== 'boolean') return null;
    if (value !== null && !(typeof value === 'string' && DIGITS.test(value))) return null;
    return { count: signed ? 1 : 0, spent: value === null ? 0n : BigInt(value) };
  } catch {
    return null;
  }
}

/** The rows and payments of the outside paid checks that ran, and left-out rows for the rest. Never throws. */
export function collectSiteResults(runs: SiteRuns): SiteResults {
  const byCheck = new Map<SiteCheck, LiveCheckResult[]>(SITE_CHECKS.map((id) => [id, []]));
  let unreadable = 0;
  let count = 0;
  let spent = 0n;
  let known = true;
  const keep = (id: SiteCheck, rows: readonly LiveCheckResult[]) => {
    for (const r of rows) {
      if (r.checkId === id && r.settlementPath === SITE_SETTLEMENT) byCheck.get(id)?.push(r);
      else unreadable += 1;
    }
  };
  const take = (id: SiteCheck, part: LiveReportPart) => {
    keep(id, part.results);
    unreadable += part.rejects.length;
  };
  const add = (made: { rows: LiveCheckResult[]; bad: number }, id: SiteCheck) => {
    keep(id, made.rows);
    unreadable += made.bad;
  };
  const pay = (run: unknown, many: boolean, id: SiteCheck) => {
    const p = paymentsOf(run, many, MOST[id]);
    if (p === null) known = false;
    else {
      count += p.count;
      spent += p.spent;
    }
  };
  try {
    const { replay, route, cache } = runs;
    if (replay === undefined) add(untried('X402-01', 'left-out'), 'X402-01');
    else {
      const ran = replay.burst === true ? BURST : LATE;
      const other = ran === BURST ? LATE : BURST;
      take('X402-01', fromReplayRun(strict(replay.run, ['result']), SITE_SETTLEMENT));
      // The other part "ran instead" only if this part has a judged result; otherwise neither part ran.
      const row = byCheck.get('X402-01')?.find((r) => r.subCheckId === ran);
      const judged = row !== undefined && !NOT_JUDGED.includes(row.note);
      add(untried('X402-01', judged ? 'other-part-ran' : 'left-out', other), 'X402-01');
      pay(replay.run, true, 'X402-01');
    }
    if (route === undefined) add(untried('X402-03', 'left-out'), 'X402-03');
    else {
      take('X402-03', fromSiteRouteRun(strict(route, ['crossRoute', 'queryVariants']), SITE_SETTLEMENT));
      pay(route, true, 'X402-03');
    }
    if (cache === undefined) add(untried('X402-04', 'left-out'), 'X402-04');
    else {
      take('X402-04', fromCacheRun(strict(cache, ['paidHeaders', 'unpaidAfterPaid']), SITE_SETTLEMENT));
      pay(cache, false, 'X402-04');
    }
  } catch {
    unreadable += 1;
    known = false;
  }
  const checks = SITE_CHECKS.map((id) => {
    const entry = getCheck(id);
    const version = entry !== undefined && 'version' in entry ? entry.version : 0;
    return Object.freeze({ id, version, rows: Object.freeze([...(byCheck.get(id) ?? [])]) });
  });
  return Object.freeze({
    results: Object.freeze(checks.flatMap((c) => c.rows)),
    checks: Object.freeze(checks),
    unreadable,
    payments: known ? Object.freeze({ count, spent: spent.toString(10) }) : null,
  });
}
