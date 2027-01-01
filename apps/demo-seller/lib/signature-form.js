// For the test-only switch DEMO_SIGNATURE_CHECK=form (lib/mode.js): whether a signature has the right form,
// and nothing about who made it. Pure: no environment, no network, no logging, and it never throws. The
// signature is never returned, logged or stored. It is not a model for a real seller: bytes of the right
// form can be made without any key.
//
// The right form is 0x and 65 bytes in hex: r (32 bytes), s (32 bytes) and a last byte, where
//   r is from 1 to the curve's order less 1, and is the x-coordinate of a point on the curve;
//   s is from 1 to half the order (a low s);
//   the last byte is 27 or 28.
import { ECDH } from 'node:crypto';

const CURVE = 'secp256k1';
const SHAPE = /^0x[0-9a-fA-F]{130}$/;
/** The curve's order. */
export const CURVE_ORDER = 2n ** 256n - 0x14551231950b75fc4402da1732fc9bebfn;
const HALF_ORDER = CURVE_ORDER / 2n;

/** True if these 32 bytes, in hex, are the x-coordinate of a point on the curve. */
function onCurve(xHex) {
  try {
    // A compressed public key is 02 and an x-coordinate; converting it fails when no such point exists.
    ECDH.convertKey(`02${xHex}`, CURVE, 'hex', 'hex', 'uncompressed');
    return true;
  } catch {
    return false;
  }
}

/** True only for a signature of the right form, as above; anything else, of any type, gives false. */
export function hasSignatureForm(signature) {
  if (typeof signature !== 'string' || !SHAPE.test(signature)) return false;
  const rHex = signature.slice(2, 66);
  const r = BigInt(`0x${rHex}`);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const last = Number.parseInt(signature.slice(130), 16);
  if (last !== 27 && last !== 28) return false;
  if (s < 1n || s > HALF_ORDER) return false;
  return r >= 1n && r < CURVE_ORDER && onCurve(rHex);
}
