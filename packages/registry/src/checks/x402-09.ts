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
  version: 1,
  status: 'experimental',
  title: 'A payment whose signature is not valid is refused',
  severity: 'high',
  kind: 'live',
  whatItTests:
    "Whether your service refuses a payment whose signature is not valid: a payment that copies the route's own terms but was signed by no one.",
  whatSomeoneCouldDo: 'Get paid content without paying, by sending a payment whose signature is not valid.',
  preconditions: ['ownership-verified'],
  appliesTo: { x402Versions: [2], schemes: ['exact'], networks: [BASE_SEPOLIA] },
  budget: { draft: true, requestsPerRoute: 4, burst: 0, routes: 1, payments: 1 },
  evidence: ['request-record', 'settlement-receipt'],
  outcomes: {
    'found-a-problem': 'The seller returned the paid content for a payment whose signature was not valid.',
    'found-no-problem': `The seller refused one payment whose signature was not valid, and then took one ordinary payment. ${COVERS_ONLY}`,
    'could-not-verify': `${COULD_NOT_VERIFY} Here that also covers a route that gave no payment terms at first, a server error or no answer, a reply saying the seller's facilitator ${FACILITATOR_GLOSS} was not available, an ordinary payment afterwards that was not accepted, and a reply that could not be read. A refusal counts only if the route still takes an ordinary payment.`,
    'not-applicable': 'This route does not take payments.',
  },
  remediation: {
    summary:
      'Send paid content only after your facilitator has said that the payment is valid and that it has settled.',
    steps: [
      "Read what the facilitator's answer says, not only whether the request to it succeeded: it must say the payment is valid, and then that the settlement succeeded.",
      'Treat any other answer, an error or no answer as unpaid, and reply with a 402.',
    ],
    generalGuidance: GENERAL_GUIDANCE,
  },
  subChecks: [
    {
      id: 'X402-09.invalid-signature',
      title: 'A payment whose signature is not valid is refused',
      kind: 'live',
    },
  ],
  references: [],
  changelog: [{ version: 1, date: '2026-12-20', change: FIRST_VERSION }],
} satisfies CheckInput;
