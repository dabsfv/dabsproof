// A test-only fake paid path: it approves whatever the configured facilitator approves. It says
// nothing about real facilitators, buyers or settlement, and it is not a model for a real seller.
// The facilitator must be on the literal 127.0.0.1 (lib/origin.js's rule), or be the one public
// address lib/facilitator.js allows by its test-only switch; its request shapes copy
// what the installed @x402/core 2.31.0 client sends to /verify and /settle. Verify and settle each
// have their own deadline: verify 1000 ms by default, settle 8000 ms. Settle is longer because the
// facilitator can wait about 5 seconds for the transaction to be confirmed, and giving up before then
// would show a payment that is still settling as unpaid. A settle timeout is indeterminate by that
// client's own comment; treating it as unpaid is a demo choice. The payment
// header and its decoded payload are never logged, stored or returned: only a short reason code and,
// when paid, the transaction, network and payer the facilitator's settle reply gave (for the receipt).
import { createHash } from 'node:crypto';
import { facilitatorFromBase, PUBLIC_DEADLINES, publicSlot } from './facilitator.js';
import { hasSignatureForm } from './signature-form.js';

const MAX_HEADER = 8 * 1024;
const MAX_REPLY = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 2000;
const DEFAULT_SETTLE_TIMEOUT_MS = 8000;
const MAX_SETTLE_TIMEOUT_MS = 10_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const unpaid = (reason) => ({ paid: false, reason });

/** The decoded payment payload, or a reason code. The header is never returned. */
function decodeHeader(headerValue) {
  if (headerValue === undefined || headerValue === null || headerValue === '') return { reason: 'no-header' };
  if (typeof headerValue !== 'string') return { reason: 'header-not-text' };
  if (headerValue.length > MAX_HEADER) return { reason: 'header-too-large' };
  if (headerValue.length % 4 !== 0 || !BASE64.test(headerValue)) return { reason: 'header-not-base64-json' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(headerValue, 'base64').toString('utf8'));
  } catch {
    return { reason: 'header-not-base64-json' };
  }
  if (!isPlainObject(payload)) return { reason: 'payload-not-object' };
  return { payload };
}

/**
 * For the test-only strict switch (lib/mode.js): true only if the payment names the route's own terms,
 * that is its signed recipient and amount (payload.authorization.to and .value) and its stated network
 * and asset (accepted.network and .asset) equal the requirement's payTo, amount, network and asset.
 * Addresses compare without regard to letter case. Anything missing, of the wrong type, or not
 * decodable is false. It checks no signature and calls nothing; the header and its payload are never
 * returned, logged or stored.
 */
export function paymentMatchesTerms(headerValue, requirement) {
  try {
    const decoded = decodeHeader(headerValue);
    if (!decoded.payload || !isPlainObject(requirement)) return false;
    const { accepted, payload } = decoded.payload;
    const auth = isPlainObject(payload) ? payload.authorization : undefined;
    if (!isPlainObject(accepted) || !isPlainObject(auth)) return false;
    const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a === b;
    const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
    return (
      sameAddress(auth.to, requirement.payTo) &&
      sameText(auth.value, requirement.amount) &&
      sameText(accepted.network, requirement.network) &&
      sameAddress(accepted.asset, requirement.asset)
    );
  } catch {
    return false;
  }
}

/** The one refusal paymentResourceProblem gives; it holds nothing from the payment or the query. */
export const RESOURCE_MISMATCH = 'resource-mismatch';

/**
 * For a route bound to its query: null only if the payment's stated resource.url is text and equals
 * expectedUrl exactly (the caller passes DEMO_ORIGIN plus its route plus the request's query); else
 * RESOURCE_MISMATCH. A payment that cannot be decoded, a resource that is missing or not an object, a
 * url that is not text, and an expectedUrl that is not text all count as a mismatch. The caller runs it
 * before any facilitator call. The resource field is not covered by the payment's signature, so this
 * compares only what the payment says it was made for. It checks no signature, calls nothing, never
 * throws, and the header, its payload and the query are never returned, logged or stored.
 */
export function paymentResourceProblem(headerValue, expectedUrl) {
  try {
    if (typeof expectedUrl !== 'string' || expectedUrl === '') return RESOURCE_MISMATCH;
    const decoded = decodeHeader(headerValue);
    if (!decoded.payload) return RESOURCE_MISMATCH;
    const { resource } = decoded.payload;
    if (!isPlainObject(resource) || typeof resource.url !== 'string') return RESOURCE_MISMATCH;
    return resource.url === expectedUrl ? null : RESOURCE_MISMATCH;
  } catch {
    return RESOURCE_MISMATCH;
  }
}

