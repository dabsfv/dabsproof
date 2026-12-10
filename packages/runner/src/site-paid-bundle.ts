// The evidence bundle of a paid outside run. It builds the object only; the paid command writes it with the
// unpaid run's own file maker, so the same rules hold: a new file of mode 600, in a folder of mode 700 that is
// the person's own and outside every git repo. The shared fields come from the unpaid bundle's own builder.
//
// No text from the site is ever in it. Every value is one of our own codes or sentences, a time, a count, a
// status number, a SHA-256, a value from the signed authorisation, or a result row that has passed core's
// schema. Each field is copied by name.
import type { LiveCheckResult } from '@dabsproof/core';
import { type BundleFacts, buildBundle, type SiteBundle } from './site-bundle.js';
import type { PlanChoice } from './site-plan.js';

type Shared = Omit<SiteBundle, 'kind' | 'payments' | 'checks' | 'outcome' | 'coverage'>;
export interface SitePaidBundle extends Shared {
  readonly kind: 'site-paid';
  readonly choice: { readonly checks: readonly string[]; readonly burst: boolean };
  readonly typed: number;
  readonly signed: number;
  readonly payments: { readonly count: number; readonly spent: string } | null;
  readonly checks: readonly {
    readonly id: string;
    readonly version: number;
    readonly rows: readonly LiveCheckResult[];
  }[];
  readonly unreadable: number;
  readonly outcome: { readonly code: string; readonly sentence: string; readonly exitCode: 0 | 1 | 2 };
}
export interface PaidBundleFacts extends Omit<BundleFacts, 'outcome'> {
  readonly choice: PlanChoice;
  readonly typed: number;
  readonly signed: number;
  readonly payments: SitePaidBundle['payments'];
  readonly checks: SitePaidBundle['checks'];
  readonly unreadable: number;
  readonly outcome: SitePaidBundle['outcome'];
}

const rowOf = (r: LiveCheckResult): LiveCheckResult => ({
  checkId: r.checkId,
  checkVersion: r.checkVersion,
  subCheckId: r.subCheckId,
  outcome: r.outcome,
  verifiedBy: r.verifiedBy,
  settlementPath: r.settlementPath,
  counts: {
    copies: r.counts.copies,
    sent: r.counts.sent,
    delivered: r.counts.delivered,
    refused: r.counts.refused,
    unclear: r.counts.unclear,
  },
  note: r.note,
});

export function buildPaidBundle(facts: PaidBundleFacts): SitePaidBundle {
  // The unpaid builder copies the shared fields by name; its own outcome, payments, checks and coverage are dropped.
  const {
    kind: _k,
    payments: _p,
    checks: _c,
    outcome: _o,
    coverage: _v,
    ...shared
  } = buildBundle({
    ...facts,
    outcome: { code: facts.outcome.code, sentence: facts.outcome.sentence, exitCode: 2 },
  });
  return {
    ...shared,
    kind: 'site-paid',
    choice: { checks: [...facts.choice.checks], burst: facts.choice.burst },
    typed: facts.typed,
    signed: facts.signed,
    payments: facts.payments === null ? null : { count: facts.payments.count, spent: facts.payments.spent },
    checks: facts.checks.map((c) => ({ id: c.id, version: c.version, rows: c.rows.map(rowOf) })),
    unreadable: facts.unreadable,
    outcome: { code: facts.outcome.code, sentence: facts.outcome.sentence, exitCode: facts.outcome.exitCode },
  };
}
