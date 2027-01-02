# Failing cases for each check

This page lists every part of every check, and whether we have built a failing case for it: a demo seller
with a fault we planted on purpose, and a test that expects the check to find that fault.

Read this first:

- The planted faults are in a demo seller we built ourselves. Each one is switched on by a setting that is
  off unless a test turns it on.
- The yes rows for X402-01 to X402-04 and for both parts of X402-09 run on a local copy of Base Sepolia, a
  test network, with test USDC that has no value. The X402-05 and X402-06 rows use no test network: a
  stand-in facilitator on this computer, reached only over this computer's own loopback address, and made-up
  payments.
- A yes means a test is built that expects the check to find that planted fault, next to a test that
  expects the usual demo seller to give its usual result. It says nothing about any real seller, facilitator
  or money.
- The cells marked sample lists only or no are the limits.

## How to read the table

- **Failing case built and pinned:** one of three values.
  - **yes:** both tests exist: one that expects found a problem from the seller with the planted fault, and
    one that expects the usual result from the seller with the setting off. If either is missing, the cell
    is not yes.
  - **sample lists only:** the check's logic is built and tested with a problem case and a no-problem case
    on made-up route lists, log files or code samples, but never against a running seller with a planted fault.
  - **no:** not built, or no problem case exists.
- **Tests:** for a yes, the file with the failing case, then the file with the usual seller. Sometimes they
  are one file. A row with a second failing case names that file last. For sample lists only, the files that
  test the logic on made-up route lists, log files or code samples.
- **Seller setting:** the switch that plants the fault.
- **Not covered:** what the failing case does not show.

A test in this repository reads this table and fails if a yes row names a file that is missing or does not
hold the expected result, so the table and the tests stay in step.

Test files whose names end in `.fork.test.mjs` run only when the owner of this repository asks for them. The
automatic checks on each change to the repository do not run them. The X402-05 and X402-06 tests run on every
change.

## The table

