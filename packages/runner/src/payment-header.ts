// The PAYMENT-SIGNATURE header for one signed payment and the seller's chosen terms. Pure: no file,
// no network, no clock, no randomness and no Node built-in; it imports nothing. The value is standard
// base64, with padding, of the UTF-8 JSON { x402Version: 2, payload: { authorization, signature },
// resource, accepted }, with resource left out when there is none. The seller's accepted entry is
// echoed back as it came. Before anything is built, every authorization field and the signature are
// checked for shape, and the payee and amount must match the accepted entry. The header is a bearer
// credential: it lives only in a module-private WeakMap, the object prints as [PaymentHeader] only,
// and take() gives the value once. No result, label or error holds the nonce, the signature or the
// header text. Nothing in the runner uses this file yet.

export type PaymentHeaderReason = 'header-input-invalid' | 'header-terms-mismatch' | 'header-too-large';

export const PAYMENT_HEADER_NAME = 'PAYMENT-SIGNATURE';
export const MAX_HEADER_CHARS = 8192;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const NONCE = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE = /^0x[0-9a-fA-F]{130}$/;
const LABEL = '[PaymentHeader]';

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const matches = (v: unknown, pattern: RegExp): v is string => typeof v === 'string' && pattern.test(v);

/** The header value lives here, not on the object; take() removes it. */
const values = new WeakMap<object, string>();

class PaymentHeader {
  get name(): string {
    return PAYMENT_HEADER_NAME;
  }
  /** The header value, once; every later call gives already-taken. */
  take(): string | { ok: false; reason: 'already-taken' } {
    const v = values.get(this);
    if (v === undefined) return { ok: false, reason: 'already-taken' };
    values.delete(this);
    return v;
  }
  toJSON(): string {
    return LABEL;
  }
  toString(): string {
    return LABEL;
  }
  [Symbol.toPrimitive](): string {
    return LABEL;
  }
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return LABEL;
  }
}

export type PaymentHeaderResult = { ok: true; header: PaymentHeader } | { ok: false; reason: PaymentHeaderReason };
const no = (reason: PaymentHeaderReason): PaymentHeaderResult => Object.freeze({ ok: false, reason });

/** Standard base64, with padding, of the text's UTF-8 bytes. */
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Checks the signed payment against the seller's terms and builds the header; the first refusal gives its reason. */
export function buildPaymentHeader(input: {
  taken: unknown;
  accepted: unknown;
  resource: unknown;
}): PaymentHeaderResult {
  try {
    const { taken, accepted, resource } = input ?? ({} as { taken: unknown; accepted: unknown; resource: unknown });
    if (!isPlain(taken) || !isPlain(taken.authorization) || !isPlain(accepted)) return no('header-input-invalid');
    if (resource !== null && !isPlain(resource)) return no('header-input-invalid');
    // Each field is read once, so a value cannot change between its check and its use.
    const { from, to, value, validAfter, validBefore, nonce } = taken.authorization;
    const signature = taken.signature;
    if (!matches(from, ADDRESS) || !matches(to, ADDRESS)) return no('header-input-invalid');
    if (!matches(value, DECIMAL) || !matches(validAfter, DECIMAL) || !matches(validBefore, DECIMAL)) {
      return no('header-input-invalid');
    }
    if (!matches(nonce, NONCE) || !matches(signature, SIGNATURE)) return no('header-input-invalid');
    const { payTo, amount } = accepted;
    if (typeof payTo !== 'string' || typeof amount !== 'string') return no('header-input-invalid');
    if (to.toLowerCase() !== payTo.toLowerCase() || value !== amount) return no('header-terms-mismatch');

    const authorization = { from, to, value, validAfter, validBefore, nonce };
    const json = JSON.stringify({
      x402Version: 2,
      payload: { authorization, signature },
      ...(resource === null ? {} : { resource }),
      accepted,
    });
    const text = base64Utf8(json);
    if (text.length > MAX_HEADER_CHARS) return no('header-too-large');
    const header = new PaymentHeader();
    Object.freeze(header);
    values.set(header, text);
    return Object.freeze({ ok: true, header });
  } catch {
    // A getter that throws, or a value JSON cannot hold: refused with no input text.
    return no('header-input-invalid');
  }
}
