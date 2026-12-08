// One request counter for a whole run against an outside site: at most 20 requests per route, and at most
// the authorisation's own total, which is refused here too if it is above 100. One request is in flight at a
// time, or up to 10 over all routes if the authorisation allows bursts. Every check, burst, preflight and
// proof request shares the count. It is not used by the loopback live script, whose checks each have a
// RequestBudget of their own. Only the outside gate and sender use it. It sends nothing itself: no network,
// file, clock or environment.
//
// The only way to a request is send(): it counts first, then calls the caller's function once, with a
// permit. A refusal never calls that function and counts nothing. The sender must hand the permit to
// usePermit, which says yes once, for that route, and only while the call is running, so one count can
// never become two requests. A request that fails still counts.
import { HARD_LIMITS, RequestBudget } from './budget.js';

/** The authorisation reader has its own copy. A test keeps them the same. */
const MAX_RUN_REQUESTS = 100;

export type RunBudgetCode = 'route-not-listed' | 'run-request-limit' | 'route-request-limit' | 'burst-limit';

/** From the authorisation. Both must be given, so that neither limit can be left out by mistake. */
export interface RunLimits {
  /** The most requests in the whole run, over all routes, the proof included. */
  readonly requests: number;
  /** False means one request at a time. */
  readonly burstAllowed: boolean;
}

/** Stands for one counted request. Only send() makes one that usePermit accepts. */
export interface SendPermit {
  readonly kind: 'send-permit';
}

/** The permits that may still be used, each with its route. */
const usable = new WeakMap<object, string>();

/** True once for a permit send() made for this route, while that send() is running; false for anything else. */
export function usePermit(permit: unknown, route: string): boolean {
  if (typeof permit !== 'object' || permit === null || usable.get(permit) !== route) return false;
  usable.delete(permit);
  return true;
}

/** A route key: a leading /, and no query, fragment, white space or backslash. */
const ROUTE = /^\/[^?#\s\\]*$/;

export class RunBudget {
  readonly #routes: ReadonlySet<string>;
  readonly #counter = new RequestBudget(HARD_LIMITS);
  /** Requests in flight now, over all routes. The counter above has a limit for each route only. */
  #inFlight = 0;
  readonly #maxInFlight: number;
  readonly #maxRequests: number;

  /** The run's whole list of routes, fixed here, so that a new spelling of a route cannot start a new count. */
  constructor(routes: readonly string[], limits: RunLimits) {
    const list = Array.isArray(routes) ? [...routes] : [];
    if (list.length === 0 || !list.every((r) => typeof r === 'string' && ROUTE.test(r))) {
      throw new Error('run-budget-routes-invalid');
    }
    const { requests, burstAllowed } = limits ?? {};
    const requestsOk = Number.isSafeInteger(requests) && requests >= 1 && requests <= MAX_RUN_REQUESTS;
    if (!requestsOk || typeof burstAllowed !== 'boolean') throw new Error('run-budget-limits-invalid');
    this.#routes = new Set(list);
    this.#maxRequests = requests;
    this.#maxInFlight = burstAllowed ? HARD_LIMITS.burst : 1;
  }

  /** Counts one request for this route, then calls request once; or refuses, and does neither. */
  async send<T>(
    route: string,
    request: (permit: SendPermit) => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; code: RunBudgetCode }> {
    if (!this.#routes.has(route)) return { ok: false, code: 'route-not-listed' };
    if (this.#counter.sent() >= this.#maxRequests) return { ok: false, code: 'run-request-limit' };
    if (this.#inFlight >= this.#maxInFlight) return { ok: false, code: 'burst-limit' };
    const slot = this.#counter.begin(route);
    if (!slot.ok) return slot;
    this.#inFlight += 1;
    const permit: SendPermit = Object.freeze({ kind: 'send-permit' });
    usable.set(permit, route);
    try {
      return { ok: true, value: await request(permit) };
    } finally {
      usable.delete(permit);
      this.#inFlight -= 1;
      slot.release();
    }
  }

  /**
   * Read-only: true if nothing is in flight now and this many more requests to this route would all fit, with
   * atOnce of them at the same moment. It counts nothing and holds no place.
   */
  room(route: string, atOnce: number, total: number): boolean {
    if (!this.#routes.has(route) || this.#inFlight !== 0) return false;
    if (!Number.isSafeInteger(atOnce) || !Number.isSafeInteger(total) || atOnce < 1 || total < atOnce) return false;
    if (atOnce > this.#maxInFlight || this.#counter.sent() + total > this.#maxRequests) return false;
    return this.#counter.sent(route) + total <= HARD_LIMITS.requestsPerRoute;
  }

  /** Read-only: the requests counted so far for this route, or over all routes when none is given. */
  sent(route?: string): number {
    return this.#counter.sent(route);
  }
}
