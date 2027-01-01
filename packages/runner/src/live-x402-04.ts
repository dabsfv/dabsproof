// The verdicts for the cache check X402-04, from a summary of the paid request and of one unpaid
// request sent after it: pure, no clock, no output, and it never throws (input of the wrong shape gives
// could-not-verify with the note input-invalid). It holds no wording a seller reads: the outcome words
// and labels come from live-x402-01.ts, every note is a fixed code, and the registry holds the texts.
//
// What it can and cannot see. Locally there is no shared cache, so this check judges the headers the
// seller sends on its paid reply, and whether the seller itself serves the paid content again to a
// request without payment. A body digest is a hash of the body, never the body. "Paid" rests on the
// seller's receipt, not on the chain. "Found no problem" covers only what this check tried, and a reply
// that did not come, or a result that cannot be read clearly, is could-not-verify, never a problem.
// A marked paid request (unavailable) is one whose 402 said the seller's payment service gave no usable
// answer: it counts as unclear and never as paid. paid-headers then gives facilitator-unavailable;
// unpaid-after-paid keeps first-not-paid. A marked request without payment, where the caller passes that
// flag, is unclear too and never a refusal: unpaid-after-paid then gives facilitator-unavailable. Only the
// outside run passes it. A pending paid request is one whose receipt said its settlement
// was still pending, not final: both parts then give could-not-verify (settlement-pending) before every
// other rule.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';

/** The paid request: cacheControl null means the header was absent on a reply that came; status null means no reply. */
export interface PaidSummary {
  paid: boolean;
  status: number | null;
  cacheControl: string | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** True when the header came but its value was not kept (too long, or it held a registered secret). */
  cacheUnreadable?: boolean;
  /** Present only when true: a 402 in which the seller said its payment service gave no usable answer. */
  unavailable?: true;
  /** Present only when true: the paid reply's receipt said its settlement was still pending, not final. */
  pending?: true;
}

/** One request without payment, sent after the paid one. */
export interface UnpaidSummary {
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
  /** Present only when true: a 402 in which the seller said its payment service gave no usable answer. */
  unavailable?: true;
}

export type Live04Note =
  | 'not-run'
  | 'input-invalid'
  | 'first-not-paid'
  | 'no-reply'
  | 'cache-needs-review'
  | 'cache-unreadable'
  | 'unpaid-not-sent'
  | 'unpaid-2xx-different'
  | 'unpaid-unclear'
  | 'facilitator-unavailable'
  | 'settlement-pending';

export interface Live04Result {
  checkId: 'X402-04';
  checkVersion: number;
  subCheckId: 'X402-04.paid-headers' | 'X402-04.unpaid-after-paid';
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live04Note | null;
}

type Sub = Live04Result['subCheckId'];

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLabel = (v: unknown): v is LiveSettlementPath =>
  typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isStatus = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599);
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isLengthOrNull = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);
const is2xx = (s: number | null) => s !== null && s >= 200 && s <= 299;
/** A marked copy: counted as unclear, and never part of a proof. */
const isMarked = (v: { unavailable?: true }) => v.unavailable === true;
const isFlag = (v: unknown): v is true | undefined => v === undefined || v === true;
const flagOf = (unavailable: true | undefined): { unavailable?: true } => (unavailable ? { unavailable } : {});
/** A pending paid request: its settlement was not final, so nothing about it can be judged. */
const isPending = (v: { pending?: true }) => v.pending === true;

