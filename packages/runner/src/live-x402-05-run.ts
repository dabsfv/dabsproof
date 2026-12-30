// Runs the payment header check X402-05 on one route, against a seller pointed at our stand-in
// facilitator: the seller must be wired to our stand-in, or the marks below mean nothing. Nothing settles,
// no money moves, nothing is signed and nothing is journaled. The stand-in is driven through a handle the
// caller passes in ({ setMode, seen }), so this file names no facilitator package; it is set to approve
// everything, and seen() gives its counts and, for each verify and settle call, only the payment's
// validBefore. Requests, one after another: r0 with no payment (which must be a 402 with terms); r1 with
// one fake payment under PAYMENT-SIGNATURE and another under X-PAYMENT (through sendLocal); r2 with two
// payment-signature lines, a different fake payment on each (through sendLines, so the lines stay
// separate); and r3, a control with one fake payment under PAYMENT-SIGNATURE, only if r1 or r2 was refused
// with a 400 or 402. The stand-in's marks are read before and after each request, so each mark is put
// against the request in flight. The judges in live-x402-05.ts give the two results, by their own rules
// only; which header carried each settled or verified payment is returned beside them as information.
// The stand-in is always set back to approving everything at the end.
//
// The fake payments are UNSIGNED, as in the facilitator check X402-06: base64 JSON with no signature,
// built from the route's own terms (its accepted entry, payee and amount), each with its own validBefore
// (the caller's clock plus 60 plus k seconds, k from 0 to 4, as plain digits) and its own nonce and payer,
// made here from random bytes. Each random part and each fake is registered with core as a secret before
// anything is sent, and each reply goes to core's recordRequest. No key is read or made.
//
// RequestBudget cannot say whether it has room without taking it, so the four requests are first counted
// against the caller's budget under the route (each begun and released at once); if any cannot be, the
// run is refused before any request. The requests then go out on a private budget of four. At most five
// fake payments are made. An outage or a stopped run is could-not-verify, never a problem. It never
// throws. No command calls this yet.
import { randomBytes } from 'node:crypto';
import { recordRequest } from '@dabsproof/core';
import { RequestBudget } from './budget.js';
import { LIVE_SETTLEMENT_PATHS } from './live-x402-01.js';
import {
  type Carrier,
  type CarrierEvidence,
  carriersOf,
  judgeDuplicateHeader,
  judgeLegacyHeader,
  type Live05Result,
  type Live05SubCheck,
  type RequestFacts,
  type UnpaidFacts,
} from './live-x402-05.js';
import { sendLocal } from './send.js';
import { sendLines } from './send-lines.js';
import { checkTarget } from './target.js';
import { parseRequiredHeader } from './terms.js';

type Context = Parameters<typeof recordRequest>[0];
type Budget = Parameters<typeof sendLocal>[1];

/** The stand-in, as the caller passes it: switch its mode, and read what it has seen (counts and marks only). */
export interface HeaderStandinHandle {
  setMode: (mode: 'always-valid') => unknown;
  seen: () => unknown;
}

export interface HeaderRunInput {
  target: unknown;
  route: unknown;
  path: unknown;
  budget: unknown;
  ctx: unknown;
  standin: unknown;
  /** Whole seconds, as the payment step's clock: the base of each fake payment's validBefore. */
  clock: unknown;
  /** The registry entry's version, passed in by the caller. */
  checkVersion: unknown;
  /** The label for the results; nothing settles under it. */
  settlementPath: unknown;
}

export interface HeaderRun {
  legacy: Live05Result;
  duplicate: Live05Result;
  /** Information only, never a finding: which header carried each verified and settled payment. */
  evidence: { legacy: CarrierEvidence; duplicate: CarrierEvidence };
  spent: '0';
  journaled: false;
}

/** Requests per run: r0, r1, r2 and the control. */
export const HEADER_RUN_REQUESTS = 4;
/** Fake payments per run: two each for r1 and r2, and one for the control. */
export const HEADER_RUN_PAYMENTS = 5;
/** Seconds added to the clock for the first fake payment's validBefore; the k-th adds k more. */
export const VALID_BEFORE_OFFSET = 60;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isLabel = (v: unknown) => typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isPath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');
const isRefusal = (s: number | null) => s === 400 || s === 402;
const hex = (n: number) => `0x${randomBytes(n).toString('hex')}`;
const NO_EVIDENCE: CarrierEvidence = Object.freeze({ verified: [], settled: [] }) as CarrierEvidence;

