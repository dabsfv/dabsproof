# Outside runs on our own test seller, December 2026

This records the paid runs made in December 2026 by the owner of this repository with
[the paid command](../packages/runner/docs/site-check.md), the first one first. Every run was against our own
staging test seller, under its signed authorisation and ownership proof. The seller used the public test
facilitator. Every payment was test USDC on Base Sepolia, from a throwaway test wallet. Every result is labelled
seller-facilitator.

These runs say nothing about any service except our own test seller. Each "found no problem" covers only what
that check tried, in that run, on that seller. No run produced a result of found a problem.

## 10 December 2026: three runs that could not verify

At about 01:02, 01:20 and 01:33 UTC, three runs of X402-04 alone were made. Each signed one payment, sent up
to 6 requests (the report counts 6 as an upper bound), and ended with exit code 2.

In each run, the first payment was not accepted and settled, so the rest of the check could not run. Every
result was could not verify, which is not a finding about the seller or the facilitator.

The seller's log for the first run held only a time. For the second and third runs, it showed the
facilitator's settle step refusing the payment. The likely cause is an open public report on the facilitator's
project, issue 4589. The cause is not confirmed.

## 14 December 2026, about 19:24 UTC: X402-04 alone

One run of X402-04 alone. One payment was signed, and 7 requests were counted as an upper bound.

| Check | Result |
| --- | --- |
| X402-04 paid headers | Found no problem |
| X402-04 unpaid after paid | Found no problem |

## 14 December 2026, about 19:28 UTC: X402-01, X402-03 and X402-04

One run of X402-01 (late replay), X402-03 and X402-04 together. 7 payments were signed, and 26 requests were
counted as an upper bound. The exit code was 2.

| Check | Result | What was seen |
| --- | --- | --- |
| X402-01 late replay | Found no problem | |
| X402-01 burst | Could not verify | Left out: not run. |
| X402-03 cross-route | Found no problem | |
| X402-03 query variants | Could not verify | This part cannot run on an outside site. |
| X402-04 paid headers | Found no problem | |
| X402-04 unpaid after paid | Found no problem | |

That is 4 rows that found no problem and 2 that could not verify. Exit code 2 is expected for a clean run like
this one: the burst part was not run, and the query-variants part cannot run on an outside site, so both are
could not verify.

The burst part was not run. The explanation text on the late-replay row of the tool's report does not fit a
run without a burst, and is to be corrected.

That wording was corrected afterwards, in X402-01 version 2 and X402-04 version 2: each live part now has
explanation texts that describe only what that part ran.

## Calls to the facilitator

- 10 December: at most 3 verify and 3 settle calls in all.
- 14 December, the run of X402-04 alone: at most 1 verify and 1 settle call.
- 14 December, the run of all three checks: at most 7 verify and 7 settle calls. About 6 settle calls are
  expected, because the late replay's repeated payment should be refused at verify and never settled.

## Test USDC moved

These figures were read from a public block explorer by the project owner on 14 December 2026, not by the
tool. The tool did not look at the chain.

- Across all these runs, 11 payments were signed: 3 on 10 December, then 1 in the run of X402-04 alone and 7
  in the run of all three checks on 14 December.
- Exactly 7 transfers of 0.001 test USDC each left the test wallet, 0.007 in all: one in the run of X402-04
  alone and six in the run of all three checks. Six of the seven went to the first route's receiving address,
  and one to the second route's.
- The three runs on 10 December moved nothing. In the run of all three checks, the replayed payment and the
  cross-route copy were refused and moved nothing.
- The test wallet started with 20 test USDC and now holds 19.993.
