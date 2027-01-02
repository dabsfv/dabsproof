// Where the demo seller's paid routes send verify and settle, and the limits on calls to the public
// address. No environment of its own (the caller passes it in), no network, no logging. Two test-only
// settings, both off by default:
//
//   DEMO_FACILITATOR_URL     a facilitator on the literal http://127.0.0.1:<port>, as lib/origin.js checks
//                            it. This path is unchanged.
//   DEMO_PUBLIC_FACILITATOR  exactly PUBLIC_FACILITATOR below, compared with ===. Any other value, empty
//                            included, is refused: no www., no trailing slash, no http, no port, no
//                            credentials, query or fragment, no difference in case or white space.
//
// The public address is a constant here and is never read from the environment: the setting can only
// say "use this one", never name another. Both settings at once are refused (facilitator-ambiguous), and
// so is the public one together with a test-only switch that changes what the seller asks its facilitator
// (DEMO_SETTLE_ORDER=after, DEMO_FACILITATOR_ERROR=paid, DEMO_VERIFY_READ=status, DEMO_TERMS_SOURCE=payment,
// DEMO_SIGNATURE_CHECK=form or DEMO_SETTLED_COPIES=serve) or how it reads the payment header
// (DEMO_LEGACY_HEADER=ignore or DEMO_DUPLICATE_HEADER=first, which are lenient choices kept as controls, not
// faults): public-facilitator-weakened. DEMO_HEADER_MIX is refused with the public address by /api/paid itself, as
// only that route reads it. DEMO_ORIGIN is checked by the routes before this, as before. A refusal carries
// a code only, never the value given.
import {
  facilitatorErrorIsPaid,
  firstOfJoinedHeader,
  ignoreLegacyHeader,
  serveSettledCopies,
  settleAfterServing,
  signatureFormOnly,
  termsFromPayment,
  verifyReadsStatusOnly,
} from './mode.js';
import { configuredOrigin } from './origin.js';

/** The one public facilitator the test-only switch may select. */
export const PUBLIC_FACILITATOR = 'https://x402.org/facilitator';

/**
 * Returns { ok: true, base, kind: 'local' | 'public' } or { ok: false, code }, where code is
 * facilitator-not-given, facilitator-ambiguous or public-facilitator-weakened. base is the text the
 * paths /verify and /settle are added to.
 */
export function configuredFacilitator(env) {
  const local = env?.DEMO_FACILITATOR_URL;
  const pub = env?.DEMO_PUBLIC_FACILITATOR;
  if (pub === undefined) {
    const origin = configuredOrigin(local);
    return origin.ok ? { ok: true, base: origin.origin, kind: 'local' } : { ok: false, code: 'facilitator-not-given' };
  }
  if (local !== undefined) return { ok: false, code: 'facilitator-ambiguous' };
  if (pub !== PUBLIC_FACILITATOR) return { ok: false, code: 'facilitator-not-given' };
  const weakened =
    settleAfterServing(env) ||
    facilitatorErrorIsPaid(env) ||
    verifyReadsStatusOnly(env) ||
    termsFromPayment(env) ||
    signatureFormOnly(env) ||
    serveSettledCopies(env) ||
    ignoreLegacyHeader(env) ||
    firstOfJoinedHeader(env);
  if (weakened) return { ok: false, code: 'public-facilitator-weakened' };
  return { ok: true, base: PUBLIC_FACILITATOR, kind: 'public' };
}

/**
 * The same check for a base the caller already has (lib/paid.js takes it as text): the public constant
 * goes through the public setting, anything else through the loopback one. No weakening switch is part
 * of this check; the routes have already refused those combinations.
 */
export function facilitatorFromBase(value) {
  return configuredFacilitator(
    value === PUBLIC_FACILITATOR ? { DEMO_PUBLIC_FACILITATOR: value } : { DEMO_FACILITATOR_URL: value },
  );
}

// ---- the outage marker (the public kind only; the loopback path never uses it) ----
//
// When a call to the public address was sent and did not end in a usable answer, or settle did not
// succeed, the routes put OUTAGE_MARKER in the error field of their 402. The marker is this constant and
// nothing else: no part of the request, the payment or the facilitator's reply goes into it.

/** The one value the error field of a 402 may hold. */
export const OUTAGE_MARKER = 'facilitator_unavailable';
/**
 * The decidePaid reasons that get the marker. Not marked: verify-not-valid, the seller's own reasons for
 * a payment it could not read, and the two refusals of the limits below (PUBLIC_REFUSALS).
 */
export const MARKED_REASONS = Object.freeze([
  'verify-failed',
  'settle-failed',
  'timeout',
  'reply-bad-shape',
  'settle-not-success',
]);

