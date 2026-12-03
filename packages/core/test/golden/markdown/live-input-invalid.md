# <productName> live check report

Service checked: `127.0.0.1:4319`

From a live run.

| Outcome | Count |
|---|---|
| found a problem | 0 |
| found no problem | 0 |
| could not verify | 1 |
| not applicable | 0 |

## X402-01: One payment, one delivery, even under a burst (version 1, experimental)

### X402-01.late-replay: could not verify

The same payment sent again after it has settled

The run was refused before anything was sent, because its own settings could not be used. This is not a finding about your service.

Settlement path: not given, because the run was refused before anything was sent.

Payment requests in this result: 0 made, 0 sent, 0 answered with content, 0 refused with a request for payment, 0 unclear.

From a live run.

---

This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.
