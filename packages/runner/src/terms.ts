// One PAYMENT-REQUIRED header value turned into bounded, typed data. Pure: no file, no network, no
// clock, no randomness and no Node built-in; decoding uses the atob and TextDecoder globals. This file
// only bounds and shapes: addresses, amounts, networks and tokens are checked by authorise, not here.
// Each entry gives the typed fields authorise reads (terms) and a JSON-safe copy of the seller's whole
// entry (accepted), made by re-parsing, to be echoed back unchanged in a payment. Any bad entry refuses
// the whole header; entries are never skipped. Every result is frozen, and a refusal is one reason
// code with no input text. Of an entry's extra fields, only name, version, assetTransferMethod and
// paymentFlow are kept, each as text of 1 to 64 characters (any other value refuses the entry, as for
// the others); the last two are the route's own word on how it moves and settles a payment, kept as
// given. routeTermsOf picks them out for a report, which shows only values on its fixed lists.

export type TermsReason =
  | 'terms-header-invalid'
  | 'terms-version-unsupported'
  | 'terms-accepts-invalid'
  | 'terms-field-invalid'
  | 'terms-resource-invalid';

export const MAX_HEADER_CHARS = 16384;
export const MAX_DEPTH = 6;
export const MAX_ACCEPTS = 20;
export const MAX_ENTRY_BYTES = 2048;
const MAX_FIELD_CHARS = 128;
const MAX_EXTRA_CHARS = 64;
const MAX_RESOURCE_CHARS = 512;

export interface Terms {
  readonly scheme: string;
  readonly network: string;
  readonly asset: string;
  readonly amount: string;
  readonly payTo: string;
  readonly maxTimeoutSeconds: number;
  readonly extra?: Readonly<{ name?: string; version?: string; assetTransferMethod?: string; paymentFlow?: string }>;
}
export interface RequiredEntry {
  readonly terms: Terms;
  /** The seller's whole entry as plain JSON data, unknown keys included. */
  readonly accepted: unknown;
}
export interface Resource {
  readonly url?: string;
  readonly description?: string;
  readonly mimeType?: string;
}
export interface ParsedRequired {
  readonly version: 2;
  readonly resource: Resource | null;
  readonly entries: readonly RequiredEntry[];
}
export type TermsResult = { ok: true; required: ParsedRequired } | { ok: false; reason: TermsReason };

const STANDARD_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const TERM_FIELDS = ['scheme', 'network', 'asset', 'amount', 'payTo'] as const;
const EXTRA_FIELDS = ['name', 'version', 'assetTransferMethod', 'paymentFlow'] as const;
const RESOURCE_FIELDS = ['url', 'description', 'mimeType'] as const;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const textUpTo = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max;

/** Freezes a value and everything in it. */
function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const child of Object.values(v)) deepFreeze(child);
    Object.freeze(v);
  }
  return v;
}

/** True if the value nests no deeper than MAX_DEPTH and holds no __proto__ key anywhere. */
function shapeOk(v: unknown, depth: number): boolean {
  if (typeof v !== 'object' || v === null) return true;
  if (depth > MAX_DEPTH) return false;
  for (const k of Object.keys(v)) {
    if (k === '__proto__') return false;
    if (!shapeOk((v as Record<string, unknown>)[k], depth + 1)) return false;
  }
  return true;
}

