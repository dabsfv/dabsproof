# The payment journal, and closing an unfinished payment

This page is for the person running the paid checks. It says what the payment journal is, why you keep it, how to see and close a payment that was left unfinished, and what to do when [the paid command](site-check.md) tells you to look at the journal.

## What the journal is

Every run that can pay keeps a journal: one file, journal.jsonl, in the journal folder you give the run. Each payment attempt adds one line for each step, in this order:

1. **intent**: the payment's public terms (network, asset, payTo, value and validBefore) and its route, written before the payment is signed.
2. **signed**: the payment has been signed.
3. **send-begin**: written just before the paid request is sent.
4. One closing line: **outcome**, with a result of paid, payment-refused, send-failed or could-not-verify; or **refused**, when the attempt stopped before the paid request was sent.

Each attempt is named by its run, its number in that run (att) and its fingerprint (fp). A line never holds the payment's signature, its nonce or the payment header: the journal refuses any line that tries to.

## Why you keep it

If a run stops part way, the journal shows how far each payment got. Each signed line is one signed payment. Keep the journal folder with the run's bundle.

**The next run is never blocked by an old journal.** The paid command for an outside site needs a new, empty journal folder for every run, and refuses one that is not empty. So it never opens an earlier run's journal, and an attempt left unfinished there cannot stop the next run.

The live script on 127.0.0.1 is different: it can be given the same journal folder again. An attempt left unfinished there stops its next run before anything is sent, and the script then names the attempt and prints the close command to use.

## The close command

The close command looks at one journal folder. It shows the one attempt that has no closing line, and only when you confirm does it write a closing line for it. It sends nothing, reads no key and no setting, and never prints the folder's path.

It is built with the rest of the runner, as ack-cli.js in the runner's dist folder. Give it the journal folder as a full path. The folder must still meet the rules it had for the run: outside every git repository, not a link, and mode 700. The journal file must still have mode 600.

### First: see the unfinished attempt

Given the journal folder and nothing else, the command shows the attempt and writes nothing. Words in capitals are filled in.

| Line                                                              | What it means                                                               |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `One attempt in this journal has no closing line:`                | There is exactly one attempt to look at                                     |
| `run: RUN`                                                        | The run the attempt belongs to                                              |
| `att: ATT`                                                        | The attempt's number in that run                                            |
| `last event: EVENT`                                               | The last step written for it: intent, signed or send-begin                  |
| `fp: FP`                                                          | The attempt's fingerprint, as written in the journal                        |
| `route: ROUTE`                                                    | The route the payment was for                                               |
| `terms: network NETWORK, asset ASSET, payTo ADDRESS, value VALUE` | The public terms written before signing. The value is in units of the asset |

If the last event is send-begin, it also shows:

| Line                                                                                   | What it means                                                    |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `validBefore: TIME`                                                                    | The time, in seconds, until which the payment could still settle |
| `The paid request may have left, so the payment could still settle until validBefore.` | The request may have reached the site                            |
| `If you can, check on the chain whether it settled; this command does not.`            | You look at the chain yourself                                   |
| `Closing it writes an outcome of could-not-verify, and its value counts as spent.`     | What closing will write                                          |

If the last event is intent or signed, it shows instead:

| Line                                                                                            | What it means           |
| ----------------------------------------------------------------------------------------------- | ----------------------- |
| `The paid request was not sent. Closing it writes a refused line, and nothing counts as spent.` | What closing will write |

Then it always shows:

| Line                                                                                                   | What it means                                                                           |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `Before you confirm, make sure no run is using this journal: a run still going could send after this.` | Close an attempt only once its run has ended                                            |
| `To close it, type:`                                                                                   | The next line is the command to close it, with this attempt's run, att and fp filled in |
| `Nothing was written.`                                                                                 | Seeing the attempt changes nothing                                                      |

### Then: close it, once you have confirmed

To close the attempt, give the command the same folder, the attempt's run, att and fp exactly as shown, and the flag that says no run is using the journal. It writes one closing line after the journal's last line, changes no earlier line, and prints one of these:

| Line                                                                                                                                     | What it means                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `Closed run RUN att ATT (last event EVENT): wrote an outcome of could-not-verify, reason acknowledged. Its value VALUE counts as spent.` | The attempt had reached send-begin. Its value counts as spent, whatever the chain shows |
| `Closed run RUN att ATT (last event EVENT): wrote a refused line, reason acknowledged. Nothing was sent, so nothing counts as spent.`    | The attempt stopped before the paid request was sent                                    |

