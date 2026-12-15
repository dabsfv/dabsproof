# Running on the public facilitator

This page is for the owner of this repository. It covers one run of the live script against the demo seller, with the seller using the public test facilitator. Everything uses test USDC on Base Sepolia (eip155:84532). Never use real money or a real wallet.

Run every command in your own Terminal, from the repo root unless the step says otherwise. Replace anything in capitals, such as BUYER_ADDRESS, with your own value.

## What this run does and does not do

- The demo seller, on this computer, calls the public facilitator to verify and settle test payments.
- The live script talks only to the demo seller on 127.0.0.1. It never calls the facilitator.
- The run covers X402-01, X402-03 and X402-04. It makes at most 9 payments of 1,000 units (0.001 test USDC) each.
- X402-02 is never part of a public run. It has to read a wallet's balance on the chain where payments settle, and the script only reads a chain on this computer. The script refuses X402-02's wallet and chain arguments with the public label.
- X402-02 must never be run on a public facilitator by any other route either. Its verdict does not read the seller's outage message, so an outage could look like a correct refusal.
- X402-06 is never part of a public run. It needs a test copy of the seller pointed at our own stand-in facilitator, so the script always leaves it out.

If the seller says its payment service gave no usable answer, the report shows could not verify with the note `facilitator-unavailable`, never "found no problem". In X402-04, the row for the request without payment shows `first-not-paid` instead. A problem proven by delivered copies still shows as found a problem.

## Before you start

1. Read the authorisation record, `docs/authorisations/x402-org-facilitator.md`. It allows only the demo seller, on this computer, to call the /verify and /settle paths of the one address. The limits are 20 verify calls and 20 settle calls per seller process, one at a time, with no retries. It is your own record, not permission from the service's operator.
2. Check that the seller folder has no environment file:

   ```sh
   ls -a apps/demo-seller
   ```

   There must be no name starting with `.env`. Next.js loads such a file when it builds and when it starts, even with the clean environment used below. If there is one, stop. Do not open it, print it or copy its contents. Move it to a folder outside the repo, then run the check again:

   ```sh
   mv apps/demo-seller/FILE_NAME "$HOME/FOLDER_OUTSIDE_THE_REPO/"
   ```

3. Check that port 4319 is free. This must print nothing:

   ```sh
   lsof -nP -iTCP:4319 -sTCP:LISTEN
   ```

4. Build core and the runner, so that the tools match the source. The other packages must already be built, as they are if the tests have been run on this computer:

   ```sh
   (cd packages/core && ../../node_modules/.bin/tsup)
   (cd packages/runner && ../../node_modules/.bin/tsup)
   ```

## Step 1: start the seller on the public path

Use a Terminal window of its own. From the repo root, read two values into the shell. The first is the name of the fix kit's pay-to xpub setting, taken from the fix kit's code. The second is an xpub made from the public test mnemonic. Neither command reads a key file or the network.

```sh
XPUB_NAME="$(node --input-type=module -e "import { XPUB_VARIABLE } from './packages/fixkit/dist/index.js'; console.log(XPUB_VARIABLE);")"
TEST_XPUB="$(node --input-type=module -e "import { testRoot } from './packages/evm/test/helpers.ts'; console.log(testRoot().derive(\"m/44'/60'/0'\").publicExtendedKey);")"
```

Anyone can derive the keys behind that xpub, so anyone can move what is paid to the seller. That is fine for a few test units and never for anything else.

Build the seller, then start it with a clean environment:

```sh
cd apps/demo-seller
node scripts/check-mapping.mjs
env NEXT_TELEMETRY_DISABLED=1 ./node_modules/.bin/next build
env -i PATH="$PATH" HOME="$(mktemp -d)" NEXT_TELEMETRY_DISABLED=1 DEMO_ORIGIN=http://127.0.0.1:4319 "$XPUB_NAME=$TEST_XPUB" DEMO_PUBLIC_FACILITATOR=https://x402.org/facilitator ./node_modules/.bin/next start -H 127.0.0.1 -p 4319
```

- Do not set `DEMO_FACILITATOR_URL`, `DEMO_SETTLE_ORDER=after` or `DEMO_FACILITATOR_ERROR=paid`. With the public switch, the seller answers every paid request with a 503 if any of them is set.
- Leave this window open. Ctrl-C stops the seller.
- One run per seller start. A run uses up to 19 of the 20 verify calls, so stop the seller and start it again before any new run.

