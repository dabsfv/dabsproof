// The one place the paid routes (/api/paid, /api/beta and /api/query) read the payment header. No
// environment of its own beyond the two test-only switches in lib/mode.js, read on every call; no network,
// no logging, and it never throws. The result is plain: { refused: true }, or { refused: false, value },
// where value is the payment-signature text to use, or null when there is none. No other result and no
// error ever holds any part of a header.
//
// By default:
//   - payment-signature with no x-payment: its value, exactly as the routes read it before.
//   - x-payment with no payment-signature: null, as before (the x-payment value is never read).
//   - both header names at once: refused, and the caller answers with its usual 402 before any facilitator
//     call.
//   - a payment-signature value that two header lines were joined into: passed on as it is, and the
//     decoding in lib/paid.js refuses it as not base64 JSON before any facilitator call, as before.
// DEMO_LEGACY_HEADER=ignore turns off the refusal of both names; DEMO_DUPLICATE_HEADER=first passes on
// the part before the first comma of a value that holds a comma and a space. Each changes only its own case.
import { firstOfJoinedHeader, ignoreLegacyHeader } from './mode.js';

export const PAYMENT_HEADER = 'payment-signature';
export const LEGACY_HEADER = 'x-payment';

const REFUSED = Object.freeze({ refused: true });
const JOINED = ', ';

/**
 * headers: the request's Headers (anything with get(name) giving text or null); env: defaults to
 * process.env at the time of the call. Returns { refused: true } or { refused: false, value }.
 */
export function readPaymentHeader(headers, env = process.env) {
  try {
    const value = headers.get(PAYMENT_HEADER);
    if (typeof value !== 'string') return { refused: false, value: null };
    if (headers.get(LEGACY_HEADER) !== null && !ignoreLegacyHeader(env)) return REFUSED;
    if (firstOfJoinedHeader(env) && value.includes(JOINED)) {
      return { refused: false, value: value.slice(0, value.indexOf(',')) };
    }
    return { refused: false, value };
  } catch {
    return REFUSED;
  }
}
