# <productName> log check report

This report comes from the log files you named, not from a live run.

Log files named:
- file 1 of 1, `app.log`: lines read: 120

Lines that hold the marker word: 1

You state that the request with the marker word was paid. This check cannot tell whether it was.

## X402-05: The payment header is read once and kept out of logs (version 3, experimental)

### X402-05.logging: found no problem

The payment header is written to logs

No signed payment in a form this check recognises was found in the log files named, and at least one line holds the marker word. You state that the request with that word was paid; this check cannot tell. It recognises two payment forms on EVM networks: the exact form with an EIP-3009 authorisation, and the Permit2 form. It did not look for any other form. This covers only what this check tried.

---

This report covers only the log files named. They were read on this computer, and nothing was sent to any server. Logs kept anywhere else, such as a proxy or an error-tracking service, were not looked at.
