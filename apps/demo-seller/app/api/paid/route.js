import { getPayToManager } from '@dabsproof/fixkit/next';
import { entryFor } from '../../../lib/entry.js';
import { configuredFacilitator, MARKED_REASONS, OUTAGE_MARKER, PUBLIC_REFUSALS } from '../../../lib/facilitator.js';
import { decideMixed, twoPayments } from '../../../lib/header-mix.js';
import {
  demoMode,
  facilitatorErrorIsPaid,
  headerMix,
  refusedSwitches,
  SETTLE_DELAY_MS,
  serveRepeatPayment,
  serveSettledCopies,
  serveUnpaidAfterPaid,
  settleAfterServing,
  signatureFormOnly,
  strictPaymentCheck,
  termsFromPayment,
  verifyReadsStatusOnly,
} from '../../../lib/mode.js';
import { configuredOrigin } from '../../../lib/origin.js';
import {
  decideOnForm,
  decidePaid,
  FACILITATOR_ERROR_REASONS,
  PAID_ON_STATUS,
  paymentFingerprint,
  paymentMatchesTerms,
  settleOnly,
  verifyOnly,
} from '../../../lib/paid.js';
import { routeOptions } from '../../../lib/payto.js';
import { readPaymentHeader } from '../../../lib/read-payment-header.js';
import { remember, repeatSalt, takeRepeat } from '../../../lib/repeat-payment.js';
import { refusal, refusedWith } from '../../../lib/respond.js';
import { copiesSalt, receiptOnce } from '../../../lib/settled-copies.js';
import { arm, takeArmed } from '../../../lib/unpaid-replay.js';
import { paidHeaders, paymentRequired, paymentResponse } from '../../../lib/x402.js';

export const dynamic = 'force-dynamic';

const ROUTE = '/api/paid';

