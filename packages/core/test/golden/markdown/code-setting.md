# <productName> code check report

This report comes from reading the source files you named. Nothing was run.

Source files named:
- file 1 of 1, `server.ts`: lines read: 80

Places found where a facilitator address is used: 1

## X402-06: The seller checks the facilitator's answer (version 4, experimental)

### X402-06.facilitator-config-source: found no problem

The facilitator's address comes only from your own settings

In the files read, every facilitator address this check found is fixed in the code or comes from an environment setting. It looked for two things only: the published client, HTTPFacilitatorClient, and a fetch to an address that ends in /verify or /settle. This covers only what this check tried.

In these places the address comes from an environment setting. If that setting is empty or missing, the published client uses a facilitator address built into it, which you did not choose. This is information, not a finding:
- file 1 of 1, `server.ts`, line 9

---

This report covers only the source files named. They were read on this computer as text, and nothing was sent to any server. Other files, and the values of your settings, were not looked at.
