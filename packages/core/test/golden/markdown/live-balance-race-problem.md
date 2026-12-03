# <productName> live check report

Service checked: `127.0.0.1:4319`

From a live run.

| Outcome | Count |
|---|---|
| found a problem | 1 |
| found no problem | 0 |
| could not verify | 0 |
| not applicable | 0 |

## X402-02: Content only after the payment has settled (version 2, experimental)

### X402-02.balance-race: found a problem (severity: high)

Two fresh payments from a wallet that can pay for only one

Content was served for more payments than were settled, when two payments were sent together from a wallet that could pay for only one.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 2 made, 2 sent, 2 answered with content, 0 refused with a request for payment, 0 unclear.

From a live run.

What someone could do: Get paid content without paying, by sending a payment that is valid when checked but never settles, for example because the same funds are spent elsewhere first.

From a live run.

### How to fix

Settle the payment first, then send the content. If settlement fails, send a 402 reply and no content.

1. Wait for the settlement answer before you write any of the response.
2. Treat a settlement error or timeout as unpaid.
3. Do not stream or cache any content before settlement succeeds.

General guidance. It has not been tested on your service.

Not a fix: Verifying a payment without settling it. A verified payment can still fail to settle.

---

This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.
