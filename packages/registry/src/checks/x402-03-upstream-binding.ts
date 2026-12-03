import type { WatchInput } from '../schema.js';
import { FIRST_DATE } from '../shared.js';

export const x402_03_upstream_binding = {
  id: 'X402-03.upstream-binding',
  version: 2,
  status: 'watch',
  title: 'Watch: can the x402 protocol itself tie a payment to a route?',
  kind: 'static',
  whatItTests:
    'Whether the x402 protocol or its official software offers a built-in way to tie a payment to the route it was made for. That would make X402-03 easier to fix.',
  watch: {
    status: 'could-not-verify',
    note: 'The upstream status was looked at once, on 3 December 2026, and is not watched after that. On that day, all four related upstream items were open and not merged. This entry gives information only and never reports a problem.',
  },
  references: [],
  changelog: [
    { version: 1, date: FIRST_DATE, change: 'First version.' },
    {
      version: 2,
      date: '2026-12-03',
      change:
        'The note now says the upstream status was looked at once, on 3 December 2026, when all four related upstream items were open and not merged. The status is unchanged.',
    },
  ],
} satisfies WatchInput;
