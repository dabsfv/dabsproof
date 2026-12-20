# What the payment checks found

This page reports what our payment checks found when we ran them against a seller we built ourselves, using
test money on a test network. It is a report on one small test seller, not a finding about x402 in general, and
it does not claim to have found a new weakness.

The tool is an open tester that is still a draft. A service owner signs a written authorisation, proves they
control the site, and then we run a short list of checks against that site from our own computer. Each check
ends in one of three results: found a problem, found no problem, or could not verify. "Found no problem" covers
only what the check tried.

## What we checked and what we found

On 14 and 16 December 2026 we ran four payment behaviours against staging and private test sellers of our own,
paying small amounts of test USDC on Base Sepolia. The seller's owner signed the authorisation and proved
control of the site first. The 14 December runs went through one hosted test facilitator and the 16 December
runs through a second one, and the four behaviours gave the same results through both.

| Check | What it tries | Result |
| --- | --- | --- |
| Late replay | Sends a payment again after it was used | Found no problem: the replay did not settle |
| Cross-route | Pays for one route and presents the payment on another | Found no problem: the payment did not settle on the other route |
| Paid headers | Checks the headers on a paid response | Found no problem |
| Unpaid after paid | Asks for the resource again without paying | Found no problem |
| Burst | Sends ten copies of one payment at the same moment | Could not verify on an outside seller: left out |
| Query variants | Changes the query string on a paid request | Could not verify: left out |

A run on 16 December made seven payments. On-chain, six new transfers of 0.001 test USDC left the buyer wallet,
and the replay and the cross-route payment did not settle.

This tells you the sellers we built behaved correctly for these four behaviours. It does not tell you the same
about any other seller, SDK or facilitator. The records behind these results are in
[the owner's record](authorisations/second-facilitator-private-seller.md) and
[the outside-runs record](outside-runs-2026-12.md).

## What is already known

The gap between a payment and the specific route it was made for is already described by others, and we did not
discover it. We read the abstracts or summaries of the following; we have not checked their methods in full.

- [arXiv 2605.30998](https://arxiv.org/abs/2605.30998), submitted May 2026, lists cross-resource substitution as
  one of four flaw classes in x402 and reports tests against SDKs and a production deployment.
- [arXiv 2605.11781](https://arxiv.org/abs/2605.11781), submitted May 2026, presents five attacks, covering
  authorisation, binding, replay protection and web-layer handling.
- [arXiv 2607.19545](https://arxiv.org/abs/2607.19545), submitted July 2026, tests 15 facilitators against eight
  rules and reports violations in all of them. Its abstract does not say whether route binding was among them.
- CVE-2026-113603 describes a mismatched resource URL letting a paying client reach a costlier route in an
  optional sign-in extension, in several SDK versions.

Our contribution is narrower: an open tester, still a draft, and a record of what it found on our own sellers.

## What we did not check

- Any service we do not own. Every run was against our own staging or private test sellers, with the owner's
  signed authorisation.
- Real money or a live network. All payments were test USDC on Base Sepolia.
- Bursts against any outside seller. The burst ran only against our own demo seller on a local computer. On a
  local copy of the test network it found no problem in what was tried against the usual seller, and found a
  problem against a seller that serves before it settles. Query-string variants were verified only on our own
  demo seller's query route, in a local run, and never on an outside site.
- The X402-02 check against any public facilitator. It was run on a local copy, where it found no problem in
  what was tried against the usual seller, and found a problem against a seller that serves before it settles.
  See [the failing-cases page](failing-cases.md) and [the record of the local runs](fork-runs-2026-12-20.md).
- Other facilitators, other chains, and other payment schemes.
- Whether the facilitators' own error codes match the x402 spec. We have not checked them.

A result of "found no problem" means these checks, run this way, did not find one. It is not a statement about
anything else.

## Who runs the checks

The tool only runs against a site whose owner has signed an authorisation and published a matching proof line on
the site itself. It works on test networks with test money, and we run it from our own computer. We are not
offering the checks on other people's sites yet, and setup steps for other people's sites are not written.
Please do not point the tool at a service you do not own or have written permission to test; that includes the
facilitator your seller uses.
