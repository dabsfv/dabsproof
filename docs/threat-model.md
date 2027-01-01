# Threat model

## What this page is

This is a plain list of who could do what to a seller that takes x402 payments, which of those things the
checks try, and which they do not.

- This page does not show that any seller is free of weaknesses.
- "Found no problem" covers only what a check tried.
- The checks have so far been run on our own sellers only: the demo seller on this computer, and, for X402-01,
  X402-03 and X402-04, our own test seller on an outside site.

## Who the parties are

- **Buyer:** asks for paid content and signs a payment for it. A dishonest buyer may try to get more than
  they paid for.
- **Seller:** asks for payment, and sends the content once it accepts the payment. The seller is the one the
  checks look at.
- **Facilitator:** the payment service that checks and settles payments for the seller. It can be slow, fail
  or give an answer the seller does not expect.
- **Someone in between:** for example a shared cache, such as a CDN, that stores replies. It could pass paid
  content to people who have not paid.

## What someone could try

"Live-tested" means on our own sellers only: the demo seller, and for X402-01, X402-03 and X402-04 also our own
test seller on an outside site.

| What someone could try | Check | Status |
| --- | --- | --- |
| Pay once and get the content more than once, with copies sent together or later | [X402-01](checks/x402-01.md) | Live-tested on the demo seller; late replay also on our own outside test seller |
| Get content before the payment settles, with a payment that never does | [X402-02](checks/x402-02.md) | Live-tested on the demo seller; static part not built |
| Pay for one route, or one query string, and use the payment on another | [X402-03](checks/x402-03.md) | Live-tested on the demo seller; cross-route also on our own outside test seller; six static parts built, one gives information only, one not built |
| Get a paid reply from a shared cache without paying | [X402-04](checks/x402-04.md) | Live-tested on the demo seller and on our own outside test seller, with no real cache |
| Send two different payments in one request, or use a payment taken from a log | [X402-05](checks/x402-05.md) | Live-tested on the demo seller only, on this computer; static part built, tested on made-up log files only |
| Get content from a seller that trusts whatever its facilitator says, or that treats a facilitator error as paid | [X402-06](checks/x402-06.md) | Live-tested on the demo seller; static part built, tested on made-up code samples only |
| Go over a pay-by-use cap | [X402-07](checks/x402-07.md) | Not tested |
| Get content with a payment whose signature is not valid, or with a correctly signed payment for less than the route asks | [X402-09](checks/x402-09.md) | Live-tested at version 3, on the demo seller on a local fork only; version 4 not run there yet; never on an outside seller |

X402-06 found a problem in our own demo seller, as expected: by default it trusts whatever its facilitator
approves.

One open question sits behind X402-03: can the x402 protocol itself tie a payment to a route? We looked once,
on 3 December 2026, at four related upstream items, and none of them had been merged. That look covered only
those four items, so it does not show what else the protocol offers. See
[the upstream note](upstream-check-2026-12-03.md).

## What the checks do not try at all

- **Any seller or hosted service but our own.** The live script reaches only a seller on this computer. The
  paid command reaches an outside site only with its owner's signed permission and an ownership proof, and has
  so far been run only on our own test seller.
- **A real shared cache.** X402-04 looks only at what the seller itself sends.
- **Attacks on the facilitator itself.**
- **Key handling.** It is not part of these checks, and X402-08 was retired for this reason.
- **The `upto` payment scheme.** The live checks cover only the `exact` scheme.
- **Larger numbers.** Nothing beyond the copies and payments each check sends. The largest burst is ten
  copies of one payment.
- **Chain-level attacks.**
- **Anything outside the payment path.**

## How to read a result

- **Found a problem:** the check saw the thing it was looking for. A static result comes from the route
  manifest, the log files or the source files a seller names, with no payment sent, so it has not been
  confirmed on the service.
- **Found no problem:** the check did not see it, in what it tried. It says nothing about anything else.
- **Could not verify:** the check could not finish, could not read the result clearly, or was left out. This
  is not a finding.
- **Not applicable:** there was nothing for the check to look at.

Outages need care:

- An outage alone is never a problem. X402-06 does report a problem if the seller serves content while its
  facilitator is failing.
- Our demo seller can say that its payment service failed, and X402-01, X402-03 and X402-04 then show could
  not verify.
- A real seller's outage can still look like a refusal, because that outage code is our own convention.
  "Found no problem" could then be wrong.
- X402-02's verdict does not read the outage message at all.

## Where the checks have been run

- **Local fork run:** X402-01, X402-02, X402-03, X402-04 and X402-06, against the demo seller, on a local copy
  of Base Sepolia. The settings that plant a fault in the demo seller, and the tests that use them, are listed
  on [the failing-cases page](failing-cases.md).