/** The paid request, every field checked; null if any is the wrong shape. */
function paidOf(v: unknown): PaidSummary | null {
  if (!isPlain(v)) return null;
  const { paid, status, cacheControl, bodySha256, bodyLength, cacheUnreadable, unavailable, pending } = v;
  if (typeof paid !== 'boolean' || !isStatus(status) || !isTextOrNull(cacheControl)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  if (cacheUnreadable !== undefined && typeof cacheUnreadable !== 'boolean') return null;
  if (!isFlag(unavailable) || !isFlag(pending)) return null;
  return {
    paid,
    status,
    cacheControl,
    bodySha256,
    bodyLength,
    cacheUnreadable: cacheUnreadable === true,
    ...flagOf(unavailable),
    ...(pending ? { pending } : {}),
  };
}

/** The unpaid request: undefined or null when there is none; false if present but of the wrong shape. */
function unpaidOf(v: unknown): UnpaidSummary | null | false {
  if (v === undefined || v === null) return null;
  if (!isPlain(v)) return false;
  const { sent, status, bodySha256, bodyLength, unavailable } = v;
  if (typeof sent !== 'boolean' || !isStatus(status) || !isFlag(unavailable)) return false;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return false;
  return { sent, status, bodySha256, bodyLength, ...flagOf(unavailable) };
}

/** The version and label, read once; null if either is not valid. */
function headOf(v: Record<string, unknown>): { checkVersion: number; settlementPath: LiveSettlementPath } | null {
  const { checkVersion, settlementPath } = v;
  return isVersion(checkVersion) && isLabel(settlementPath) ? { checkVersion, settlementPath } : null;
}

/**
 * The counts for the requests described. A request with no reply counts as not sent, since a summary
 * cannot tell whether it left; delivered is a 2xx, refused a 402, and everything else is unclear.
 */
function countOf(requests: readonly { sent: boolean; status: number | null; unavailable?: true }[]): LiveCounts {
  const sent = requests.filter((r) => r.sent);
  const clear = sent.filter((r) => !isMarked(r));
  const delivered = clear.filter((r) => is2xx(r.status)).length;
  const refused = clear.filter((r) => r.status === 402).length;
  return {
    copies: requests.length,
    sent: sent.length,
    delivered,
    refused,
    unclear: requests.length - delivered - refused,
  };
}
const paidRequest = (p: PaidSummary) => ({ sent: p.status !== null, status: p.status, ...flagOf(p.unavailable) });

function result(
  subCheckId: Sub,
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: Live04Note | null,
): Live04Result {
  return Object.freeze({
    checkId: 'X402-04',
    checkVersion,
    subCheckId,
    outcome,
    verifiedBy: 'run',
    settlementPath,
    counts: Object.freeze({ ...counts }),
    note,
  });
}

const NO_COUNTS: LiveCounts = { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 };

/** The refusal for input of the wrong shape: each field it carries only if that field is itself valid. */
function invalid(subCheckId: Sub, input: unknown): Live04Result {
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
  return result(subCheckId, version, label, 'could-not-verify', NO_COUNTS, 'input-invalid');
}

/** One directive of a Cache-Control value: its name in lower case, and whether it carried "=" and an argument. */
export interface CacheDirective {
  name: string;
  hasArgument: boolean;
}

/**
 * The directives of a Cache-Control value, in order. The list is split only on commas outside a quoted string
 * (a quoted string runs to its closing quote, and a backslash escapes the next character), so the commas in
 * private="a, b" do not split it. Each part is trimmed; its name is the text before the first "=" outside
 * quotes, in lower case, and it has an argument if that "=" is there at all. Empty parts are dropped. An
 * unclosed quote runs to the end of the value, so nothing after it is read as a directive.
 */
export function parseCacheControl(value: string): CacheDirective[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  let escaped = false;
  for (const ch of value) {
    if (escaped) escaped = false;
    else if (quoted && ch === '\\') escaped = true;
    else if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  const out: CacheDirective[] = [];
  for (const part of parts) {
    const at = firstEqualsOutsideQuotes(part);
    const name = (at === -1 ? part : part.slice(0, at)).trim().toLowerCase();
    if (name !== '') out.push({ name, hasArgument: at !== -1 });
  }
  return out;
}

function firstEqualsOutsideQuotes(part: string): number {
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < part.length; i += 1) {
    const ch = part[i];
    if (escaped) escaped = false;
    else if (quoted && ch === '\\') escaped = true;
    else if (ch === '"') quoted = !quoted;
    else if (ch === '=' && !quoted) return i;
  }
  return -1;
}

/** The directive names of a Cache-Control value, in order, read as parseCacheControl reads them. */
export function cacheDirectives(value: string): string[] {
  return parseCacheControl(value).map((d) => d.name);
}

/**
 * What a Cache-Control value tells a shared cache, in one word, for the judge and for the outside run's cache
 * word alike. no-store and private count only on their own, with no argument: a qualified private="field"
 * stops only the named header fields being stored, not the body (RFC 9111, 5.2.2.7). no-store takes no
 * argument, and how a cache treats one that has an argument is not settled, so no-store="x" is left to a person,
 * as no-cache in any form is: both give no-cache, the word for "needs review". A plain no-store anywhere in the
 * list still wins, even beside a no-store with an argument, since a cache that reads either must not store the
 * reply and the most restrictive directive is the one to honour (RFC 9111, 4.2.1). other is anything else, an
 * empty value included.
 */
export function cacheKind(value: string): 'no-store' | 'private' | 'no-cache' | 'other' {
  const directives = parseCacheControl(value);
  const plain = (name: string) => directives.some((d) => d.name === name && !d.hasArgument);
  if (plain('no-store')) return 'no-store';
  if (plain('private')) return 'private';
  const review = directives.some((d) => d.name === 'no-cache' || (d.name === 'no-store' && d.hasArgument));
  return review ? 'no-cache' : 'other';
}

/**
 * X402-04.paid-headers: the paid reply's Cache-Control. A pending paid request is settlement-pending,
 * before anything else. A plain no-store or a plain private (with no
 * argument) is no problem; otherwise no-cache in any form, or a no-store with an argument, needs a person to
 * look (could-not-verify, cache-needs-review); anything else, including no header at all, is a problem. Only a
 * paid reply is judged; a 402 reply's headers are not.
 */
export function judgePaidHeaders(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  paid: unknown;
}): Live04Result {
  const sub = 'X402-04.paid-headers';
  try {
    if (!isPlain(input)) return invalid(sub, input);
    const head = headOf(input);
    const paid = paidOf(input.paid);
    if (head === null || paid === null) return invalid(sub, input);
    const at = (o: LiveOutcome, note: Live04Note | null) =>
      result(sub, head.checkVersion, head.settlementPath, o, countOf([paidRequest(paid)]), note);
    if (isPending(paid)) return at('could-not-verify', 'settlement-pending');
    if (isMarked(paid)) return at('could-not-verify', 'facilitator-unavailable');
    if (!paid.paid) return at('could-not-verify', 'first-not-paid');
    if (paid.status === null) return at('could-not-verify', 'no-reply');
    // A header that came but could not be kept is never read as absent.
    if (paid.cacheUnreadable === true) return at('could-not-verify', 'cache-unreadable');
    const kind = cacheKind(paid.cacheControl ?? '');
    if (kind === 'no-store' || kind === 'private') return at('found-no-problem', null);
    if (kind === 'no-cache') return at('could-not-verify', 'cache-needs-review');
    return at('found-a-problem', null);
  } catch {
    return invalid(sub, input);
  }
}

