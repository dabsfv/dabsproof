# The unpaid preflight of an outside site

**DRAFT.** The staging statement in the authorisation file is a draft. Run this on a real site only for the owner's own staging site, until a solicitor's wording replaces it.

This command sends one request without payment to each route in a signed authorisation file, and checks that each asks for payment as the file says. It signs no payment and needs no wallet. No check is run.

See [the authorisation file](site-authorisation.md) for how to fill in the file, sign it and publish the ownership proof.

For the paid checks, see [the paid command](site-check.md).

## Before you run it

1. Fill in and sign the authorisation file.
2. Publish the proof line on the site.
3. Make sure FOLDER is a full path outside every git repo, is your own, and has mode 700. The bundle's name must not be taken.
4. Build the runner: `(cd packages/runner && ../../node_modules/.bin/tsup)`

## Running it

In your own Terminal, from the repo root:

```sh
node packages/runner/dist/site-cli.js preflight FOLDER/staging.authorisation.json FOLDER/staging.authorisation.sig FOLDER/staging.bundle.json
```

Start Node with no flags. The command refuses any Node flag, and settings such as `NODE_OPTIONS`.

## What is sent, and when

Nothing is sent before the checks pass: the authorisation file and its times, its signature, the request limit and the bundle's path. Then Node's settings are checked, the host is looked up once, and every address it gives is checked.

With the file method, the first GET to the proof URL happens before ownership is proven: one request, to one fixed path, with fixed headers. A hosted version should check a DNS proof first, so that nothing is sent to a site before its owner has agreed.

Only once the proof matches does each listed route get one GET, one at a time. The first route that does not match stops the run.

## What it prints

A good run prints to stdout. Anything else goes to stderr. Words in capitals are filled in.

| Line                                                            | What it means                                                                 |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Preflight of HOST`                                             | The host in your authorisation file                                           |
| `Ownership proof: matched (METHOD)`                             | The site's file, or its DNS record, matches this authorisation file           |
| `Ownership proof: not matched`                                  | The proof was missing, wrong or could not be fetched. No route was asked.     |
| `Ownership proof: not checked`                                  | The run stopped before the proof                                              |
| `PATH: asks for PRICE test USDC on Base Sepolia, as authorised` | This route answered 402, and every payment option it offers matches your file |
| `PATH: the run stopped here`                                    | This route did not match, or did not answer. The next line says why.          |
| `This is not a finding about the site.`                         | A run that stops says nothing about whether the site has a problem            |
| `CHECKS: left out. They need a payment.`                        | The paid checks, none of which were run                                       |
| `Requests sent: COUNT. Payments: none.`                         | Every request to the site, the proof included                                 |
| `No check was run.`                                             | The last line of every run that got as far as the bundle                      |

A good run also says what the result covers. A run that stops also says why. A refusal before the bundle is created prints one sentence and nothing else.

## Exit codes

| Code | What it means                                                                  |
| ---- | ------------------------------------------------------------------------------ |
| 0    | Every listed route asked for payment as authorised, and the bundle was written |
| 2    | The run was refused, or something could not be verified                        |

Exit code 0 is not a check result. It does not show that the site has no problems. Exit code 1, which means "found a problem" in the other commands, is never used here.

## The bundle

An empty bundle file means the run did not finish. If the run ended but the bundle could not be written, the file is empty too, and the command says so. Delete it, or choose another name, and run the command again. A refusal before anything is looked up leaves no file.

The authorisation page lists what the bundle holds, and what it never holds.
