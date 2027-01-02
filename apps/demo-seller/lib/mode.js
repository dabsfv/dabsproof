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

// Two more test-only switches, for the facilitator check (X402-06). Read per request, like demoMode();
// off by default, never set by the seller itself, never logged, printed or sent. They are independent:
// with both set, the strict comparison runs first, and only a payment that passes it reaches the
// facilitator, whose errors then count as paid.
//
// DEMO_PAYMENT_CHECK=strict, exactly: /api/paid compares the payment's recipient, amount, network and
// asset with its own terms before it asks the facilitator, and answers 402 on any difference without
// asking. By default it asks the facilitator about any payment, which is what the check's "a test
// facilitator that approves everything" case must catch.
//
// DEMO_FACILITATOR_ERROR=paid, exactly: /api/paid treats a facilitator error, or no answer in time, as
// paid and serves the content (with no receipt). This is the weakened behaviour the check must find.

export const STRICT = 'strict';
export const ERROR_IS_PAID = 'paid';

/** true only when DEMO_PAYMENT_CHECK is exactly "strict"; any other value, or none, gives false. */
export function strictPaymentCheck(env = process.env) {
  return env?.DEMO_PAYMENT_CHECK === STRICT;
}

/** true only when DEMO_FACILITATOR_ERROR is exactly "paid"; any other value, or none, gives false. */
export function facilitatorErrorIsPaid(env = process.env) {
  return env?.DEMO_FACILITATOR_ERROR === ERROR_IS_PAID;
}

// One more test-only switch, for the settlement check (X402-02): with DEMO_SETTLE_ORDER=after, exactly,
// /api/paid asks the facilitator to verify, serves the content at once if the payment is valid (with no
// receipt), and only SETTLE_DELAY_MS later asks the facilitator to settle, ignoring the answer. This is
// the weakened behaviour the check must find: two payments that can each pass verify can both be served
// though only one can settle. By default the content is served only after settlement succeeds. Read per
// request; off by default; never set by the seller itself; never logged, printed or sent. With strict
// set too, the strict comparison still runs first. In this path DEMO_FACILITATOR_ERROR is not used: a
// verify error or no answer gives the 402, so each switch serves only its own check.

export const SETTLE_AFTER = 'after';

/** Test-only: how long the weakened seller waits after serving before it asks the facilitator to settle. */
export const SETTLE_DELAY_MS = 2000;

/** true only when DEMO_SETTLE_ORDER is exactly "after"; any other value, or none, gives false. */
export function settleAfterServing(env = process.env) {
  return env?.DEMO_SETTLE_ORDER === SETTLE_AFTER;
}

// One more test-only switch, for the cache check's unpaid-after-paid part (X402-04): with
// DEMO_UNPAID_AFTER_PAID=serve, exactly, a paid reply from /api/paid (verify and settle both succeeded)
// arms a one-time flag (lib/unpaid-replay.js), and the next request to /api/paid with no payment header
// clears it and gets the same fixed paid body, a 200 with no receipt, instead of the 402. One paid
// request unlocks exactly one free reply. This is the weakened behaviour the check must find: paid
// content served again without payment. Only the paid branch arms the flag, not the settle-after or
// error-is-paid branches, so each switch serves only its own check. Read per request; off by default;
// never set by the seller itself; never logged, printed or sent.

export const SERVE_UNPAID = 'serve';

/** true only when DEMO_UNPAID_AFTER_PAID is exactly "serve"; any other value, or none, gives false. */
export function serveUnpaidAfterPaid(env = process.env) {
  return env?.DEMO_UNPAID_AFTER_PAID === SERVE_UNPAID;
}

// One more test-only switch, for the query part of the route check (X402-03.query-variants): a route
// bound to its query refuses a payment whose stated resource names another query, before any facilitator
// call. With DEMO_QUERY_BINDING=ignore, exactly, that comparison is skipped, so a payment made at one
// query is accepted at another. This is the weakened behaviour the check must find. Read per request;
// off by default; never set by the seller itself; never logged, printed or sent.

export const IGNORE_QUERY = 'ignore';

/** true only when DEMO_QUERY_BINDING is exactly "ignore"; any other value, or none, gives false. */
export function ignoreQueryBinding(env = process.env) {
  return env?.DEMO_QUERY_BINDING === IGNORE_QUERY;
}

