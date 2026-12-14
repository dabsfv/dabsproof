import type { CheckInput } from '../schema.js';
import { BASE_SEPOLIA, COULD_NOT_VERIFY, COVERS_ONLY, FIRST_DATE, FIRST_VERSION, GENERAL_GUIDANCE } from '../shared.js';

export const x402_04 = {
  id: 'X402-04',
  version: 3,
  status: 'experimental',
  title: 'Paid responses cannot be cached and re-served',
  severity: 'medium',
  escalation: [{ to: 'high', when: 'the paid content is specific to the payer' }],
  kind: 'live',
  whatItTests:
    'Whether a shared cache, such as a CDN, could store a paid response and give it to people who have not paid.',
  whatSomeoneCouldDo: 'Get paid content free from a cache, after someone else has paid for it.',
  preconditions: ['ownership-verified'],
  appliesTo: { x402Versions: [2], schemes: ['exact'], networks: [BASE_SEPOLIA] },
  budget: { draft: true, requestsPerRoute: 6, burst: 0, routes: 1, payments: 1 },
  evidence: ['request-record'],
  outcomes: {
    'found-a-problem':
      'A paid response could be stored by a shared cache, or was served without payment after a paid request.',
    'found-no-problem': `Paid responses were marked as not to be stored, and were not served again without payment. ${COVERS_ONLY}`,
    'could-not-verify': COULD_NOT_VERIFY,
    'not-applicable': 'This route does not take payments.',
  },
  remediation: {
    summary:
      'Mark every paid response as private and not to be stored, and make sure no cache in front of paid routes ignores that.',
    steps: [
      'Send `Cache-Control: private, no-store` on every paid response, and `Cache-Control: no-store` on every 402 reply.',
      'Check that your hosting or CDN settings do not cache paid routes whatever the headers say.',
    ],
    generalGuidance: GENERAL_GUIDANCE,
  },
  subChecks: [
    {
      id: 'X402-04.paid-headers',
      title: 'Paid responses tell caches not to store them',
      kind: 'live',
      live: {
        'found-a-problem':
          'The paid reply did not tell shared caches not to store it: its Cache-Control header was missing, or held none of a plain no-store, a plain private (one without a list of header names), or no-cache.',
        'found-no-problem': `The paid reply's Cache-Control header included no-store or private. ${COVERS_ONLY}`,
      },
    },
    {
      id: 'X402-04.unpaid-after-paid',
      title: 'A request without payment, sent after a paid one, gets the paid content',
      kind: 'live',
      live: {
        'found-a-problem':
          'A request without payment, sent after a paid one, got a successful reply with the same body as the paid reply.',
        'found-no-problem': `A request without payment, sent after a paid one, was refused with a request for payment. ${COVERS_ONLY}`,
      },
    },
  ],
  references: [],
  changelog: [
    { version: 1, date: FIRST_DATE, change: FIRST_VERSION },
    {
      version: 2,
      date: '2026-12-14',
      change:
        'The live parts .paid-headers and .unpaid-after-paid now have texts of their own for found a problem and found no problem, so each describes only what that part ran. The other texts are unchanged.',
    },
    {
      version: 3,
      date: '2026-12-14',
      change:
        'The .paid-headers judge now treats only a plain private or no-store as acceptable, and reads quoted directive arguments properly, so private with a list of header names no longer counts, and no-store with a value gives could not verify. The version 2 found-a-problem text of .paid-headers was replaced, because it would be false under the stricter judge. The other texts are unchanged.',
    },
  ],
} satisfies CheckInput;
