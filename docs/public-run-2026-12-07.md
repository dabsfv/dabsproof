# Runs on the public facilitator, 7 December 2026

This records two runs, the first one first. On 7 December 2026 the owner of this repository ran the live
script against the demo seller on this computer, with the seller using the public test facilitator. Both
runs followed [the runbook](../packages/runner/docs/public-run.md).

The first run used test USDC on Base Sepolia only, from a public test faucet, in a throwaway wallet that was not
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

The 8 plain refusals in the burst show that the facilitator's verify answered a clear "not valid" to a
payment that had already settled. Not seen yet: how fast the facilitator answers, the error texts it
sends, and how its settle answers a repeated payment.

What this means: "found no problem" covers only what each check tried, on the demo seller only. This run
says nothing about any other seller. An outage alone is never a problem, and could not verify is not a
finding.

## Later the same day

A test with a fake facilitator showed that the seller's own queue let a second copy pass verify before
the first copy's settle had joined the queue. The second copy's settle then failed and was marked as an
outage, which gave exactly 1 served, 8 refused and 1 unclear. This shows that our queue can produce what
the run showed. It does not prove that this is what happened in the run.

The queue was then changed, so that a copy's settle follows its own valid verify, before any other
waiting call. The same fake facilitator now gives 1 served, 9 refused and 0 unclear. The seller still
keeps no record of used payments, so what a burst shows comes from the queue and the facilitator.

## The second run, after the queue change

After the section above was written, still on 7 December, a second run was made with the same settings. It
used a fresh seller start and a new throwaway wallet, funded with 20 test USDC from the faucet in one
request. The exit code was 2, the requests counted were 29, and nothing was left unfinished.

- **Found no problem (5 rows):** X402-01 burst and late replay, X402-03 cross-route, and X402-04 paid headers
  and unpaid after paid.
- **Could not verify (4 rows):** X402-03 query variants, because the demo route ignores the query, as
  expected; and X402-02 and both X402-06 rows, left out on purpose.

Of the burst's 10 copies, 1 was answered with content, 9 were refused with a request for payment and 0 were
unclear. The first run had 1, 8 and 1. The change to the queue is the likely reason. The chain showed 8
outgoing test transfers of 0.001 from the buyer to the pay-to address, about 0.008 in total, as expected.
The seller window printed nothing after it was ready.

Still not seen: how the facilitator's settle answers a repeated payment (the 9 plain refusals with 0 unclear
point to the verify step, because a failed settle is marked as an outage and would show as unclear; the
report does not say so directly), how fast it answers, and its error texts. This was one run only, and the
wallet and the seller start were not reused.
