// The plan check for an outside run: how many requests and payments the chosen checks need, and whether they
// fit the authorisation. Pure: it sends nothing, and has no file, network, clock or environment.
//
// The requests are added up before anything is sent. The spending is added up after the preflight, at each
// route's real price. A run that would not fit is refused whole, never cut short. The counts for the paid
// checks are the plan for a later step, which must keep to them.
import { HARD_LIMITS } from './budget.js';
import type { SiteAuthorisation } from './site-authorisation.js';

export const PLAN_SENTENCES = Object.freeze({
  'plan-check': 'A chosen check is not in the authorisation.',
  'plan-burst': 'The authorisation does not allow bursts.',
  'plan-route': 'The chosen checks need more than 20 requests to one route. Run fewer at a time.',
  'plan-total': 'The chosen checks need more requests than the authorisation allows.',
  'plan-spend': 'The chosen checks could spend more than the authorisation allows.',
});
export type PlanCode = keyof typeof PLAN_SENTENCES;
export interface PlanRefusal {
  readonly ok: false;
  readonly code: PlanCode;
  readonly sentence: string;
}
const no = (code: PlanCode): PlanRefusal => Object.freeze({ ok: false, code, sentence: PLAN_SENTENCES[code] });

export interface PlanChoice {
  /** None means the preflight only. */
  readonly checks: readonly string[];
  /** Ten copies at once in X402-01. It means nothing without X402-01. */
  readonly burst: boolean;
}

/** Requests to the first and second listed routes, and payments made at each one's price. */
type Cost = readonly [toFirst: number, toSecond: number, paidFirst: number, paidSecond: number];
/** Every payment starts with one unpaid request for the terms. */
const COSTS = {
  // The terms, then ten copies of one payment.
  burst: [11, 0, 1, 0],
  // The terms, one payment, then the same payment again.
  lateReplay: [3, 0, 1, 0],
  // X402-01's last step: one ordinary payment, to see that the site still takes them.
  workingPayment: [2, 0, 1, 0],
  // Two ordinary payments to the first route, then one made for the first route and sent to the second.
  crossRoute: [5, 1, 3, 0],
  // X402-03's last step: one ordinary payment to the second route.
  secondWorkingPayment: [0, 2, 0, 1],
  // The terms, one payment, then one request without payment.
  cache: [3, 0, 1, 0],
} as const satisfies Record<string, Cost>;

function costsOf({ checks, burst }: PlanChoice): readonly Cost[] {
  return [
    ...(checks.includes('X402-01') ? [...(burst ? [COSTS.burst] : []), COSTS.lateReplay, COSTS.workingPayment] : []),
    ...(checks.includes('X402-03') ? [COSTS.crossRoute, COSTS.secondWorkingPayment] : []),
    ...(checks.includes('X402-04') ? [COSTS.cache] : []),
  ];
}

export interface SitePlan {
  /** Requests to each listed route, in the authorisation's order, the preflight's one included. */
  readonly routes: readonly number[];
  /** Fetches of the proof file: one at the start and one before each payment. None for a DNS proof. */
  readonly proof: number;
  readonly total: number;
  /** Payments at the first and second routes' prices. */
  readonly payments: readonly [number, number];
}

/** Adds up the requests, and refuses a choice that does not fit. */
export function planRequests(
  authorisation: SiteAuthorisation,
  choice: PlanChoice,
): { readonly ok: true; readonly plan: SitePlan } | PlanRefusal {
  const { checks, burst } = choice;
  const listed: readonly string[] = authorisation.checks;
  if (new Set(checks).size !== checks.length || !checks.every((c) => listed.includes(c))) return no('plan-check');
  if (checks.includes('X402-03') && authorisation.routes.length < 2) return no('plan-check');
  if (burst && !authorisation.burstAllowed) return no('plan-burst');

  const sums = [0, 1, 2, 3].map((i) => costsOf(choice).reduce((sum, cost) => sum + (cost[i] ?? 0), 0));
  const [toFirst = 0, toSecond = 0, paidFirst = 0, paidSecond = 0] = sums;
  const routes = authorisation.routes.map((_route, i) => 1 + (i === 0 ? toFirst : i === 1 ? toSecond : 0));
  const proof = authorisation.proof.method === 'file' ? 1 + paidFirst + paidSecond : 0;
  if ([...routes, proof].some((n) => n > HARD_LIMITS.requestsPerRoute)) return no('plan-route');
  const total = routes.reduce((sum, n) => sum + n, proof);
  if (total > authorisation.limits.requests) return no('plan-total');
  const plan: SitePlan = Object.freeze({ routes, proof, total, payments: [paidFirst, paidSecond] as const });
  return Object.freeze({ ok: true, plan });
}

/** prices: the highest price each listed route asks, in base units, in the authorisation's order. */
export function checkSpending(
  authorisation: SiteAuthorisation,
  { payments }: SitePlan,
  prices: readonly bigint[],
): { readonly ok: true } | PlanRefusal {
  const spend = BigInt(payments[0]) * (prices[0] ?? 0n) + BigInt(payments[1]) * (prices[1] ?? 0n);
  return spend > BigInt(authorisation.limits.perRun) ? no('plan-spend') : Object.freeze({ ok: true });
}
