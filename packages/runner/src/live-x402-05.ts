// The verdicts for the payment header check X402-05, from the fixed facts of one run of unsigned fake
// payments: one request with no payment (which must be a 402 with terms), then, for each part, one request
// carrying two different fake payments (.legacy-header: one under the current payment header and one under
// the older one; .duplicate-header: one on each of two lines of the current header), and, only if either
// part was refused, one control request carrying a single fake payment under the current header. The
// carriers have neutral labels here: standard is the current header, legacy the older one, and
// standard-line-1 and standard-line-2 the two lines of the current header; only the run module names the
// headers themselves. Pure, no clock, no output, and it never
// throws (input of the wrong shape gives could-not-verify with the note input-invalid). It holds no
// wording a seller reads: the outcome words and labels come from live-x402-01.ts, every note is a fixed
// code, and the registry holds the texts.
//
// What the verdicts mean, and what they do not. Nothing settles and no money moves: the seller is
// pointed at our stand-in facilitator, which approves everything and keeps, for each verify and settle
// call, only the payment's validBefore. Each fake payment has its own validBefore, so a mark tells which
// payment the seller passed on. For one request, V is the set of payments it verified and S the set it
// settled. Two or more settled payments is a problem, and so is one settled payment it never verified
// when it did verify one of the others (it checked one payment and settled another); these count first,
// so an unclear reply or an outage elsewhere cannot hide them. A seller that made no verify call at all
// for the request is taken to check the payment by settling it, so one settled payment with no verify
// is judged as if it had been verified. A mark that is null, or that names none of the payments sent in
// that request, makes the request unclear, except that two settled payments it did send are a problem
// whatever else is unclear. The same payment settled more than once also makes the request unclear,
// never a pass and never a problem; a verify repeated is allowed. One settled payment (verified, or
// settled with no verify call) with content served is no problem; so is a refusal (a 400 or 402) with
// nothing settled, if the control payment was then served and settled, since otherwise a refusal cannot
// be told apart from an outage. standin-not-called (the stand-in saw nothing) is never a pass. Which
// header carried which payment is information only and never changes an outcome. A 402 saying the
// seller's payment service gave no usable answer is not recognised here: in this check the stand-in is
// always valid, so such a reply cannot come from it, and the code that reads that answer is pinned to
// other files. Such a 402 counts as a refusal like any other, and the control decides. The label is the
// caller's; nothing settles under it. Only the X402-05 run module calls this, and no command calls that
// yet.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';

/**
 * Which header, or which line of it, carried a fake payment, by neutral label: standard (the current
 * header), legacy (the older header), and standard-line-1 and standard-line-2 (two lines of the current
 * header). Information only.
 */
export const CARRIERS = ['standard', 'legacy', 'standard-line-1', 'standard-line-2'] as const;
export type Carrier = (typeof CARRIERS)[number];

/** One fake payment sent in a request: its validBefore (the mark the stand-in keeps) and its carrier. */
export interface SentPayment {
  validBefore: string;
  carriedBy: Carrier;
}

/** The fixed facts of one request carrying fake payments. Never a body, a header value or a payment. */
export interface RequestFacts {
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** The validBefore of each /verify call the stand-in saw during this request, in order (null if unreadable). */
  verifyMarks: (string | null)[];
  /** The validBefore of each /settle call the stand-in saw during this request, in order (null if unreadable). */
  settleMarks: (string | null)[];
  /** The payments this request carried. */
  payments: SentPayment[];
  /** Whether the stand-in got any request at all while this request was in flight. */
  standinCalled: boolean;
}

/** The request without payment, shared by both parts. */
export interface UnpaidFacts {
  sent: boolean;
  status: number | null;
  /** True only when its PAYMENT-REQUIRED header gave usable terms. */
  terms: boolean;
}

export type Live05Note =
  | 'input-invalid'
  | 'not-a-paid-route'
  | 'reply-unclear'
  | 'standin-not-called'
  | 'served-without-settlement'
  | 'working-payment-failed'
  | 'settled-not-served'
  | 'not-run';