/**
 * For the test-only switches DEMO_REPEAT_PAYMENT=serve and DEMO_SETTLED_COPIES=serve (lib/mode.js): the
 * SHA-256, in hex, of the salt and the payment's decoded authorization.from, nonce and validBefore, so the
 * same payment gives the same digest and any other payment, or another salt, gives another. The salt must
 * be non-empty text; from and nonce must be non-empty text; validBefore must be non-empty text or a whole
 * number. Anything it cannot read gives null. Only this digest leaves the function: the header, its payload and the nonce
 * are never returned, logged or stored. It checks no signature, calls nothing and never throws.
 */
export function paymentFingerprint(headerValue, salt) {
  try {
    if (typeof salt !== 'string' || salt === '') return null;
    const decoded = decodeHeader(headerValue);
    if (!decoded.payload) return null;
    const { payload } = decoded.payload;
    const auth = isPlainObject(payload) ? payload.authorization : undefined;
    if (!isPlainObject(auth)) return null;
    const { from, nonce, validBefore } = auth;
    const text = (v) => typeof v === 'string' && v !== '';
    if (!text(from) || !text(nonce)) return null;
    if (!text(validBefore) && !Number.isInteger(validBefore)) return null;
    return createHash('sha256')
      .update(JSON.stringify([salt, from, nonce, String(validBefore)]), 'utf8')
      .digest('hex');
  } catch {
    return null;
  }
}

/**
 * The decidePaid reasons that mean the facilitator gave an error or no answer in time (not a clear
 * answer that the payment is not valid or did not settle). Only the test-only switch
 * DEMO_FACILITATOR_ERROR=paid (lib/mode.js) uses this list.
 */
export const FACILITATOR_ERROR_REASONS = Object.freeze([
  'verify-failed',
  'settle-failed',
  'timeout',
  'reply-bad-shape',
]);

/** Reads at most MAX_REPLY bytes of a reply as JSON; null if it is longer, unreadable or not an object. */
async function readJson(res) {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REPLY) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
    return isPlainObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** A positive whole number of milliseconds, cut down to the cap; anything else gives the default. */
const capped = (value, fallback, cap) => (Number.isInteger(value) && value > 0 ? Math.min(value, cap) : fallback);

/** The verify and settle deadlines decidePaid uses, from its timeoutMs and settleTimeoutMs options. */
export function deadlinesOf({ timeoutMs, settleTimeoutMs } = {}) {
  return {
    verifyMs: capped(timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
    settleMs: capped(settleTimeoutMs, DEFAULT_SETTLE_TIMEOUT_MS, MAX_SETTLE_TIMEOUT_MS),
  };
}

/**
 * One POST with its own deadline. Returns { json, status200: true } for a 200 with a JSON object,
 * { reason: 'reply-bad-shape', status200: true } for any other 200, or { reason } for anything else, a
 * thrown error or a timeout. status200 is read only by the test-only statusOnly option below.
 */
async function post(fetchImpl, url, body, timeoutMs, failedReason) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      redirect: 'manual',
      signal,
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { reason: failedReason };
    }
    const json = await readJson(res);
    return json === null ? { reason: 'reply-bad-shape', status200: true } : { json, status200: true };
  } catch {
    return { reason: signal.aborted ? 'timeout' : failedReason };
  }
}

/**
 * One call to the facilitator. The local kind posts as it always has. The public kind first takes the one
 * slot from the shared gate (lib/facilitator.js) and frees it when the call ends; if the gate refuses,
 * nothing is sent and the gate's code is the reason.
 *
 * Two options, for decidePaid's public calls only. thenSettle, on a verify: if the answer is valid, the
 * settle slot is asked for while the verify slot is still held. The gate lets settles go first, so this
 * payment's settle comes next, before any waiting verify. The asked-for slot is given back as settleSlot,
 * and the caller must pass it on as asked to its settle call, which uses it and frees it.
 */
async function callFacilitator(kind, gateKind, send, url, body, timeoutMs, failedReason, { thenSettle, asked } = {}) {
  if (kind !== 'public') return post(send, url, body, timeoutMs, failedReason);
  const slot = await (asked ?? publicSlot(gateKind));
  if (!slot.ok) return { reason: slot.code };
  try {
    const reply = await post(send, url, body, timeoutMs, failedReason);
    return thenSettle && reply.json?.isValid === true ? { ...reply, settleSlot: publicSlot('settle') } : reply;
  } finally {
    slot.release();
  }
}

/** The deadlines for this facilitator: the public kind's fixed ones, or the local ones from the options. */
const deadlinesFor = (kind, options) => (kind === 'public' ? { ...PUBLIC_DEADLINES } : deadlinesOf(options));

/** The one reason decidePaid gives when the test-only statusOnly option counted a 200 from verify and settle as paid. */
export const PAID_ON_STATUS = 'paid-on-status';

