# <productName> log check report

This report comes from the log files you named, not from a live run.

Log files named:
- file 1 of 2, `app.log`: lines read: 120
- file 2 of 2, `app.log`: lines read: 45

Lines that hold the marker word: 1

You state that the request with the marker word was paid. This check cannot tell whether it was.

## X402-05: The payment header is read once and kept out of logs (version 3, experimental)

### X402-05.logging: found a problem (severity: medium)

The payment header is written to logs

These log files hold at least one signed payment. Someone who can read the log may be able to use a signed payment that has not been settled. This check cannot tell whether a payment was settled, or whether your service received it or sent it.

Lines that hold a signed payment:
- file 1 of 2, `app.log`, line 12
- file 2 of 2, `app.log`, line 3

What could not be judged:
- file 2 of 2, `app.log`, line 40: This line holds a value shaped like a signature, and this check could not tell whether it belongs to a payment.

What someone could do: Send two different payments in one request, so that one part of your service checks one payment and another part settles the other. Or take a signed payment from a log and use it before it is settled.

Found from the log files you named, not from a live run.

### How to fix

Use one payment for every step: check, settle and deliver for the same one. Refusing a request with two payments is one way to do that.

1. Read the payment in one place, and pass that one decoded payment to every later step.
2. Never check one payment and settle another, and never settle two payments for one request.
3. Never log the payment header, its signature or its nonce. Log only that a payment was present.

General guidance. It has not been tested on your service.

---

This report covers only the log files named. They were read on this computer, and nothing was sent to any server. Logs kept anywhere else, such as a proxy or an error-tracking service, were not looked at.