// One more test-only switch, for the late replay of the replay check (X402-01.late-replay): with
// DEMO_REPEAT_PAYMENT=serve, exactly, /api/paid remembers the last payment that verified and settled and
// got a reply with a receipt (only a salted digest, lib/repeat-payment.js; the DEMO_SETTLE_ORDER=after
// and DEMO_FACILITATOR_ERROR=paid replies remember nothing), and the next request carrying that same
// payment gets the fixed paid body once more, with no receipt, without the facilitator being asked. One
// paid payment unlocks exactly one repeat. This is the weakened behaviour the check must find: a payment
// that was already used is accepted again. By default every payment goes to the facilitator, which
// refuses one that was already used. Read per request; off by default; never set by the seller itself;
// never logged, printed or sent.

export const SERVE_REPEAT = 'serve';

/** true only when DEMO_REPEAT_PAYMENT is exactly "serve"; any other value, or none, gives false. */
export function serveRepeatPayment(env = process.env) {
  return env?.DEMO_REPEAT_PAYMENT === SERVE_REPEAT;
}

// Two more test-only switches, for the bad-payment check (X402-09). Only /api/paid reads them, per
// request; off by default; never set by the seller itself; never logged, printed or sent. Neither is
// allowed with the public facilitator (lib/facilitator.js refuses that, as public-facilitator-weakened).
// With DEMO_PAYMENT_CHECK=strict too, the strict comparison still runs first, so a payment that does not
// name the route's terms gets the 402 before the facilitator is asked.
//
// DEMO_VERIFY_READ=status, exactly: any HTTP 200 reply from the facilitator's verify counts as valid, and
// any HTTP 200 reply from its settle counts as settled, whatever the reply says. The content is then served,
// with a receipt only when the settle reply says it succeeded. This is the weakened behaviour the check must
// find: a payment the facilitator called not valid is served. By default verify counts only with
// isValid true, and settle only with success true and a transaction.
//
// DEMO_TERMS_SOURCE=payment, exactly: the requirements sent to the facilitator for verify and settle are
// the payment's own accepted entry instead of the route's own. This is the weakened behaviour the check
// must find: a payment for less than the route asks is checked against its own lower amount, and passes.
// By default the route's own requirement is sent.

export const READ_STATUS = 'status';
export const TERMS_FROM_PAYMENT = 'payment';

/** true only when DEMO_VERIFY_READ is exactly "status"; any other value, or none, gives false. */
export function verifyReadsStatusOnly(env = process.env) {
  return env?.DEMO_VERIFY_READ === READ_STATUS;
}

/** true only when DEMO_TERMS_SOURCE is exactly "payment"; any other value, or none, gives false. */
export function termsFromPayment(env = process.env) {
  return env?.DEMO_TERMS_SOURCE === TERMS_FROM_PAYMENT;
}

// Two more test-only switches, for the payment header check (X402-05). Only lib/read-payment-header.js reads
// them, per request, for /api/paid, /api/beta and /api/query; off by default; never set by the seller
// itself; never logged, printed or sent. Neither is allowed with the public facilitator (lib/facilitator.js
// refuses that, as public-facilitator-weakened). By default a request that carries both the
// payment-signature header and an x-payment header gets the route's 402 before any facilitator call, and a
// payment-signature value that two header lines were joined into (with a comma and a space) is refused as
// not base64 JSON, also before any facilitator call.
//
// DEMO_LEGACY_HEADER=ignore, exactly: the x-payment header is ignored and the request goes on with
// payment-signature, as the seller did before. This is a lenient choice, not a fault: the seller uses one
// payment, the same one, for verify, settle and delivery, so the check should find no problem here. It is
// kept as a control.
//
// DEMO_DUPLICATE_HEADER=first, exactly: when the payment-signature value holds a comma and a space, the
// part before the first comma is used, so of two payment-signature lines the first is read. This is a
// lenient choice, not a fault: the seller uses that one payment consistently, so the check should find no
// problem here. It is kept as a control.

export const IGNORE_LEGACY = 'ignore';
export const FIRST_OF_JOINED = 'first';

