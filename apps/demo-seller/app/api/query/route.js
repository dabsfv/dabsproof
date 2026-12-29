import { createHash } from 'node:crypto';
import { getPayToManager } from '@dabsproof/fixkit/next';
import { entryFor } from '../../../lib/entry.js';
import { configuredFacilitator } from '../../../lib/facilitator.js';
import { ignoreQueryBinding } from '../../../lib/mode.js';
import { configuredOrigin } from '../../../lib/origin.js';
import { decidePaid, paymentResourceProblem } from '../../../lib/paid.js';
import { routeOptions } from '../../../lib/payto.js';
import { readPaymentHeader } from '../../../lib/read-payment-header.js';
import { refusal, refusedWith } from '../../../lib/respond.js';
import { paidHeaders, paymentRequired, paymentResponse } from '../../../lib/x402.js';

export const dynamic = 'force-dynamic';

const ROUTE = '/api/query';
const CONTENT = 'demo-query-content';

/** The fixed text plus the first 8 hex characters of the query's SHA-256: the same at the same query, and no input echoed. */
const contentFor = (search) => `${CONTENT}-${createHash('sha256').update(search, 'utf8').digest('hex').slice(0, 8)}`;

// A test-only fake paid path for the query part of the route check (X402-03.query-variants). Its
// content depends on the query, and by default a payment counts only at the query it was made for: the
// 402 names the request's query in resource.url, and a payment whose stated resource.url is not exactly
// that URL gets the same 402 before any facilitator call. The stated resource is not covered by the
// payment's signature, so this compares only what the payment says it was made for. With the test-only
// switch DEMO_QUERY_BINDING=ignore (lib/mode.js), read per request, that comparison is skipped, so a
// payment made at one query is accepted at another. Like /api/paid it otherwise trusts whatever the
// configured facilitator approves; it never logs or stores the payment header or its payload, and it
// says nothing about real facilitators, buyers or settlement. It reads no other test-only switch except
// the two for the payment header (X402-05), through the shared reading in lib/read-payment-header.js. It
// works with a facilitator set in DEMO_FACILITATOR_URL (a literal 127.0.0.1 origin) only: the public
// facilitator setting, or none, gives 503 with a refusal code and calls nothing. Paid gives 200 with
// Cache-Control: private, no-store and a PAYMENT-RESPONSE receipt; every unpaid outcome gives the 402
// (Cache-Control: no-store) with no receipt. Fix kit refusals stay 503 and come first.
export async function GET(request) {
  try {
    const manager = getPayToManager(routeOptions());
    const payTo = manager.payToFor({ route: ROUTE });
    const entry = entryFor(manager.validation?.manifest, ROUTE);
    if (entry === null) return refusedWith('price-not-found');
    const origin = configuredOrigin(process.env.DEMO_ORIGIN);
    if (!origin.ok) return refusedWith(origin.code);
    // The query as the URL parser gives it; the 402 keeps it, and the comparison below uses the 402's
    // own resource.url, so the two are one string.
    const search = new URL(request.url).search;
    const r = paymentRequired({ entry, payTo, url: `${origin.origin}${ROUTE}${search}`, keepQuery: true });
    if (!r.ok) return refusedWith(r.code);
    const required = JSON.parse(r.body);
    const expectedUrl = required.resource.url;
    const unpaid = () => new Response(r.body, { status: r.status, headers: r.headers });
    // The one shared reading of the payment header (lib/read-payment-header.js): both header names at once get
    // the 402 before any facilitator call, unless a test-only switch for X402-05 says otherwise.
    const header = readPaymentHeader(request.headers);
    if (header.refused) return unpaid();
    const headerValue = header.value;
    if (headerValue === null) return unpaid();
    const facilitator = configuredFacilitator(process.env);
    if (!facilitator.ok) return refusedWith(facilitator.code);
    // The local facilitator only: the public one is never asked from this route.
    if (facilitator.kind !== 'local') return refusedWith('facilitator-not-given');
    // Bound to the query unless the test-only switch is on: a payment made for another URL gets the 402,
    // and the facilitator is not asked.
    if (!ignoreQueryBinding() && paymentResourceProblem(headerValue, expectedUrl) !== null) return unpaid();
    const decision = await decidePaid({
      headerValue,
      requirement: required.accepts[0],
      facilitatorOrigin: facilitator.base,
      fetch: globalThis.fetch,
    });
    if (!decision.paid) return unpaid();
    // Only here, after verify and settle both succeeded, does the reply carry a receipt.
    const receipt = paymentResponse(decision.settled);
    return Response.json({ content: contentFor(new URL(expectedUrl).search) }, { headers: paidHeaders(receipt) });
  } catch (error) {
    return refusal(error);
  }
}