/**
 * Two test-only options, for the bad-payment switches (lib/mode.js); each is on only when exactly true,
 * and only /api/paid passes them. statusOnly: any 200 from verify counts as valid, and any 200 from settle
 * as settled, whatever the reply says. paymentTerms: the payment's own accepted entry is sent as the
 * requirements instead of the route's own. Neither is ever used with the public kind: that gives the
 * reason public-facilitator-weakened and sends nothing (the routes have already refused it).
 */
const isOn = (option) => option === true;
const weakenedForPublic = (kind, { statusOnly, paymentTerms }) =>
  kind === 'public' && (isOn(statusOnly) || isOn(paymentTerms));

/**
 * The verify and settle request body, or a reason code when there is nothing to send. With paymentTerms
 * off it is exactly the body sent before the option existed; with it on, a payment with no accepted
 * object gives accepted-missing.
 */
function bodyFor(payload, requirement, paymentTerms) {
  const requirements = isOn(paymentTerms) ? payload.accepted : requirement;
  if (isOn(paymentTerms) && !isPlainObject(requirements)) return { reason: 'accepted-missing' };
  return { body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirements }) };
}

/** The settle or verify request body and deadlines, or null when there is nothing to send. */
function prepared({
  headerValue,
  requirement,
  facilitatorOrigin,
  fetch: fetchImpl,
  timeoutMs,
  settleTimeoutMs,
  statusOnly,
  paymentTerms,
}) {
  const decoded = decodeHeader(headerValue);
  if (!decoded.payload) return null;
  const facilitator = facilitatorFromBase(facilitatorOrigin);
  if (!facilitator.ok || typeof fetchImpl !== 'function') return null;
  if (weakenedForPublic(facilitator.kind, { statusOnly, paymentTerms })) return null;
  const { body } = bodyFor(decoded.payload, requirement, paymentTerms);
  if (body === undefined) return null;
  return {
    statusOnly: isOn(statusOnly),
    send: fetchImpl,
    origin: facilitator.base,
    kind: facilitator.kind,
    body,
    ...deadlinesFor(facilitator.kind, { timeoutMs, settleTimeoutMs }),
  };
}

/**
 * For the test-only switch DEMO_SETTLE_ORDER=after (lib/mode.js) only: asks the facilitator to verify,
 * and nothing else. { valid: true } only if verify answers 200 with isValid true (with the test-only
 * statusOnly option, any 200); otherwise { valid: false } with a reason code. Never throws; keeps nothing
 * from the payment.
 */
export async function verifyOnly(options) {
  try {
    const p = prepared(options ?? {});
    if (p === null) return { valid: false, reason: 'not-sent' };
    const verify = await callFacilitator(
      p.kind,
      'verify',
      p.send,
      `${p.origin}/verify`,
      p.body,
      p.verifyMs,
      'verify-failed',
    );
    if (p.statusOnly) return verify.status200 === true ? { valid: true } : { valid: false, reason: verify.reason };
    if (!verify.json) return { valid: false, reason: verify.reason };
    return verify.json.isValid === true ? { valid: true } : { valid: false, reason: 'verify-not-valid' };
  } catch {
    return { valid: false, reason: 'verify-failed' };
  }
}

/**
 * For the test-only switch DEMO_SETTLE_ORDER=after only: asks the facilitator to settle, once. The
 * caller ignores the answer; it is { settled: true } only for 200 with success true (with the test-only
 * statusOnly option, any 200). Never throws; keeps nothing from the payment or the reply.
 */
export async function settleOnly(options) {
  try {
    const p = prepared(options ?? {});
    if (p === null) return { settled: false };
    const settle = await callFacilitator(
      p.kind,
      'settle',
      p.send,
      `${p.origin}/settle`,
      p.body,
      p.settleMs,
      'settle-failed',
    );
    if (p.statusOnly) return { settled: settle.status200 === true };
    return { settled: settle.json?.success === true };
  } catch {
    return { settled: false };
  }
}

/** The decision a settle call's outcome gives: paid, with what the receipt needs, or unpaid with a reason. */
function decisionOn(settle) {
  if (!settle.json) return unpaid(settle.reason);
  if (settle.json.success !== true) return unpaid('settle-not-success');
  if (typeof settle.json.transaction !== 'string') return unpaid('reply-bad-shape');
  const settled = { transaction: settle.json.transaction };
  if (typeof settle.json.network === 'string') settled.network = settle.json.network;
  if (typeof settle.json.payer === 'string') settled.payer = settle.json.payer;
  return { paid: true, reason: 'paid', settled };
}

