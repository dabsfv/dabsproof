# Running the November comparison

This page is for the owner of this repository. It covers one command that checks whether today's demo seller still gives the outcomes noted in November 2026 with the old demo.

Run it in your own Terminal, from the repo root. Replace ANVIL_PATH with the full path to anvil.

## What it does

- It runs five fork tests, one after another. Each one starts its own local copy of Base Sepolia, the demo seller and the local facilitator, and stops them at the end.
- It compares each outcome with the expected file, `packages/runner/expected/2026-11-results.json`.
- It prints a table with one line for each row, then the exit code.

**What a match means.** Today's demo seller gives the same outcome on a local fork, with the local facilitator. It does not mean that the November runs were reproduced.

## What it does not do

- It is not part of CI. It runs only when you ask for it.
- It uses no real money, and you need no wallet or faucet. The fork tests make their own throwaway keys and remove them at the end.
- It does not use the public facilitator.
- Two rows have no fork test, so they always show could not verify: X402-07 (`upto`, not built) and the 17 November nonce experiment (not re-run).

It does use the network. Each of the five tests sends one pin request to the public test network, to choose a block. Anvil then reads chain data from the same network while the test runs.

## The command

```sh
env DABSPROOF_PAID_E2E=1 DABSPROOF_ANVIL_BIN=ANVIL_PATH node packages/runner/scripts/repro-nov.mjs
```

Or, with the short name:

```sh
env DABSPROOF_PAID_E2E=1 DABSPROOF_ANVIL_BIN=ANVIL_PATH pnpm repro:nov
```

Both do the same thing. The short form may also print a pnpm error line when the exit code is not 0.

It takes a few minutes at most. Port 4319 must be free, so stop any demo seller first, and do not run other demo seller or fork tests at the same time.

## The exit codes

- **0:** every row matched.
- **1:** at least one row is different.
- **2:** no row is different, but at least one could not be verified.

**2 is the best result for now**, because two rows have no fork test. Expect five rows matched and two could not verify.

## If a row is not matched

**Could not verify, on a row with a fork test.** This is not a finding. If the reason says the tests were skipped, set both switches and run it again. For any other reason, run that row's fork test file directly, because the command hides the tests' own output. For X402-01:

```sh
env -C packages/runner DABSPROOF_PAID_E2E=1 DABSPROOF_ANVIL_BIN=ANVIL_PATH ../../node_modules/.bin/vitest run test/x402-01.fork.test.mjs
```

For the other rows, use the file named under the table. If the setup failed, the test prints the step and a short code.

**Different.** The test finished, with another outcome or count. Run its file directly in the same way. It is a finding about the demo seller or the check, so do not change the expected file to make it match.
