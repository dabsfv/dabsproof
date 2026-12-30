# For sellers: having your staging site checked

**DRAFT.** The staging statement in the authorisation file is a draft. Run this on a real site only for the owner's own staging site, until a solicitor's wording replaces it.

This page is for a seller who has a staging site and has said yes to having it checked. It says what we do, what you need to have ready, what you sign, and what happens afterwards.

## 1. What we do and do not do

- We run the checks from our own computer, against the one staging host named in the file you sign.
- Every payment is test USDC on Base Sepolia, which is not real money.
- Requests go only to the addresses listed in that file, between its start and end times, and within its limits.
- Nothing is sent to your live site. The file names one host, and you confirm that it is a staging site used only for testing.
- We never ask for your keys: no private key, recovery phrase, password or login. The file has no place for a password, token, cookie or header, and sites behind a login are not supported.
- Bursts, where one payment is sent as ten copies at the same moment, stay off for outside sites.

## 2. What you need ready

- A staging host that takes only test money. It must not serve real customers, hold real customer data or take real money.
- One public host name, with no port and no IP address.
- 1 to 5 routes on that host. Each route is an exact https address, with no query, fragment, login or port. Two routes that differ only in letter case, or in a slash at the end, count as the same route.
- Two routes if you want the cross-route check (X402-03).
- Each route has its own pay-to address: the address it asks to be paid at.
- Asked without a payment, each route answers 402 and asks for payment exactly as the file says. A route that answers 200 stops the run, because it may be a login page.
- A price within the limit: at most 0.01 test USDC for one payment.
- The same terms for the whole run. If a route later asks for anything different, even a lower price, the run stops.

An example, in words. Asked for a route without a payment, your staging site answers with status 402. The reply lists the ways the route accepts payment. Each one names the Base Sepolia network, the test USDC token, the address that route is paid at, and a price, for example 0.01 test USDC. If any of them names another network, another token, another address or a higher price than the file allows, the run stops before any payment.

## 3. What you sign

The authorisation file is one short text file. It lists the host, the routes and their pay-to addresses, the network and token, the checks chosen, how the ownership proof is published, the start and end times, the limits, who is being authorised to test, and the signer's name, role, organisation and public key. It also holds the staging statement, word for word.

In the statement, the signer says that:

- the host is a staging site, used only for testing, with no real customers, real customer data or real money;
- they own the site, or are allowed to authorise testing of it for the organisation named in the file;
- the tester may send requests to the listed addresses only, between the start and end times, within the limits;
- this includes sending the same test payment more than once, and sending a payment made for one listed address to another;
- they have any permission needed from the companies that host the site or carry its traffic;
- all payments are test USDC on Base Sepolia, which is not real money;
- testing may slow the site down, and may leave log entries and test records on it;
- they can withdraw the permission at any time by telling the tester, who will then stop;
- the results cover only what was tried, and do not show that the site has no problems.

Who can sign: someone who owns the site, or who is allowed to authorise testing of it for the organisation named in the file.

How it is signed: with an Ed25519 key, over the exact bytes of the file. The signature is checked with the public key written in that same file, and no other key. This key is for authorisation files only, never a wallet key. Do not re-save the file in an editor that reformats it: even one changed space breaks the signature. If the file changes, it must be signed again.

The signing tool: the tester sends you one small signing tool with the agreement. It makes your key, signs the file and prints the proof line. The tester also gives you the tool's SHA-256 separately, so that you can check it is the same file, and the tool is short enough to read before you use it. It checks less than the tester does: it checks the file's layout and that the file names your key, and the tester checks the whole file again when it arrives. Keep the key file only where you control it, and never share it. If it is lost, make a new key and a new authorisation file. The tool works on macOS and Linux with Node installed. It has not been tested on Windows, which is not supported yet.

The steps, in words:

1. Make a folder of your own, open to you only, outside every git repository.
2. Use the tool to make a key in that folder. It prints your public key, which goes in the file as the signer's public key.
3. Use the tool to sign the filled-in file. It checks its own signature before it writes the signature file, and it never replaces a file that is already there.
4. Use the tool to print the proof line, and publish it as the next section says.
5. Send the tester the authorisation file and the signature file.

What the signature proves: that whoever holds that key signed this exact file. It does not prove who they are. The ownership proof in the next section is what ties the key to your site.

## 4. Where to publish the proof

The proof is one line of text, made from the exact authorisation file and the signer's public key. A proof for one file never works for another.

It goes in one of two places on your staging host:

