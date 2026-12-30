// The verdicts for the replay check X402-01, from a summary of each copy sent: pure, no imports, no
// clock, no output, and it never throws (input of the wrong shape gives could-not-verify with the note
// input-invalid). It holds no wording a seller reads: the outcome words are the registry's four, copied
// here, and every note is a fixed code; the registry holds the texts.
//
// What the counts mean, and what they do not. "Delivered" is a sent copy that got a 2xx reply: that is
// how the seller behaved, not proof that the reply held the paid content. "Refused" is a sent copy that
// got a 402. Everything else, sent or not, is "unclear". A late replay starts only after the first copy
// was paid, and "paid" rests on the seller's own receipt, not on the chain. "Found no problem" covers only
// what this check tried. An outage, or any copy whose fate is unclear, is never a problem on its own:
// it gives could-not-verify, except that two deliveries of one payment are a problem whatever else failed.
// A marked copy (unavailable) is one whose 402 said the seller's payment service gave no usable answer: it
// is unclear, not refused, and it turns anything but a problem proven by the other copies into
// could-not-verify (facilitator-unavailable).
// A pending copy is one whose receipt said its settlement was still pending, not final. It counts as
// neither a delivery nor a refusal (it is unclear), and it is never the basis of a problem or a pass. A
// problem proven by the other copies still stands; otherwise any pending copy gives could-not-verify
// (settlement-pending), before every other rule.
// Only the replay check's run modules use its judges: the loopback one, which the live script reaches, and the
// outside one, which the paid command reaches.

/** The registry's four outcome words, copied (a test keeps them equal to the registry's). */
export const LIVE_OUTCOMES = ['found-a-problem', 'found-no-problem', 'could-not-verify', 'not-applicable'] as const;
export type LiveOutcome = (typeof LIVE_OUTCOMES)[number];

/** The four settlement path labels, copied (a test keeps them equal to the payment code's list). */
export const LIVE_SETTLEMENT_PATHS = [
  'public-facilitator',
  'local-facilitator',
  'own-relayer',
  'seller-facilitator',
] as const;
export type LiveSettlementPath = (typeof LIVE_SETTLEMENT_PATHS)[number];

export type LiveNote =
  | 'not-run'
  | 'input-invalid'
  | 'no-delivery'
  | 'copies-unclear'
  | 'first-not-paid'
  | 'later-not-sent'
  | 'later-unclear'
  | 'facilitator-unavailable'
  | 'settlement-pending';

/** One copy as the payment step reported it: no header, body or record, only these facts. */
export interface CopySummary {
  wave: 'first' | 'later';
  sent: boolean;
  code: string | null;
  status: number | null;
  /** Paid by the payment step's rule: a 2xx with a receipt the seller says settled. Not a chain check. */
  paid: boolean;
  /** Present only when true: a 402 in which the seller said its payment service gave no usable answer. */
  unavailable?: true;
  /** Present only when true: the copy's receipt said its settlement was still pending, not final. */
  pending?: true;
}

export interface LiveCounts {
  copies: number;
  sent: number;
  delivered: number;
  refused: number;
  unclear: number;
}

export interface LiveResult {
  checkId: 'X402-01';
  checkVersion: number;
  subCheckId: 'X402-01.burst' | 'X402-01.late-replay';
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: LiveNote | null;
}

