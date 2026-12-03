// Runs the live checks one after another, each as its own run with its own request budget, with no caller
// yet. It imports no check module, no converter module and no payment code: the caller passes each check in
// as an entry, with a start function that runs the check and gives back one or more pairs { run, convert },
// where convert (one of the report converters) turns that run into report results. Each run is converted
// with its own convert, so a check with two kinds of run (X402-03) needs no shared one. It never throws.
//
// For each entry, in the given order and never two at once: a fresh RequestBudget is made from the check's
// registry budget, held to at most 20 requests per route and 10 at a time, and handed to start in its
// context. The caller never supplies a budget, so no two checks can be given the same one; paid budgets,
// journal handles and run ids are made by the caller inside start. If start throws or rejects, that entry
// gives one reject (the check id and the stage, never the error itself) and no result. A pair that is not a
// pair, whose convert is missing or not a function, or whose convert throws, gives one reject with the stage
// convert; the entry's other pairs and the later entries still run. Nothing is made up.
//
// counted is the number of slots the budgets granted: an upper bound on the requests that left the
// machine, as the payment step takes a shared slot before it checks the paid budget, so a payment refused
// there is counted but not sent. Each entry's count is read after it finishes and again at the end; if an
// earlier budget moved while a later entry ran (a caller that kept a budget from one start for another),
// the later entry also gives a reject, and the final counts are the ones reported.
import type { LiveCheckResult } from '@dabsproof/core';
import { type BudgetLimits, budgetFor, clampLimits, RequestBudget } from './budget.js';

/** What a report converter gives back for one run: results that passed, and everything else as given. */
export interface ConvertedRun {
  results: readonly LiveCheckResult[];
  rejects: readonly unknown[];
}

export interface LiveRunContext {
  readonly checkId: string;
  /** This entry's own budget; a new object for every entry. */
  readonly budget: RequestBudget;
}

/** One run and the converter that turns it into report results. */
export interface LiveRunPair {
  run: unknown;
  /** Called as convert(run, declaredLabel), with the entry's declared label. */
  convert: (run: unknown, declaredLabel: unknown) => ConvertedRun;
}

export interface LiveRunEntry {
  checkId: string;
  /** The settlement label the caller declares for this check's runs. */
  declaredLabel: unknown;
  /** Runs the check; gives back one pair, or an array of pairs. */
  start: (ctx: LiveRunContext) => Promise<LiveRunPair | readonly LiveRunPair[]>;
}

export interface LiveRunAllOptions {
  /** Where each check's limits come from; the registry by default. Always held to 20 and 10. */
  limitsFor?: (checkId: string) => { ok: true; limits: BudgetLimits } | { ok: false; code: string };
}

export interface LiveRunAll {
  results: readonly LiveCheckResult[];
  rejects: readonly unknown[];
  requests: {
    perCheck: readonly { checkId: string; counted: number }[];
    /** The slots granted by all the budgets together. */
    counted: number;
  };
}

/** What a reject holds when an entry, not a result, could not be used: never an error or its text. */
type EntryReject = { checkId: string | null; stage: 'entry' | 'no-budget' | 'start' | 'convert' | 'budget-reused' };

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const reject = (checkId: string | null, stage: EntryReject['stage']): EntryReject => Object.freeze({ checkId, stage });

function finish(
  results: LiveCheckResult[],
  rejects: unknown[],
  perCheck: { checkId: string; counted: number }[],
): LiveRunAll {
  const counted = perCheck.reduce((n, p) => n + p.counted, 0);
  return Object.freeze({
    results: Object.freeze(results),
    rejects: Object.freeze(rejects),
    requests: Object.freeze({
      perCheck: Object.freeze(perCheck.map((p) => Object.freeze({ ...p }))),
      counted,
    }),
  });
}

/** Runs each entry in turn; never throws. */
export async function runLiveChecks(entries: unknown, options?: LiveRunAllOptions): Promise<LiveRunAll> {
  const results: LiveCheckResult[] = [];
  const rejects: unknown[] = [];
  const ran: { checkId: string; budget: RequestBudget; counted: number }[] = [];
  try {
    if (!Array.isArray(entries)) return finish([], [entries], []);
    const list = Array.from(entries as unknown[]);
    const limitsFor = typeof options?.limitsFor === 'function' ? options.limitsFor : budgetFor;
    for (const item of list) {
      let checkId: string | null = null;
      try {
        if (!isPlain(item)) {
          rejects.push(reject(null, 'entry'));
          continue;
        }
        const entry = { ...item };
        const { start, declaredLabel } = entry;
        if (typeof entry.checkId !== 'string' || typeof start !== 'function') {
          rejects.push(reject(typeof entry.checkId === 'string' ? entry.checkId : null, 'entry'));
          continue;
        }
        checkId = entry.checkId;
        const limits = limitsFor(checkId);
        if (!isPlain(limits) || limits.ok !== true) {
          rejects.push(reject(checkId, 'no-budget'));
          continue;
        }
        // A fresh budget for this entry alone, held to the hard ceilings.
        const budget = new RequestBudget(clampLimits(limits.limits as BudgetLimits));
        const before = ran.map((r) => r.budget.sent());
        ran.push({ checkId, budget, counted: 0 });
        const ctx: LiveRunContext = Object.freeze({ checkId, budget });
        let output: unknown;
        let started = true;
        try {
          output = await (start as LiveRunEntry['start'])(ctx);
        } catch {
          started = false;
          rejects.push(reject(checkId, 'start'));
        }
        const mine = ran[ran.length - 1];
        if (mine) mine.counted = budget.sent();
        // An earlier budget that moved while this entry ran was kept and reused by the caller.
        if (ran.slice(0, -1).some((r, i) => r.budget.sent() !== before[i]))
          rejects.push(reject(checkId, 'budget-reused'));
        if (!started) continue;
        // Each pair converted with its own convert; one bad pair does not stop the others.
        for (const pair of Array.isArray(output) ? Array.from(output as unknown[]) : [output]) {
          try {
            if (!isPlain(pair)) {
              rejects.push(reject(checkId, 'convert'));
              continue;
            }
            const { run, convert } = { ...pair };
            if (typeof convert !== 'function') {
              rejects.push(reject(checkId, 'convert'));
              continue;
            }
            const part = (convert as LiveRunPair['convert'])(run, declaredLabel);
            // Both lists read before either is kept, so a broken part adds nothing.
            const got = [...part.results];
            const lost = [...part.rejects];
            results.push(...got);
            rejects.push(...lost);
          } catch {
            rejects.push(reject(checkId, 'convert'));
          }
        }
      } catch {
        rejects.push(reject(checkId, 'entry'));
      }
    }
    return finish(
      results,
      rejects,
      ran.map((r) => ({ checkId: r.checkId, counted: r.budget.sent() })),
    );
  } catch {
    return finish(
      results,
      [...rejects, entries],
      ran.map((r) => ({ checkId: r.checkId, counted: r.budget.sent() })),
    );
  }
}
