# <productName> live check report

Service checked: `127.0.0.1:4319`

From a live run.

| Outcome | Count |
|---|---|
| found a problem | 1 |
| found no problem | 0 |
| could not verify | 0 |
| not applicable | 0 |

## X402-04: Paid responses cannot be cached and re-served (version 3, experimental)

### X402-04.paid-headers: found a problem (severity: medium)

Paid responses tell caches not to store them

The paid reply did not tell shared caches not to store it: its Cache-Control header was missing, or held none of a plain no-store, a plain private (one without a list of header names), or no-cache.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 1 made, 1 sent, 1 answered with content, 0 refused with a request for payment, 0 unclear.

From a live run.

What someone could do: Get paid content free from a cache, after someone else has paid for it.

The severity could rise to high if the paid content is specific to the payer.

From a live run.

### How to fix

Mark every paid response as private and not to be stored, and make sure no cache in front of paid routes ignores that.

1. Send `Cache-Control: private, no-store` on every paid response, and `Cache-Control: no-store` on every 402 reply.
2. Check that your hosting or CDN settings do not cache paid routes whatever the headers say.

General guidance. It has not been tested on your service.

---

This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.