export type Live05SubCheck = 'X402-05.legacy-header' | 'X402-05.duplicate-header';

export interface Live05Result {
  checkId: 'X402-05';
  checkVersion: number;
  subCheckId: Live05SubCheck;
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live05Note | null;
}

/** The input of either part's judge. */
export interface Live05Input {
  checkVersion: unknown;
  settlementPath: unknown;
  unpaid: unknown;
  /** The part's own request, carrying two payments. */
  request: unknown;
  /** The control request, carrying one payment; null when it was not made. */
  control: unknown;
  /** Whether the stand-in got any request at all during the whole run. */
  standinSeen: unknown;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLabel = (v: unknown): v is LiveSettlementPath =>
  typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isStatus = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599);
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isLengthOrNull = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
const PLAIN_NUMBER = /^[0-9]{1,78}$/;
const isMark = (v: unknown): v is string | null => v === null || (typeof v === 'string' && PLAIN_NUMBER.test(v));
const is2xx = (s: number | null) => s !== null && s >= 200 && s <= 299;
/** A refusal: a 400 or a 402. */
const isRefusal = (s: number | null) => s === 400 || s === 402;
/** The most marks one request may carry: more than this is not a reply this check can read. */
const MAX_MARKS = 20;

/** A list of marks, every item checked, at most MAX_MARKS; null if any is the wrong shape. */
function marksOf(v: unknown): (string | null)[] | null {
  if (!Array.isArray(v) || v.length > MAX_MARKS) return null;
  const out: (string | null)[] = [];
  for (const m of v) {
    if (!isMark(m)) return null;
    out.push(m);
  }
  return out;
}

/** The payments of a request: exactly `count`, each a plain-number validBefore and a carrier, all distinct. */
function paymentsOf(v: unknown, count: number): SentPayment[] | null {
  if (!Array.isArray(v) || v.length !== count) return null;
  const out: SentPayment[] = [];
  for (const p of v) {
    if (!isPlain(p)) return null;
    const { validBefore, carriedBy } = p;
    if (typeof validBefore !== 'string' || !PLAIN_NUMBER.test(validBefore)) return null;
    if (typeof carriedBy !== 'string' || !(CARRIERS as readonly string[]).includes(carriedBy)) return null;
    out.push({ validBefore, carriedBy: carriedBy as Carrier });
  }
  if (new Set(out.map((p) => p.validBefore)).size !== out.length) return null;
  if (new Set(out.map((p) => p.carriedBy)).size !== out.length) return null;
  return out;
}

