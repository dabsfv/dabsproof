// For the bad-payment check's invalid-signature part (X402-09.invalid-signature): exactly two GETs to one
// loopback route and path, through sendLocal on the caller's budget (both counted under the route), and
// nothing else. First, one GET with no payment header, which must answer 402 with terms. Then one GET
// carrying ONE payment built from the accepted entry the ordinary payment would choose (chosenEntry below):
// the route's own payee, amount, network and asset, the seller's accepted entry echoed back, and a fresh time
// window from the caller's clock. Both GETs carry the caller's own headers, as the other payments do; they are read
// once, into a copy, and if any of them is named as a payment header nothing is sent at all.
// If the run could not pay any entry, no payment is sent. Its payer is the
// run's own test address, which the caller gives as text. Its nonce is 32 random bytes, and its signature is
// 65 bytes with the right form that nobody made (formedSignature below). All are used for this one payment
// and never kept, returned or printed.
//
// The terms, the payer and the signature's form are all right, and only who signed is wrong. So a seller that
// looks at the form alone, or that takes any signature an address can be recovered from, serves the payment.
// One that recovers an address and looks only at that address, for example for its funds, may refuse it
// without ever comparing it with the payer: this payment does not show that fault.
//
// NOTHING here signs anything: no key is read, made or given, only the address and the policy, and no signing,
// plan-checking, key-reading or payment module is imported (the isolation test pins the imports). The
// signature recovers to some other address, not the payer's, so for a payer with no contract code a
// facilitator that checks who signed refuses the payment. A payer with contract code may be different: its
// contract may be asked about the signature instead, and if it accepts, the payment may be able to settle.
// This file does not look for code, and nothing here would count that payment as spent. Whoever the payer
// is, the payment is treated as a bearer credential: the whole header, the signature, the nonce and the
// payer are registered with core as secrets before the payment is sent, and the reply goes straight to
// core's recordRequest. Only fixed facts leave this file: whether each request was sent, the two statuses,
// the second body's SHA-256 digest and length, and, only when true, that the second reply was a 402 carrying
// core's FACILITATOR_UNAVAILABLE code. It never throws.
// Only the X402-09 run modules call this.
import { randomBytes } from 'node:crypto';
import { FACILITATOR_UNAVAILABLE, recordRequest } from '@dabsproof/core';
import { decompressPublicKey } from '@dabsproof/evm';
import { sendLocal } from './send.js';
import { checkTarget } from './target.js';
import { parseRequiredHeader } from './terms.js';
import { replyFacts } from './unpaid-get.js';

type Budget = Parameters<typeof sendLocal>[1];
type Context = Parameters<typeof recordRequest>[0];

/** The signature's length in bytes: r (32), s (32) and the last byte. */
export const SIGNATURE_BYTES = 65;
/** The most draws for one signature; about half of all draws give a point, so running out is not expected. */
export const MAX_SIGNATURE_DRAWS = 128;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;

/**
 * What the payment step accepts, written again here because this file may not import the modules that hold it:
 * the one network, token and token domain, and the hard limits. The run tests check that both choose alike.
 */
const PAYABLE = Object.freeze({
  network: 'eip155:84532',
  asset: '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
  name: 'USDC',
  version: '2',
  perSignature: 100_000n,
  perRun: 1_000_000n,
  payees: 5,
  windowSeconds: 300,
});
type Entry = Extract<ReturnType<typeof parseRequiredHeader>, { ok: true }>['required']['entries'][number];

export interface BadSignatureGetInput {
  /** As in the payment step's input: { origin }, checked again here. */
  target: unknown;
  budget: unknown;
  route: unknown;
  path: unknown;
  /** As in the payment step's input: plain request headers, sent on both requests. None may name a payment. */
  headers?: unknown;
  /** The run's own test address, as text: the address only, never a key or anything that signs. */
  payer: unknown;
  /** The run's payment policy (payees, caps, excluded addresses), read only to choose the entry. */
  policy: unknown;
  /** The run's context, for core's secret register. */
  ctx: unknown;
  /** Whole seconds, as the payment step's clock: the start of the payment's time window. */
  clock: unknown;
}

/** The fixed facts kept from the two requests. */
export interface BadSignatureGetResult {
  unpaidSent: boolean;
  unpaidStatus: number | null;
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: the second reply was a 402 carrying core's FACILITATOR_UNAVAILABLE code. */
  unavailable?: true;
}

/** sendLocal codes given before anything left the machine. */
const NOTHING_SENT = ['path-invalid', 'host-header-not-allowed', 'route-request-limit', 'burst-limit'];

const result = (r: BadSignatureGetResult): BadSignatureGetResult => Object.freeze({ ...r });
const notSent = (unpaidSent: boolean, unpaidStatus: number | null): BadSignatureGetResult =>
  result({ unpaidSent, unpaidStatus, sent: false, status: null, bodySha256: null, bodyLength: null });