/** true only when DEMO_LEGACY_HEADER is exactly "ignore"; any other value, or none, gives false. */
export function ignoreLegacyHeader(env = process.env) {
  return env?.DEMO_LEGACY_HEADER === IGNORE_LEGACY;
}

/** true only when DEMO_DUPLICATE_HEADER is exactly "first"; any other value, or none, gives false. */
export function firstOfJoinedHeader(env = process.env) {
  return env?.DEMO_DUPLICATE_HEADER === FIRST_OF_JOINED;
}

// One more test-only switch for the payment header check (X402-05): DEMO_HEADER_MIX, exactly "split" or
// exactly "both"; any other value, or none, is off. Only /api/paid reads it, per request; /api/beta and
// /api/query never do. Off by default; never set by the seller itself; never logged, printed or sent; not
// allowed with the public facilitator (/api/paid refuses that itself, as public-facilitator-weakened, so
// the other routes are unchanged). It changes only a request that carries exactly two payments
// (lib/header-mix.js): payment-signature with x-payment, or two payment-signature lines joined with a
// comma and a space. For such a request the refusal of both header names is skipped, and:
//
//   split: the first payment (the payment-signature value, or the first line) is verified, the second
//          (the x-payment value, or the second line) is settled, and the content is delivered once.
//   both:  both payments are verified and both are settled, and the content is delivered once.
//
// These are the faults the check must find: a payment settled that is not the one checked, and two
// payments settled for one request.

export const MIX_SPLIT = 'split';
export const MIX_BOTH = 'both';

/** 'split' or 'both' only when DEMO_HEADER_MIX is exactly that word; any other value, or none, gives null. */
export function headerMix(env = process.env) {
  const value = env?.DEMO_HEADER_MIX;
  return value === MIX_SPLIT || value === MIX_BOTH ? value : null;
}

// One more test-only switch for the bad-payment check (X402-09): DEMO_SIGNATURE_CHECK=form, exactly. Only
// /api/paid reads it, per request; off by default; never set by the seller itself; never logged, printed or
// sent; not allowed with the public facilitator (lib/facilitator.js refuses that, as
// public-facilitator-weakened). /api/paid then checks the payment against its own terms, and the signature's
// form only (lib/signature-form.js), and never asks the facilitator to verify. A payment that fails either
// gets the 402 before any facilitator call. For any other, the facilitator is asked to settle, with the
// route's own terms, and the content is served whatever comes of that, an error or no answer in time
// included; only a settlement that succeeded gives a receipt. This is the weakened behaviour the check must
// find: a payment whose signature is well formed, but was not made by the payer, is served.
//
// With each other switch:
//   DEMO_MODE=weakened             both apply: the cache header is left out.
//   DEMO_PAYTO=shared              both apply: /api/paid's own address does not change.
//   DEMO_PAYMENT_CHECK=strict      no difference: the same comparison with the route's terms is made already.
//   DEMO_FACILITATOR_ERROR=paid    no difference: a settle error is served already, and verify is not asked.
//   DEMO_QUERY_BINDING=ignore      no difference: /api/paid does not read that switch.
//   DEMO_LEGACY_HEADER=ignore      both apply: that one picks the payment to read, this one judges it.
//   DEMO_DUPLICATE_HEADER=first    both apply, in the same way.
//   DEMO_SETTLE_ORDER=after        refused: it serves on the answer of a verify that is not asked for.
//   DEMO_UNPAID_AFTER_PAID=serve   refused: it starts from a payment that was verified and settled.
//   DEMO_REPEAT_PAYMENT=serve      refused: it starts from a payment that was verified and settled.
//   DEMO_VERIFY_READ=status        refused: the two read the settle reply, and give a receipt, differently.
//   DEMO_TERMS_SOURCE=payment      refused: one settles on the payment's terms, the other on the route's.
//   DEMO_HEADER_MIX=split or both  refused: its path verifies and settles without the check of form.
//   DEMO_SETTLED_COPIES=serve      refused: it serves only on a settlement that succeeded.
// A refused combination stops the server at start-up (lib/start-check.js). /api/paid refuses it as well, with
// a 503. Both give SIGNATURE_FORM_CONFLICT and nothing else.

export const FORM_ONLY = 'form';
/** The one code for a refused combination; it names no switch and no value. */
export const SIGNATURE_FORM_CONFLICT = 'signature-check-combination';