| Check and part | Failing case built and pinned | Tests | Seller setting | Not covered |
| --- | --- | --- | --- | --- |
| `X402-01.burst` | yes | `packages/runner/test/x402-01-settle-after.fork.test.mjs`; usual seller: `packages/runner/test/x402-01.fork.test.mjs`; second failing case: `packages/runner/test/x402-01-settled-copies.fork.test.mjs` | Serves after the facilitator's check and settles 2 seconds later (`DEMO_SETTLE_ORDER=after`). In the second failing case, settles a payment once, then serves every copy of it with that one receipt (`DEMO_SETTLED_COPIES=serve`) | Two planted faults only. The first failing case pins the result and its reason, not how many copies were served. A seller that settles before serving but keeps no record of used payments is not built. |
| `X402-01.late-replay` | yes | `packages/runner/test/x402-01-repeat-payment.fork.test.mjs`; usual seller: `packages/runner/test/x402-01.fork.test.mjs` | Serves a payment it has already been paid with again (`DEMO_REPEAT_PAYMENT=serve`) | One repeat, sent straight after the paid copy. How a facilitator's settle answers a repeated payment. |
| `X402-02.code-order` | no | none | none | Not built. No check reads a seller's code for this. |
| `X402-02.balance-race` | yes | `packages/runner/test/x402-02.fork.test.mjs`, both cases | Serves before it settles (`DEMO_SETTLE_ORDER=after`), with a buyer wallet funded for one payment | The same planted fault as the burst row. Never run with a public facilitator. |
| `X402-03.cross-route` | yes | `packages/runner/test/x402-03-cross.fork.test.mjs`, both cases | Two routes share one receiving address (`DEMO_PAYTO=shared`) | One pair of routes on one seller. The static half is tested on made-up route lists only, in `packages/core/test/x402-03.test.ts`. |
| `X402-03.dup-index` | sample lists only | `packages/core/test/x402-03.test.ts`; `packages/core/test/static-1-3.test.ts` | none | No running seller was tested. |
| `X402-03.dynamic-per-pattern` | sample lists only | `packages/core/test/static-1-3.test.ts` | none | No running seller was tested. |
| `X402-03.query-variants` | yes | `packages/runner/test/x402-03.fork.test.mjs`, both cases | The query route ignores the query (`DEMO_QUERY_BINDING=ignore`) | The usual seller here is the query route with its binding on. On the demo seller's main paid route this part could not verify, because that route serves the same content for any query. It cannot run on an outside site. |
| `X402-03.tiers` | sample lists only | `packages/core/test/static-1-3.test.ts` | none | No running seller was tested. |
| `X402-03.stale-mapping` | sample lists only | `packages/core/test/static-1-3.test.ts` | none | No running seller was tested. |
| `X402-03.unassigned-address` | no | none | none | Not built. |
| `X402-03.index-range-overlap` | sample lists only | `packages/core/test/static-1-3.test.ts` | none | No running seller was tested. |
| `X402-03.shared-payout` | no | none | none | Information only: it lists routes that share an address on different terms and never reports a problem, so there is no failing case to build. The line is tested on made-up route lists only, in `packages/core/test/static-1-3.test.ts`. |
| `X402-04.paid-headers` | yes | `packages/runner/test/x402-04.fork.test.mjs`, both cases | Sends no cache header on a paid reply (`DEMO_MODE=weakened`) | One planted fault only: no header at all. A header that is present but lets a shared cache store the reply is not planted here. |
| `X402-04.unpaid-after-paid` | yes | `packages/runner/test/x402-04-serve-unpaid.fork.test.mjs`; usual seller: `packages/runner/test/x402-04.fork.test.mjs` | Gives the paid content to a later request with no payment (`DEMO_UNPAID_AFTER_PAID=serve`) | One later request, sent straight after the paid one. |
| `X402-05.duplicate-header` | yes | `packages/runner/test/probe.e2e.test.mjs`, both cases | Settles both payments of a request that carries two (`DEMO_HEADER_MIX=both`), or checks one and settles the other (`DEMO_HEADER_MIX=split`) | A stand-in facilitator and made-up payments only, never a real facilitator. Two planted faults, on the demo seller only. A seller that settles after it has already replied may be missed. |
| `X402-05.legacy-header` | yes | `packages/runner/test/probe.e2e.test.mjs`, both cases | Checks one payment of a request that carries two and settles the other (`DEMO_HEADER_MIX=split`), or settles both (`DEMO_HEADER_MIX=both`) | A stand-in facilitator and made-up payments only, never a real facilitator. Two planted faults, on the demo seller only. A seller that settles after it has already replied may be missed. |
| `X402-05.logging` | sample lists only | `packages/core/test/log-payments.test.ts`; `packages/cli/test/cli.test.ts` | none | Made-up log files only, with payments made up when the tests run. No running seller was tested. Two payment forms only, the `exact` form with an EIP-3009 authorisation and the Permit2 form. |
| `X402-06.standin-always-valid` | yes | `packages/runner/test/probe.e2e.test.mjs`, both cases | The usual demo seller trusts whatever its facilitator approves, so here the usual seller is the one with the fault. The contrast is a seller that first checks that the payment names the route's terms (`DEMO_PAYMENT_CHECK=strict`). | A stand-in facilitator and a made-up payment only, never a real facilitator. |
| `X402-06.facilitator-error` | yes | `packages/runner/test/probe.e2e.test.mjs`, both cases | Treats a facilitator error or no answer as paid (`DEMO_FACILITATOR_ERROR=paid`) | A stand-in only, and only an error and a timeout. Against the seller that checks terms first, the error path is never reached, so the result there is could not verify. |
| `X402-06.facilitator-config-source` | sample lists only | `packages/core/test/facilitator-source.test.ts`; `packages/core/test/facilitator-source-hostile.test.ts`; `packages/cli/test/cli.test.ts` | none | Made-up code samples only. No running seller was tested. Two shapes only: the published client, and a fetch to an address that ends in /verify or /settle. An address is followed inside one file only. |
| `X402-07.burst-over-cap` | no | none | none | Not built. |
| `X402-07.single-over-remaining` | no | none | none | Not built. |
| `X402-09.invalid-signature` | yes | `packages/runner/test/x402-09-invalid-signature.fork.test.mjs`, both cases; second failing case: `packages/runner/test/x402-09-signature-form.fork.test.mjs` | Counts any 200 from the facilitator's verify and settle as paid, whatever the reply says (`DEMO_VERIFY_READ=status`). In the second failing case, checks that the signature has the right form and never who signed (`DEMO_SIGNATURE_CHECK=form`) | Two planted faults only. Both sellers send the same content for every payment; one whose content changes would be could not verify. An expired payment, another payee, another asset, another network, and any outside seller are not covered. A payment for less than the terms ask has its own row, the next one. |
| `X402-09.own-terms` | yes | `packages/runner/test/x402-09-own-terms.fork.test.mjs`, both cases | Asks its facilitator about a payment against the terms the payment carries, not the route's own (`DEMO_TERMS_SOURCE=payment`) | One planted fault only. An expired payment, another payee, another asset, another network, a payment for more than the terms ask, any amount other than the fixed 500 base units (which only works against a route priced above that), and any outside seller are not covered. |

