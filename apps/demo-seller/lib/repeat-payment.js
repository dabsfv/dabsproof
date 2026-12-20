// The one slot for the test-only switch DEMO_REPEAT_PAYMENT=serve (lib/mode.js). After a paid reply from
// /api/paid, the route stores the digest of that payment (paymentFingerprint in lib/paid.js, made with
// the salt kept here); the next request there carrying a payment with the same digest takes it, which
// clears it, and gets the fixed paid body once more. One paid payment unlocks exactly one repeat. The
// slot holds a random salt made once per process and at most one digest: the header, the payment and
// its nonce are never kept. Each Next.js route has its own copy of a module, so, as with the flag in
// lib/unpaid-replay.js, the state lives on globalThis under one symbol from the global symbol registry,
// and nowhere else. It lasts for the life of the seller process. No environment of its own, no network,
// no logging; the route reads the switch and calls these only when it is on.
import { randomBytes } from 'node:crypto';

/** The one key the slot lives under. */
export const REPEAT_PAYMENT_KEY = Symbol.for('demo-seller.repeat-payment');

const HEX64 = /^[0-9a-f]{64}$/;
const isDigest = (v) => typeof v === 'string' && HEX64.test(v);

/** The slot, made on first use; anything else found under the key is replaced by a new slot. */
function slot() {
  const s = globalThis[REPEAT_PAYMENT_KEY];
  if (
    s !== null &&
    typeof s === 'object' &&
    Object.getPrototypeOf(s) === Object.prototype &&
    Object.keys(s).join() === 'salt,digest' &&
    isDigest(s.salt) &&
    (s.digest === null || isDigest(s.digest))
  ) {
    return s;
  }
  const fresh = { salt: randomBytes(32).toString('hex'), digest: null };
  globalThis[REPEAT_PAYMENT_KEY] = fresh;
  return fresh;
}

/** The per-process salt, for paymentFingerprint. */
export function repeatSalt() {
  return slot().salt;
}

/** Stores the digest, replacing any earlier one. Anything that is not a 64-character hex digest is ignored. */
export function remember(fp) {
  if (isDigest(fp)) slot().digest = fp;
}

/**
 * true only if fp equals the stored digest; the slot is then cleared before this returns, so a second
 * call gives false. A different digest, or anything that is not one, gives false and leaves the slot as
 * it was.
 */
export function takeRepeat(fp) {
  const s = slot();
  if (!isDigest(fp) || s.digest === null || s.digest !== fp) return false;
  s.digest = null;
  return true;
}
