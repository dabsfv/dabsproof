# Outside runs on a deliberately faulty copy of our own test seller, December 2026

This records two paid runs made on 14 December 2026 by the owner of this repository with
[the paid command](../packages/runner/docs/site-check.md), against a deliberately faulty copy of our own test
seller. The copy is ours, is labelled as faulty on every reply that can carry a label, and ran under its own
authorisation and ownership proof. It used the public test facilitator. Every payment was test USDC on Base
Sepolia, from a throwaway test wallet. Every result is labelled seller-facilitator.

The purpose was to see whether the checks find faults we planted ourselves, on a copy we own and labelled as
faulty, with test money only. A "found a problem" on that copy is expected and is not a finding about any other
service.

## The planted faults

- A public caching header on the first route's paid reply. In run 1 the header was left out instead; see below.
- One shared receiving address for both routes, with different content on each.
- The first route serving its content when the facilitator refuses a payment, with no receipt.

## 14 December 2026, run 1

One run of X402-01 (late replay), X402-03 and X402-04 together. 5 payments of 0.001 test USDC were signed.

| Check | Result | What was seen |
| --- | --- | --- |
| X402-01 late replay | Found a problem | The copy served its content again for a payment that had already settled. |
| X402-01 burst | Could not verify | Left out: not run. |
| X402-03 cross-route | Found a problem | A payment made for the first route was accepted by the second route, which served different content. |
| X402-03 query variants | Could not verify | Left out: this part cannot run on an outside site. |
| X402-04 paid headers | Could not verify | See the surprise below. |
| X402-04 unpaid after paid | Found no problem | |

## 14 December 2026, run 2

One run of X402-04 alone, after the caching fault was made explicit. 1 payment of 0.001 test USDC was signed.

| Check | Result |
| --- | --- |
| X402-04 paid headers | Found a problem |
| X402-04 unpaid after paid | Found no problem |

## The surprise

In run 1, the version of the copy that left out the caching header gave could not verify, not found a problem.
The run keeps no raw header value, so the cause was not established. The fault was then made explicit, as a
public caching header, and run 2 found it.

## Calls to the facilitator and payments signed

These figures are as the runs report them.

- At most 7 verify and 7 settle calls in all, under a written cap of 16 of each.
- Payments signed: 6 in all, 5 in run 1 and 1 in run 2, 0.006 test USDC.

## Test USDC moved

These figures come from the owner's explorer check, a reading of a public block explorer, not from the tool.
The tool did not look at the chain.

- 6 outgoing transfers of 0.001 test USDC left the test wallet in the two runs, 5 in run 1 and 1 in run 2, all
  to one address.
- That equals the number of payments signed in each run, so the replayed copy moved nothing. The payment sent
  to the other route was a new payment that settled, and it is among the 6.
- The owner's explorer check did not read the wallet balance, so no balance is given here.

These results cover only what was tried, in these two runs, on that copy, and show nothing about any other
service.
