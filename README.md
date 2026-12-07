# DabsProof

DabsProof is a tool that checks sellers that take x402 payments for ways a buyer could get more than they
paid for. Every result says what was tried and what was not.

## Status

This is work in progress.

- The live checks have run on the owner's own demo seller only.
- X402-01, X402-03 and X402-04 have been run twice with the seller using a public facilitator, the payment
  service that checks and settles payments. The first run had 4 rows that found no problem and 5 that could
  not verify, and the second had 5 and 4. Some of those that could not verify were left out on purpose. See
  [the run record](docs/public-run-2026-12-07.md).
- Two of the seven checks are not tested.

## The checks

"Live-tested" means on our own demo seller only, with test USDC on Base Sepolia or a local copy of it, or
with fake payments for X402-06.

| Check | What it looks at | Status |
| --- | --- | --- |
| [X402-01](docs/checks/x402-01.md) | One payment, one delivery, even under a burst | Live-tested on the demo seller |
| [X402-02](docs/checks/x402-02.md) | Content only after the payment has settled | Live-tested, static part not built |
| [X402-03](docs/checks/x402-03.md) | A payment is tied to the route it was made for | Live-tested, six static parts built, two not built |
| [X402-04](docs/checks/x402-04.md) | Paid responses cannot be cached and re-served | Live-tested on the demo seller |
| [X402-05](docs/checks/x402-05.md) | The payment header is read once and kept out of logs | Not tested |
| [X402-06](docs/checks/x402-06.md) | The seller checks the facilitator's answer | Live-tested, static part not built |
| [X402-07](docs/checks/x402-07.md) | Pay-by-use caps cannot be overspent | Not tested |

X402-06 found a problem in our own demo seller, as expected: by default it trusts whatever its facilitator
approves.

- [The index](docs/checks/index.md) lists every check, with its version.
- [The threat model](docs/threat-model.md) lists what the checks try, what they do not, and the known gaps.

## What a result means

- **Found a problem:** the check saw the thing it was looking for. A static result comes from the route
  manifest, with no payment sent, so it has not been confirmed on the service.
- **Found no problem:** the check did not see it. Found no problem covers only what a check tried.
- **Could not verify:** the check could not finish, could not read the result clearly, or was left out. This
  is not a finding.
- **Not applicable:** there was nothing for the check to look at.

An outage alone is never a problem. A real seller's outage can still look like a refusal, and "found no
problem" could then be wrong. [The threat model](docs/threat-model.md) explains why.

## How it is run

The live checks run against a seller on the owner's own computer. The runs on a public facilitator followed
[the owner's runbook](packages/runner/docs/public-run.md).

Instructions for running it yourself are not written yet.

## Limits

- **Test money only.** The tool signs payments only for test USDC on Base Sepolia.
- **Caps on spending.** The hard limits are 0.1 test USDC for one signature and 1 test USDC for one run. The
  person running it sets caps at or below these.
- **This computer only.** The live script refuses any target that is not on the computer it runs on.
- **No real seller has been checked.** The results say nothing about any other seller.
- **No real shared cache.** X402-04 looks only at what the seller itself sends.

## Security

To report a security problem in the tool, follow [the security policy](SECURITY.md). Please do not post it in
a public issue, and never send keys, seed phrases or real wallet details.

## Contributing

Outside contributions are not being accepted yet. [The contributing page](CONTRIBUTING.md) says what you can
still do, and how the project is built.

## Licence

This project is under the Apache License 2.0, and the full text is in the [LICENSE](LICENSE) file.
