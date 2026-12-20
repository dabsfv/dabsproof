// For the bad-payment check's invalid-signature part (X402-09.invalid-signature): exactly two GETs to one
// loopback route and path, through sendLocal on the caller's budget (both counted under the route), and
// nothing else. First, one GET with no payment header, which must answer 402 with terms. Then one GET
// carrying ONE payment built from the first accepted entry of those terms: the route's own payee, amount,
// network and asset, the seller's accepted entry echoed back, and a fresh time window from the caller's
// clock. Its signature is 65 random bytes, its nonce 32 random bytes and its payer 20 random bytes, all
// made here for this one payment and never kept, returned or printed.
//
// NOTHING here signs anything: no key is read or made, and no signing, plan-checking, key-reading or
// payment module is imported (the isolation test pins the imports). The signature was made by nobody, so
// a facilitator that checks it refuses the payment, and no transfer can follow from it: the payer address
// has no key. The payment is still treated as a bearer credential: the whole header and each random part
// are registered with core as secrets before anything is sent, and the reply goes straight to core's
// recordRequest. Only fixed facts leave this file: whether each request was sent, the two statuses, the
// second body's SHA-256 digest and length, and, only when true, that the second reply was a 402 carrying
// core's FACILITATOR_UNAVAILABLE code. It never throws. Only the X402-09 run module calls this.
import { randomBytes } from 'node:crypto';
import { FACILITATOR_UNAVAILABLE, recordRequest } from '@dabsproof/core';
import { sendLocal } from './send.js';
import { checkTarget } from './target.js';
import { parseRequiredHeader } from './terms.js';
import { replyFacts } from './unpaid-get.js';

type Budget = Parameters<typeof sendLocal>[1];
type Context = Parameters<typeof recordRequest>[0];

/** The signature's length in bytes: a plain 65-byte signature shape, filled with random bytes. */
export const SIGNATURE_BYTES = 65;

export interface BadSignatureGetInput {
  /** As in the payment step's input: { origin }, checked again here. */
  target: unknown;
  budget: unknown;
  route: unknown;
  path: unknown;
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
const hex = (n: number) => `0x${randomBytes(n).toString('hex')}`;

/**
 * The payment header: base64 of ASCII JSON, or null. The authorization names the route's own payee and
 * amount; the signature, nonce and payer are random. Every random part and the header itself are
 * registered with ctx first; if any cannot be, null.
 */
function paymentFor(
  ctx: Context,
  now: number,
  terms: { payTo: string; amount: string; maxTimeoutSeconds: number },
  accepted: unknown,
  resource: unknown,
): string | null {
  const parts = { signature: hex(SIGNATURE_BYTES), nonce: hex(32), payer: hex(20) };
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
    const { target, budget, route, path, ctx, clock } = input;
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

    // 1: no payment header. From here a request may leave the machine.
    unpaidSent = true;
    const unpaid = await sendLocal(checked.target, budget as Budget, route, path, {});
    if (!unpaid.ok) return notSent(!NOTHING_SENT.includes(unpaid.code), null);
    unpaidStatus = unpaid.status;
    if (unpaidStatus !== 402) return notSent(true, unpaidStatus);
    const parsed = parseRequiredHeader(unpaid.headers['payment-required'], { expectedPath: path.split('?')[0] });
    const first = parsed.ok ? parsed.required.entries[0] : undefined;
    if (!parsed.ok || first === undefined) return notSent(true, unpaidStatus);
    const header = paymentFor(ctx as Context, now, first.terms, first.accepted, parsed.required.resource);
    if (header === null) return notSent(true, unpaidStatus);

    // 2: one payment signed by nobody, same route and path.
    sent = true;
    const requestHeaders = { 'payment-signature': header };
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
