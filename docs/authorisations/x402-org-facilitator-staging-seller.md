# Authorisation: the public test facilitator, for the paying staging seller

Date: 10 December 2026
Given by: the owner of this repository (GitHub: dabsfv).

URL named: https://x402.org/facilitator

Seller: https://pay-402.netlify.app, deployed from the owner's private repository dabsfv/pay-402 (first commit bb00e01). It holds no keys of any kind. Its routes are /api/first and /api/second, each asking 0.001 test USDC on Base Sepolia (eip155:84532).

What this allows: that seller may send POST requests to the /verify and /settle paths of that one URL, for test USDC on Base Sepolia only, and only for a payment that has passed the seller's own checks. Those checks are: the signed recipient is the route's own pay-to address, the value is exactly 1000 base units, the network and asset are right, the payment has not expired, and the payer is 0xFA0E9062789DE095873c4b15dc937c646b513faf, the only payer the seller accepts. Anything else is refused by the seller with no call.

Calls: one payment is one verify call, then one settle call only if verify accepts it. The same payment sent again causes one verify call, and a settle call only if verify accepts it. A payment made for one route and sent to the other causes no call. A request without payment causes no call. One full run of the three checks makes at most 7 verify calls and 7 settle calls. The three runs first planned on this authorisation, of 1, 6 and 7 payments, make at most 14 of each, and 14 of each is the written cap. Calls are one at a time, with deadlines of 3 and 6 seconds, no retries, and redirects are never followed.

Bursts: off. A burst sends ten copies of one payment at once, which would mean up to ten calls to the facilitator together. Our rules need the operator's written agreement for that, and we have none.

Calls made, as of 14 December 2026:

- 10 December: three runs of X402-04 alone, one payment each, could not verify. At most 3 verify and 3 settle calls in all. None of the three payments settled.
- 14 December: one run of X402-04 alone, one payment: 1 verify and 1 settle call.
- 14 December: one run of all three checks, 7 payments signed: 7 verify calls and at most 7 settle calls. 6 settle calls were expected, and 6 transfers settled.
- The run of 6 payments was not made. So the plan changed from runs of 1, 6 and 7 payments to runs of 1 and 7, plus the three runs on 10 December.
- In all: 11 payments signed, and at most 11 verify and 11 settle calls, within the written cap of 14 of each.

Basis: the public documentation, read on 10 December 2026 (https://x402.org, https://docs.x402.org/core-concepts/facilitator, https://docs.x402.org/core-concepts/network-and-token-support, https://docs.x402.org/dev-tools/facilitators), describes this facilitator as intended for development and testnet workflows, testnet only, with Base Sepolia supported. No operator, terms of use or rate limits are published on those pages. This was a reading of public documentation, not a legal review. The operator has not been contacted.

If the operator objects or asks us to stop: all runs stop at once; the seller is deployed with payments refused, or the Netlify project is deleted; this file is deleted and the date noted in its place; no further calls are made, and there is no argument.

Status: this is the owner's own written record under the rule in CLAUDE.md. It is not permission from the operator of the service.