/** Strict standard base64 (no URL-safe letters, canonical padding) to UTF-8 text, or null. */
function decodeHeader(value: unknown): string | null {
  if (typeof value !== 'string' || value === '' || value.length > MAX_HEADER_CHARS) return null;
  if (value.length % 4 !== 0 || !STANDARD_BASE64.test(value)) return null;
  const binary = atob(value);
  // Canonical only: the text must be exactly what encoding the bytes again gives.
  if (btoa(binary) !== value) return null;
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

const no = (reason: TermsReason): TermsResult => Object.freeze({ ok: false, reason });

/** The typed fields of one entry, or null if any kept field is missing or out of bounds. */
function termsOf(e: Record<string, unknown>): Terms | null {
  const out: Record<string, unknown> = {};
  for (const f of TERM_FIELDS) {
    if (!textUpTo(e[f], MAX_FIELD_CHARS)) return null;
    out[f] = e[f];
  }
  if (typeof e.maxTimeoutSeconds !== 'number' || !Number.isSafeInteger(e.maxTimeoutSeconds)) return null;
  out.maxTimeoutSeconds = e.maxTimeoutSeconds;
  if ('extra' in e) {
    if (!isPlain(e.extra)) return null;
    const extra: Record<string, string> = {};
    for (const f of EXTRA_FIELDS) {
      if (!(f in e.extra)) continue;
      const v = e.extra[f];
      if (!textUpTo(v, MAX_EXTRA_CHARS)) return null;
      extra[f] = v;
    }
    out.extra = extra;
  }
  return out as unknown as Terms;
}

/**
 * The resource's three text fields, or null (none sent), or false (malformed). A seller may leave out
 * description and mimeType or send them empty: missing stays missing, and empty stays empty.
 */
function resourceOf(r: unknown, expectedPath: unknown): Resource | null | false {
  if (r === undefined) return null;
  if (!isPlain(r)) return false;
  const out: Record<string, string> = {};
  for (const f of RESOURCE_FIELDS) {
    if (!(f in r)) continue;
    const v = r[f];
    if (typeof v !== 'string' || v.length > MAX_RESOURCE_CHARS || (f === 'url' && v === '')) return false;
    out[f] = v;
  }
  if (expectedPath !== undefined) {
    if (typeof expectedPath !== 'string') return false;
    if (out.url !== undefined) {
      let path: string;
      try {
        path = new URL(out.url).pathname;
      } catch {
        return false;
      }
      // Only the path is compared: the host the seller names may differ from the one asked.
      if (path !== expectedPath) return false;
    }
  }
  return out;
}

/** Checks and shapes one PAYMENT-REQUIRED value; the first refusal gives its reason. Never throws. */
export function parseRequiredHeader(value: unknown, options?: { expectedPath?: unknown }): TermsResult {
  try {
    let text: string | null;
    let parsed: unknown;
    try {
      text = decodeHeader(value);
      parsed = text === null ? undefined : JSON.parse(text);
    } catch {
      return no('terms-header-invalid');
    }
    if (!isPlain(parsed) || !shapeOk(parsed, 1)) return no('terms-header-invalid');
    if (parsed.x402Version !== 2) return no('terms-version-unsupported');
    const accepts = parsed.accepts;
    if (!Array.isArray(accepts) || accepts.length === 0 || accepts.length > MAX_ACCEPTS) {
      return no('terms-accepts-invalid');
    }
    if (!accepts.every(isPlain)) return no('terms-accepts-invalid');

    const entries: RequiredEntry[] = [];
    for (const e of accepts as Record<string, unknown>[]) {
      const json = JSON.stringify(e);
      if (new TextEncoder().encode(json).length > MAX_ENTRY_BYTES) return no('terms-field-invalid');
      const terms = termsOf(e);
      if (terms === null) return no('terms-field-invalid');
      entries.push({ terms, accepted: JSON.parse(json) });
    }
    const resource = resourceOf(parsed.resource, options?.expectedPath);
    if (resource === false) return no('terms-resource-invalid');
    return deepFreeze({ ok: true, required: { version: 2, resource, entries } });
  } catch {
    return no('terms-header-invalid');
  }
}

/**
 * The route's own payment flow and transfer method, as its terms state them, for the live report's
 * information line: each field there only when stated. Pure; never throws.
 */
export function routeTermsOf(terms: Terms | null): { paymentFlow?: string; transferMethod?: string } {
  const extra = terms?.extra;
  return {
    ...(extra?.paymentFlow === undefined ? {} : { paymentFlow: extra.paymentFlow }),
    ...(extra?.assetTransferMethod === undefined ? {} : { transferMethod: extra.assetTransferMethod }),
  };
}