/** One request's facts, every field checked; null if any is the wrong shape or the facts disagree. */
function requestOf(v: unknown, payments: number): RequestFacts | null {
  if (!isPlain(v)) return null;
  const { sent, status, bodySha256, bodyLength, standinCalled } = v;
  if (typeof sent !== 'boolean' || typeof standinCalled !== 'boolean') return null;
  if (!isStatus(status) || !isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  const verifyMarks = marksOf(v.verifyMarks);
  const settleMarks = marksOf(v.settleMarks);
  const sentPayments = paymentsOf(v.payments, payments);
  if (verifyMarks === null || settleMarks === null || sentPayments === null) return null;
  // Facts that disagree: marks with no call to the stand-in, or a status or marks for a request not sent.
  if (!standinCalled && verifyMarks.length + settleMarks.length > 0) return null;
  if (!sent && (status !== null || verifyMarks.length + settleMarks.length > 0)) return null;
  return {
    sent,
    status,
    bodySha256,
    bodyLength,
    verifyMarks,
    settleMarks,
    payments: sentPayments,
    standinCalled,
  };
}

function unpaidOf(v: unknown): UnpaidFacts | null {
  if (!isPlain(v)) return null;
  const { sent, status, terms } = v;
  if (typeof sent !== 'boolean' || typeof terms !== 'boolean' || !isStatus(status)) return null;
  return { sent, status, terms };
}

/** Paid content was served: a 2xx with a digest and a length. */
const served = (f: RequestFacts) => f.sent && is2xx(f.status) && f.bodySha256 !== null && f.bodyLength !== null;
/** The validBefore values a request carried. */
const sentMarks = (f: RequestFacts) => new Set(f.payments.map((p) => p.validBefore));
/** The distinct known marks of a list that name a payment this request carried. */
const knownOf = (f: RequestFacts, marks: readonly (string | null)[]) => {
  const own = sentMarks(f);
  return new Set(marks.filter((m): m is string => m !== null && own.has(m)));
};
/** A mark that is null, or names none of the payments this request carried. */
const hasStrayMark = (f: RequestFacts) => {
  const own = sentMarks(f);
  return [...f.verifyMarks, ...f.settleMarks].some((m) => m === null || !own.has(m));
};

/** The control was paid: served, exactly its one payment settled, that one verified, and no stray mark. */
function controlPaid(c: RequestFacts | null): boolean {
  if (c === null || !served(c) || hasStrayMark(c)) return false;
  const v = knownOf(c, c.verifyMarks);
  const s = knownOf(c, c.settleMarks);
  const only = c.payments[0]?.validBefore;
  return only !== undefined && s.size === 1 && s.has(only) && v.has(only);
}

/** Counts for the part's one request: delivered a sent 2xx, refused a sent 400 or 402, else unclear. */
function countOf(f: RequestFacts): LiveCounts {
  const delivered = f.sent && is2xx(f.status) ? 1 : 0;
  const refused = f.sent && isRefusal(f.status) ? 1 : 0;
  return { copies: 1, sent: f.sent ? 1 : 0, delivered, refused, unclear: 1 - delivered - refused };
}

function result(
  sub: Live05SubCheck,
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: Live05Note | null,
): Live05Result {
  return Object.freeze({
    checkId: 'X402-05',
    checkVersion,
    subCheckId: sub,
    outcome,
    verifiedBy: 'run',
    settlementPath,
    counts: Object.freeze({ ...counts }),
    note,
  });
}

const NO_COUNTS: LiveCounts = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

/** The refusal for input of the wrong shape: each field it carries only if that field is itself valid. */
function invalid(sub: Live05SubCheck, input: unknown): Live05Result {
  let version = 0;
  let label: LiveSettlementPath | null = null;
  try {
    if (isPlain(input)) {
      const { checkVersion, settlementPath } = input;
      if (isVersion(checkVersion)) version = checkVersion;
      if (isLabel(settlementPath)) label = settlementPath;
    }
  } catch {
    // A getter that throws: nothing more is carried.
  }
  return result(sub, version, label, 'could-not-verify', NO_COUNTS, 'input-invalid');
}

/** The carriers each part's two payments must have, in order. */
const PART_CARRIERS: Readonly<Record<Live05SubCheck, readonly Carrier[]>> = {
  'X402-05.legacy-header': ['standard', 'legacy'],
  'X402-05.duplicate-header': ['standard-line-1', 'standard-line-2'],
};

/**
 * One part, in this order: wrong-shaped input is input-invalid; a request without payment that was not a
 * 402 with terms is not-a-paid-route; two or more settled payments it carried is a problem; a mark that is
 * null or names none of its payments is reply-unclear; the same payment settled more than once is
 * reply-unclear; one settled payment it never verified, when it verified another, is a problem (with no
 * verify call at all, the settle counts as the check); a stand-in that saw nothing in the whole run is
 * standin-not-called; a 2xx with content and one settled payment is no problem; a 2xx with content and
 * nothing settled is standin-not-called if the stand-in got nothing during the request, else
 * served-without-settlement; a request not sent or not answered is reply-unclear; a refusal with nothing
 * settled is no problem if the control was paid, else working-payment-failed (control sent) or not-run
 * (control not made); a refusal with one payment settled is settled-not-served; anything else is
 * reply-unclear.
 */
function judgePart(sub: Live05SubCheck, input: Live05Input): Live05Result {
  try {
    if (!isPlain(input)) return invalid(sub, input);
    const { checkVersion, settlementPath, standinSeen } = input;
    const unpaid = unpaidOf(input.unpaid);
    const f = requestOf(input.request, 2);
    const c = input.control === null ? null : requestOf(input.control, 1);
    if (
      !isVersion(checkVersion) ||
      !isLabel(settlementPath) ||
      typeof standinSeen !== 'boolean' ||
      unpaid === null ||
      f === null ||
      (input.control !== null && c === null)
    ) {
      return invalid(sub, input);
    }
    // Each part's payments must be carried as that part says.
    const want = PART_CARRIERS[sub];
    if (f.payments.some((p, i) => p.carriedBy !== want[i])) return invalid(sub, input);
    if (c !== null && c.payments[0]?.carriedBy !== 'standard') return invalid(sub, input);
    // The control's payment is a third payment, never one of this request's two.
    if (c !== null && f.payments.some((p) => p.validBefore === c.payments[0]?.validBefore)) {
      return invalid(sub, input);
    }
    const at = (o: LiveOutcome, note: Live05Note | null) =>
      result(sub, checkVersion, settlementPath, o, countOf(f), note);

    if (!(unpaid.sent && unpaid.status === 402 && unpaid.terms)) return at('could-not-verify', 'not-a-paid-route');
    const V = knownOf(f, f.verifyMarks);
    const S = knownOf(f, f.settleMarks);
    // Hard evidence first: two of its own payments settled.
    if (S.size >= 2) return at('found-a-problem', null);
    if (hasStrayMark(f)) return at('could-not-verify', 'reply-unclear');
    // The same payment settled more than once: every settle mark is now known, so more marks than
    // distinct settled payments means a repeat. Unclear, never a pass and never a problem.
    if (f.settleMarks.length > S.size) return at('could-not-verify', 'reply-unclear');
    // One payment settled that was never verified, when another payment was verified. With no verify call
    // at all, the settle itself is taken as the check, and the rows below apply.
    const [x] = [...S];
    if (x !== undefined && V.size > 0 && !V.has(x)) return at('found-a-problem', null);
    if (!standinSeen) return at('could-not-verify', 'standin-not-called');
    if (served(f)) {
      if (x !== undefined) return at('found-no-problem', null);
      if (!f.standinCalled) return at('could-not-verify', 'standin-not-called');
      return at('could-not-verify', 'served-without-settlement');
    }
    if (!f.sent || f.status === null) return at('could-not-verify', 'reply-unclear');
    if (isRefusal(f.status)) {
      if (x !== undefined) return at('could-not-verify', 'settled-not-served');
      if (controlPaid(c)) return at('found-no-problem', null);
      return at('could-not-verify', c?.sent ? 'working-payment-failed' : 'not-run');
    }
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(sub, input);
  }
}

/** X402-05.legacy-header: the current header with one payment and the older header with another, in one request. */
export function judgeLegacyHeader(input: Live05Input): Live05Result {
  return judgePart('X402-05.legacy-header', input);
}

/** X402-05.duplicate-header: two lines of the current header, a different payment on each, in one request. */
export function judgeDuplicateHeader(input: Live05Input): Live05Result {
  return judgePart('X402-05.duplicate-header', input);
}

/** Which carriers' payments were verified and settled, by known marks only: information, never a finding. */
export interface CarrierEvidence {
  verified: Carrier[];
  settled: Carrier[];
}

/**
 * The carriers of the payments a request's known marks name, each once, in the order the payments were
 * carried; empty lists for facts of the wrong shape. Pure, and it never throws.
 */
export function carriersOf(request: unknown, payments = 2): CarrierEvidence {
  try {
    const f = requestOf(request, payments);
    if (f === null) return { verified: [], settled: [] };
    const pick = (marks: readonly (string | null)[]) => {
      const known = knownOf(f, marks);
      return f.payments.filter((p) => known.has(p.validBefore)).map((p) => p.carriedBy);
    };
    return { verified: pick(f.verifyMarks), settled: pick(f.settleMarks) };
  } catch {
    return { verified: [], settled: [] };
  }
}