/**
 * X402-04.unpaid-after-paid: a request without payment, sent after the paid one. A pending paid request
 * is settlement-pending, before anything else. A marked reply is facilitator-unavailable. A 402 is no problem.
 * A 2xx whose body has the same digest and length as the paid body is a problem. A 2xx with a
 * different body cannot be judged here (unpaid-2xx-different); anything else is unpaid-unclear.
 */
export function judgeUnpaidAfterPaid(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  paid: unknown;
  unpaid: unknown;
}): Live04Result {
  const sub = 'X402-04.unpaid-after-paid';
  try {
    if (!isPlain(input)) return invalid(sub, input);
    const head = headOf(input);
    const paid = paidOf(input.paid);
    const unpaid = unpaidOf(input.unpaid);
    if (head === null || paid === null || unpaid === false) return invalid(sub, input);
    const requests = unpaid === null ? [paidRequest(paid)] : [paidRequest(paid), unpaid];
    const at = (o: LiveOutcome, note: Live04Note | null) =>
      result(sub, head.checkVersion, head.settlementPath, o, countOf(requests), note);
    if (isPending(paid)) return at('could-not-verify', 'settlement-pending');
    if (!paid.paid || isMarked(paid)) return at('could-not-verify', 'first-not-paid');
    if (paid.bodySha256 === null || paid.bodyLength === null) return at('could-not-verify', 'no-reply');
    if (unpaid === null || !unpaid.sent) return at('could-not-verify', 'unpaid-not-sent');
    if (isMarked(unpaid)) return at('could-not-verify', 'facilitator-unavailable');
    if (unpaid.status === 402) return at('found-no-problem', null);
    if (is2xx(unpaid.status)) {
      const same = unpaid.bodySha256 === paid.bodySha256 && unpaid.bodyLength === paid.bodyLength;
      return same ? at('found-a-problem', null) : at('could-not-verify', 'unpaid-2xx-different');
    }
    return at('could-not-verify', 'unpaid-unclear');
  } catch {
    return invalid(sub, input);
  }
}
