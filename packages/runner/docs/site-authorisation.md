# The authorisation file for an outside site

**DRAFT.** The staging statement below is not approved for anyone but the owner's own staging site, until a solicitor's wording replaces it.

This page is for the owner of this repository. There are two commands: [the unpaid preflight](site-preflight.md), which sends one request without payment to each listed route, and [the paid command](site-check.md), which runs the checks you choose from those this file lists.

## The layout

- One JSON file of at most 16 KiB, indented by two spaces, with a newline at the end.
- No field may appear twice, and no other field is allowed.
- A value over a maximum is refused, never reduced.
- There is no field for a password, token, cookie or header. Login-protected sites are not supported.

Keep a filled-in file outside the repo. It holds a person's name and role. Name filled-in files `*.authorisation.json` and `*.authorisation.sig`, which git ignores, and keep them outside the repo anyway.

Do not re-save a filled-in file in an editor that reformats it. The signature is over the exact bytes, so even one changed space breaks it.

## The fields

| Field                   | What it must be                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `version`               | 1                                                                                                                              |
| `id`                    | 8 to 40 lower-case letters, digits and hyphens                                                                                 |
| `starts`, `expires`     | UTC times like `2026-12-08T09:00:00Z`, at most 7 days apart. Both are always required.                                         |
| `host`                  | One public host name. No port, IP address, internal name or `xn--` name.                                                       |
| `routes`                | 1 to 5 items, each with a `url` and a `payTo`                                                                                  |
| `routes[].url`          | An exact https address on `host`, with a path of up to 128 characters. No query, fragment, login or port.                      |
| `routes[].payTo`        | The address the route asks to be paid at                                                                                       |
| `network`               | `eip155:84532` (Base Sepolia)                                                                                                  |
| `asset`                 | The test USDC address on Base Sepolia                                                                                          |
| `checks`                | Any of X402-01, X402-03 and X402-04. X402-03 needs two routes.                                                                 |
| `proof.method`          | `file` or `dns`                                                                                                                |
| `proof.url`             | For `file`, the known file's address on `host`. For `dns`, left out.                                                           |
| `burstAllowed`          | Optional. Left out means false.                                                                                                |
| `facilitatorPermission` | Optional. Left out means false. Must be true if bursts are allowed.                                                            |
| `limits.perSignature`   | Optional. Whole units as text, at most 10,000 (0.01 test USDC)                                                                 |
| `limits.perRun`         | Optional. Whole units as text, at most 100,000 (0.1 test USDC), and not below `perSignature`                                   |
| `limits.requests`       | Optional. At most 100 for the whole run                                                                                        |
| `maxRuns`               | Optional. At most 10, and 3 if left out. This is a reminder, not a limit: a count of runs kept on one computer can be deleted. |
| `tester`                | Who is being authorised, up to 120 characters                                                                                  |
| `signer`                | `name`, `role` and `organisation`, up to 120 characters each, and `publicKey` (Ed25519, base64)                                |
| `statementVersion`      | 1                                                                                                                              |
| `statement`             | The statement below, exactly, with one sentence to a line                                                                      |

Two routes that differ only in letter case, or in a slash at the end, count as the same route and are refused.

A seller who lowers `perRun` must also lower `perSignature`, or lower neither. On its own, a `perRun` below 10,000 is refused, because `perSignature` is still 10,000.

## The signature file

A separate file with one line: the Ed25519 signature as standard base64 (88 characters), then a newline. Nothing else.

- It covers the exact bytes of the authorisation file.
- It is checked with `signer.publicKey` from that same file, and no other key.
- It shows that the holder of that key signed the file. It does not show who they are. The ownership proof ties the key to the site.

## The ownership proof

One line that the site publishes, to show that whoever controls it agreed to this exact file:

```text
site-authorisation-v1 file-sha256=HASH_1 key-sha256=HASH_2
```

HASH_1 is the SHA-256 of the authorisation file's exact bytes. HASH_2 is the SHA-256 of the signer's 32-byte public key. A proof for one file never works for another.

- **File:** at `/.well-known/` on the host, under the name in `brand.config.json`. At most 256 bytes. No redirect, login or compression.
- **DNS:** a TXT record on the exact host, at the label in `brand.config.json`. No alias, no parent domain, and only one such record.

The file method is preferred. DNS is weaker: its answers can be forged on the way, and can stay cached for hours after a record is removed.

A host that serves a normal page for every path will be refused as too long or wrong form.

The proof is checked before the first request, and again before each payment. If it goes away during a run, the run stops.

With the file method, the first GET to the proof URL happens before ownership is proven: one request, to one fixed path, with fixed headers. A hosted version should check a DNS proof first, so that nothing is sent to a site before its owner has agreed.

## The preflight

One unpaid GET to each listed route, one at a time. Each must answer 402, and every payment option it offers must match this file: Base Sepolia, test USDC, the route's own `payTo`, and a price within `limits.perSignature`.

The first route that does not match stops the run, before any payment. That includes a route that answers 200, because it may be a login page. This is not a finding about the site.

The terms are remembered for that run only. If a route later asks for anything different, even a lower price, the run stops.

## The evidence bundle

Each run writes one new JSON file, at a full path you give. Its folder must already exist, be your own, have mode 700 and be outside every git repo. The file has mode 600, and nothing is ever replaced.

- **It holds:** the SHA-256 and times of the authorisation file, the host, the proof method and result, each route's path, status, body length and body SHA-256, the payment terms if they matched, the number of requests, and the outcome.
- **It never holds:** any text from the site, the names or ID in the authorisation file, an IP address, a header, a cookie, a reply body, a key, a signature or a transaction hash.

