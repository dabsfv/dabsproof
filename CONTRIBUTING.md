# Contributing

Outside contributions are not being accepted yet.

## What you can still do

- Report a security problem, as [the security policy](SECURITY.md) says.
- Read the checks and the threat model, linked below.

## How the project is built

- **Small steps.** Each change does one thing, and each step is tested before the next one starts.
- **Plain wording.** Anything a seller reads is in plain English.
- **Honest results.** Every result says what was tried and what was not. "Found no problem" covers only what
  a check tried, and could not verify is not a finding.
- **No real money in tests.** Tests use fake payments, or test USDC on a local copy of a test network.
- **Nothing sent outside by default.** The tests stay on the computer they run on. The fork tests, which read
  from a public test network, run only when someone asks for them.
- **Stable check IDs.** An ID is never reused, and a change to what a check means gets a new version.

## Licence

This project is under the Apache License 2.0, and the full text is in the [LICENSE](LICENSE) file.

## Where to start reading

- [The checks](docs/checks/index.md), and which of them have been tested
- [The threat model](docs/threat-model.md): what the checks try, and what they do not
