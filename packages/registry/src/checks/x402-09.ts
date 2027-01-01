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
  version: 3,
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
      'The seller returned the paid content for a payment whose signature was not valid, or for a correctly signed payment for less than the route asks.',
    'found-no-problem': `The seller refused a payment whose signature was not valid and a correctly signed payment for less than the route asks, and then took one ordinary payment. ${COVERS_ONLY}`,
    'could-not-verify': `${COULD_NOT_VERIFY} Here that also covers a route that gave no payment terms at first, a payment that could not be sent, a server error or no answer, a reply saying the seller's facilitator ${FACILITATOR_GLOSS} was not available, an ordinary payment afterwards that was not accepted, and a reply that could not be read. A refusal counts only if the route still takes an ordinary payment.`,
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
        'found-a-problem': 'The seller returned the paid content for a payment whose signature was not valid.',
        'found-no-problem': `The seller refused one payment whose signature was not valid, and then took one ordinary payment. ${COVERS_ONLY}`,
      },
    },
    {
      id: 'X402-09.own-terms',
      title: 'A payment for less than the route asks is refused',
      kind: 'live',
      live: {
        'found-a-problem':
          'The seller returned the paid content for a correctly signed payment for less than the route asks.',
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
  ],
} satisfies CheckInput;