A confirmation that does not name the attempt shown is refused, and nothing is written. Without the flag that says no run is using the journal, the command is refused before the journal is opened. Once closed, the same folder gives `journal-nothing-unfinished`.

Closing changes nothing on the chain. It does not look at the chain, and it records nothing about what you found there.

### When it refuses

A refusal prints one code and nothing else. Exit code 2 means the arguments were refused; exit code 1 means the journal was refused. Exit code 0 means the attempt was shown or closed.

| Code                                                                                      | What it means                                                                                                                                       |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `args-invalid`                                                                            | The arguments were not one folder, with or without the full confirm form                                                                            |
| `confirm-invalid`                                                                         | The run, att or fp given to confirm is not in the right form                                                                                        |
| `no-run-active-required`                                                                  | The confirm form was given without the flag that says no run is using the journal. The journal was not opened                                       |
| `journal-nothing-unfinished`                                                              | Every attempt in the journal has a closing line, or the folder has no journal file. There is nothing to close                                       |
| `journal-several-unfinished`                                                              | More than one attempt has no closing line. The command closes one attempt only, so it closes none. Keep the journal as it is                        |
| `confirmation-mismatch`                                                                   | The run, att or fp given is not the attempt shown. Nothing was written                                                                              |
| `confirmation-invalid`                                                                    | The confirmation was not in the form the journal needs. Nothing was written                                                                         |
| `journal-dir-invalid`                                                                     | The folder is not a full path, is a link, or does not have mode 700                                                                                 |
| `journal-in-repo`                                                                         | The folder is inside a git repository                                                                                                               |
| `journal-unwritable`                                                                      | The journal file does not have mode 600, or is a link                                                                                               |
| `journal-full`                                                                            | The closing line would take the journal over its size limit. Nothing was written                                                                    |
| `journal-corrupt`                                                                         | The journal does not read back cleanly, for example because a line was cut short. Nothing was written. Keep the journal as it is                    |
| `journal-write-failed`                                                                    | The closing line could not be written in full. It may be missing, cut short or on disk. Look again with the folder alone before doing anything else |
| `key-not-allowed`, `value-not-allowed`, `event-invalid`, `line-too-long`, `order-invalid` | Keep the journal as it is, and do not run the command again until you know why                                                                      |
| `unexpected`                                                                              | Keep the journal as it is, and look again with the folder alone                                                                                     |

## When the paid command says "Look at the journal"

The paid command prints one of two lines when you should look at the journal before running again. The close command and the steps below do not look at the chain: you check the chain yourself, for example with a block explorer for Base Sepolia, by looking at the test wallet's transfers of test USDC.

### `The number of payments made could not be read. Look at the journal before running again.`

1. Do not run again yet. Keep this run's journal folder and bundle as they are.
2. Give the close command this run's journal folder alone. It writes nothing.
3. If it shows an attempt, follow "If an attempt is shown" below.
4. If it gives `journal-nothing-unfinished`, every attempt has a closing line. Count the payments yourself in journal.jsonl: each signed line is one signed payment, and each outcome line gives that payment's result.
5. Check on the chain how many of those payments settled.

### `More payments were signed than were typed. Look at the journal before running again.`

There may be no unfinished attempt at all.

1. Do not run again until you know why. Keep this run's journal folder and bundle as they are.
2. Count the signed lines in journal.jsonl, and compare the count with the number you typed.
3. Give the close command this run's journal folder alone. If it shows an attempt, follow "If an attempt is shown" below.
4. For every attempt that reached send-begin, check on the chain whether it settled.

### If an attempt is shown

- **Last event intent or signed:** the paid request was not sent. Closing it writes a refused line, and nothing counts as spent.
- **Last event send-begin:** the paid request may have left, and the payment could still settle until validBefore. Check on the chain whether a transfer of the shown value, from the test wallet to the shown payTo address, settled. Keep a note of what you found: the journal does not hold it. Closing it writes an outcome of could-not-verify, and its value counts as spent.

For the paid command, closing is not needed for the next run, because the next run uses a new folder. Closing adds one line that says a person has looked at the attempt.

## What has not been tried

The close command has been run only in the runner's own tests, on journals those tests wrote. It has not yet been run on a journal made by the paid command for an outside site.
