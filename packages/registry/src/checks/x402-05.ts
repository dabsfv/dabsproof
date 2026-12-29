import type { CheckInput } from '../schema.js';
import { BASE_SEPOLIA, COULD_NOT_VERIFY, COVERS_ONLY, FIRST_DATE, FIRST_VERSION, GENERAL_GUIDANCE } from '../shared.js';

// The texts of the two live parts, which share them.
const LIVE_TEXTS = {
  'found-a-problem':
    'For one request carrying two payments, your service settled more than one, or settled a different payment from the one it checked.',
  'found-no-problem': `Your service refused the request, or checked, settled and delivered for exactly one of the two payments. ${COVERS_ONLY}`,
};

export const x402_05 = {
  id: 'X402-05',
  version: 2,
  status: 'experimental',
  title: 'The payment header is read once and kept out of logs',
  severity: 'medium',
  kind: 'both',
  whatItTests:
    'Whether your service, given one request that carries two different payments, checks, settles and delivers for one of them only, and whether it keeps signed payments out of logs. The two payments are different payments: one under each header name (`PAYMENT-SIGNATURE` and `X-PAYMENT`), or one on each of two lines of the same header.',
  whatSomeoneCouldDo:
    'Send two different payments in one request, so that one part of your service checks one payment and another part settles the other. Or take a signed payment from a log and use it before it is settled.',
  preconditions: ['ownership-verified', 'seller-uses-our-standin-facilitator', 'code-access'],
  appliesTo: { x402Versions: [2], schemes: ['exact'], networks: [BASE_SEPOLIA] },
  budget: { draft: true, requestsPerRoute: 4, burst: 0, routes: 1, payments: 5 },
  evidence: ['request-record', 'code-citation', 'config-finding'],
  outcomes: {
    'found-a-problem':
      'For one request carrying two payments, your service settled more than one, or settled a different payment from the one it checked. Or it wrote a signed payment to a log.',
    'found-no-problem': `For one request carrying two payments, your service refused the request, or checked, settled and delivered for exactly one of them, and the logs checked held no signed payments. ${COVERS_ONLY}`,
    'could-not-verify': COULD_NOT_VERIFY,
    'not-applicable': 'This route does not take payments.',
  },
  remediation: {
    summary:
      'Use one payment for every step: check, settle and deliver for the same one. Refusing a request with two payments is one way to do that.',
    steps: [
      'Read the payment in one place, and pass that one decoded payment to every later step.',
      'Never check one payment and settle another, and never settle two payments for one request.',
      'Never log the payment header, its signature or its nonce. Log only that a payment was present.',
    ],
    generalGuidance: GENERAL_GUIDANCE,
  },
  subChecks: [
    {
      id: 'X402-05.duplicate-header',
      title: 'A request carrying the payment header twice',
      kind: 'live',
      live: LIVE_TEXTS,
    },
    {
      id: 'X402-05.legacy-header',
      title: 'A request carrying both the current header (`PAYMENT-SIGNATURE`) and the older header (`X-PAYMENT`)',
      kind: 'live',
      live: LIVE_TEXTS,
    },
    { id: 'X402-05.logging', title: 'The payment header is written to logs', kind: 'static' },
  ],
  references: [],
  changelog: [
    { version: 1, date: FIRST_DATE, change: FIRST_VERSION },
    {
      version: 2,
      date: '2026-12-29',
      change:
        'The live parts .duplicate-header and .legacy-header now judge what happens to two different payments sent in one request, not whether the request is refused: a problem is more than one settlement, or a settlement of a payment other than the one checked. Each live part now has its own texts for found a problem and found no problem. The fix advice no longer asks for a refusal; refusing is one way to use one payment for every step. The seller must use our stand-in facilitator. The budget is now 4 requests and 5 payments. The static logging part is unchanged.',
    },
  ],
} satisfies CheckInput;