const random = (n: number): Uint8Array => new Uint8Array(randomBytes(n));
const hex = (bytes: Uint8Array) => `0x${Buffer.from(bytes).toString('hex')}`;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAddress = (v: unknown): v is string => typeof v === 'string' && ADDRESS.test(v);
/**
 * The caller's headers, each read once, into a copy of their own; null if they are not plain text headers, or if
 * any name contains "payment", in any letter case.
 */
function headersOf(v: unknown): Record<string, string> | null {
  if (!isObject(v)) return null;
  const copy: Record<string, unknown> = { ...v };
  const allowed = Object.entries(copy).every(([name, value]) => typeof value === 'string' && !/payment/i.test(name));
  return allowed ? (copy as Record<string, string>) : null;
}
/** A decimal string within uint256, or null. */
const uint = (v: unknown): bigint | null =>
  typeof v === 'string' && DECIMAL.test(v) && BigInt(v) < 1n << 256n ? BigInt(v) : null;

/**
 * The entry the ordinary payment would choose for this payer and policy, or null if it could pay none: the
 * cheapest one the payment step would accept, and of equal prices the seller's first. Pure.
 */
export function chosenEntry(entries: readonly Entry[], payer: string, policy: unknown): Entry | null {
  if (!isObject(policy)) return null;
  const { payees, excluded } = policy;
  const sigCap = uint(policy.perSignatureCap);
  const runCap = uint(policy.perRunCap);
  const spent = uint(policy.spentSoFar);
  if (sigCap === null || sigCap === 0n || sigCap > PAYABLE.perSignature) return null;
  if (runCap === null || runCap === 0n || runCap > PAYABLE.perRun || spent === null) return null;
  if (!Array.isArray(excluded) || !excluded.every(isAddress)) return null;
  const notAllowed = new Set([payer, PAYABLE.asset, `0x${'0'.repeat(40)}`, ...excluded].map((a) => a.toLowerCase()));
  if (!Array.isArray(payees) || payees.length === 0 || payees.length > PAYABLE.payees) return null;
  if (!payees.every((a) => isAddress(a) && !notAllowed.has(a.toLowerCase()))) return null;
  const allowed = new Set(payees.map((a: string) => a.toLowerCase()));

  let best: { entry: Entry; amount: bigint } | null = null;
  for (const entry of entries) {
    const { scheme, network, asset, payTo, maxTimeoutSeconds: seconds, extra } = entry.terms;
    const amount = uint(entry.terms.amount);
    if (scheme !== 'exact' || network !== PAYABLE.network || asset.toLowerCase() !== PAYABLE.asset) continue;
    if (extra?.name !== PAYABLE.name || extra.version !== PAYABLE.version) continue;
    if (extra.assetTransferMethod !== undefined && extra.assetTransferMethod !== 'eip3009') continue;
    if (!isAddress(payTo) || !allowed.has(payTo.toLowerCase())) continue;
    if (amount === null || amount === 0n || amount > sigCap || spent + amount > runCap) continue;
    if (seconds <= 0 || seconds > PAYABLE.windowSeconds) continue;
    if (best === null || amount < best.amount) best = { entry, amount };
  }
  return best?.entry ?? null;
}

/** True if these 32 bytes are the x-coordinate of a point on the curve. */
function onCurve(x: Uint8Array): boolean {
  try {
    // A compressed public key is 2 and an x-coordinate; it cannot be opened up when there is no such point.
    decompressPublicKey(Uint8Array.from([2, ...x]));
    return true;
  } catch {
    return false;
  }
}

/**
 * 65 bytes with the form of a signature, built from random bytes with no key, so nobody signed anything: r
 * with its top bit cleared, on the curve; s with its top two bits cleared (so it is always the low one of the
 * two) and never zero; then 27 or 28. A draw that gives no point, or an s of zero, is drawn again, at most
 * MAX_SIGNATURE_DRAWS times in all; after that, null. draw can be replaced so that this can be tested.
 */
export function formedSignature(draw: (n: number) => Uint8Array = random): Uint8Array | null {
  for (let i = 0; i < MAX_SIGNATURE_DRAWS; i++) {
    const r = draw(32);
    r[0] = (r[0] ?? 0) & 0x7f;
    if (!onCurve(r)) continue;
    const s = draw(32);
    s[0] = (s[0] ?? 0) & 0x3f;
    if (s.every((b) => b === 0)) continue;
    return Uint8Array.from([...r, ...s, 27 + ((draw(1)[0] ?? 0) & 1)]);
  }
  return null;
}

/**
 * The payment header: base64 of ASCII JSON, or null. The authorization names the payer given, the route's own
 * payee and amount, and a random nonce; the signature is the one given, which nobody made. The signature, the
 * nonce, the payer and the header itself are registered with ctx first; if any cannot be, null.
 */
