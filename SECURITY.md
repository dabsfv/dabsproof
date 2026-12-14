# Security policy

## How to report a problem

Use GitHub's private vulnerability reporting: open this repository's Security tab and choose
"Report a vulnerability". Please do not post a security problem in a public issue.

## What to include

- what you saw
- which check or file it is about
- the steps to repeat it

Never send keys, seed phrases or real wallet details. A report does not need them.

## What counts

A flaw in the tool itself, for example a way it could:

- spend more than its limits
- send a request to a target it should not
- write a secret to its output or to a journal

## What does not count

- A result on someone else's seller. The checks have so far been run on our own sellers only: the demo seller,
  and a test seller of our own on an outside site.
- The known gaps listed in [the threat model](docs/threat-model.md).
- The demo seller's weak spots that the checks are meant to find. It is for tests, not for real use.

## What to expect

This is a small project. A report will be read, but no response time is promised, and there is no bounty.

What the checks try, and what they do not, is in [the threat model](docs/threat-model.md).
