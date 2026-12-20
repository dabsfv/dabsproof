// The one-time flag for the test-only switch DEMO_UNPAID_AFTER_PAID=serve (lib/mode.js). A paid reply
// from /api/paid arms it; the next request there with no payment header takes it, which clears it, and
// gets the fixed paid body once. The flag holds only true or false: nothing from the request, the
// payment or the reply is kept. Each Next.js route has its own copy of a module, so, as with the public
// gate in lib/facilitator.js, the state lives on globalThis under one symbol from the global symbol
// registry, and nowhere else. It lasts for the life of the seller process. No environment of its own,
// no network, no logging; the route reads the switch and calls these only when it is on.

/** The one key the flag lives under. */
export const UNPAID_REPLAY_KEY = Symbol.for('demo-seller.unpaid-after-paid');

/** Arms the flag. Arming it again while it is armed changes nothing: still one free reply. */
export function arm() {
  globalThis[UNPAID_REPLAY_KEY] = true;
}

/** true only if the flag was armed; it is cleared before this returns, so a second call gives false. */
export function takeArmed() {
  const armed = globalThis[UNPAID_REPLAY_KEY] === true;
  globalThis[UNPAID_REPLAY_KEY] = false;
  return armed;
}
