# Authorisation: the second public test facilitator, for the private seller copy

Date: 16 December 2026
Given by: the owner of this repository (GitHub: dabsfv).

URL named: the second public test facilitator, label F2. Its address is kept in private/, not in this record.

Seller: the private seller copy, label S2. Its host is kept in private/, not in this record. It is deployed from the owner's private repository for S2 (first commit 8439025). It holds one secret: a test-only API key for F2, held in its environment, read for each call to F2 only to sign that call's token, and never kept, logged or returned. Its routes are /api/first and /api/second, each asking 0.001 test USDC on Base Sepolia (eip155:84532).

What this allows: S2 may send POST requests to the /verify and /settle paths of F2, for test USDC on Base Sepolia only, and only for a payment that has passed S2's own checks. Each call carries its own signed token, valid for 120 seconds, for that one address. Those checks are: the signed recipient is the route's own pay-to address, the value is exactly 1000 base units, the network and asset are right, the payment has not expired, and the payer is 0xFA0E9062789DE095873c4b15dc937c646b513faf, the only payer S2 accepts. Anything else is refused by S2 with no call. With no usable key, S2 makes no call. The owner may also send one GET to the /supported path of F2 by hand from their own computer, at most 3 times in all.

Calls: one payment is one verify call, then one settle call only if verify accepts it. The same payment sent again causes one verify call, and a settle call only if verify accepts it. A payment made for one route and sent to the other causes no call. A request without payment causes no call. Calls are one at a time, with deadlines of 3 and 6 seconds, no retries, and redirects are never followed. First, one run of X402-04 alone, one payment: 1 verify and at most 1 settle call. Only after that run is reviewed, at most one run of all three checks, 7 payments: at most 7 verify and 7 settle calls. The written cap is 8 verify and 8 settle calls.

Bursts: off. A burst sends ten copies of one payment at once, which would mean up to ten calls to F2 together. Our rules need the operator's written agreement for that, and we have none.

Calls made, as of 16 December 2026:

- 15 December 2026: one GET to the /supported path, by hand from the owner's computer, HTTP 200 (no payment made).
- 16 December 2026: the first run, X402-04 alone, one payment: 1 verify call and 1 settle call by S2 to F2. The payment settled; the seller's own log shows one paid line, and a public block explorer shows one new outgoing transfer of 0.001 test USDC from the buyer wallet to the first route's pay-to address.
- 16 December 2026: the full run of three checks, no burst, 7 payments, using the second signed authorisation file: 7 verify calls by S2 to F2, by the plan of the checks (not counted from the seller's log), and 6 settle calls. The 6 settles are confirmed on a public block explorer: six new outgoing transfers of 0.001 test USDC from the buyer wallet, five to the first route's pay-to address and one to the second's. The late replay and the cross-route payment did not settle.
- In all: 1 supported call, 8 verify, 7 settle. The verify figure is not confirmed from a log.

Review of the first run, 16 December 2026: both X402-04 results found no problem, covering only what that check tried. The on-chain transfer matches the one payment. The run is therefore treated as reviewed, and the record's next step is allowed: at most one run of all three checks (7 payments). For that run, a second signed authorisation file was made for the same host, with the same dates and limits, and with its run allowance raised from 1 to 2.

Outcome of the full run, 16 December 2026: four results found no problem (late replay, cross-route, paid headers, unpaid after paid), covering only what those checks tried. Two parts were left out and could not be verified (burst, query variants). The cap of 8 verify and 8 settle is now reached on verify; no further run is allowed under this record without a new record and a new signed authorisation.

Basis: the operator's public documentation and terms were read on 15 December 2026, from a copy whose date we could not confirm. The terms contain clauses on testing for vulnerabilities without written authorisation and on benchmarking. We have no legal view on whether our use falls under them. Our calls are the ordinary verify and settle calls, made by the owner's own test seller, for test money only, at the caps above. This is an open question for the solicitor, and this record is not permission from the operator. The operator has not been contacted.

If the operator objects or asks us to stop: all runs stop at once; the API key is deleted at the operator; S2 is deployed with payments refused, or its Netlify project is deleted; this file is deleted and the date noted in its place; no further calls are made, and there is no argument.

Status: this is the owner's own written record under the rule in CLAUDE.md. It is not permission from the operator of the service.
