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