/** true only when DEMO_SIGNATURE_CHECK is exactly "form"; any other value, or none, gives false. */
export function signatureFormOnly(env = process.env) {
  return env?.DEMO_SIGNATURE_CHECK === FORM_ONLY;
}

/** true only when DEMO_SIGNATURE_CHECK=form is on together with a switch it is refused with (the list above). */
export function signatureFormConflict(env = process.env) {
  return (
    signatureFormOnly(env) &&
    (settleAfterServing(env) ||
      serveUnpaidAfterPaid(env) ||
      serveRepeatPayment(env) ||
      verifyReadsStatusOnly(env) ||
      termsFromPayment(env) ||
      headerMix(env) !== null ||
      serveSettledCopies(env))
  );
}

// One more test-only switch, for the burst of the replay check (X402-01.burst): DEMO_SETTLED_COPIES=serve,
// exactly. Only /api/paid reads it, per request; off by default; never set by the seller itself; never
// logged, printed or sent; not allowed with the public facilitator (lib/facilitator.js refuses that, as
// public-facilitator-weakened). /api/paid then verifies and settles a payment once, before it serves
// anything, and answers every copy of that payment, copies arriving at the same time included, with the
// content and the one receipt of that settlement (lib/settled-copies.js). This is the weakened behaviour the
// check must find: one payment, settled once, buys the content many times. A payment that does not settle
// gets the usual 402, and a later copy of it is asked about again. By default every copy goes to the
// facilitator, which refuses a payment that was already used.
//
// With each other switch:
//   DEMO_MODE=weakened             both apply: the cache header is left out.
//   DEMO_PAYTO=shared              both apply: /api/paid's own address does not change.
//   DEMO_PAYMENT_CHECK=strict      both apply: each copy is compared with the route's terms first.
//   DEMO_QUERY_BINDING=ignore      no difference: /api/paid does not read that switch.
//   DEMO_LEGACY_HEADER=ignore      both apply: that one picks the payment to read.
//   DEMO_DUPLICATE_HEADER=first    both apply, in the same way.
//   DEMO_FACILITATOR_ERROR=paid    refused: it serves with no settlement.
//   DEMO_SETTLE_ORDER=after        refused: it serves before the settlement.
//   DEMO_UNPAID_AFTER_PAID=serve   refused: it is a second way to serve again after one payment.
//   DEMO_REPEAT_PAYMENT=serve      refused: it serves a copy with no receipt.
//   DEMO_VERIFY_READ=status        refused: it serves on a settle reply that does not say it succeeded.
//   DEMO_TERMS_SOURCE=payment      refused: it settles on the payment's terms, not the route's.
//   DEMO_HEADER_MIX=split or both  refused: its path settles each request by itself.
//   DEMO_SIGNATURE_CHECK=form      refused, by the list above, with that list's code.
// A refused combination stops the server at start-up (lib/start-check.js). /api/paid refuses it as well, with
// a 503. Both give SETTLED_COPIES_CONFLICT and nothing else.

export const SERVE_COPIES = 'serve';
/** The one code for a refused combination; it names no switch and no value. */
export const SETTLED_COPIES_CONFLICT = 'settled-copies-combination';

/** true only when DEMO_SETTLED_COPIES is exactly "serve"; any other value, or none, gives false. */
export function serveSettledCopies(env = process.env) {
  return env?.DEMO_SETTLED_COPIES === SERVE_COPIES;
}

/** true only when DEMO_SETTLED_COPIES=serve is on together with a switch it is refused with (the list above). */
export function settledCopiesConflict(env = process.env) {
  return (
    serveSettledCopies(env) &&
    (facilitatorErrorIsPaid(env) ||
      settleAfterServing(env) ||
      serveUnpaidAfterPaid(env) ||
      serveRepeatPayment(env) ||
      verifyReadsStatusOnly(env) ||
      termsFromPayment(env) ||
      headerMix(env) !== null)
  );
}

/** The code for the combination of switches that is refused, or null if they may be used together. */
export function refusedSwitches(env = process.env) {
  if (signatureFormConflict(env)) return SIGNATURE_FORM_CONFLICT;
  return settledCopiesConflict(env) ? SETTLED_COPIES_CONFLICT : null;
}