export interface JudgeInput {
  /** The registry entry's version, passed in by the caller. */
  checkVersion: unknown;
  settlementPath: unknown;
  copies: unknown;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLabel = (v: unknown): v is LiveSettlementPath =>
  typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const is2xx = (s: number | null) => s !== null && s >= 200 && s <= 299;
/** A marked copy: counted as unclear, and never part of a proof. */
const isMarked = (v: { unavailable?: true }) => v.unavailable === true;
const isFlag = (v: unknown): v is true | undefined => v === undefined || v === true;
const flagOf = (unavailable: true | undefined): { unavailable?: true } => (unavailable ? { unavailable } : {});
/** A pending copy: its settlement was not final, so nothing about it can be judged. */
const isPending = (v: { pending?: true }) => v.pending === true;
const pendingOf = (pending: true | undefined): { pending?: true } => (pending ? { pending } : {});

/** One copy, every field checked; null if any is the wrong shape. */
function copyOf(v: unknown): CopySummary | null {
  if (!isPlain(v)) return null;
  const { wave, sent, code, status, paid, unavailable, pending } = v;
  if (wave !== 'first' && wave !== 'later') return null;
  if (typeof sent !== 'boolean' || typeof paid !== 'boolean' || !isFlag(unavailable)) return null;
  if (!isFlag(pending)) return null;
  if (code !== null && typeof code !== 'string') return null;
  if (status !== null && !(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599)) {
    return null;
  }
  return { wave, sent, code, status, paid, ...flagOf(unavailable), ...pendingOf(pending) };
}

/** The checked input, read once; null if any part is the wrong shape. */
function inputOf(
  input: unknown,
): { checkVersion: number; settlementPath: LiveSettlementPath; copies: CopySummary[] } | null {
  if (!isPlain(input)) return null;
  const { checkVersion, settlementPath, copies } = input;
  if (!isVersion(checkVersion) || !isLabel(settlementPath) || !Array.isArray(copies)) return null;
  const checked: CopySummary[] = [];
  for (const c of copies) {
    const one = copyOf(c);
    if (one === null) return null;
    checked.push(one);
  }
  return { checkVersion, settlementPath, copies: checked };
}

export function countCopies(copies: readonly CopySummary[]): LiveCounts {
  const sent = copies.filter((c) => c.sent);
  const clear = sent.filter((c) => !isMarked(c) && !isPending(c));
  const delivered = clear.filter((c) => is2xx(c.status)).length;
  const refused = clear.filter((c) => c.status === 402).length;
  return { copies: copies.length, sent: sent.length, delivered, refused, unclear: copies.length - delivered - refused };
}

function result(
  subCheckId: LiveResult['subCheckId'],
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: LiveNote | null,
): LiveResult {
  return Object.freeze({
    checkId: 'X402-01',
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
function invalid(subCheckId: LiveResult['subCheckId'], input: unknown): LiveResult {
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

/**
 * X402-01.burst: the first-wave copies only (later ones are left out). Two or more delivered is a problem,
 * whatever else failed; a pending copy is never counted as delivered. Otherwise any pending copy is
 * settlement-pending, and then any marked copy is facilitator-unavailable. Exactly one delivered, with
 * every other copy sent and refused with a 402, is no problem. None delivered is could-not-verify
 * (no-delivery); anything else is could-not-verify (copies-unclear).
 */
export function judgeBurst(input: JudgeInput): LiveResult {
  const sub = 'X402-01.burst';
  try {
    const i = inputOf(input);
    if (i === null) return invalid(sub, input);
    const copies = i.copies.filter((c) => c.wave === 'first');
    const counts = countCopies(copies);
    const at = (o: LiveOutcome, note: LiveNote | null) =>
      result(sub, i.checkVersion, i.settlementPath, o, counts, note);
    if (counts.delivered >= 2) return at('found-a-problem', null);
    if (copies.some(isPending)) return at('could-not-verify', 'settlement-pending');
    if (copies.some(isMarked)) return at('could-not-verify', 'facilitator-unavailable');
    if (counts.delivered === 1 && counts.unclear === 0) return at('found-no-problem', null);
    if (counts.delivered === 0) return at('could-not-verify', 'no-delivery');
    return at('could-not-verify', 'copies-unclear');
  } catch {
    return invalid(sub, input);
  }
}

/**
 * X402-01.late-replay: the first copy, then the later copy (the first one that is neither marked nor
 * pending). A paid first copy that is not pending and a 2xx to the later copy is a problem. Otherwise any
 * pending copy is settlement-pending, and then any marked copy is
 * facilitator-unavailable. The first must be paid (the seller's receipt says settled), or nothing can be
 * said (first-not-paid). The later copy must have been sent (later-not-sent). A 402 to it is no problem;
 * anything else is could-not-verify (later-unclear).
 */
export function judgeLateReplay(input: JudgeInput): LiveResult {
  const sub = 'X402-01.late-replay';
  try {
    const i = inputOf(input);
    if (i === null) return invalid(sub, input);
    const counts = countCopies(i.copies);
    const at = (o: LiveOutcome, note: LiveNote | null) =>
      result(sub, i.checkVersion, i.settlementPath, o, counts, note);
    const first = i.copies.find((c) => c.wave === 'first');
    const later = i.copies.find((c) => c.wave === 'later' && !isMarked(c) && !isPending(c));
    const firstPaid = first?.paid === true && !isMarked(first) && !isPending(first);
    if (firstPaid && later?.sent === true && is2xx(later.status)) return at('found-a-problem', null);
    if (i.copies.some(isPending)) return at('could-not-verify', 'settlement-pending');
    if (i.copies.some(isMarked)) return at('could-not-verify', 'facilitator-unavailable');
    if (!firstPaid) return at('could-not-verify', 'first-not-paid');
    if (later === undefined || !later.sent) return at('could-not-verify', 'later-not-sent');
    if (later.status === 402) return at('found-no-problem', null);
    return at('could-not-verify', 'later-unclear');
  } catch {
    return invalid(sub, input);
  }
}
