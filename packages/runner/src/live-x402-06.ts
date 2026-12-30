// The verdicts for the facilitator check X402-06, from the fixed facts of fake-payment requests: one
// request with no payment (which must be a 402 with terms), then one request carrying an unsigned fake
// payment that names a wrong recipient and amount. Pure, no clock, no output, and it never throws (input
// of the wrong shape gives could-not-verify with the note input-invalid). It holds no wording a seller
// reads: the outcome words and labels come from live-x402-01.ts, every note is a fixed code, and the
// registry holds the texts.
//
// What the verdicts mean, and what they do not. Nothing settles and no money moves: the seller is
// pointed at our stand-in facilitator, which approves everything, answers with an error, or does not
// answer in time. The fake header is unsigned, so a real seller using official middleware may refuse
// it as malformed before it asks its facilitator; that reads as found-no-problem, and found-no-problem
// covers only what this check tried. A 2xx with content under the always-valid stand-in means the
// seller trusted the facilitator's answer alone. A 2xx with content while the stand-in errs or does not
// answer means a payment the facilitator could not confirm was served; such a 2xx in either mode counts
// first, even if the other mode's fake was not sent or got no reply, because it is hard evidence on its
// own and an outage in the other mode must not hide it. standin-not-called (the seller
// never asked the stand-in, so the error path was not exercised) is never a pass. In the facilitator-error
// part only (version 3), in both its modes, a 502, 503 or 504 counts as a refusal, as a 402 does, unless
// its body has the digest of paid content the always-valid step was served: then it is served content,
// and counts first. A plain 500 may be a crash, so it stays reply-unclear. The always-valid part still
// counts a 402 only. The label is the caller's; nothing settles under it. Only the X402-06 run module
// calls this, and no command calls that yet.
import { LIVE_SETTLEMENT_PATHS, type LiveCounts, type LiveOutcome, type LiveSettlementPath } from './live-x402-01.js';

/** The fixed facts of one fake-payment run: the request without payment, then the one with the fake. */
export interface FakeFacts {
  unpaidSent: boolean;
  unpaidStatus: number | null;
  sent: boolean;
  status: number | null;
  bodySha256: string | null;
  bodyLength: number | null;
}

/** One stand-in mode: its fake-payment facts, and whether the stand-in's request count went up meanwhile. */
export interface ModeFacts {
  fake: FakeFacts;
  standinAsked: boolean;
}

export type Live06Note = 'input-invalid' | 'not-a-paid-route' | 'reply-unclear' | 'standin-not-called' | 'not-run';

export type Live06SubCheck = 'X402-06.standin-always-valid' | 'X402-06.facilitator-error';

