# <productName> live check report

Service checked: `127.0.0.1:4319`

From a live run.

| Outcome | Count |
|---|---|
| found a problem | 0 |
| found no problem | 3 |
| could not verify | 0 |
| not applicable | 0 |

## X402-01: One payment, one delivery, even under a burst (version 2, experimental)

### X402-01.burst: found no problem

Ten copies of one fresh payment sent at the same moment

Of the copies of one payment sent together, one got a successful reply and every other copy was refused with a request for payment. This covers only what this check tried.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 10 made, 10 sent, 1 answered with content, 9 refused with a request for payment, 0 unclear.

From a live run.

## X402-02: Content only after the payment has settled (version 2, experimental)

### X402-02.balance-race: found no problem

Two fresh payments from a wallet that can pay for only one

Two payments sent together from a wallet that could pay for only one: at most one was served, and it was settled. The two may not have reached your service at the same moment. This covers only what this check tried.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 2 made, 2 sent, 1 answered with content, 1 refused with a request for payment, 0 unclear.

From a live run.

## X402-04: Paid responses cannot be cached and re-served (version 3, experimental)

### X402-04.paid-headers: found no problem

Paid responses tell caches not to store them

The paid reply's Cache-Control header included no-store or private. This covers only what this check tried.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 1 made, 1 sent, 1 answered with content, 0 refused with a request for payment, 0 unclear.

From a live run.

Payment requests counted against the checks' budgets: 39. This is an upper bound on the requests that were sent.

---

This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.
