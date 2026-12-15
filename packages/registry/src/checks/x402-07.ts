import type { CheckInput } from '../schema.js';
import { BASE_SEPOLIA, COULD_NOT_VERIFY, COVERS_ONLY, FIRST_DATE, FIRST_VERSION, GENERAL_GUIDANCE } from '../shared.js';

export const x402_07 = {
  id: 'X402-07',
  version: 2,
  status: 'experimental',
  title: 'One pay-by-use payment, one delivery, one settlement',
  severity: 'high',
  kind: 'live',
  whatItTests:
    'For routes that charge by use, the order in which your service serves and settles: whether copies of one signed pay-by-use payment, sent together or later, are served before that payment settles, so that it is served more than once. This version does not test pay-by-use routes live.',
  whatSomeoneCouldDo:
    'Pay once and receive the paid work several times, by sending copies of one pay-by-use payment at the same moment or again after it has settled.',
  preconditions: ['ownership-verified', 'upto-route'],
  appliesTo: { x402Versions: [2], schemes: ['upto'], networks: [BASE_SEPOLIA] },
  budget: { draft: true, requestsPerRoute: 12, burst: 10, routes: 1, payments: 2 },
  evidence: ['request-record', 'payment-terms', 'settlement-receipt'],
  outcomes: {
    'found-a-problem':
      'Copies of one pay-by-use payment were served more than once, or the work was served for a payment that did not settle.',
    'found-no-problem': `Each pay-by-use payment was served once at most, and only for a payment that settled. ${COVERS_ONLY}`,
    'could-not-verify': COULD_NOT_VERIFY,
    'not-applicable': 'This route does not use pay-by-use payments.',
  },
  remediation: {
    summary:
      'Record each pay-by-use payment as used before you start the work, in one step that cannot run twice for the same payment, and settle it once.',
    steps: [
      'Before serving, record the payment as used, in one indivisible step that also checks it was not used already.',
      'Refuse a request that carries a payment already recorded as used, whether or not it has settled yet.',
      'Settle each payment once, for no more than the amount signed, and do not serve it again if settlement fails.',
    ],
    generalGuidance: GENERAL_GUIDANCE,
  },
  subChecks: [
    {
      id: 'X402-07.burst-over-cap',
      title: 'Several copies of one pay-by-use payment sent at the same moment',
      kind: 'live',
    },
    {
      id: 'X402-07.single-over-remaining',
      title: 'The same pay-by-use payment sent again after it has settled',
      kind: 'live',
    },
  ],
  references: [],
  changelog: [
    { version: 1, date: FIRST_DATE, change: FIRST_VERSION },
    {
      version: 2,
      date: '2026-12-15',
      change:
        'The texts now describe a pay-by-use payment as one signed payment that appears to be settled once, for at most the amount signed, with no running tab. This comes from reading the installed package and has not been run. The check is now about the order in which your service serves and settles: whether copies of that one payment are served before it settles, so that it is served more than once. The two sub-check IDs are kept; their titles now describe copies sent at the same moment and a copy sent after settlement. This version still does not test pay-by-use routes live.',
    },
  ],
} satisfies CheckInput;