// ---- limits on calls to the public address (the public kind only; the loopback path has none) ----
//
// One call in flight at a time, across both routes: each Next.js route has its own copy of this module,
// so the state lives on globalThis under one symbol from the global symbol registry, and nowhere else.
// Settle calls go ahead of waiting verify calls; each kind keeps its own first-in, first-out order.
//   verify: at most PUBLIC_MAX_WAITING may wait; one more is refused at once (facilitator-busy). A waiting
//           verify that is not let through within PUBLIC_WAIT_LIMIT_MS is refused (facilitator-busy). Its
//           timer is the only timer here: it is held in the waiter inside the shared state, started when
//           the verify joins the queue, cleared when it is let through, and unref'd.
//   settle: already admitted, so it neither counts towards the waiting limit nor times out while waiting.
// Caps per seller process: PUBLIC_MAX_VERIFY verify calls and PUBLIC_MAX_SETTLE settle calls, counted when
// a call's slot is granted (before it is sent), so each count is an upper bound on calls sent. A call past
// its cap is refused (facilitator-cap-reached) and does not count. A refused call sends nothing.

/** The two refusal codes of the public limits; the routes answer them with a 503. */
export const PUBLIC_REFUSALS = Object.freeze(['facilitator-busy', 'facilitator-cap-reached']);
/** The public kind's call deadlines, fixed: verify 3000 ms, settle 8000 ms. No retries. */
export const PUBLIC_DEADLINES = Object.freeze({ verifyMs: 3000, settleMs: 8000 });
export const PUBLIC_MAX_WAITING = 10;
export const PUBLIC_WAIT_LIMIT_MS = 30_000;
export const PUBLIC_MAX_VERIFY = 20;
export const PUBLIC_MAX_SETTLE = 20;
/** The one key the shared state lives under. */
export const PUBLIC_GATE_KEY = Symbol.for('demo-seller.public-facilitator.gate');

const freshGate = () => ({ inFlight: false, verifyWaiting: [], settleWaiting: [], counts: { verify: 0, settle: 0 } });
const gate = () => {
  globalThis[PUBLIC_GATE_KEY] ??= freshGate();
  return globalThis[PUBLIC_GATE_KEY];
};
const capOf = (kind) => (kind === 'verify' ? PUBLIC_MAX_VERIFY : PUBLIC_MAX_SETTLE);
const refused = (code) => ({ ok: false, code });

/** A read-only copy of the shared counts and queue lengths, for tests. */
export function publicGateSnapshot() {
  const g = gate();
  return {
    inFlight: g.inFlight,
    verifyWaiting: g.verifyWaiting.length,
    settleWaiting: g.settleWaiting.length,
    counts: { ...g.counts },
  };
}

/** Lets the next waiter through: settles first, then verifies; a waiter past its cap is refused instead. */
function letNextThrough(g) {
  while (!g.inFlight) {
    const waiter = g.settleWaiting.shift() ?? g.verifyWaiting.shift();
    if (waiter === undefined) return;
    if (waiter.timer !== null) clearTimeout(waiter.timer);
    if (g.counts[waiter.kind] >= capOf(waiter.kind)) {
      waiter.resolve(refused('facilitator-cap-reached'));
      continue;
    }
    waiter.resolve(grant(g, waiter.kind));
  }
}

/** Marks the slot taken, counts the call, and gives back a release that frees it once. */
function grant(g, kind) {
  g.inFlight = true;
  g.counts[kind] += 1;
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      g.inFlight = false;
      letNextThrough(g);
    },
  };
}

/**
 * Asks for the one slot for a call to the public address. kind is 'verify' or 'settle'. Resolves to
 * { ok: true, release } (the caller sends its one call, then calls release) or { ok: false, code } with
 * code facilitator-busy or facilitator-cap-reached, in which case nothing may be sent. Never rejects.
 */
export function publicSlot(kind) {
  const g = gate();
  if (kind !== 'verify' && kind !== 'settle') return Promise.resolve(refused('facilitator-busy'));
  if (g.counts[kind] >= capOf(kind)) return Promise.resolve(refused('facilitator-cap-reached'));
  if (!g.inFlight && g.settleWaiting.length === 0 && g.verifyWaiting.length === 0) {
    return Promise.resolve(grant(g, kind));
  }
  if (kind === 'settle') {
    return new Promise((resolve) => g.settleWaiting.push({ kind, resolve, timer: null }));
  }
  if (g.verifyWaiting.length >= PUBLIC_MAX_WAITING) return Promise.resolve(refused('facilitator-busy'));
  return new Promise((resolve) => {
    const waiter = { kind, resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const at = g.verifyWaiting.indexOf(waiter);
      if (at === -1) return;
      g.verifyWaiting.splice(at, 1);
      resolve(refused('facilitator-busy'));
    }, PUBLIC_WAIT_LIMIT_MS);
    waiter.timer.unref?.();
    g.verifyWaiting.push(waiter);
  });
}
