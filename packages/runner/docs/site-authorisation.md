# The authorisation file for an outside site

**DRAFT.** The staging statement below is not approved for anyone but the owner's own staging site, until a solicitor's wording replaces it.

This page is for the owner of this repository. The tool cannot test an outside site yet. The checks of this file, its signature, the site's address and the ownership proof are written and joined up, but no command uses them yet, so nothing is sent.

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
