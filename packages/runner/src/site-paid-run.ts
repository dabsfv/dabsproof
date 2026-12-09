// The paid outside checks, one after another, on one site.
//
// In order: the authorisation is read and the plan made, and the typed number of payments must be exactly the
// plan's, all with nothing sent; then the gate opens the site, which checks the proof; then the preflight; then
// each chosen check, in the plan's order: X402-01, X402-03, X402-04. A check that was not chosen is never asked
// for at the gate, so it cannot stop the run; the results collector gives it left-out rows.
//
// X402-04 runs last. If a seller serves paid content to a request without payment after a paid one, a later
// check's unpaid request for the terms would get that content, and the payment step would stop the run as
// changed terms.
//
// Each check is given as many journal numbers as the plan's payments for it, one after another from 0: with all
// three, X402-01 0 and 1, X402-03 2 to 5, and X402-04 6. No number is given twice. The journal must be opened
// for this run alone.
//
// After each check, the run ends if the gate says it has stopped, or if the check was refused for the run's
// request limit, which the gate refuses without stopping the run. A check that ends could-not-verify for any
// other reason does not stop the others. However the run ends, the site is then stopped, so nothing more is sent.
//
// It gives back the runs for the results collector, the number of signatures made, and the first code that
// ended the run early, or null. Nothing else: no header, body, key or target. It prints nothing and reads no
// clock: the caller's time is used only to read the authorisation before anything is sent, and the gate reads
// the time again itself.
//
// Nothing calls this yet, and it is not built.
import type { RunContext } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import type { JournalHandle } from './journal.js';
import { readSiteAuthorisation, type SiteCheck } from './site-authorisation.js';
import { authorisationOf, openSite, type SiteTarget, stopSite } from './site-gate.js';
import { type PlanChoice, planRequests } from './site-plan.js';
import { preflightSite } from './site-preflight.js';
import { runSiteReplayCheck, type SiteReplayRun } from './site-x402-01-run.js';
import { runSiteRouteCheck, type SiteRouteRun } from './site-x402-03-run.js';
import { runSiteCacheCheck, type SiteCacheRun } from './site-x402-04-run.js';

export interface SitePaidInput {
  readonly authorisationFile: Uint8Array;
  readonly signatureFile: Uint8Array;
  /** The time in whole seconds, used only to read the authorisation before anything is sent. */
  readonly now: number;
  /** The checks to run, and whether X402-01 does the burst instead of the late replay. */
  readonly choice: PlanChoice;
  /** The number of payments the person typed. Nothing is sent unless it is the plan's number exactly. */
  readonly typed: unknown;
  readonly payer: string;
  readonly home: string;
  /** Opened for this run alone. */
  readonly journal: JournalHandle;
  readonly ctx: RunContext;
}

export interface SitePaidRun {
  /** As the results collector reads them. A check that did not run is missing. */
  readonly runs: {
    readonly replay?: { readonly run: SiteReplayRun; readonly burst: boolean };
    readonly route?: SiteRouteRun;
    readonly cache?: SiteCacheRun;
  };
  /** The signatures made: never more than the typed number. */
  readonly made: number;
  /** The first code that ended the run early; null if every chosen check ran. */
  readonly code: string | null;
}

type Runs = { -readonly [K in keyof SitePaidRun['runs']]: SitePaidRun['runs'][K] };

const copyOf = (bytes: unknown): Uint8Array | null => (bytes instanceof Uint8Array ? Uint8Array.from(bytes) : null);
const versionOf = (check: SiteCheck): number => {
  const entry = getCheck(check);
  return entry !== undefined && 'version' in entry ? entry.version : 0;
};

/** The chosen paid checks on one site, once the typed number is the plan's. Never throws. */
export async function runSitePaidChecks(input: SitePaidInput): Promise<SitePaidRun> {
  const runs: Runs = {};
  let made = 0;
  let target: SiteTarget | null = null;
  const end = (code: string | null): SitePaidRun => {
    if (target !== null) stopSite(target);
    return Object.freeze({ runs: Object.freeze({ ...runs }), made, code });
  };
  try {
    // Each field is read once, so that it cannot change after it is checked.
    const { authorisationFile, signatureFile, now, choice, typed, payer, home, journal, ctx } = input;
    const file = copyOf(authorisationFile);
    const signature = copyOf(signatureFile);
    const checks: unknown = choice?.checks;
    const burst: unknown = choice?.burst;
    if (file === null || signature === null || !Array.isArray(checks) || typeof burst !== 'boolean') {
      return end('paid-input');
    }
    const chosen = Object.freeze({ checks: Object.freeze([...checks]), burst });
    const read = readSiteAuthorisation(file, now);
    if (!read.ok) return end(read.code);
    const planned = planRequests(read.authorisation, chosen);
    if (!planned.ok) return end(planned.code);
    const total = planned.plan.payments[0] + planned.plan.payments[1];
    if (total < 1) return end('paid-none');
    // A number only, and exactly the plan's: '7', 7n or 6 is refused.
    if (typed !== total) return end('paid-typed');

    // Nothing has been sent before this point.
    const opened = await openSite(file, signature);
    if (!opened.ok) return end(opened.code);
    target = opened.target;
    const preflight = await preflightSite(opened, chosen);
    if (!preflight.ok) return end(preflight.code);
    // The gate read the same bytes, so its plan is the same. Checked again, as it hands out the numbers.
    const { perCheck } = preflight.plan;
    if (perCheck.reduce((n, c) => n + c.payments, 0) !== total) return end('paid-typed');

    let att = 0;
    for (const { check, payments } of perCheck) {
      const first = att;
      att += payments;
      if (made + payments > total) return end('paid-typed');
      const given = { target, payer, home, journal, att: first, ctx, checkVersion: versionOf(check) };
      let reason: string | null;
      if (check === 'X402-01') {
        const run = await runSiteReplayCheck({ ...given, burst });
        runs.replay = Object.freeze({ run, burst });
        made += run.signed;
        reason = run.reason;
      } else if (check === 'X402-03') {
        const run = await runSiteRouteCheck(given);
        runs.route = run;
        made += run.signed;
        reason = run.reason;
      } else {
        const run = await runSiteCacheCheck(given);
        runs.cache = run;
        made += run.signed ? 1 : 0;
        reason = run.reason;
      }
      // The gate refuses a full request count without stopping the run, so it is stopped here.
      if (reason === 'run-request-limit') return end(reason);
      const open = authorisationOf(target);
      if ('ok' in open) return end(reason ?? open.code);
    }
    return end(null);
  } catch {
    return end('run-failed');
  }
}
