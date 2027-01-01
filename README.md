# DabsProof

DabsProof is a tool that checks sellers that take x402 payments for ways a buyer could get more than they
paid for. Every result says what was tried and what was not.

## Status

This is work in progress.

- The live checks have run on the owner's own sellers only: the demo seller, and for X402-01, X402-03 and
  X402-04 also a test seller of the owner's own on an outside site, through a public test facilitator. There,
  on 14 December 2026, those three checks found no problem in what they tried. The X402-01 burst was not run,
  and X402-03's query-variants part cannot run on an outside site. See
  [the outside-runs record](docs/outside-runs-2026-12.md).
- [What the payment checks found](docs/what-the-checks-found.md) gives these results on one page, with what
  others have already published.
- [The faulty-copy record](docs/outside-runs-faulty-copy-2026-12.md) is a record of two runs on a deliberately
  faulty copy of our own test seller.
- [The failing-cases page](docs/failing-cases.md) lists which parts of each check have a planted-fault test
  and which do not.
- X402-01, X402-03 and X402-04 have been run twice with the seller using a public facilitator, the payment
  service that checks and settles payments. The first run had 4 rows that found no problem and 5 that could
  not verify, and the second had 5 and 4. Some of those that could not verify were left out on purpose. See
  [the run record](docs/public-run-2026-12-07.md).
- Two of the eight checks are not tested.

## Where to use it

- Use the tool only on sites you own, or on sites you are authorised in writing to test.
- The checks in the code that stop a run without a signed authorisation stay in place. They are part of how
  the tool works.
- A seller's permission covers that seller's own site only. It does not cover the company that hosts the site,
  or the operator of the payment facilitator the site uses. Checks that replay or reuse a payment also need the
  agreement of the facilitator's operator.
- Bursts and the X402-02 check are not run against other people's sites.
- Everything the tool pays with is test money on a test network.

## The checks

"Live-tested" means on our own sellers only: the demo seller, with test USDC on Base Sepolia or a local copy of
it, or with fake payments for X402-05 and X402-06; and for X402-01, X402-03 and X402-04 also our own test
seller on an outside site, with test USDC on Base Sepolia.

| Check | What it looks at | Status |
| --- | --- | --- |
| [X402-01](docs/checks/x402-01.md) | One payment, one delivery, even under a burst | Live-tested on the demo seller and our own outside test seller |
| [X402-02](docs/checks/x402-02.md) | Content only after the payment has settled | Live-tested, static part not built |
| [X402-03](docs/checks/x402-03.md) | A payment is tied to the route it was made for | Live-tested, six static parts built, one gives information only, one not built |
| [X402-04](docs/checks/x402-04.md) | Paid responses cannot be cached and re-served | Live-tested on the demo seller and our own outside test seller |
| [X402-05](docs/checks/x402-05.md) | The payment header is read once and kept out of logs | Live-tested on the demo seller only, on this computer; static part built, tested on made-up log files only |
| [X402-06](docs/checks/x402-06.md) | The seller checks the facilitator's answer | Live-tested on the demo seller only, on this computer; static part built, tested on made-up code samples only |
| [X402-07](docs/checks/x402-07.md) | One pay-by-use payment, one delivery, one settlement | Not tested |
| [X402-09](docs/checks/x402-09.md) | A payment with a bad signature, or for too little, is refused | Live-tested at version 3, on the demo seller on a local fork only; version 4 not run there yet; never on an outside seller |

X402-06 found a problem in our own demo seller, as expected: by default it trusts whatever its facilitator
approves.

- [The index](docs/checks/index.md) lists every check, with its version.
- [The threat model](docs/threat-model.md) lists what the checks try, what they do not, and the known gaps.

## What a result means

- **Found a problem:** the check saw the thing it was looking for. A static result comes from the route
  manifest, the log files or the source files a seller names, with no payment sent, so it has not been
  confirmed on the service.
- **Found no problem:** the check did not see it. Found no problem covers only what a check tried.
- **Could not verify:** the check could not finish, could not read the result clearly, or was left out. This
  is not a finding.
- **Not applicable:** there was nothing for the check to look at.

An outage alone is never a problem. A real seller's outage can still look like a refusal, and "found no
problem" could then be wrong. [The threat model](docs/threat-model.md) explains why. Other software is reported
to answer a 402 with no code, or a 502, when its payment service cannot be reached; we have not seen this in
our own runs.

On a local copy of a seller, the live script reads only our own outage code, so a plain 402 there counts as a
refusal in X402-01, X402-02 and X402-03. On other sites, a run that finds no problem in X402-01 or the
cross-route part of X402-03 then makes one ordinary payment, and the result becomes could not verify if that
payment is not taken.

Our payments carry no payment identifier. A seller that requires one would be expected to refuse our payments.
We have not tested that case.

## How it is run

The live script runs against a seller on the owner's own computer. The runs on a public facilitator followed
[the owner's runbook](packages/runner/docs/public-run.md).

Paid checks on an outside site use a separate command. It sends nothing without the site owner's signed
permission and an ownership proof on the site, shows a plan first, and needs a person to type the number of
payments. [Its page](packages/runner/docs/site-check.md) is a draft, for the owner's own staging site only,
until a solicitor's wording replaces the permission statement. Instructions for running it on anyone else's
site are not written yet.

## Limits

- **Test money only.** The tool signs payments only for test USDC on Base Sepolia.
- **Caps on spending.** The hard limits are 0.1 test USDC for one signature and 1 test USDC for one run. The
  person running it sets caps at or below these.
- **Only with permission.** The live script refuses any target that is not on the computer it runs on. The
  command for an outside site sends nothing without the site owner's signed permission and an ownership proof,
  and keeps to the caps in that permission.
- **No seller but our own has been checked.** The results say nothing about any other seller.
- **No real shared cache.** X402-04 looks only at what the seller itself sends.

## Security

To report a security problem in the tool, follow [the security policy](SECURITY.md). Please do not post it in
a public issue, and never send keys, seed phrases or real wallet details.

## Contributing

Outside contributions are not being accepted yet. [The contributing page](CONTRIBUTING.md) says what you can
still do, and how the project is built.

## Licence

This project is under the Apache License 2.0, and the full text is in the [LICENSE](LICENSE) file.
