// What an outside run may spend, tied to a target that came from the gate. The limits come from the
// authorisation the gate itself checked, so a caller cannot bring others. Each target has one spending counter,
// kept in a private map in this file.
//
// A price is reserved before anything can be signed, and is never given back. A reservation works once, for its
// own run and route. Using it gives the policy for one signature, whose limit is exactly the reserved price, so
// a price raised afterwards is refused.
//
// Any refusal here stops the run for good. So does any wrong use of a reservation: a second use, another route
// or run, or an object that did not come from here. If two runs are involved, both stop.
//
// A policy is a set of limits. Nothing here can sign, pay or send. Only the payment step uses this file.
import { authorisationOf, type SiteTarget, stopSite } from './site-gate.js';
import { SpendBudget, type SpendCode } from './spend-budget.js';

export type PolicyCode = SpendCode | 'spend-route' | 'spend-reservation';
export const POLICY_SENTENCES: Readonly<Record<PolicyCode, string>> = Object.freeze({
  'spend-amount': 'A price was not a whole number above zero, so the run stopped.',
  'spend-signature-limit': 'A price was above the limit for one payment, so the run stopped.',
  'spend-run-limit': 'A payment would have taken the run over its spending limit, so the run stopped.',
  'spend-route': 'A payment was planned for an address that is not in the authorisation, so the run stopped.',
  'spend-reservation': 'A spending reservation was used in the wrong way, so the run stopped.',
});

export interface PolicyRefusal {
  readonly ok: false;
  /** A PolicyCode, or the gate's own code. */
  readonly code: string;
  readonly sentence: string;
}

/** Stands for one reserved price. It holds nothing: see the private map below. */
export interface SpendReservation {
  readonly kind: 'spend-reservation';
}

/** The limits for one signature. */
export interface SitePolicy {
  /** The route's own pay-to address in the authorisation, and no other. */
  readonly payees: readonly string[];
  /** Exactly the reserved price. */
  readonly perSignatureCap: string;
  readonly perRunCap: string;
  /** Everything reserved before this one. */
  readonly spentSoFar: string;
  readonly excluded: readonly string[];
}

interface Held {
  readonly target: SiteTarget;
  readonly url: string;
  readonly policy: SitePolicy;
}
const budgets = new WeakMap<object, SpendBudget>();
/** The reservations that may still be used. */
const usable = new WeakMap<object, Held>();

const refusal = ({ code, sentence }: { code: string; sentence: string }): PolicyRefusal =>
  Object.freeze({ ok: false, code, sentence });
function stop(code: PolicyCode, ...targets: readonly SiteTarget[]): PolicyRefusal {
  for (const target of targets) stopSite(target);
  return refusal({ code, sentence: POLICY_SENTENCES[code] });
}

/** Adds this price to the run's total for good, before anything is signed. A refusal stops the run. */
export function reserveSpend(
  target: SiteTarget,
  url: string,
  amount: string,
): { readonly ok: true; readonly reservation: SpendReservation } | PolicyRefusal {
  const authorisation = authorisationOf(target);
  if ('ok' in authorisation) return refusal(authorisation);
  const { limits, routes } = authorisation;
  const route = routes.find((r) => r.url === url);
  if (route === undefined) return stop('spend-route', target);

  const budget = budgets.get(target) ?? new SpendBudget(limits);
  budgets.set(target, budget);
  const reserved = budget.reserve(amount);
  if (!reserved.ok) return stop(reserved.code, target);

  const policy: SitePolicy = Object.freeze({
    payees: Object.freeze([route.payTo]),
    perSignatureCap: reserved.amount,
    perRunCap: limits.perRun,
    spentSoFar: reserved.before,
    excluded: Object.freeze([]),
  });
  const reservation: SpendReservation = Object.freeze({ kind: 'spend-reservation' });
  usable.set(reservation, { target, url: route.url, policy });
  return Object.freeze({ ok: true, reservation });
}

/** The policy for one signature, once, while the run is open and in time. Any wrong use stops the run. */
export function useReservation(
  target: SiteTarget,
  url: string,
  reservation: unknown,
): { readonly ok: true; readonly policy: SitePolicy } | PolicyRefusal {
  const held = usable.get(reservation as object);
  usable.delete(reservation as object);
  if (held === undefined) return stop('spend-reservation', target);
  if (held.target !== target || held.url !== url) return stop('spend-reservation', target, held.target);
  const authorisation = authorisationOf(target);
  if ('ok' in authorisation) return refusal(authorisation);
  return Object.freeze({ ok: true, policy: held.policy });
}

/** Read-only: everything reserved so far in this run, used or not. */
export const reservedSpend = (target: SiteTarget): string => budgets.get(target)?.reserved() ?? '0';