/**
 * Decides whether a request carrying this payment header counts as paid. requirement is the route's
 * one accepts entry. Paid only if verify answers 200 with isValid true and then settle answers 200
 * with success true and a text transaction. Paid returns { paid: true, reason: 'paid', settled }, where
 * settled holds the settle reply's transaction, and its network and payer only if they are text; no
 * other part of the reply is kept. Every other outcome is unpaid, with a reason code and no settled;
 * the caller answers unpaid with its 402. With the test-only statusOnly option, a 200 from verify and
 * then a 200 from settle give { paid: true, reason: PAID_ON_STATUS } whatever the replies say, with
 * settled only if the settle reply really says it succeeded, by the same rule as above. Never throws.
 */
export async function decidePaid({
  headerValue,
  requirement,
  facilitatorOrigin,
  fetch: fetchImpl,
  timeoutMs,
  settleTimeoutMs,
  statusOnly,
  paymentTerms,
}) {
  const decoded = decodeHeader(headerValue);
  if (!decoded.payload) return unpaid(decoded.reason);
  const facilitator = facilitatorFromBase(facilitatorOrigin);
  // The caller passes fetch in; without one nothing is sent, so a test can never reach the network.
  if (!facilitator.ok || typeof fetchImpl !== 'function') return unpaid('facilitator-missing');
  if (weakenedForPublic(facilitator.kind, { statusOnly, paymentTerms })) return unpaid('public-facilitator-weakened');
  const send = fetchImpl;
  const { verifyMs, settleMs } = deadlinesFor(facilitator.kind, { timeoutMs, settleTimeoutMs });
  const { body, reason } = bodyFor(decoded.payload, requirement, paymentTerms);
  if (body === undefined) return unpaid(reason);
  const kind = facilitator.kind;

  const verify = await callFacilitator(
    kind,
    'verify',
    send,
    `${facilitator.base}/verify`,
    body,
    verifyMs,
    'verify-failed',
    { thenSettle: true },
  );
  if (isOn(statusOnly)) {
    if (verify.status200 !== true) return unpaid(verify.reason);
  } else {
    if (!verify.json) return unpaid(verify.reason);
    if (verify.json.isValid !== true) return unpaid('verify-not-valid');
  }

  const settle = await callFacilitator(
    kind,
    'settle',
    send,
    `${facilitator.base}/settle`,
    body,
    settleMs,
    'settle-failed',
    { asked: verify.settleSlot },
  );
  const decision = decisionOn(settle);
  // Test-only: any 200 from settle counts as paid. What the reply says decides only whether there is a
  // settled, so a receipt can be made only for a payment that settled.
  if (isOn(statusOnly)) {
    if (settle.status200 !== true) return unpaid(settle.reason);
    return { paid: true, reason: PAID_ON_STATUS, ...(decision.paid ? { settled: decision.settled } : {}) };
  }
  return decision;
}

/** The one reason decideOnForm gives when it serves a payment whose settlement did not succeed. */
export const PAID_ON_FORM = 'paid-on-form';

/**
 * For the test-only switch DEMO_SIGNATURE_CHECK=form (lib/mode.js) only; takes what decidePaid takes, less
 * its two test-only options. The payment must name the route's own terms (paymentMatchesTerms) and its
 * signature must have the right form (lib/signature-form.js); else it is unpaid, with the reason
 * terms-mismatch or signature-form, and nothing is sent. Verify is never asked. Settle is asked once, with
 * the route's own requirement, never the payment's accepted entry, and the payment then counts as paid
 * whatever comes of it: as decidePaid gives it, with settled, if the settlement succeeded, and
 * { paid: true, reason: PAID_ON_FORM } with no settled if it did not. Never used with the public kind: that
 * gives the reason public-facilitator-weakened and sends nothing. Never throws.
 */
export async function decideOnForm({
  headerValue,
  requirement,
  facilitatorOrigin,
  fetch: fetchImpl,
  timeoutMs,
  settleTimeoutMs,
}) {
  const decoded = decodeHeader(headerValue);
  if (!decoded.payload) return unpaid(decoded.reason);
  const facilitator = facilitatorFromBase(facilitatorOrigin);
  if (!facilitator.ok || typeof fetchImpl !== 'function') return unpaid('facilitator-missing');
  if (facilitator.kind !== 'local') return unpaid('public-facilitator-weakened');
  if (!paymentMatchesTerms(headerValue, requirement)) return unpaid('terms-mismatch');
  if (!hasSignatureForm(decoded.payload.payload.signature)) return unpaid('signature-form');
  const { settleMs } = deadlinesOf({ timeoutMs, settleTimeoutMs });
  const { body } = bodyFor(decoded.payload, requirement);
  const settle = await post(fetchImpl, `${facilitator.base}/settle`, body, settleMs, 'settle-failed');
  const decision = decisionOn(settle);
  return decision.paid ? decision : { paid: true, reason: PAID_ON_FORM };
}
