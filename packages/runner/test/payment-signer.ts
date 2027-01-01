// For tests only: what a fake seller can work out about a payment header. Since version 3 of X402-09 the bad
// payment names the run's own payer, as the ordinary payment does, so a fake can tell the two apart only as a
// real seller would: by recovering who signed. Nothing here signs, and no text is printed.
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { transferDigest } from '../src/typed-data.js';

export interface SeenPayment {
  resource?: unknown;
  accepted: unknown;
  payload: {
    signature: string;
    authorization: {
      from: string;
      to: string;
      value: string;
      validAfter: string;
      validBefore: string;
      nonce: string;
    };
  };
}

export const readPayment = (header: string): SeenPayment =>
  JSON.parse(Buffer.from(header, 'base64').toString('utf8')) as SeenPayment;

const HALF_ORDER = secp256k1.Point.Fn.ORDER / 2n;

/**
 * True if the signature is 65 bytes with r on the curve, a low s that is not zero, and 27 or 28 at the end:
 * worked out with the curve library here, not with the code under test.
 */
export function hasForm(signature: string): boolean {
  if (!/^0x[0-9a-f]{130}$/i.test(signature)) return false;
  const bytes = hexToBytes(signature.slice(2));
  const s = BigInt(`0x${bytesToHex(bytes.subarray(32, 64))}`);
  if (s < 1n || s > HALF_ORDER || (bytes[64] !== 27 && bytes[64] !== 28)) return false;
  try {
    secp256k1.Point.fromBytes(Uint8Array.from([2, ...bytes.subarray(0, 32)]));
    return true;
  } catch {
    return false;
  }
}

/** The address the signature recovers to over the payment's own digest, lower case, or null if none. */
export function signedBy(payment: SeenPayment): string | null {
  const { authorization, signature } = payment.payload;
  const d = transferDigest(authorization);
  if (!d.ok || !hasForm(signature)) return null;
  const bytes = hexToBytes(signature.slice(2));
  const recovered = Uint8Array.from([(bytes[64] as number) - 27, ...bytes.subarray(0, 64)]);
  try {
    return publicKeyToAddress(secp256k1.recoverPublicKey(recovered, d.digest, { prehash: false })).toLowerCase();
  } catch {
    return null;
  }
}

/** True only if the payer named in the payment is the one who signed it. */
export const payerSigned = (payment: SeenPayment): boolean =>
  signedBy(payment) === payment.payload.authorization.from.toLowerCase();
