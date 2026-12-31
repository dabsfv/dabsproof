# <productName> log check report

This report comes from the log files you named, not from a live run.

Log files named:
- file 1 of 3, `app.log`: lines read: 120
- file 2 of 3, `old.log.gz`: not read
- file 3 of 3, name not shown: not read

Lines that hold the marker word: 0

You state that the request with the marker word was paid. This check cannot tell whether it was.

## X402-05: The payment header is read once and kept out of logs (version 3, experimental)

### X402-05.logging: could not verify

The payment header is written to logs

The log files named did not show enough to judge. The reasons are listed. This is not a finding about your service.

What could not be judged:
- file 2 of 3, `old.log.gz`: The file is compressed. Unpack it first.
- file 3 of 3, name not shown: The file could not be opened.
- file 3 of 3, name not shown: The name of this file is not shown, because it may hold a value that must stay private.
- all files: No line holds the marker word, so the logs may not cover the paid request.
- file 1 of 3, `app.log`, line 7: This line holds something that looks like a payment that was cut short or broken up.

---

This report covers only the log files named. They were read on this computer, and nothing was sent to any server. Logs kept anywhere else, such as a proxy or an error-tracking service, were not looked at.