/** sendLocal codes given before anything left the machine. */
const LOCAL_NOTHING_SENT = [
  'target-not-loopback',
  'path-invalid',
  'host-header-not-allowed',
  'route-request-limit',
  'burst-limit',
];
/** sendLines codes given before anything left the machine. */
const LINES_NOTHING_SENT = [
  'target-not-allowed',
  'path-invalid',
  'header-invalid',
  'timeout-invalid',
  'budget-invalid',
  'route-request-limit',
  'burst-limit',
];

const run = (r: { legacy: Live05Result; duplicate: Live05Result; evidence?: HeaderRun['evidence'] }): HeaderRun =>
  Object.freeze({
    legacy: r.legacy,
    duplicate: r.duplicate,
    evidence: Object.freeze(r.evidence ?? { legacy: NO_EVIDENCE, duplicate: NO_EVIDENCE }),
    spent: '0',
    journaled: false,
  });

/** Both results refused as input-invalid, each carrying the version and label only if valid. */
function refused(checkVersion: unknown, settlementPath: unknown): HeaderRun {
  const input = { checkVersion, settlementPath, unpaid: null, request: null, control: null, standinSeen: null };
  return run({ legacy: judgeLegacyHeader(input), duplicate: judgeDuplicateHeader(input) });
}

/** could-not-verify with the note not-run, for a run that stopped. */
function notRun(sub: Live05SubCheck, checkVersion: number): Live05Result {
  return Object.freeze({
    checkId: 'X402-05',
    checkVersion,
    subCheckId: sub,
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: null,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note: 'not-run',
  });
}

/**
 * One fake payment: base64 of ASCII JSON, or null. Unsigned: the authorization names the route's own payee
 * and amount, the given validBefore, and a random nonce and payer; there is no signature. Every random part
 * and the fake itself are registered with ctx first; if any cannot be, null.
 */
function fakeFor(
  ctx: Context,
  terms: { payTo: string; amount: string },
  accepted: unknown,
  resource: unknown,
  validBefore: string,
): string | null {
  const parts = { nonce: hex(32), payer: hex(20) };
  for (const part of Object.values(parts)) if (!ctx.registerSecret(part)) return null;
  const authorization = {
    from: parts.payer,
    to: terms.payTo,
    value: terms.amount,
    validAfter: '0',
    validBefore,
    nonce: parts.nonce,
  };
  const text = JSON.stringify({
    x402Version: 2,
    payload: { authorization },
    ...(resource === null ? {} : { resource }),
    accepted,
  });
  if (!/^[\x20-\x7e]*$/.test(text)) return null;
  const fake = btoa(text);
  return ctx.registerSecret(fake) ? fake : null;
}

/** What the stand-in has seen: its total request count and its marks, checked; throws if unreadable. */
function seenOf(v: unknown): { total: number; marks: { path: string; validBefore: string | null }[] } {
  if (!isPlain(v) || !isPlain(v.counts) || !Array.isArray(v.marks)) throw new Error('seen-unreadable');
  let total = 0;
  for (const n of Object.values(v.counts)) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error('seen-unreadable');
    total += n;
  }
  const marks = v.marks.map((m: unknown) => {
    if (!isPlain(m) || (m.path !== '/verify' && m.path !== '/settle')) throw new Error('seen-unreadable');
    if (m.validBefore !== null && typeof m.validBefore !== 'string') throw new Error('seen-unreadable');
    return { path: m.path, validBefore: m.validBefore as string | null };
  });
  return { total, marks };
}

/** The facts of a request that was not sent: no status, no marks. */
const notSentFacts = (payments: RequestFacts['payments']): RequestFacts => ({
  sent: false,
  status: null,
  bodySha256: null,
  bodyLength: null,
  verifyMarks: [],
  settleMarks: [],
  payments,
  standinCalled: false,
});