A run that is refused before anything is looked up leaves no file. A run that stops later still writes its bundle. If the program is killed, an empty file is left behind.

## What fits in one run

A run is refused if it would need more than 20 requests to one route, or more requests or spending than this file allows. The paid command keeps to this plan, and refuses a run that does not fit.

The table is for two listed routes, a file proof and a price of 0.01 test USDC. The requests include the preflight.

| Checks                                    | First route | Second route | Proof file | Requests in all | Test USDC | Fits? |
| ----------------------------------------- | ----------- | ------------ | ---------- | --------------- | --------- | ----- |
| Preflight only                            | 1           | 1            | 1          | 3               | 0         | Yes   |
| X402-04                                   | 4           | 1            | 2          | 7               | 0.01      | Yes   |
| X402-01                                   | 6           | 1            | 3          | 10              | 0.02      | Yes   |
| X402-01 with a burst                      | 14          | 1            | 3          | 18              | 0.02      | Yes   |
| X402-03                                   | 6           | 4            | 5          | 15              | 0.04      | Yes   |
| X402-01 and X402-04                       | 9           | 1            | 4          | 14              | 0.03      | Yes   |
| X402-01 with a burst, and X402-04         | 17          | 1            | 4          | 22              | 0.03      | Yes   |
| X402-01 and X402-03                       | 11          | 4            | 7          | 22              | 0.06      | Yes   |
| X402-01 with a burst, and X402-03         | 19          | 4            | 7          | 30              | 0.06      | Yes   |
| X402-03 and X402-04                       | 9           | 4            | 6          | 19              | 0.05      | Yes   |
| X402-01, X402-03 and X402-04              | 14          | 4            | 8          | 26              | 0.07      | Yes   |
| X402-01 with a burst, X402-03 and X402-04 | 22          | 4            | 8          | 34              | 0.07      | No    |

- X402-01 makes 2 payments: a late replay, or with a burst, ten copies at the same moment instead. It never does both. A burst needs both `burstAllowed` and `facilitatorPermission`.
- X402-03 makes 4 payments: two to the first route, one made for the first route and sent to the second, and one ordinary payment to the second route. Its query-variants part cannot run on an outside site. If the two routes' lowest prices differ, X402-03 is not applicable.
- X402-03 does not yet treat different pay-to addresses as not applicable.
- X402-04 makes 1 payment, then asks again without one.
- Only these three checks can run on an outside site. Any other is refused before anything is sent.
- Every result from an outside site is labelled seller-facilitator.
- X402-01 ends with one ordinary payment, to see that the site still takes them. X402-03 ends with one on its second route. Without these, an outage could look like a refusal.
- Each extra listed route adds one request. A DNS proof needs no requests to the site.

## How spending is counted

This is how the paid command limits spending.

- A price is added to the run's total before anything is signed. It is never taken off again, even if the payment fails, is refused or is never sent.
- The limits are the ones in this file, which can lower this tool's own limits but never raise them.
- Each signature can be for no more than the price that was added, and only to that route's `payTo`.
- A price over a limit stops the run.
- The total is for one run. Running the command again starts a new total.

## Making a key and signing

Run these in your own Terminal, from the repo root. Replace KEY_FOLDER and FOLDER with full paths outside every git repo. The key is for authorisation files only, never a wallet key.

Once, build the runner, make the folder and make the key:

```sh
(cd packages/runner && ../../node_modules/.bin/tsup)
mkdir -p -m 700 KEY_FOLDER
node packages/runner/scripts/site-sign.mjs make-key KEY_FOLDER/owner.key
```

It prints the public key, which goes in `signer.publicKey`. Then add the key file's full path to your `secret-sources.txt`.

For each authorisation file:

```sh
node packages/runner/scripts/site-sign.mjs sign KEY_FOLDER/owner.key FOLDER/staging.authorisation.json FOLDER/staging.authorisation.sig
```

The file's `starts` time must be now or just before. A file that has not started yet cannot be signed.

Then print the proof line, and publish it on your site as the ownership proof section says:

```sh
node packages/runner/scripts/site-sign.mjs proof-line FOLDER/staging.authorisation.json
```

It reads the authorisation file only, never the key. If you change the file, sign it again and publish the new line.

A seller without this repo can use `packages/runner/scripts/seller-sign.mjs` instead: one file that needs only Node, with the same three commands, and the same signature and proof line, though it checks less than this tool (see [the page for sellers](for-sellers.md)).

## The staging statement, version 1 (DRAFT)

- The site at the host named in this file is a staging site, used only for testing.
- It does not serve real customers, hold real customer data or take real money.
- I own this site, or I am allowed to authorise testing of it for the organisation named in this file.
- I authorise the tester named in this file to send requests to the listed addresses only, between the start and end times, within the limits in this file.
- This includes sending the same test payment more than once, and sending a payment made for one listed address to another.
- It includes up to ten copies at the same moment only if this file says bursts are allowed.
- I have any permission needed from the companies that host this site or carry its traffic.
- If this file allows bursts, the operator of the facilitator this site uses allows the extra calls they cause.
- All payments are test USDC on Base Sepolia, which is not real money.
- I understand that testing may slow the site down, and may leave log entries and test records on it.
- I can withdraw this permission at any time by telling the tester, who will then stop.
- The results cover only what was tried, and do not show that the site has no problems.

Any change to this wording, however small, means a new `statementVersion`.
