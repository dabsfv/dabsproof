// A sealed holder for one payment header on its way to an outside site. A payment header can be spent by
// anyone who has it, so it is kept in a private map in this file, and the holder itself is empty. It opens only
// for the one host and path it was sealed for, and only as many times as was fixed then, 10 at most. A wrong
// host or path, or the last copy, empties it for good.
//
// Only standard base64 can be sealed, so a line break can never reach a request and add a header. The header's
// name is fixed here. The proof file's folder can never be sent a payment.
//
// Only the outside payment step may seal a payment, and only the outside sender may open one. A refusal is null,
// and never shows the value. This file imports nothing, and has no network, file, clock or output.

/** Stands for one sealed payment. It holds nothing: see the private map below. */
export interface SitePayment {
  readonly kind: 'site-payment';
}

const HEADER_NAME = 'PAYMENT-SIGNATURE';
const MAX_VALUE_CHARS = 8192;
const MAX_COPIES = 10;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HOST = /^[a-z0-9.-]{1,253}$/;
const PATH = /^\/[A-Za-z0-9._~/-]{0,127}$/;
const WELL_KNOWN = /^\/+\.well-known(?:\/|$)/i;
/** A whole "." or ".." segment, which a server could read as another path. Dots inside a name are fine. */
const DOT_SEGMENT = /\/\.{1,2}(?:\/|$)/;

interface Held {
  readonly value: string;
  readonly host: string;
  readonly path: string;
  left: number;
}
const sealed = new WeakMap<object, Held>();

/** Standard base64 in its one canonical spelling, with no line break or any other character. */
function isBase64(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_VALUE_CHARS || value.length % 4 !== 0) return false;
  return BASE64.test(value) && btoa(atob(value)) === value;
}

/** copies: how many requests may carry it, from 1 to 10. Null if anything is not allowed. */
export function sealPayment(value: string, host: string, path: string, copies: number): SitePayment | null {
  if (!isBase64(value)) return null;
  if (typeof host !== 'string' || !HOST.test(host)) return null;
  if (typeof path !== 'string' || !PATH.test(path)) return null;
  if (DOT_SEGMENT.test(path) || WELL_KNOWN.test(path)) return null;
  if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) return null;
  const payment: SitePayment = Object.freeze({ kind: 'site-payment' });
  sealed.set(payment, { value, host, path, left: copies });
  return payment;
}

/** The one header for one request, which uses up one copy; or null. For the outside sender only. */
export function openPayment(payment: unknown, host: string, path: string): Readonly<Record<string, string>> | null {
  const held = sealed.get(payment as object);
  if (held === undefined) return null;
  const right = held.host === host && held.path === path;
  held.left -= 1;
  if (!right || held.left === 0) sealed.delete(payment as object);
  return right ? Object.freeze({ [HEADER_NAME]: held.value }) : null;
}

/** Empties it, whatever copies are left. */
export function dropPayment(payment: SitePayment): void {
  sealed.delete(payment);
}
