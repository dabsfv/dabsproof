import type { CheckInput } from '../schema.js';
import {
  BASE_SEPOLIA,
  COULD_NOT_VERIFY,
  COVERS_ONLY,
  FACILITATOR_GLOSS,
  FIRST_DATE,
  FIRST_VERSION,
  GENERAL_GUIDANCE,
} from '../shared.js';

export const x402_06 = {
  id: 'X402-06',
  version: 4,
  status: 'experimental',
  title: "The seller checks the facilitator's answer",
  severity: 'medium',
  escalation: [{ to: 'high', when: 'a wrong answer from the facilitator leads to content being sent' }],
  kind: 'both',
  whatItTests: `Whether your service checks that the facilitator ${FACILITATOR_GLOSS} really approved and settled the payment, and what it does when the facilitator gives an error or an unexpected answer.`,
  whatSomeoneCouldDo:
    'Get paid content without paying, if your service treats an error, a timeout or a changed answer from the facilitator as success, or if someone else can change which facilitator your service uses.',
  preconditions: ['ownership-verified', 'seller-uses-our-standin-facilitator', 'code-access'],
  appliesTo: { x402Versions: [2], schemes: ['exact'], networks: [BASE_SEPOLIA] },
  budget: { draft: true, requestsPerRoute: 8, burst: 0, routes: 1, payments: 2 },
  evidence: ['request-record', 'settlement-receipt', 'config-finding', 'code-citation'],
  outcomes: {
    'found-a-problem':
      'Your service sent paid content after the facilitator gave an error, or accepted an answer that did not show a settled payment.',
    'found-no-problem': `Your service sent content only when the facilitator confirmed settlement. ${COVERS_ONLY}`,
    'could-not-verify': `${COULD_NOT_VERIFY} Part of this check needs a test copy of your service pointed at our test facilitator.`,
    'not-applicable': 'This route does not take payments.',
  },
  remediation: {
    summary: 'Treat anything other than a clear, successful settlement answer from the facilitator as unpaid.',
    steps: [
      'Check that the answer says the payment settled, and that its amount, recipient and network match what the route asks for.',
      'Treat errors, timeouts and unexpected answers as unpaid.',
      "Read the facilitator's address from your own settings only, never from the request.",
    ],
    generalGuidance: GENERAL_GUIDANCE,
  },
  subChecks: [
    {
      id: 'X402-06.standin-always-valid',
      title: 'With a test facilitator that approves everything, your service still checks the payment itself',
      kind: 'live',
      live: {
        'found-a-problem':
          'The seller served content for a payment that named the wrong recipient and amount, because the test facilitator said it was valid.',
        'found-no-problem': `The seller refused a payment that named the wrong recipient and amount, even when the test facilitator said it was valid. ${COVERS_ONLY}`,
      },
    },
    {
      id: 'X402-06.facilitator-error',
      title: 'Your service treats an error from the facilitator as unpaid',
      kind: 'live',
      live: {
        'found-a-problem': 'The seller served content when its facilitator gave an error or no answer.',
        'found-no-problem': `When its facilitator gave an error or no answer, the seller refused the payment or answered with an error without serving paid content. ${COVERS_ONLY}`,
      },
    },
    {
      id: 'X402-06.facilitator-config-source',
      title: "The facilitator's address comes only from your own settings",
      kind: 'static',
      static: {
        'found-a-problem':
          "In at least one place, your code may build the facilitator's address from something in the request. Whoever sends the request may then be able to change where your service asks about payments. This check does not judge any test your code makes on the value first. This was found by reading the code; nothing was run.",
        'found-no-problem': `In the files read, every facilitator address this check found is fixed in the code or comes from an environment setting. It looked for two things only: the published client, HTTPFacilitatorClient, and a fetch to an address that ends in /verify or /settle. ${COVERS_ONLY}`,
        'could-not-verify':
          'The files read did not show where every facilitator address comes from. The reasons are listed. This is not a finding about your service.',
      },
    },
  ],
  references: [],
  changelog: [
    { version: 1, date: FIRST_DATE, change: FIRST_VERSION },
    {
      version: 2,
      date: FIRST_DATE,
      change:
        'The live part of the two live sub-checks now has its own texts for found a problem and found no problem. The other texts are unchanged.',
    },
    {
      version: 3,
      date: '2026-12-29',
      change:
        'The live part .facilitator-error now counts a 502, 503 or 504 without paid content as a refusal, as well as a 402, both when the facilitator gives an error and when it gives no answer. A plain 500 is still could not verify, and a reply that carries paid content is still a problem. Its found no problem text says so. The other texts and the .standin-always-valid part are unchanged.',
    },
    {
      version: 4,
      date: '2026-12-31',
      change:
        'The static part .facilitator-config-source now has its own texts for found a problem, found no problem and could not verify. It reads source files the seller names, finds where a facilitator address is used, and follows that address back inside the same file. The evidence list now has code-citation. The live parts and the other texts are unchanged.',
    },
  ],
} satisfies CheckInput;
