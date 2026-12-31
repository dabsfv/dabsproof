# <productName> code check report

This report comes from reading the source files you named. Nothing was run.

Source files named:
- file 1 of 3, `server.ts`: lines read: 80
- file 2 of 3, `page.tsx`: not read
- file 3 of 3, name not shown: not read

Places found where a facilitator address is used: 5

## X402-06: The seller checks the facilitator's answer (version 4, experimental)

### X402-06.facilitator-config-source: could not verify

The facilitator's address comes only from your own settings

The files read did not show where every facilitator address comes from. The reasons are listed. This is not a finding about your service.

What could not be judged:
- file 2 of 3, `page.tsx`: The file could not be read as JavaScript or TypeScript. It may use syntax this check does not read, or be nested too deeply.
- file 3 of 3, name not shown: The file could not be opened.
- file 3 of 3, name not shown: The name of this file is not shown, because it may hold a value that must stay private.
- file 1 of 3, `server.ts`, line 4: No address is given to the client here, or none may be given. The published client then uses a facilitator address built into it, which you did not choose.
- file 1 of 3, `server.ts`, line 9: The published resource server is given no client here, or may be given none. It then makes one that uses a facilitator address built into it, which you did not choose.
- file 1 of 3, `server.ts`, line 12: The address used here comes from the request, after a test that may limit what it can be. This check does not judge that test.
- file 1 of 3, `server.ts`, line 15: Something in the request chooses which address is used here, or what comes after its host.
- file 1 of 3, `server.ts`, line 22: The address used here comes from somewhere this check does not follow, such as another file, a function or its parameter.
- file 1 of 3, `server.ts`, line 30: The client is used here in a way this check does not follow, or may not be the published client.
- file 1 of 3, `server.ts`, line 41: This check could not tell whether the address fetched here is a facilitator address.
- file 1 of 3, `server.ts`, line 52: An address that looks like a facilitator address is made here, and this check could not tell where it is used.

---

This report covers only the source files named. They were read on this computer as text, and nothing was sent to any server. Other files, and the values of your settings, were not looked at.