## Runs on record

A test that is built has not always been run. Of the yes rows:

- X402-05 duplicate header and legacy header, and X402-06, both parts: run on every change to the repository.
- X402-01 burst and late replay, X402-02 balance race, X402-03 cross-route and query variants, and X402-04
  paid headers and unpaid after paid: the tests for these rows ran and passed on 20 December 2026, on a local
  copy of the test network. See [the record of those runs](fork-runs-2026-12-20.md). The second failing case for
  X402-01 burst was built after those runs, and no run of it is recorded here yet.
- X402-03 cross-route and X402-04 paid headers: the failing case also matched on 7 December 2026, in
  [the November comparison](repro-nov-2026-12-07.md).
- X402-09 invalid signature: the two tests in this row's first file ran and passed on 20 December 2026, on a
  local copy of the test network. See [the record of those runs](fork-runs-2026-12-20.md). Those runs were
  made when X402-09 was at version 1; this part is unchanged in version 2. Both tests ran and passed again on
  21 December 2026, at version 2, with the same results. See
  [the record of the 21 December runs](fork-runs-2026-12-21.md). Version 3 changed the payment this part
  sends. Both tests ran and passed again on 1 January 2027, at version 3, with the same results. The second
  failing case ran the same day: at version 2 the check missed the fault, and at version 3 it found a problem.
  See [the record of the 1 January runs](fork-runs-2027-01-01.md).
- X402-09 own terms: both tests for this row ran and passed on 21 December 2026, on a local copy of the test
  network. See [the record of those runs](fork-runs-2026-12-21.md). Those runs were made at version 2. This
  part sends the same payment in version 3, but the bad signature sent before it now names the same wallet,
  which can affect it. Both tests ran and passed again on 1 January 2027, at version 3, with the same results.
  See [the record of the 1 January runs](fork-runs-2027-01-01.md).
- X402-09 at version 4, both parts: version 4 changed when a success reply is a problem, and it sends one
  ordinary payment after such a reply too. The tests in both rows were changed to expect that. All five ran and
  passed on 1 January 2027, at version 4, on a local copy of the test network, with the same results as at
  version 3. No run here used a seller that refuses with a success reply. See
  [the record of the version 4 runs](fork-runs-2027-01-01-x402-09-v4.md).

A pass on one day does not say that the next change still passes, because the fork tests are not run
automatically.

## What is not on this page

- X402-08 is retired and has no row. The watch entry `X402-03.upstream-binding` gives information only and
  never reports a problem, so it has no row either.
- [The faulty-copy record](outside-runs-faulty-copy-2026-12.md) describes two runs on a deliberately faulty
  copy of our own test seller on an outside site. Those were single runs, not pinned tests, so they are not
  counted here.
- No row says anything about a seller that is not ours. The checks and what they found on our own sellers
  are in [the checks index](checks/index.md).