// A test-only fake paid path. It has no check of its own and trusts whatever the configured
// facilitator approves: that is a fact about this demo, not a model for a real seller, and it says
// nothing about real facilitators, buyers or settlement. It never logs or stores the payment header
// or its payload. Without a payment-signature header it gives the same 402 as the other routes; it
// reads that one header only (an X-PAYMENT header's value is never read), through lib/read-payment-header.js:
// a request with both names at once gets the same 402 before any facilitator call, unless the test-only
// switch DEMO_LEGACY_HEADER=ignore is on, and DEMO_DUPLICATE_HEADER=first reads the first of two joined
// payment-signature lines (both for the payment header check, X402-05). With one, the facilitator must be
// set in DEMO_FACILITATOR_URL as a literal 127.0.0.1 origin, or chosen by the test-only switch
// DEMO_PUBLIC_FACILITATOR (lib/facilitator.js), else 503 with that file's refusal code. The
// facilitator calls use decidePaid's default deadlines: 1000 ms for verify, 8000 ms for settle.
// Paid gives 200 with a fixed test body, Cache-Control: private, no-store, and a PAYMENT-RESPONSE
// settlement receipt holding only what the facilitator's settle reply gave; every unpaid outcome,
// including a facilitator error or timeout, gives the same 402 (Cache-Control: no-store) with no
// receipt. With DEMO_PUBLIC_FACILITATOR only, a facilitator failure (MARKED_REASONS) also puts the fixed
// outage marker in that 402's error field, and the public limits' refusals are a 503.
// Fix kit refusals stay 503 and come first, with no receipt. Two test-only switches for the
// facilitator check change this, each off by default (lib/mode.js): DEMO_PAYMENT_CHECK=strict compares
// the payment with this route's terms before the facilitator is asked, and DEMO_FACILITATOR_ERROR=paid
// serves the content when the facilitator errs or does not answer in time. A third, for the settlement
// check, DEMO_SETTLE_ORDER=after, serves right after verify and settles a fixed delay later. A fourth,
// for the cache check, DEMO_UNPAID_AFTER_PAID=serve: a paid reply arms a one-time flag, and the next
// request with no payment header clears it and gets the fixed paid body with no receipt, once. A fifth,
// for the replay check's late replay, DEMO_REPEAT_PAYMENT=serve: a paid reply with a receipt remembers a
// salted digest of its payment, and the next request carrying that same payment gets the fixed paid body
// with no receipt, once, before the facilitator is asked. Two more, for the bad-payment check (X402-09):
// DEMO_VERIFY_READ=status counts any 200 from verify and settle as paid, with a receipt only when the settle
// reply says it succeeded, and
// DEMO_TERMS_SOURCE=payment sends the payment's own accepted entry to the facilitator instead of this
// route's terms. One more, for the payment header check (X402-05), DEMO_HEADER_MIX=split or both (this
// route only; lib/mode.js and lib/header-mix.js): a request carrying exactly two payments skips the
// refusal of both header names; split verifies the first and settles the second, both verifies and
// settles both, and either delivers once with no receipt. That path runs alone: of the earlier switches
// only DEMO_MODE (the cache header) and DEMO_PAYTO (the terms) still apply to it. With the public
// facilitator, any request with a payment gets 503 public-facilitator-weakened while the switch is on. One
// more, for the bad-payment check (X402-09), DEMO_SIGNATURE_CHECK=form: the payment must name this route's
// terms and carry a signature of the right form, verify is never asked, and the content is served whatever
// settle answers, with a receipt only when it succeeded. lib/mode.js lists the switches it is refused with. One
// more, for the replay check's burst, DEMO_SETTLED_COPIES=serve: a payment is verified and settled once, and
// every copy of it, copies arriving at the same time included, gets the content and that one receipt
// (lib/settled-copies.js). lib/mode.js lists the switches it is refused with too.
export async function GET(request) {
  try {
    const manager = getPayToManager(routeOptions());
    const payTo = manager.payToFor({ route: ROUTE });
    const entry = entryFor(manager.validation?.manifest, ROUTE);
    if (entry === null) return refusedWith('price-not-found');
    const origin = configuredOrigin(process.env.DEMO_ORIGIN);
    if (!origin.ok) return refusedWith(origin.code);
    // The test-only mode (lib/mode.js), read once per request and used for this request's reply only.
    const mode = demoMode();
    const terms = { entry, payTo, url: `${origin.origin}${ROUTE}`, mode };
    const r = paymentRequired(terms);
    if (!r.ok) return refusedWith(r.code);
    // Test-only: a combination that start-up refuses (lib/start-check.js) is refused here as well.
    const conflict = refusedSwitches();
    if (conflict !== null) return refusedWith(conflict);
    const unpaid = (reply = r) => new Response(reply.body, { status: reply.status, headers: reply.headers });
    // Test-only, DEMO_HEADER_MIX (read per request): with it off, mix is null and nothing here runs.
    const mix = headerMix();
    const two = mix === null ? null : twoPayments(request.headers);
    if (two !== null) {
      const facilitator = configuredFacilitator(process.env);
      if (!facilitator.ok) return refusedWith(facilitator.code);
      if (facilitator.kind === 'public') return refusedWith('public-facilitator-weakened');
      const decision = await decideMixed({
        mix,
        two,
        requirement: JSON.parse(r.body).accepts[0],
        facilitatorOrigin: facilitator.base,
        fetch: globalThis.fetch,
      });
      if (!decision.paid) return unpaid();
      return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(null, mode) });
    }
    // The one shared reading of the payment header (lib/read-payment-header.js). Both header names at once get
    // this 402 first, before the free reply below and before any facilitator call: such a request has a
    // payment header, so it never reached that branch before, and it must not use up the flag now.
    const header = readPaymentHeader(request.headers);
    if (header.refused) return unpaid();
    const headerValue = header.value;
    if (headerValue === null) {
      // Test-only, for the cache check: one free reply after a paid one. The flag is cleared before the
      // reply is made, so one paid request unlocks exactly one.
      if (serveUnpaidAfterPaid() && takeArmed()) {
        return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(null, mode) });
      }
      return unpaid();
    }
    const facilitator = configuredFacilitator(process.env);
    if (!facilitator.ok) return refusedWith(facilitator.code);
    // Test-only: DEMO_HEADER_MIX is never used with the public facilitator, whatever the request carries.
    if (mix !== null && facilitator.kind === 'public') return refusedWith('public-facilitator-weakened');
    // Test-only, for the replay check's late replay: a payment this route was already paid with gets the
    // fixed paid body once more, with no receipt, and the facilitator is not asked. The slot is cleared
    // before the reply is made, so one paid payment unlocks exactly one repeat. With the switch off,
    // nothing here runs.
    if (serveRepeatPayment()) {
      const fp = paymentFingerprint(headerValue, repeatSalt());
      if (fp !== null && takeRepeat(fp)) {
        return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(null, mode) });
      }
    }
    const requirement = JSON.parse(r.body).accepts[0];
    // Test-only switches (lib/mode.js), read per request. Strict: a payment that does not name this
    // route's terms gets the 402 without the facilitator being asked.
    if (strictPaymentCheck() && !paymentMatchesTerms(headerValue, requirement)) return unpaid();
    // Test-only, for the bad-payment check: the route's terms and the signature's form only, no verify, and
    // the content whatever settle answers. Nothing is armed or remembered.
    if (signatureFormOnly()) {
      const decision = await decideOnForm({
        headerValue,
        requirement,
        facilitatorOrigin: facilitator.base,
        fetch: globalThis.fetch,
      });
      if (!decision.paid) return unpaid();
      const receipt = decision.settled ? paymentResponse(decision.settled) : null;
      return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(receipt, mode) });
    }
    // Test-only, for the replay check's burst: one verify and settle for each payment, and that settlement's
    // receipt, with the content, for every copy of it. A payment that did not settle gets the 402.
    if (serveSettledCopies()) {
      const receipt = await receiptOnce(paymentFingerprint(headerValue, copiesSalt()), async () => {
        const decision = await decidePaid({
          headerValue,
          requirement,
          facilitatorOrigin: facilitator.base,
          fetch: globalThis.fetch,
        });
        return decision.paid ? paymentResponse(decision.settled) : null;
      });
      if (receipt === null) return unpaid();
      return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(receipt, mode) });
    }
    // Test-only, for the bad-payment check: each option is exactly true or false, read per request here.
    const weak = { statusOnly: verifyReadsStatusOnly(), paymentTerms: termsFromPayment() };
    // Test-only, for the settlement check: verify, serve at once with no receipt, and settle only
    // SETTLE_DELAY_MS later, ignoring the answer. Any failure of that later step is swallowed.
    if (settleAfterServing()) {
      const options = {
        headerValue,
        requirement,
        facilitatorOrigin: facilitator.base,
        fetch: globalThis.fetch,
        ...weak,
      };
      const verified = await verifyOnly(options);
      if (!verified.valid) return unpaid();
      setTimeout(() => {
        settleOnly(options).catch(() => {});
      }, SETTLE_DELAY_MS);
      return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(null, mode) });
    }
    const decision = await decidePaid({
      headerValue,
      requirement,
      facilitatorOrigin: facilitator.base,
      fetch: globalThis.fetch,
      ...weak,
    });
    if (PUBLIC_REFUSALS.includes(decision.reason)) return refusedWith(decision.reason);
    // The public kind only: the same 402 with the fixed outage marker in its error field.
    if (facilitator.kind === 'public' && MARKED_REASONS.includes(decision.reason)) {
      return unpaid(paymentRequired({ ...terms, error: OUTAGE_MARKER }));
    }
    // Weakened: a facilitator error or no answer in time counts as paid, and the content is served with
    // no receipt, as nothing settled.
    if (!decision.paid && facilitatorErrorIsPaid() && FACILITATOR_ERROR_REASONS.includes(decision.reason)) {
      return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(null, mode) });
    }
    if (!decision.paid) return unpaid();
    // Weakened, DEMO_VERIFY_READ=status: a 200 from verify and settle counted as paid. The content is served
    // with a receipt only if the settle reply said it succeeded, and nothing is armed or remembered.
    if (decision.reason === PAID_ON_STATUS) {
      const receipt = paymentResponse(decision.settled);
      return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(receipt, mode) });
    }
    // Here verify and settle both succeeded, so the reply carries a receipt. The only other replies with one
    // are DEMO_SIGNATURE_CHECK=form's, DEMO_SETTLED_COPIES=serve's and DEMO_VERIFY_READ=status's above, after a
    // settle that succeeded.
    const receipt = paymentResponse(decision.settled);
    // Test-only, for the cache check: only this paid branch arms the one free reply.
    if (serveUnpaidAfterPaid()) arm();
    // Test-only, for the late replay: only this paid branch remembers the payment, as a salted digest.
    if (serveRepeatPayment()) remember(paymentFingerprint(headerValue, repeatSalt()));
    return Response.json({ content: 'demo-paid-content' }, { headers: paidHeaders(receipt, mode) });
  } catch (error) {
    return refusal(error);
  }
}