- **A well-known web path.** A small file with a fixed name, in the standard well-known folder at the top of your staging host: the path that starts /.well-known/. The file is at most 256 bytes, served with no redirect, login or compression. This way is preferred.
- **A DNS text record.** One record at a fixed label on the exact host: no alias, no parent domain, and only one such record. DNS is weaker, because its answers can be forged on the way, and can stay cached for hours after a record is removed.

The exact file name and record label are sent to you by the tester when you agree, together with the text to publish.

What you do with them: put the text in a file at that web path, or add the text record at that label. Then tell us when it is live, by writing to the email address in section 8.

Things to know:

- A host that serves a normal page for every path is refused.
- The proof is checked before the first request, and again before each payment. If it goes away during a run, the run stops.
- With the web path, the first request to your site is the one that fetches the proof, before ownership is proven: one request, to one fixed path.
- If the authorisation file changes, the proof line changes too, and the new line must be published.

## 5. The permission window and the limits

- **The window.** The file has a start time and an end time, in UTC, at most 7 days apart. Nothing is sent outside them.
- **One payment.** At most 0.01 test USDC. You can set a lower figure.
- **One run.** At most 0.1 test USDC in all. You can set a lower figure. If you lower this one, lower the one-payment figure as well.
- **Requests.** At most 100 in one run, and at most 20 to any one route.
- **Number of runs.** At most 10, or 3 if you do not say. This is a reminder, not a limit the tool enforces.

A figure above a maximum is refused, never reduced. Your limits can lower the tool's own limits, never raise them. A price is counted against the run's total before anything is signed, and is not taken off again, even if the payment fails. A price over a limit stops the run.

## 6. What a run does

First, the preflight. One request without payment goes to each route, one at a time, to check that each asks for payment as the file says. Nothing is signed.

Then the paid run. The tester is shown a plan and must type the number of payments in it. Anything else stops the run, and nothing is sent. The number of small test payments for each check is:

- X402-01: 2. One payment is sent again later, to see whether it is refused. The check ends with one ordinary payment, to see that the site still takes them.
- X402-03: 4. Two payments to the first route, one made for the first route and sent to the second, and one ordinary payment to the second route.
- X402-04: 1. One payment, then one request again without a payment.
- All three checks together: 7.

Each payment starts with one request without payment, to read the terms. With two routes, a web-path proof and a price of 0.01 test USDC, all three checks make at most 26 requests in all, the preflight included, and spend at most 0.07 test USDC. These are worst-case figures, at the one-payment limit used in the plan example. If your price is lower, the amount spent is lower too.

The run does not look at the chain: a payment counts as paid when your site says so, and one your site says is still pending counts as neither paid nor refused. Part of X402-03, the query-variants part, cannot run on an outside site, so its result is always could not verify. Testing may slow your site down, and may leave log entries and test records on it.

## 7. What you get back and what we keep

Each part of each check gives one result:

- **found a problem**: the check saw the site do what it looks for.
- **found no problem**: this check found no problem. It covers only what was tried, in this run, on these routes. It does not show that the site has no problems.
- **could not verify**: the check could not reach a judgement.
- **not applicable**: X402-03, when the two routes' lowest prices differ.

Every result is labelled seller-facilitator: the payment service your site uses settles each payment, and it may be run by someone other than you. If that service fails, the result is could not verify, never found a problem.

The report is shown on the tester's computer.

What we keep:

- **The evidence bundle**, one file for each run. It holds the SHA-256 and times of the authorisation file, the host, the proof method and result, each route's path, status, body length and body SHA-256, the payment terms if they matched, the number of requests, and the outcome. It never holds any text from your site, the names or ID in the authorisation file, an IP address, a header, a cookie, a reply body, a key, a signature or a transaction hash.
- **The journal**, which holds that run's payments.

A draft proposal, not yet a final rule, and to be confirmed by a solicitor:

- The tester sends the report to you, by a channel the tester chooses.
- You get a copy of the report and of the bundle. You do not get the journal, because it holds the details of each payment we signed.
- We keep the report and the bundle until 90 days after the report goes to you, or for less time if you ask, and then delete them.

How long we keep the journal is to be decided.

## 8. How to withdraw

You can withdraw this permission at any time by telling the tester, who will then stop.

How to reach the tester: the tester sends you an email address with the agreement. To withdraw this permission, write to that address. The tester stops when they have read your message. If the address changes, the tester tells you.

## 9. Still to be decided

- The email address, for withdrawing and for telling us the proof is live, is sent with the agreement. It may change once the project has its own address.
- The exact proof file name and record label are sent with the agreement.
- How long we keep the report and the bundle, which copies you get, and how the report reaches you: section 7 gives a draft proposal, pending advice.
- How long we keep the journal.
