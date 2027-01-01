# The paid checks on an outside site

**DRAFT.** The staging statement in the authorisation file is a draft. Run this on a real site only for the owner's own staging site, until a solicitor's wording replaces it.

This command runs the paid checks you choose on one site, with test USDC on Base Sepolia. Of the two commands for an outside site, only this one can sign a payment, so only this one can spend. [The unpaid preflight](site-preflight.md) signs nothing.

See [the authorisation file](site-authorisation.md) for how to fill in the file, sign it and publish the ownership proof, and for how many requests each check needs.

## Before you run it

1. Fill in and sign the authorisation file. It must list every check you choose.
2. Publish the proof line on the site.
3. Make JOURNAL_FOLDER: a new, empty folder of your own, with mode 700, outside every git repository. Use a new one for every run.
4. Make sure the folder BUNDLE_FILE goes in is a full path outside every git repo, is your own, and has mode 700. The bundle's name must not be taken.
5. Only if you want the report kept in a file: make sure the folder REPORT_FILE goes in follows the same rules, and that the report's name is not taken. The file is made new, readable only by its owner (mode 600), just after the bundle file and before anything is sent, and it holds exactly the report printed. If it is refused, nothing is sent, but the empty bundle file is left: give a new bundle name next time. If the report cannot be written at the end, the run ends with exit code 2, no report file is left, and the report is still printed.
6. Build the runner: `(cd packages/runner && ../../node_modules/.bin/tsup)`

## Running it

In your own Terminal, from the repo root:

```sh
node packages/runner/dist/site-check-cli.js --authorisation AUTHORISATION_FILE --signature SIGNATURE_FILE --bundle BUNDLE_FILE --journal JOURNAL_FOLDER --home HOME_FOLDER --payer PAYER_ADDRESS --check CHECK [--report REPORT_FILE]
```

Words in capitals are yours to fill in. Every path must be a full path.

- HOME_FOLDER is the folder that holds the test wallet's folder.
- PAYER_ADDRESS is the test wallet's public address. Every signature is checked against it before it is sent.
- `--check` is given once for each check you choose: X402-01, X402-03 or X402-04. `--report` is optional and given at most once. Every other flag is given once.

Anything else prints the usage line, and nothing is sent.

Bursts stay off for outside sites: do not give `--burst`. The command refuses it anyway unless the authorisation file allows bursts and holds the facilitator's permission. Without it, X402-01 runs its late replay, which needs no extra flag.

Start Node with no flags. The command refuses any Node flag, and settings such as `NODE_OPTIONS`.

## The plan, and the number you type

Before anything is sent, made or opened, the command prints a plan. Words in capitals are filled in.

| Line                                                                 | What it means                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `Paid checks on HOST, with test USDC on Base Sepolia (eip155:84532)` | The host in your authorisation file                                 |
| `Payments for CHECK: COUNT`                                          | One line for each check you chose                                   |
| `PATH pays ADDRESS`                                                  | One line for each listed route, with the address it pays            |
| `Payments in all: COUNT. At most SPEND test USDC can be spent.`      | The total, and the most the run can spend within your file's limits |

The payments for each check are: X402-01, 2; X402-03, 4; X402-04, 1. All three make 7.

You then type the number of payments in all, exactly as the plan shows. Anything else stops the run, and nothing is sent. The command needs a person at a terminal: with no terminal, or with nothing typed, it stops, and nothing is sent.

## What is sent, and when

Once the number typed matches the plan:

1. The wallet is looked at by its file details only: its owner, its mode and its size. The key is not read at this step. The signer reads it only to sign a payment.
2. The journal folder must be new and empty. If it is not, nothing is sent.
3. The bundle file is made new, readable only by its owner (mode 600). It is never written over. If you asked for a report file, it is made at the same point, just after the bundle file, in the same way.
4. The site is opened as for the preflight: Node's settings are checked, the host is looked up once, and every address it gives is checked. Then the ownership proof is checked. With the file method, that first GET happens before ownership is proven: one request, to one fixed path, with fixed headers.
5. The preflight: one request without payment to each listed route.
6. Each chosen check, in this order: X402-01, X402-03, X402-04. Every payment starts with one request without payment, for the terms.

A check that could not verify does not stop the others. A refusal from the gate, or the run's request limit, ends the run, and nothing more is sent.

The run does not look at the chain. A payment counts as paid when the seller's receipt says so.

How long each request may take:

- A request that carries a payment: 60 seconds in all.
- A request without payment: 30 seconds in all. It also ends if 10 seconds pass while connecting, or between two parts of a reply.
- The proof file: 10 seconds in all.

A request that takes longer ends the run. There is no time limit on the run as a whole, but nothing new is sent after the authorisation file's end time. X402-01's later copy is not sent once its payment has expired, so a slow first reply can make the late replay could not verify.

## What it prints

The report goes to stdout. Anything else goes to stderr. Words in capitals are filled in.

| Line                                                                                       | What it means                                                  |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `The run ended early (CODE). The report shows what was found before that.`                 | Something stopped the run. The report still shows each result. |
| `Payments signed: COUNT, of the TYPED you typed, for SPEND test USDC in all.`              | What was signed and spent                                      |
| `The number of payments made could not be read. Look at the journal before running again.` | Do not run again until you have looked at the journal          |
| `More payments were signed than were typed. Look at the journal before running again.`     | Do not run again until you have looked at the journal          |
| `This run did not look at the chain: a payment counts as paid when the seller says so.`    | Printed by every run that got as far as the checks             |

A refusal before anything is sent prints one sentence, and nothing else.

## The results

Each part of each check gives one result:

- **found a problem**: the check saw the site do what it looks for.
- **found no problem**: this check found no problem. It covers only what was tried, in this run, on these routes. It does not show that the site has no problems.
- **could not verify**: the check could not reach a judgement.
- **not applicable**: X402-03, when the two routes' lowest prices differ.

Every result is labelled seller-facilitator: the seller's own payment service settles each payment. If that service fails, including when it is a public facilitator, the result is could not verify, never found a problem. That holds only if the site's reply shows the failure:

- **A marked 402.** The payment terms in the `PAYMENT-REQUIRED` header have `facilitator_unavailable`, exactly, in their `error` field. X402-01, X402-03 and X402-04 show this as could not verify, never as a refusal. The marker is our own convention, and other sellers would not normally send it.
- **A plain 402.** Any other 402 counts as a refusal, unless its receipt says the settlement is still pending, which is could not verify. So a failure can look like a refusal, and found no problem could then be wrong. That is why X402-01 and X402-03 make one ordinary payment before they show found no problem.

Outside runs made before this change, on 1 January 2027, did not read the marker.

X402-03's query-variants part cannot run on an outside site. Its result is always could not verify, and nothing is sent for it.

X402-01 runs its late replay only, so its burst part shows as left out.

## Exit codes

| Code | What it means                                                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | No problem was found and nothing was left unverified, and the bundle was written                                                         |
| 1    | At least one check found a problem                                                                                                       |
| 2    | The run was refused or ended early, something could not be verified, more payments were signed than typed, or the bundle was not written |

Exit code 0 does not show that the site has no problems. A run that includes X402-03 never ends with 0, because its query-variants part is always could not verify.

## The journal and the bundle

The journal holds this run's payments. Keep it. If the command tells you to look at it, do so before running again. [The journal page](journal.md) says what the journal holds, how to see and close an unfinished payment, and what to do in each case.

An empty bundle file means the run did not finish. If the run ended but the bundle could not be written, the file is empty too, and the command says so. A refusal before the bundle is made leaves no file.

The authorisation page lists what the bundle holds, and what it never holds.
