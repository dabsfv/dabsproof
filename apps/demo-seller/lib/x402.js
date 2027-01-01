// The x402 version 2 "payment required" response for one mapping entry, and the settlement receipt
// (PAYMENT-RESPONSE) for a payment the paid route has already seen settled. Pure: one import (the
// outage marker, a constant), no Node built-ins, no environment, no logging. It does not verify or
// settle a payment, calls no facilitator, and never reads or echoes a payment header.
//
// Field names and types follow the PaymentRequired and PaymentRequirements types declared by the
// installed @x402/core 2.31.0. Values marked "our choice" are not taken from the package.
import { OUTAGE_MARKER } from './facilitator.js';

const BASE_SEPOLIA = 'eip155:84532';
const BASE_SEPOLIA_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

/**
 * EIP-712 domain values for `extra`, by network and asset. This is what @x402/evm 2.31.0 declares for
 * eip155:84532; what the token contract returns is not verified. Any other network or asset is refused.
 */
const EXTRA = Object.freeze({
  [`${BASE_SEPOLIA}|${BASE_SEPOLIA_USDC.toLowerCase()}`]: Object.freeze({ name: 'USDC', version: '2' }),
});

/** Our choice. @x402/core 2.31.0 contains a fallback of 300 seconds; where it applies is not verified. */
export const MAX_TIMEOUT_SECONDS = 300;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/** Base64 of plain printable ASCII text, or null for anything else (btoa takes single-byte text only). */
export function toBase64Ascii(text) {
  return typeof text === 'string' && PRINTABLE_ASCII.test(text) ? btoa(text) : null;
}

/** A receipt value: 1 to 256 printable ASCII characters with no space (our choice). */
const RECEIPT_TEXT = /^[\x21-\x7e]{1,256}$/;

/**
 * Cache-Control for the paid reply and for every 402 reply, following the registry's X402-04 advice:
 * a paid reply is private and not to be stored, and a 402 reply is not to be stored. The one exception
 * is the test-only weakened mode (lib/mode.js), which the caller passes in as mode: then there is no
 * Cache-Control header at all, so the cache check has something to catch.
 */
export const PAID_CACHE_CONTROL = 'private, no-store';
export const REFUSED_CACHE_CONTROL = 'no-store';

const weakened = (mode) => mode === 'weakened';

/** The paid reply's headers: Cache-Control (unless weakened), and PAYMENT-RESPONSE when there is a receipt. */
export function paidHeaders(receipt, mode) {
  const cache = weakened(mode) ? {} : { 'Cache-Control': PAID_CACHE_CONTROL };
  return typeof receipt === 'string' ? { ...cache, 'PAYMENT-RESPONSE': receipt } : cache;
}

/**
 * The PAYMENT-RESPONSE value for a settled payment: base64 of ASCII JSON { success: true,
 * transaction, network, payer }, holding only the values the facilitator returned. A value that is
 * missing, not text, or not RECEIPT_TEXT is left out: nothing is made up. The caller sends it only
 * after verify and settle both succeeded (with the test-only DEMO_SIGNATURE_CHECK=form or
 * DEMO_VERIFY_READ=status, after settle did).
 * Returns null if settled is not an object.
 */
export function paymentResponse(settled) {
  if (!settled || typeof settled !== 'object' || Array.isArray(settled)) return null;
  const receipt = { success: true };
  for (const key of ['transaction', 'network', 'payer']) {
    const v = settled[key];
    if (typeof v === 'string' && RECEIPT_TEXT.test(v)) receipt[key] = v;
  }
  return toBase64Ascii(JSON.stringify(receipt));
}

/**
 * entry: the mapping's route or tier entry ({ scheme?, network, asset, price }); payTo: from the fix
 * kit; url: the URL to name in resource.url (the routes pass DEMO_ORIGIN plus their own path); mode:
 * the test-only mode from lib/mode.js ('weakened' leaves Cache-Control out; anything else keeps it);
 * error: left out, or exactly OUTAGE_MARKER (lib/facilitator.js), which then goes into the error field of
 * the body and the header alike. Any other value is refused (bad-error) and never echoed. keepQuery:
 * exactly true keeps the URL's query in resource.url, for a route bound to its query; left out, or any
 * other value, drops it as before.
 * Returns { ok: true, status, headers, body } or { ok: false, code }.
 */
export function paymentRequired({ entry, payTo, url, mode, error, keepQuery }) {
  if (error !== undefined && error !== OUTAGE_MARKER) return { ok: false, code: 'bad-error' };
  if (!entry || (entry.scheme ?? 'exact') !== 'exact') return { ok: false, code: 'unsupported-scheme' };
  if (entry.network !== BASE_SEPOLIA) return { ok: false, code: 'unsupported-network' };
  const extra = typeof entry.asset === 'string' ? EXTRA[`${entry.network}|${entry.asset.toLowerCase()}`] : undefined;
  if (!extra) return { ok: false, code: 'unsupported-asset' };
  if (typeof entry.price !== 'string' || !/^\d{1,78}$/.test(entry.price)) return { ok: false, code: 'bad-amount' };
  if (typeof payTo !== 'string' || !ADDRESS.test(payTo)) return { ok: false, code: 'bad-pay-to' };
  let resource;
  try {
    // The caller supplies the URL. This function keeps its origin and path and drops the query (our
    // choice), unless keepQuery is exactly true: then the query is kept as the URL parser gives it (its
    // search part, which is empty for no query or a bare "?"). Nothing here checks where the URL came from.
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, code: 'bad-url' };
    resource = { url: `${u.origin}${u.pathname}${keepQuery === true ? u.search : ''}` };
  } catch {
    return { ok: false, code: 'bad-url' };
  }
  const json = JSON.stringify({
    x402Version: 2,
    ...(error === undefined ? {} : { error: OUTAGE_MARKER }),
    resource,
    accepts: [
      {
        scheme: 'exact',
        network: entry.network,
        asset: entry.asset,
        amount: entry.price,
        payTo,
        maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
        extra: { name: extra.name, version: extra.version },
      },
    ],
  });
  const header = toBase64Ascii(json);
  if (header === null) return { ok: false, code: 'not-ascii' };
  return {
    ok: true,
    status: 402,
    headers: {
      'content-type': 'application/json',
      'PAYMENT-REQUIRED': header,
      ...(weakened(mode) ? {} : { 'Cache-Control': REFUSED_CACHE_CONTROL }),
    },
    body: json,
  };
}
