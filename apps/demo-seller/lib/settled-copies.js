// The shared answers for the test-only switch DEMO_SETTLED_COPIES=serve (lib/mode.js). The first copy of a
// payment to reach /api/paid starts the one verify and settle; every other copy of it, whether it arrives
// while that is still going on or later, waits for the same answer and gets the same receipt. A payment that
// did not settle is forgotten, so a later copy of it is asked about again. The state holds a random salt made
// once per process and, for each payment, its digest (paymentFingerprint in lib/paid.js, made with that salt)
// and the receipt text: the header, the signature and the nonce are never kept. As the digest does not cover
// the signature, a copy is told by its payer, nonce and validBefore only. Each Next.js route has its own copy
// of a module, so, as in lib/repeat-payment.js, the state lives on globalThis under one symbol from the
// global symbol registry, and nowhere else. It lasts for the life of the seller process. No environment of
// its own, no network, no logging; the route reads the switch and calls these only when it is on.
import { randomBytes } from 'node:crypto';

/** The one key the state lives under. */
export const SETTLED_COPIES_KEY = Symbol.for('demo-seller.settled-copies');
/** At most this many payments are kept; the one kept longest makes room for a new one. */
export const MAX_KEPT_PAYMENTS = 100;

function state() {
  globalThis[SETTLED_COPIES_KEY] ??= { salt: randomBytes(32).toString('hex'), answers: new Map() };
  return globalThis[SETTLED_COPIES_KEY];
}

/** The per-process salt, for paymentFingerprint. */
export function copiesSalt() {
  return state().salt;
}

/**
 * The receipt for the payment with this digest, or null if it did not settle. ask does the verify and settle
 * and gives the receipt text, or null; it is called only if no copy of the payment has settled or is being
 * asked about. A null digest (a payment that could not be read) is never shared: ask is called each time.
 */
export function receiptOnce(fp, ask) {
  if (fp === null) return ask();
  const { answers } = state();
  const known = answers.get(fp);
  if (known !== undefined) return known;
  if (answers.size >= MAX_KEPT_PAYMENTS) answers.delete(answers.keys().next().value);
  const answer = Promise.resolve().then(ask);
  answers.set(fp, answer);
  const forget = () => {
    if (answers.get(fp) === answer) answers.delete(fp);
  };
  answer.then((receipt) => {
    if (receipt === null) forget();
  }, forget);
  return answer;
}
