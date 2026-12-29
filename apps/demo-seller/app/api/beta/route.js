import { getPayToManager } from '@dabsproof/fixkit/next';
import { entryFor } from '../../../lib/entry.js';
import { configuredFacilitator, MARKED_REASONS, OUTAGE_MARKER, PUBLIC_REFUSALS } from '../../../lib/facilitator.js';
import { demoMode, sharedPayTo } from '../../../lib/mode.js';
import { configuredOrigin } from '../../../lib/origin.js';
import { decidePaid } from '../../../lib/paid.js';
import { routeOptions } from '../../../lib/payto.js';
import { readPaymentHeader } from '../../../lib/read-payment-header.js';
import { refusal, refusedWith } from '../../../lib/respond.js';
import { paidHeaders, paymentRequired, paymentResponse } from '../../../lib/x402.js';

export const dynamic = 'force-dynamic';

const ROUTE = '/api/beta';
const PAID_ROUTE = '/api/paid';

// A second test-only fake paid path, for the route check (X402-03): the same price as /api/paid, its
// own body, and the same headers through the same helpers. Like /api/paid it has no check of its own
// and trusts whatever the configured facilitator approves; it never logs or stores the payment header
// or its payload, and it says nothing about real facilitators, buyers or settlement. By default its
// pay-to address is its own (index 3 in the mapping, from the same test xpub as every route), so the
// facilitator's recipient check refuses a payment made for /api/paid. With the test-only switch
// DEMO_PAYTO=shared (lib/mode.js), read per request, it uses /api/paid's address instead, so a payment
// made for /api/paid carries this route's terms too. The payment header is read through the shared
// lib/read-payment-header.js, with its two test-only switches for X402-05. Fix kit refusals stay 503 and come
// first.
export async function GET(request) {
  try {
    const manager = getPayToManager(routeOptions());
    const payTo = manager.payToFor({ route: sharedPayTo() ? PAID_ROUTE : ROUTE });
    const entry = entryFor(manager.validation?.manifest, ROUTE);
    if (entry === null) return refusedWith('price-not-found');
    const origin = configuredOrigin(process.env.DEMO_ORIGIN);
    if (!origin.ok) return refusedWith(origin.code);
    // The test-only mode (lib/mode.js), read once per request and used for this request's reply only.
    const mode = demoMode();
    const terms = { entry, payTo, url: `${origin.origin}${ROUTE}`, mode };
    const r = paymentRequired(terms);
    if (!r.ok) return refusedWith(r.code);
    const unpaid = (reply = r) => new Response(reply.body, { status: reply.status, headers: reply.headers });
    // The one shared reading of the payment header (lib/read-payment-header.js): both header names at once get
    // the 402 before any facilitator call, unless a test-only switch for X402-05 says otherwise.
    const header = readPaymentHeader(request.headers);
    if (header.refused) return unpaid();
    const headerValue = header.value;
    if (headerValue === null) return unpaid();
    const facilitator = configuredFacilitator(process.env);
    if (!facilitator.ok) return refusedWith(facilitator.code);
    const requirement = JSON.parse(r.body).accepts[0];
    const decision = await decidePaid({
      headerValue,
      requirement,
      facilitatorOrigin: facilitator.base,
      fetch: globalThis.fetch,
    });
    if (PUBLIC_REFUSALS.includes(decision.reason)) return refusedWith(decision.reason);
    // The public kind only: the same 402 with the fixed outage marker in its error field.
    if (facilitator.kind === 'public' && MARKED_REASONS.includes(decision.reason)) {
      return unpaid(paymentRequired({ ...terms, error: OUTAGE_MARKER }));
    }
    if (!decision.paid) return unpaid();
    // Only here, after verify and settle both succeeded, does the reply carry a receipt.
    const receipt = paymentResponse(decision.settled);
    return Response.json({ content: 'demo-beta-content' }, { headers: paidHeaders(receipt, mode) });
  } catch (error) {
    return refusal(error);
  }
}
