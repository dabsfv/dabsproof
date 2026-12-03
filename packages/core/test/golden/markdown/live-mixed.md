# <productName> live check report

Service checked: `127.0.0.1:4319`

From a live run.

| Outcome | Count |
|---|---|
| found a problem | 1 |
| found no problem | 1 |
| could not verify | 2 |
| not applicable | 0 |

## X402-06: The seller checks the facilitator's answer (version 2, experimental)

### X402-06.standin-always-valid: found a problem (severity: medium)

With a test facilitator that approves everything, your service still checks the payment itself

The seller served content for a payment that named the wrong recipient and amount, because the test facilitator said it was valid.

Settlement path: Through our own facilitator, on a local copy of the test network.

This check was run against a test copy of a seller, pointed at our test facilitator.

Payment requests in this result: 1 made, 1 sent, 1 answered with content, 0 refused with a request for payment, 0 unclear.

From a live run.

What someone could do: Get paid content without paying, if your service treats an error, a timeout or a changed answer from the facilitator as success, or if someone else can change which facilitator your service uses.

The severity could rise to high if a wrong answer from the facilitator leads to content being sent.

From a live run.

### How to fix

Treat anything other than a clear, successful settlement answer from the facilitator as unpaid.

1. Check that the answer says the payment settled, and that its amount, recipient and network match what the route asks for.
2. Treat errors, timeouts and unexpected answers as unpaid.
3. Read the facilitator's address from your own settings only, never from the request.

General guidance. It has not been tested on your service.

## X402-03: A payment is tied to the route it was made for (version 6, experimental)

### X402-03.cross-route: found no problem

A payment made for one route is accepted by another

A payment made for one route was refused by another route. This covers only what this check tried.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 3 made, 3 sent, 2 answered with content, 1 refused with a request for payment, 0 unclear.

From a live run.

## X402-02: Content only after the payment has settled (version 2, experimental)

### X402-02.balance-race: could not verify

Two fresh payments from a wallet that can pay for only one

The test wallet's balance could not be read clearly, so the settled payments could not be counted. This is not a finding about your service.

Settlement path: Through our own facilitator, on a local copy of the test network.

Payment requests in this result: 2 made, 2 sent, 2 answered with content, 0 refused with a request for payment, 0 unclear.

From a live run.

## Results that could not be read

### could not verify

A result from a check could not be read, so nothing is known about it. This is not a finding about your service.

---

This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.