In a second Terminal window, at the repo root, check that the seller is up:

```sh
curl -s http://127.0.0.1:4319/api/paid
```

The reply is the seller's request for payment. Note the address in `accepts[0].payTo`: it is PAY_TO_ADDRESS in step 3. This request only shows that the seller is up. The first paid request is the first one to use the public facilitator.

## Step 2: a fresh throwaway wallet

Make a new folder and run the wallet tool with HOME pointing at it:

```sh
mkdir -m 700 "$HOME/p7-home"
env HOME="$HOME/p7-home" node packages/runner/dist/wallet-cli.js --network eip155:84532
```

It prints a buyer address, a relayer address and the folder it used. It never prints a key. If it says `key-exists`, that folder already has a wallet: use a new folder name here and in step 3.

Send test USDC on Base Sepolia to the buyer address only, from a test faucet. Send 0.05 test USDC or more; the run spends at most 0.009. No ETH is needed, because the buyer only signs and the facilitator sends the transactions. The relayer address is not used in this run.

## Step 3: run the live script

Make a journal folder, outside the repo and outside the product's config folder:

```sh
mkdir -m 700 "$HOME/p7-journals"
```

Then, from the repo root:

```sh
node packages/runner/dist/live-cli.js --local \
  --target http://127.0.0.1:4319 \
  --settlement public-facilitator \
  --facilitator-authorised https://x402.org/facilitator \
  --format terminal \
  --home "$HOME/p7-home" \
  --payer BUYER_ADDRESS \
  --payee PAY_TO_ADDRESS \
  --route /api/paid \
  --cross-route /api/beta \
  --journal "$HOME/p7-journals" \
  --max-price 1000 \
  --max-spend 20000
```

The two caps are in units: at most 1,000 for one payment and 20,000 for the whole run.

Expect exit code 2, because X402-02 and X402-06 are left out. Exit code 1 means a row found a problem. To see the code, run `echo $?` straight afterwards. A single code line and no report means the script refused to start. If it says a payment was left unfinished, it also prints the command that closes it. [The journal page](journal.md) says what that command shows and when to close the payment.

**If the facilitator is slow.** The seller sends the burst's ten copies to the facilitator one at a time. Later copies can then wait past the 30 second limit. The burst shows could not verify (copies unclear) unless two copies were already served. That is an honest could not verify, not a finding. Run again later with a fresh seller start.

**What the burst should show.** The seller sends a copy's settle straight after its own valid verify, so a burst should give 1 served and 9 refused. A facilitator that is slow to see a settled payment could still let a second copy pass verify. That copy's settle would then fail, and the burst would show could not verify. On 7 December 2026 the second run, after the queue change, gave 1 served, 9 refused and 0 unclear.

## Step 4: what to look at afterwards

- **The rows and their counts.** If the run matches the local fork run, burst, late replay, cross-route and both X402-04 rows find no problem. Query variants shows could not verify (`query-ignored`), because the demo route serves the same content for any query. X402-02 and X402-06 show `left-out`.
- **The requests-counted line.** A full run counts 29. It is an upper bound on the requests sent to the seller, not the calls to the facilitator.
- **The buyer's test USDC balance**, on a Base Sepolia block explorer. It should fall by about 8,000 units (0.008) if the run matches the fork run: 9 payments are signed, and the cross-route one should be refused.

**A `facilitator-unavailable` row.** The seller said its payment service gave no usable answer. A call failed, timed out or came back in a form the seller could not read, or a settle did not succeed. A refusal then looks the same as an outage, so the row is could not verify. If only rows that expect a refusal show this (burst, late replay, cross-route), the facilitator may be answering bad payments in a way the seller reads as a failure. Note it down and do not keep repeating the run.

**A 503 from the seller.** The report counts it as unclear and does not show its code. The codes are:

- `facilitator-busy`: a verify call waited more than 30 seconds, or ten were already waiting. Wait a few minutes, then use a fresh seller start.
- `facilitator-cap-reached`: this seller process has used its 20 verify or 20 settle calls. Stop the seller and start a fresh one.

When you have finished, stop the seller with Ctrl-C. Do not use the throwaway wallet for anything else.

## Could not verify

These were not checked when this page was written:

- how much test USDC a faucet gives, and how often
- how fast the public facilitator answers
- the error texts it sends
- its current terms (the authorisation record says what was found on 5 December 2026)
- how its settle answers a bad or repeated payment (its verify answered a clear "not valid" to a repeated one on 7 December)
