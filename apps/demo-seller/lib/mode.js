// The demo seller's test-only mode switch. It exists only so that the replies the cache check (X402-04)
// must catch can be shown: with DEMO_MODE=weakened, exactly, every 402 reply and the paid reply leave
// out the Cache-Control header, and nothing else changes. It is off by default, the seller never sets
// it itself, and the mode is never logged, printed or sent. The routes call demoMode() inside each
// request, as they read DEMO_ORIGIN, so the value `next start` was given is the one used; it is not
// read when the module loads.

export const WEAKENED = 'weakened';

/** 'weakened' only when DEMO_MODE is exactly "weakened"; any other value, or none, gives 'default'. */
export function demoMode(env = process.env) {
  return env?.DEMO_MODE === WEAKENED ? WEAKENED : 'default';
}

// The second test-only switch, for the route check (X402-03): with DEMO_PAYTO=shared, exactly, every
// paying route uses /api/paid's pay-to address, so a payment made for one paying route carries the
// terms of the other. By default each paying route has its own address from the mapping, and a
// payment made for one is refused on the other by the facilitator's recipient check. Read per request,
// like demoMode(); off by default, never set by the seller itself, never logged, printed or sent.

export const SHARED = 'shared';

/** true only when DEMO_PAYTO is exactly "shared"; any other value, or none, gives false. */
export function sharedPayTo(env = process.env) {
  return env?.DEMO_PAYTO === SHARED;
}
