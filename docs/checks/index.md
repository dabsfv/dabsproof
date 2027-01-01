# The checks

Every entry in the registry, and whether it has been tested. "Live-tested" means on our own sellers only: the
demo seller, with test USDC on Base Sepolia or a local copy of it, or with fake payments for X402-05 and
X402-06; and for X402-01, X402-03 and X402-04 also our own test seller on an outside site, with test USDC on
Base Sepolia.

| ID | Title | Version | Status |
| --- | --- | --- | --- |
| [X402-01](x402-01.md) | One payment, one delivery, even under a burst | 2 | Live-tested on the demo seller and our own outside test seller |
| [X402-02](x402-02.md) | Content only after the payment has settled | 2 | Live-tested, static part not built |
| [X402-03](x402-03.md) | A payment is tied to the route it was made for | 6 | Live-tested, six static parts built, one gives information only, one not built |
| [X402-04](x402-04.md) | Paid responses cannot be cached and re-served | 3 | Live-tested on the demo seller and our own outside test seller |
| [X402-05](x402-05.md) | The payment header is read once and kept out of logs | 3 | Live-tested on the demo seller only, on this computer; static part built, tested on made-up log files only |
| [X402-06](x402-06.md) | The seller checks the facilitator's answer | 4 | Live-tested on the demo seller only, on this computer; static part built, tested on made-up code samples only |
| [X402-07](x402-07.md) | One pay-by-use payment, one delivery, one settlement | 2 | Not tested |
| X402-08 | Retired check | 1 | Retired before release; the ID is never reused |
| [X402-09](x402-09.md) | A payment with a bad signature, or for too little, is refused | 4 | Live-tested at version 3, on the demo seller on a local fork only; version 4 not run there yet; never on an outside seller |
| X402-03.upstream-binding | Watch: can the x402 protocol itself tie a payment to a route? | 2 | A watch entry: information only, never reports a problem |

X402-08 is retired because key handling is not part of these checks. The watch entry records one look at the
x402 protocol, in [the upstream note](../upstream-check-2026-12-03.md).

## How to read a result

- "Found no problem" covers only what a check tried.
- An outage alone is never a problem.
- X402-02 and X402-06 are never part of a public-facilitator run.

The runs on a public facilitator are in [the run record](../public-run-2026-12-07.md).
The runs on our own test seller on an outside site are in [the outside-runs record](../outside-runs-2026-12.md),
made with [the paid command](../../packages/runner/docs/site-check.md).
The November comparison, run on a local fork, is in [its own record](../repro-nov-2026-12-07.md).
Which parts of each check have a planted-fault test, and which do not, is on [the failing-cases page](../failing-cases.md).
