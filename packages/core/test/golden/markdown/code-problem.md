# <productName> code check report

This report comes from reading the source files you named. Nothing was run.

Source files named:
- file 1 of 2, `route.ts`: lines read: 80
- file 2 of 2, `route.ts`: lines read: 31

Places found where a facilitator address is used: 4

## X402-06: The seller checks the facilitator's answer (version 4, experimental)

### X402-06.facilitator-config-source: found a problem (severity: medium)

The facilitator's address comes only from your own settings

In at least one place, your code may build the facilitator's address from something in the request. Whoever sends the request may then be able to change where your service asks about payments. This check does not judge any test your code makes on the value first. This was found by reading the code; nothing was run.

Places where the address may come from the request:
- file 1 of 2, `route.ts`, line 12
- file 2 of 2, `route.ts`, line 3

What could not be judged:
- file 2 of 2, `route.ts`, line 20: The address used here comes from somewhere this check does not follow, such as another file, a function or its parameter.

In these places the address comes from an environment setting. If that setting is empty or missing, the published client uses a facilitator address built into it, which you did not choose. This is information, not a finding:
- file 1 of 2, `route.ts`, line 40

What someone could do: Get paid content without paying, if your service treats an error, a timeout or a changed answer from the facilitator as success, or if someone else can change which facilitator your service uses.

The severity could rise to high if a wrong answer from the facilitator leads to content being sent.

Found by reading the source files you named, not from a live run.

### How to fix

Treat anything other than a clear, successful settlement answer from the facilitator as unpaid.

1. Check that the answer says the payment settled, and that its amount, recipient and network match what the route asks for.
2. Treat errors, timeouts and unexpected answers as unpaid.
3. Read the facilitator's address from your own settings only, never from the request.

General guidance. It has not been tested on your service.

---

This report covers only the source files named. They were read on this computer as text, and nothing was sent to any server. Other files, and the values of your settings, were not looked at.