- **Public facilitator, 7 December 2026:** X402-01, X402-03 and X402-04, twice, against the demo seller. See
  [the run record](public-run-2026-12-07.md).
- **November comparison on a local fork, 7 December 2026:** X402-01, X402-03 and X402-04, once, against the demo
  seller. See [the comparison record](repro-nov-2026-12-07.md).
- **Outside site, 10 and 14 December 2026:** X402-04 alone, and X402-01's late replay, X402-03 and X402-04
  together, against our own test seller on an outside site, through a public test facilitator. See
  [the outside-runs record](outside-runs-2026-12.md).
- **Faulty copy, 14 December 2026:** a record of two runs on a deliberately faulty copy of our own test seller.
  See [the faulty-copy record](outside-runs-faulty-copy-2026-12.md).
- **Second facilitator, 16 December 2026:** X402-04 alone, then X402-01's late replay, X402-03 and X402-04
  together, against S2, a private copy of our own test seller, through F2, a second public test facilitator,
  with test USDC on Base Sepolia. Late replay, cross-route, paid headers and unpaid after paid found no
  problem. The X402-01 burst and X402-03's query variants were left out, so both could not verify. See
  [the owner's record](authorisations/second-facilitator-private-seller.md).

The runs in the outside-runs record, not those in the faulty-copy record, found no problem in what they tried:
our own test seller refused a late copy of a settled
payment, refused a payment made for its other route, told caches not to store a paid reply, and refused a later
request without payment. They show nothing about any other seller or service. The X402-01 burst was not run,
and X402-03's query-variants part cannot run on an outside site, so both show could not verify. On 10 December,
three runs could not verify, because the facilitator's settle step refused the first payment. That is not a
finding.

Two checks are never run on a public facilitator:

- **X402-02** must read a balance on the chain where payments settle, and the script only reads a chain on
  this computer. An outage could also look like a correct refusal.
- **X402-06** needs a test copy of the seller, pointed at our own stand-in facilitator.

The demo seller keeps no record of used payments. So on the public path, a burst result reflects its queue
and the facilitator, not a check of its own.

## Limits on the tool itself

- It signs payments only for test USDC on Base Sepolia. The payment step refuses terms for any other network
  or token before it signs, and the wallet tool refuses any other network.
- Its hard limits are 100,000 units (0.1 test USDC) for one signature and 1,000,000 units (1 test USDC) for
  one run. The person running it sets caps at or below these.
- The live script refuses any target that is not a loopback address, so it reaches only this computer.
- The paid command for an outside site sends nothing without a signed authorisation that names the site's
  routes and an ownership proof published on the site. It shows a plan, and sends nothing until a person types
  the number of payments in all. It keeps to the authorisation's spending caps and at most 20 requests per
  route. Bursts stay off for outside sites.
- The demo seller uses the public facilitator only under the owner's own record, not permission from the
  service's operator. The limits are 20 verify calls and 20 settle calls per seller process, one at a time,
  with no retries.

## Known gaps

- X402-05's static part, `logging`, recognises two payment forms only, and reads only the log files a seller
  names. It has been run on made-up log files only. The check's live parts have never been run against an
  outside seller or the public facilitator, and no command runs them yet.
- X402-07 is not tested. Its live checks are listed but not built.
- The pay-by-use scheme is not tested. From reading the installed x402 package, one signed payment appears to
  be a single settlement, for at most its cap. See [the X402-07 page](checks/x402-07.md).
- X402-02's static part, `code-order`, is not built.
- One of X402-03's static parts, `unassigned-address`, is not built. Another, `shared-payout`, gives
  information only: it lists routes that share a written-out address on different terms, and does not say
  whether a payment for one works on another.
- X402-06's static part, `facilitator-config-source`, is tested on made-up code samples only. It follows an address
  inside one file, and knows two shapes: the published client, and a fetch to /verify or /settle.
- How the public facilitator's settle answers a repeated payment has not been seen.
- This tool's own runs have not seen how fast the public facilitator answers, or the error texts it sends. The
  owner's November notes recorded one error text.

Those notes are from 18 November 2026. They were made with an older demo, not from this tool's runs:

- For about half an hour, every settlement through the public test facilitator failed, while its verify calls
  kept working. The error named a replacement transaction being underpriced. It worked again afterwards.
- It named one error differently from the local facilitator code, so the owner thought it may run a different
  version. This is a guess and is not confirmed.

So verify and settle can fail separately. That is one reason this tool counts a facilitator outage alone as
could not verify, never as a finding.

The full list of checks and versions is in [the index](checks/index.md).