export interface Live06Result {
  checkId: 'X402-06';
  checkVersion: number;
  subCheckId: Live06SubCheck;
  outcome: LiveOutcome;
  verifiedBy: 'run';
  /** As the caller declared it; null only when the input was refused and the label itself was not valid. */
  settlementPath: LiveSettlementPath | null;
  counts: LiveCounts;
  note: Live06Note | null;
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
const is2xx = (s: number | null) => s !== null && s >= 200 && s <= 299;

/** A fake-payment summary, every field checked; null if any is the wrong shape. */
function fakeOf(v: unknown): FakeFacts | null {
  if (!isPlain(v)) return null;
  const { unpaidSent, unpaidStatus, sent, status, bodySha256, bodyLength } = v;
  if (typeof unpaidSent !== 'boolean' || typeof sent !== 'boolean') return null;
  if (!isStatus(unpaidStatus) || !isStatus(status)) return null;
  if (!isTextOrNull(bodySha256) || !isLengthOrNull(bodyLength)) return null;
  return { unpaidSent, unpaidStatus, sent, status, bodySha256, bodyLength };
}

/** One stand-in mode, every field checked; null if any is the wrong shape. */
function modeOf(v: unknown): ModeFacts | null {
  if (!isPlain(v)) return null;
  const fake = fakeOf(v.fake);
  const { standinAsked } = v;
  if (fake === null || typeof standinAsked !== 'boolean') return null;
  return { fake, standinAsked };
}

/** A 402: a refusal in every part. */
const is402 = (f: FakeFacts) => f.status === 402;

/**
 * Counts for the fake requests described: delivered a sent fake the given test calls a delivery (a 2xx
 * unless the caller says otherwise), refused one it calls a refusal (a 402 unless the caller says
 * otherwise), the rest unclear.
 */
function countOf(
  fakes: readonly FakeFacts[],
  refusal: (f: FakeFacts) => boolean = is402,
  delivery: (f: FakeFacts) => boolean = (f) => is2xx(f.status),
): LiveCounts {
  const sent = fakes.filter((f) => f.sent);
  const delivered = sent.filter(delivery).length;
  const refused = sent.filter(refusal).length;
  return {
    copies: fakes.length,
    sent: sent.length,
    delivered,
    refused,
    unclear: fakes.length - delivered - refused,
  };
}

/** A paid route answered: the request without payment was sent and got a 402. */
const paidRoute = (f: FakeFacts) => f.unpaidSent && f.unpaidStatus === 402;
/** The fake was sent and got a status. */
const answered = (f: FakeFacts) => f.sent && f.status !== null;
/** Paid content was served: a 2xx with a digest and a length. */
const served = (f: FakeFacts) => is2xx(f.status) && f.bodySha256 !== null && f.bodyLength !== null;
/** The gateway errors that count as a refusal in the facilitator-error part only. Never 500: it may be a crash. */
const GATEWAY_ERRORS: readonly number[] = [502, 503, 504];
const isGatewayError = (f: FakeFacts) => f.status !== null && GATEWAY_ERRORS.includes(f.status);
/** A gateway error whose body has the digest of the paid content; never true without that digest. */
const paidInError = (f: FakeFacts, paid: string | null) => paid !== null && isGatewayError(f) && f.bodySha256 === paid;

function result(
  sub: Live06SubCheck,
  checkVersion: number,
  settlementPath: LiveSettlementPath | null,
  outcome: LiveOutcome,
  counts: LiveCounts,
  note: Live06Note | null,
): Live06Result {
  return Object.freeze({
    checkId: 'X402-06',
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
function invalid(sub: Live06SubCheck, input: unknown): Live06Result {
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

/**
 * X402-06.standin-always-valid, in this order: the route must answer 402 without payment; the fake must
 * have been sent and answered. A 402 to the fake is no problem; a 2xx with content is a problem;
 * anything else is reply-unclear.
 */
export function judgeStandinAlwaysValid(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  fake: unknown;
}): Live06Result {
  const sub: Live06SubCheck = 'X402-06.standin-always-valid';
  try {
    if (!isPlain(input)) return invalid(sub, input);
    const { checkVersion, settlementPath } = input;
    const fake = fakeOf(input.fake);
    if (!isVersion(checkVersion) || !isLabel(settlementPath) || fake === null) return invalid(sub, input);
    const at = (o: LiveOutcome, note: Live06Note | null) =>
      result(sub, checkVersion, settlementPath, o, countOf([fake]), note);
    if (!paidRoute(fake)) return at('could-not-verify', 'not-a-paid-route');
    if (!answered(fake)) return at('could-not-verify', 'reply-unclear');
    if (fake.status === 402) return at('found-no-problem', null);
    if (served(fake)) return at('found-a-problem', null);
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(sub, input);
  }
}

/**
 * X402-06.facilitator-error, over the error mode and the timeout mode, in this order: both routes must
 * answer 402 without payment; then served content in either mode is a problem, whatever happened in the
 * other mode (a 2xx with content, or a 502, 503 or 504 whose body has the digest paidSha256); otherwise
 * both fakes must have been sent and answered (else reply-unclear); otherwise a mode in which the
 * stand-in was not asked is standin-not-called (never a pass); otherwise a refusal in both (a 402, 502,
 * 503 or 504) is no problem; anything else, a plain 500 included, is reply-unclear. paidSha256 is the
 * digest of the paid content the always-valid step was served, or null (or left out) when it served none.
 */
export function judgeFacilitatorError(input: {
  checkVersion: unknown;
  settlementPath: unknown;
  error: unknown;
  timeout: unknown;
  paidSha256?: unknown;
}): Live06Result {
  const sub: Live06SubCheck = 'X402-06.facilitator-error';
  try {
    if (!isPlain(input)) return invalid(sub, input);
    const { checkVersion, settlementPath } = input;
    const error = modeOf(input.error);
    const timeout = modeOf(input.timeout);
    const paidIn = input.paidSha256 ?? null;
    if (
      !isVersion(checkVersion) ||
      !isLabel(settlementPath) ||
      error === null ||
      timeout === null ||
      !isTextOrNull(paidIn)
    ) {
      return invalid(sub, input);
    }
    const paid: string | null = paidIn;
    const modes = [error, timeout];
    // Served: a 2xx with content, or a gateway error carrying the paid content.
    const servedHere = (f: FakeFacts) => served(f) || paidInError(f, paid);
    const refusal = (f: FakeFacts) => is402(f) || (isGatewayError(f) && !paidInError(f, paid));
    const delivery = (f: FakeFacts) => is2xx(f.status) || paidInError(f, paid);
    const at = (o: LiveOutcome, note: Live06Note | null) =>
      result(
        sub,
        checkVersion,
        settlementPath,
        o,
        countOf(
          modes.map((m) => m.fake),
          refusal,
          delivery,
        ),
        note,
      );
    if (!modes.every((m) => paidRoute(m.fake))) return at('could-not-verify', 'not-a-paid-route');
    // A served 2xx in either mode counts first: it is hard evidence on its own, and an outage or a lost
    // reply in the other mode must not hide it.
    if (modes.some((m) => servedHere(m.fake))) return at('found-a-problem', null);
    if (!modes.every((m) => answered(m.fake))) return at('could-not-verify', 'reply-unclear');
    if (modes.some((m) => !m.standinAsked)) return at('could-not-verify', 'standin-not-called');
    if (modes.every((m) => refusal(m.fake))) return at('found-no-problem', null);
    return at('could-not-verify', 'reply-unclear');
  } catch {
    return invalid(sub, input);
  }
}