/** Four requests against a seller wired to the stand-in; never throws. */
export async function runHeaderCheck(input: HeaderRunInput): Promise<HeaderRun> {
  let handle: HeaderStandinHandle | null = null;
  let version = 0;
  try {
    // Every field read once.
    const fixed: Record<string, unknown> | null = isPlain(input) ? { ...input } : null;
    const checkVersion = fixed?.checkVersion;
    const settlementPath = fixed?.settlementPath;
    const sh = isPlain(fixed?.standin) ? { ...(fixed.standin as Record<string, unknown>) } : null;
    const budget = fixed?.budget;
    const ctx = fixed?.ctx as { holdsSecret?: unknown; registerSecret?: unknown } | null | undefined;
    const checked = checkTarget((fixed?.target as { origin?: unknown } | null)?.origin, { local: true });
    const clock = fixed?.clock;
    if (
      fixed === null ||
      !isVersion(checkVersion) ||
      !isLabel(settlementPath) ||
      !isPath(fixed.route) ||
      !isPath(fixed.path) ||
      !checked.ok ||
      sh === null ||
      typeof sh.setMode !== 'function' ||
      typeof sh.seen !== 'function' ||
      typeof ctx?.holdsSecret !== 'function' ||
      typeof ctx?.registerSecret !== 'function' ||
      typeof clock !== 'function' ||
      typeof (budget as { begin?: unknown } | null)?.begin !== 'function'
    ) {
      // Refused before any request: nothing is sent.
      return refused(checkVersion, settlementPath);
    }
    const now = (clock as () => unknown)();
    if (typeof now !== 'number' || !Number.isSafeInteger(now) || now <= 0) return refused(checkVersion, settlementPath);
    const route = fixed.route as string;
    const path = fixed.path as string;
    const target = checked.target;
    // The four requests, counted against the caller's budget first; refused before any request if not.
    for (let i = 0; i < HEADER_RUN_REQUESTS; i++) {
      const slot = (budget as RequestBudget).begin(route);
      if (!slot.ok) return refused(checkVersion, settlementPath);
      slot.release();
    }
    version = checkVersion;
    handle = { setMode: sh.setMode as HeaderStandinHandle['setMode'], seen: sh.seen as () => unknown };
    const h = handle;
    const r = h.setMode('always-valid');
    if (!isPlain(r) || r.ok !== true) throw new Error('mode-not-set');
    const seen = () => seenOf(h.seen());
    const own = new RequestBudget({ requestsPerRoute: HEADER_RUN_REQUESTS, burst: 1 });
    const c = ctx as Context;

    // The five validBefore values, fixed before anything is sent.
    const vb = Array.from({ length: HEADER_RUN_PAYMENTS }, (_, k) => String(now + VALID_BEFORE_OFFSET + k));
    const pay = (i: number, carriedBy: Carrier) => ({ validBefore: vb[i] as string, carriedBy });
    // Neutral carrier labels: standard is PAYMENT-SIGNATURE, legacy is X-PAYMENT, and standard-line-1 and
    // standard-line-2 are the two payment-signature lines.
    const legacyPayments = [pay(0, 'standard'), pay(1, 'legacy')];
    const duplicatePayments = [pay(2, 'standard-line-1'), pay(3, 'standard-line-2')];
    const controlPayments = [pay(4, 'standard')];

    const start = seen();
    let legacyFacts = notSentFacts(legacyPayments);
    let duplicateFacts = notSentFacts(duplicatePayments);
    let controlFacts: RequestFacts | null = null;
    const unpaid: UnpaidFacts = { sent: false, status: null, terms: false };
    const judge = () => {
      const standinSeen = seen().total > start.total;
      const common = { checkVersion, settlementPath, unpaid, control: controlFacts, standinSeen };
      return run({
        legacy: judgeLegacyHeader({ ...common, request: legacyFacts }),
        duplicate: judgeDuplicateHeader({ ...common, request: duplicateFacts }),
        evidence: { legacy: carriersOf(legacyFacts), duplicate: carriersOf(duplicateFacts) },
      });
    };

    // r0: no payment. From here a request may leave the machine.
    unpaid.sent = true;
    const first = await sendLocal(target, own as Budget, route, path, {});
    if (!first.ok) {
      unpaid.sent = !LOCAL_NOTHING_SENT.includes(first.code);
      return judge();
    }
    unpaid.status = first.status;
    if (first.status !== 402) return judge();
    const parsed = parseRequiredHeader(first.headers['payment-required'], { expectedPath: path.split('?')[0] });
    const entry = parsed.ok ? parsed.required.entries[0] : undefined;
    if (!parsed.ok || entry === undefined) return judge();
    unpaid.terms = true;
    const fakes = vb.map((v) => fakeFor(c, entry.terms, entry.accepted, parsed.required.resource, v));
    if (fakes.some((f) => f === null)) return judge();
    const [p1, p2, p3, p4, p5] = fakes as [string, string, string, string, string];

    /** One request through sendLocal, with the stand-in's marks put against it. */
    const viaLocal = async (headers: Record<string, string>, payments: RequestFacts['payments']) => {
      const before = seen();
      const reply = await sendLocal(target, own as Budget, route, path, headers);
      const after = seen();
      if (!reply.ok) {
        const left = !LOCAL_NOTHING_SENT.includes(reply.code);
        return withMarks({ ...notSentFacts(payments), sent: left }, before, after);
      }
      const kept = recordRequest(c, {
        method: 'GET',
        url: `${target.origin}${path}`,
        requestHeaders: headers,
        status: reply.status,
        responseHeaders: reply.headers,
        body: reply.body,
      });
      const facts: RequestFacts = {
        ...notSentFacts(payments),
        sent: true,
        status: kept.status,
        bodySha256: kept.body?.sha256 ?? null,
        bodyLength: kept.body?.length ?? null,
      };
      return withMarks(facts, before, after);
    };

    // r1: both header names, a different payment under each.
    legacyFacts = await viaLocal({ 'payment-signature': p1, 'x-payment': p2 }, legacyPayments);

    // r2: two payment-signature lines, a different payment on each.
    {
      const before = seen();
      const reply = await sendLines({
        origin: target.origin,
        path,
        headers: { 'payment-signature': [p3, p4] },
        budget: own,
        route,
      });
      const after = seen();
      if (!reply.ok) {
        const left = !LINES_NOTHING_SENT.includes(reply.code);
        duplicateFacts = withMarks({ ...notSentFacts(duplicatePayments), sent: left }, before, after);
      } else {
        const kept = recordRequest(c, {
          method: 'GET',
          url: `${target.origin}${path}`,
          requestHeaders: [
            ['payment-signature', p3],
            ['payment-signature', p4],
          ],
          status: reply.status,
          responseHeaders: reply.headers,
        });
        duplicateFacts = withMarks(
          {
            ...notSentFacts(duplicatePayments),
            sent: true,
            status: kept.status,
            bodySha256: reply.bodySha256,
            bodyLength: reply.bodyLength,
          },
          before,
          after,
        );
      }
    }

    // r3: the control, only if either part was refused.
    if (isRefusal(legacyFacts.status) || isRefusal(duplicateFacts.status)) {
      controlFacts = await viaLocal({ 'payment-signature': p5 }, controlPayments);
    }
    return judge();
  } catch {
    // Not expected: every step above returns a value. Neither result is known.
    return run({
      legacy: notRun('X402-05.legacy-header', version),
      duplicate: notRun('X402-05.duplicate-header', version),
    });
  } finally {
    // The stand-in is always left approving everything, whatever happened.
    try {
      handle?.setMode('always-valid');
    } catch {
      // Nothing more can be done here.
    }
  }
}

/** The facts with the marks the stand-in gained between before and after; throws if its log went backwards. */
function withMarks(
  facts: RequestFacts,
  before: ReturnType<typeof seenOf>,
  after: ReturnType<typeof seenOf>,
): RequestFacts {
  if (after.marks.length < before.marks.length || after.total < before.total) throw new Error('seen-went-back');
  const fresh = after.marks.slice(before.marks.length);
  return {
    ...facts,
    verifyMarks: fresh.filter((m) => m.path === '/verify').map((m) => m.validBefore),
    settleMarks: fresh.filter((m) => m.path === '/settle').map((m) => m.validBefore),
    standinCalled: after.total > before.total,
  };
}
