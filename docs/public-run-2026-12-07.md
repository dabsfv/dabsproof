# First run on the public facilitator, 7 December 2026

This records one run. On 7 December 2026 the owner of this repository ran the live script once against
the demo seller on this computer, with the seller using the public test facilitator. The run followed
[the runbook](../packages/runner/docs/public-run.md) and was not repeated.

It used test USDC on Base Sepolia only, from a public test faucet, in a throwaway wallet that was not
used again. The exit code was 2. The requests counted were 29, an upper bound on the requests sent to
the seller.

| Check | Result | What was seen |
| --- | --- | --- |
| X402-01 burst | Could not verify | The seller said its payment service gave no usable answer. |
| X402-01 late replay | Found no problem | |
| X402-02 balance race | Could not verify | Left out on purpose. |
| X402-03 query variants | Could not verify | The demo route serves the same content for any query. |
| X402-03 cross-route | Found no problem | |
| X402-04 paid headers | Found no problem | |
| X402-04 unpaid after paid | Found no problem | |
| X402-06, both live rows | Could not verify | Left out on purpose. |

That is 4 rows that found no problem and 5 that could not verify.

The burst sent 10 copies of one payment: 1 was answered with content, 8 were refused with a request for
payment, and 1 was unclear. The cause of the unclear copy is not known. It could be the seller's
3 second verify limit, a reply the seller could not read, a failed call, or a settle call that did not
succeed. Only the burst showed this; late replay and cross-route did not.

On chain, 8 payments of 0.001 test USDC settled, about 0.008 in total, as the runbook predicted.

Not seen yet: how fast the public facilitator answers, the error texts it sends, and how it answers a
bad or repeated payment.

What this means: "found no problem" covers only what each check tried, on the demo seller only. This run
says nothing about any other seller. An outage alone is never a problem, and could not verify is not a
finding.
