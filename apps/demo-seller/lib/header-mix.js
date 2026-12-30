// For the test-only switch DEMO_HEADER_MIX (lib/mode.js), read by /api/paid only. No environment, no
// network of its own (the caller passes fetch in), no logging, and it never throws. It says nothing about
// real facilitators, buyers or settlement, and it is not a model for a real seller.
//
// twoPayments(headers) finds the two payments of a request that carries exactly two: payment-signature
// with a non-empty x-payment, neither holding a comma (first: payment-signature, second: x-payment), or,
// with no x-payment, a payment-signature value that two lines were joined into with a comma and a space
// (first line, second line). Anything else gives null, and the route goes its usual way. Base64 holds no
// comma, so a joined value of two payments splits into exactly two parts.
//
// decideMixed sends each payment to the facilitator on its own, through verifyOnly and settleOnly
// (lib/paid.js): every call carries one payment only, and no request body holds both. split verifies the
// first and settles the second; both verifies the first then the second, then settles the first then the
// second. Paid only if every call succeeds; nothing from the payments or the replies is returned, so the
// route delivers with no receipt. The payments are never logged, stored or returned.

import { MIX_BOTH, MIX_SPLIT } from './mode.js';
import { settleOnly, verifyOnly } from './paid.js';
import { LEGACY_HEADER, PAYMENT_HEADER } from './read-payment-header.js';

const JOINED = ', ';

/** { first, second } for a request carrying exactly two payments, else null. Never throws. */
export function twoPayments(headers) {
  try {
    const signature = headers.get(PAYMENT_HEADER);
    const legacy = headers.get(LEGACY_HEADER);
    if (typeof signature !== 'string' || signature === '') return null;
    if (legacy !== null) {
      if (typeof legacy !== 'string' || legacy === '' || signature.includes(',') || legacy.includes(',')) return null;
      return { first: signature, second: legacy };
    }
    const parts = signature.split(JOINED);
    if (parts.length !== 2 || parts.some((p) => p === '' || p.includes(','))) return null;
    return { first: parts[0], second: parts[1] };
  } catch {
    return null;
  }
}

/**
 * mix: 'split' or 'both'; two: from twoPayments; the rest as verifyOnly takes it. Resolves to
 * { paid: true } or { paid: false }, nothing else. Never rejects.
 */
export async function decideMixed(input) {
  try {
    const { mix, two, requirement, facilitatorOrigin, fetch: fetchImpl } = input;
    const options = (headerValue) => ({ headerValue, requirement, facilitatorOrigin, fetch: fetchImpl });
    const verified = async (value) => (await verifyOnly(options(value))).valid === true;
    const settled = async (value) => (await settleOnly(options(value))).settled === true;
    if (mix === MIX_SPLIT) {
      if (!(await verified(two.first))) return { paid: false };
      return { paid: await settled(two.second) };
    }
    if (mix === MIX_BOTH) {
      if (!(await verified(two.first)) || !(await verified(two.second))) return { paid: false };
      if (!(await settled(two.first))) return { paid: false };
      return { paid: await settled(two.second) };
    }
    return { paid: false };
  } catch {
    return { paid: false };
  }
}
