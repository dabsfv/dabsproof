import type { CheckInput } from '../schema.js';
import {
  BASE_SEPOLIA,
  COULD_NOT_VERIFY,
  COVERS_ONLY,
  FACILITATOR_GLOSS,
  FIRST_VERSION,
  GENERAL_GUIDANCE,
} from '../shared.js';

export const x402_09 = {
  id: 'X402-09',
  version: 4,
  status: 'experimental',
  title: 'A payment with a bad signature, or for too little, is refused',
  severity: 'high',
  kind: 'live',
  whatItTests:
    "Whether your service refuses two bad payments: a payment that copies the route's own terms but was signed by no one, and a correctly signed payment for less than the route asks.",
  whatSomeoneCouldDo:
    'Get paid content without paying, by sending a payment whose signature is not valid, or pay less than the route asks, by sending a correctly signed payment for a lower amount.',
  preconditions: ['ownership-verified'],
  appliesTo: { x402Versions: [2], schemes: ['exact'], networks: [BASE_SEPOLIA] },
  budget: { draft: true, requestsPerRoute: 6, burst: 0, routes: 1, payments: 2 },
  evidence: ['request-record', 'settlement-receipt'],
  outcomes: {
    'found-a-problem':
      'The seller returned the same reply as to the paid ordinary request for a payment whose signature was not valid, or returned that same reply, or a receipt that says the payment settled, for a correctly signed payment for less than the route asks.',
    'found-no-problem': `The seller refused a payment whose signature was not valid and a correctly signed payment for less than the route asks, and then took one ordinary payment. ${COVERS_ONLY}`,
    'could-not-verify': `${COULD_NOT_VERIFY} Here that also covers a route that gave no payment terms at first, a payment that could not be sent, a server error or no answer, a reply saying the seller's facilitator ${FACILITATOR_GLOSS} was not available, an ordinary payment afterwards that was not accepted, a success reply to a bad payment that could not be matched to the paid reply, a refusal that came with the paid reply or a success receipt, and a reply that could not be read. A refusal counts only if the route still takes an ordinary payment.`,
    'not-applicable': 'This route does not take payments.',
  },
  remediation: {
    summary:
      'Send paid content only after your facilitator has said that the payment is valid and that it has settled.',
    steps: [
      "Read what the facilitator's answer says, not only whether the request to it succeeded: it must say the payment is valid, and then that the settlement succeeded.",
      "Ask the facilitator about the payment against your route's own terms, never against the terms the payment itself carries, so that a payment for less than the route asks is refused.",
      'Treat any other answer, an error or no answer as unpaid, and reply with a 402.',
    ],
    generalGuidance: GENERAL_GUIDANCE,
  },
  subChecks: [
    {
      id: 'X402-09.invalid-signature',
      title: 'A payment whose signature is not valid is refused',
      kind: 'live',
      live: {
        'found-a-problem':
          'The seller returned the same reply as to the paid ordinary request for a payment whose signature was not valid.',
        'found-no-problem': `The seller refused one payment whose signature was not valid, and then took one ordinary payment. ${COVERS_ONLY}`,
      },
    },
    {
      id: 'X402-09.own-terms',
      title: 'A payment for less than the route asks is refused',
      kind: 'live',
      live: {
        'found-a-problem':
          'The seller returned the same reply as to the paid ordinary request, or a receipt that says the payment settled, for a correctly signed payment for less than the route asks.',
        'found-no-problem': `The seller refused one correctly signed payment for less than the route asks, and then took one ordinary payment. ${COVERS_ONLY}`,
      },
    },
  ],
  references: [],
  changelog: [
    { version: 1, date: '2026-12-20', change: FIRST_VERSION },
    {
      version: 2,
      date: '2026-12-21',
      change:
        'Adds the own-terms part: a correctly signed payment for less than the route asks, which the seller should refuse. The budget is now 6 requests and 2 payments. The invalid-signature part is unchanged; its texts for found a problem and found no problem are the version 1 texts, now kept on that part. The entry title now names both parts.',
    },
    {
      version: 3,
      date: '2027-01-01',
      change:
        'The payment in the invalid-signature part now names the test wallet as its payer and carries a signature with the right form that no one made, so a seller that checks only the form, or takes any signature an address can be recovered from, should now be found. A seller that looks only at the recovered address, for example for its funds, may still refuse it. Versions 1 and 2 sent random bytes, which a check of the form alone would almost always refuse. The payment now copies the terms the ordinary payment would choose, not the first ones listed, and is not sent if there are none. Both parts now name the same wallet, so one can affect the other. The own-terms payment, the budget and the result texts are unchanged.',
    },
    {
      version: 4,
      date: '2027-01-01',
      change:
        "A success reply (any 2xx) to a bad payment is now a problem only if its body is the same as the paid reply to the ordinary payment, by digest and length, or, in the own-terms part only, if it carries a receipt that says the payment settled and passes the tests of the ordinary payment's receipt, with no error reason. Any other success reply is could not verify. A 402 that comes with that same body or, in the own-terms part, with a receipt that says success is could not verify too. The texts for found a problem now say that the seller returned the same reply as to the paid ordinary request. Versions 1 to 3 counted every success reply they could read as the paid content, even an empty one, so a seller that refused with a 200 and an error in the body was reported as a problem. The ordinary payment now follows a success reply as well as a clean refusal. A receipt on the reply to the invalid-signature payment is not counted, on a success reply or on a 402. The invalid-signature part now sends the caller's own request headers, as the other payments do. The two bad payments and the budget are unchanged.",
    },
  ],
} satisfies CheckInput;
