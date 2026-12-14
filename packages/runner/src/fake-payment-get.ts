// For the facilitator check (X402-06): exactly two GETs to one loopback route and path, through
// sendLocal on the caller's budget (both counted under the route), and nothing else. First, one GET
// with no payment header, which must answer 402 with terms. Then one GET carrying ONE fake payment, in
// the payment-signature header, built from those terms but naming a wrong recipient and the amount
// "1". The fake is UNSIGNED: it holds no signature and no nonce, no key is read or used, and nothing
// here signs, settles or pays. It is plain base64 JSON, made only so that a seller which checks the
// payment against its own terms refuses it, and a seller which leaves everything to its facilitator
// does not. The only reply header read is the 402's PAYMENT-REQUIRED, handed straight to terms.ts;
// the second reply goes straight to core's recordRequest (which registers the fake as a secret), and
// only fixed facts leave this file: whether each request was sent, the two statuses, and the second
// body's SHA-256 digest and length. It never throws. Only the X402-06 run module calls this, and no command
// calls that yet.
import { recordRequest } from '@dabsproof/core';
import { sendLocal } from './send.js';
import { checkTarget } from './target.js';
import { parseRequiredHeader } from './terms.js';
import { replyFacts } from './unpaid-get.js';

type Budget = Parameters<typeof sendLocal>[1];
type Context = Parameters<typeof recordRequest>[0];

/**
 * The wrong recipient the fake names: a fixed test address with no known key. The fake carries no
 * signature, so nothing can ever be transferred to it from here.
 */
export const FAKE_RECIPIENT = `0x${'0'.repeat(38)}01`;
/** The wrong amount the fake names, in the asset's smallest units. */
export const FAKE_AMOUNT = '1';

export interface FakePaymentGetInput {
  /** As in the payment step's input: { origin }, checked again here. */
  target: unknown;
  budget: unknown;
  route: unknown;
  path: unknown;
  /** The run's context, for core's secret register. */
  ctx: unknown;
}

/** The fixed facts kept from the two requests. */
export interface FakePaymentGetResult {
  unpaidSent: boolean;
  unpaidStatus: number | null;
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
}

/** sendLocal codes given before anything left the machine. */
const NOTHING_SENT = ['path-invalid', 'host-header-not-allowed', 'route-request-limit', 'burst-limit'];

const result = (r: FakePaymentGetResult): FakePaymentGetResult => Object.freeze({ ...r });
const notSent = (unpaidSent: boolean, unpaidStatus: number | null): FakePaymentGetResult =>
  result({ unpaidSent, unpaidStatus, sent: false, status: null, bodySha256: null, bodyLength: null });

/** The fake, from the first accepted entry's network, asset and timeout: unsigned base64 JSON, or null. */
function fakeFor(terms: { network: string; asset: string; maxTimeoutSeconds: number }): string | null {
  const text = JSON.stringify({
    x402Version: 2,
    accepted: {
      scheme: 'exact',
      network: terms.network,
      asset: terms.asset,
      amount: FAKE_AMOUNT,
      payTo: FAKE_RECIPIENT,
      maxTimeoutSeconds: terms.maxTimeoutSeconds,
    },
    payload: { authorization: { to: FAKE_RECIPIENT, value: FAKE_AMOUNT } },
  });
  return /^[\x20-\x7e]*$/.test(text) ? btoa(text) : null;
}

/** The two GETs; never retries and never throws. */
export async function fakePaymentGet(input: FakePaymentGetInput): Promise<FakePaymentGetResult> {
  let unpaidSent = false;
  let unpaidStatus: number | null = null;
  let sent = false;
  try {
    const { target, budget, route, path, ctx } = input;
    const checked = checkTarget((target as { origin?: unknown } | null)?.origin, { local: true });
    if (!checked.ok || typeof route !== 'string' || !route.startsWith('/') || typeof path !== 'string') {
      return notSent(false, null);
    }
    if (typeof (budget as { begin?: unknown } | null)?.begin !== 'function') return notSent(false, null);
    if (typeof (ctx as { holdsSecret?: unknown } | null)?.holdsSecret !== 'function') return notSent(false, null);

    // 1: no payment header. From here a request may leave the machine.
    unpaidSent = true;
    const unpaid = await sendLocal(checked.target, budget as Budget, route, path, {});
    if (!unpaid.ok) return notSent(!NOTHING_SENT.includes(unpaid.code), null);
    unpaidStatus = unpaid.status;
    if (unpaidStatus !== 402) return notSent(true, unpaidStatus);
    const parsed = parseRequiredHeader(unpaid.headers['payment-required'], { expectedPath: path.split('?')[0] });
    const first = parsed.ok ? parsed.required.entries[0]?.terms : undefined;
    if (first === undefined) return notSent(true, unpaidStatus);
    const fake = fakeFor(first);
    if (fake === null) return notSent(true, unpaidStatus);

    // 2: one fake payment, same route and path.
    sent = true;
    const requestHeaders = { 'payment-signature': fake };
    const reply = await sendLocal(checked.target, budget as Budget, route, path, requestHeaders);
    if (!reply.ok) {
      // A send code given before anything left the machine means the fake was not sent.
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
    return result({
      unpaidSent: true,
      unpaidStatus,
      sent: true,
      status: reply.status,
      bodySha256: facts.bodySha256,
      bodyLength: facts.bodyLength,
    });
  } catch {
    // Not expected: every step above returns a value. What is known: whether each request may have left.
    return result({ unpaidSent, unpaidStatus, sent, status: null, bodySha256: null, bodyLength: null });
  }
}