function paymentFor(
  ctx: Context,
  now: number,
  payer: string,
  signature: Uint8Array,
  terms: { payTo: string; amount: string; maxTimeoutSeconds: number },
  accepted: unknown,
  resource: unknown,
): string | null {
  const parts = { signature: hex(signature), nonce: hex(random(32)), payer };
  for (const part of Object.values(parts)) if (!ctx.registerSecret(part)) return null;
  const authorization = {
    from: parts.payer,
    to: terms.payTo,
    value: terms.amount,
    validAfter: '0',
    validBefore: String(now + terms.maxTimeoutSeconds),
    nonce: parts.nonce,
  };
  const text = JSON.stringify({
    x402Version: 2,
    payload: { authorization, signature: parts.signature },
    ...(resource === null ? {} : { resource }),
    accepted,
  });
  if (!/^[\x20-\x7e]*$/.test(text)) return null;
  const header = btoa(text);
  return ctx.registerSecret(header) ? header : null;
}

/** The two GETs; never retries and never throws. */
export async function badSignatureGet(input: BadSignatureGetInput): Promise<BadSignatureGetResult> {
  let unpaidSent = false;
  let unpaidStatus: number | null = null;
  let sent = false;
  try {
    const { target, budget, route, path, headers = {}, payer, policy, ctx, clock } = input;
    const own = headersOf(headers);
    if (own === null) return notSent(false, null);
    const checked = checkTarget((target as { origin?: unknown } | null)?.origin, { local: true });
    if (!checked.ok || typeof route !== 'string' || !route.startsWith('/') || typeof path !== 'string') {
      return notSent(false, null);
    }
    if (typeof (budget as { begin?: unknown } | null)?.begin !== 'function') return notSent(false, null);
    const c = ctx as { holdsSecret?: unknown; registerSecret?: unknown } | null;
    if (typeof c?.holdsSecret !== 'function' || typeof c?.registerSecret !== 'function') return notSent(false, null);
    if (typeof clock !== 'function') return notSent(false, null);
    const now = (clock as () => unknown)();
    if (typeof now !== 'number' || !Number.isSafeInteger(now) || now <= 0) return notSent(false, null);
    if (typeof payer !== 'string' || !ADDRESS.test(payer)) return notSent(false, null);
    // Built before the first request, so that nothing at all is sent if it cannot be.
    const signature = formedSignature();
    if (signature === null) return notSent(false, null);

    // 1: the caller's headers only, and no payment header. From here a request may leave the machine.
    unpaidSent = true;
    const unpaid = await sendLocal(checked.target, budget as Budget, route, path, own);
    if (!unpaid.ok) return notSent(!NOTHING_SENT.includes(unpaid.code), null);
    unpaidStatus = unpaid.status;
    if (unpaidStatus !== 402) return notSent(true, unpaidStatus);
    const parsed = parseRequiredHeader(unpaid.headers['payment-required'], { expectedPath: path.split('?')[0] });
    const chosen = parsed.ok ? chosenEntry(parsed.required.entries, payer, policy) : null;
    if (!parsed.ok || chosen === null) return notSent(true, unpaidStatus);
    const { terms, accepted } = chosen;
    const header = paymentFor(ctx as Context, now, payer, signature, terms, accepted, parsed.required.resource);
    if (header === null) return notSent(true, unpaidStatus);

    // 2: one payment signed by nobody, same route, path and caller's headers.
    sent = true;
    const requestHeaders = { ...own, 'payment-signature': header };
    const reply = await sendLocal(checked.target, budget as Budget, route, path, requestHeaders);
    if (!reply.ok) {
      // A send code given before anything left the machine means the payment was not sent.
      const left = !NOTHING_SENT.includes(reply.code);
      return result({ unpaidSent: true, unpaidStatus, sent: left, status: null, bodySha256: null, bodyLength: null });
    }
    const kept = recordRequest(ctx as Context, {
      method: 'GET',
      url: `${checked.target.origin}${path}`,
      requestHeaders,
      status: reply.status,
      responseHeaders: reply.headers,
      body: reply.body,
    });
    const facts = replyFacts(kept);
    const outage = kept.status === 402 && kept.paymentRequired?.errorCode === FACILITATOR_UNAVAILABLE;
    return result({
      unpaidSent: true,
      unpaidStatus,
      sent: true,
      status: kept.status,
      bodySha256: facts.bodySha256,
      bodyLength: facts.bodyLength,
      ...(outage ? { unavailable: true as const } : {}),
    });
  } catch {
    // Not expected: every step above returns a value. What is known: whether each request may have left.
    return result({ unpaidSent, unpaidStatus, sent, status: null, bodySha256: null, bodyLength: null });
  }
}
