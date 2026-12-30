// Runs the settlement check X402-02.balance-race on one paid route. The buyer's wallet must hold exactly
// one price when the run starts; the balance is read through a function the caller passes in, so this
// file has no chain code of its own. If the starting balance is not exactly one price, or cannot be
// read, nothing is sent. Otherwise two separate payments, each with its own paid budget, journal and
// attempt, are started together through payOnce, so neither waits for the other; they share the
// caller's route budget, so its burst limit covers both. Then the balance is read once every fixed
// pause (through the caller's sleep function, so this file keeps no clock) up to a fixed deadline, so
// that a seller which settles some time after it replies is still seen. The wait ends early only once
// the balance has dropped below the starting balance and the next reading agrees. A balance that has
// not dropped by the deadline means nothing settled (0); a drop of exactly one price, confirmed by the
// next reading, means one settled (1). Any other change (a rise, a second change after the drop, a drop
// that is not one price, a drop seen only at the last reading) or a failed reading at any point is
// unknown (null), and the judge then says balance-unclear.
//
// From each payment this keeps only whether it was sent, its status, and its reply's digest and
// length through replyFacts; it reads no reply content and no receipt of its own. The judge in
// live-x402-02.ts gives the result by its own rules. An outage or a stopped run is could-not-verify,
// never a problem. It never throws.
import { LIVE_SETTLEMENT_PATHS } from './live-x402-01.js';
import { judgeBalanceRace, type Live02Result, type RacePayment } from './live-x402-02.js';
import { type PayInput, type PayResult, payOnce } from './pay.js';
import { replyFacts } from './unpaid-get.js';

export interface BalanceRaceInput {
  first: PayInput;
  second: PayInput;
  /** One payment's price in base units, as a decimal string such as '1000'. */
  price: unknown;
  /** The buyer's balance in base units, as a decimal string or a bigint; null when it cannot be read. */
  readBalance: unknown;
  /** Waits the given number of milliseconds. */
  sleep: unknown;
  /** The registry entry's version, passed in by the caller. */
  checkVersion: unknown;
  /** The settlement path label; both inputs must declare the same one. */
  settlementPath: unknown;
}

export interface BalanceRaceRun {
  result: Live02Result;
  /** Both payments' spent values added up; '0' if none was made; null if not known. */
  spent: string | null;
  /** True only if every payment that ran wrote its journal lines. */
  journaled: boolean;
  /** The first reason either payment gave, or this module's own code. */
  reason: string | null;
  /** The payments the chain settled, from the wallet's change: 0, 1, or null when not known. */
  settled: 0 | 1 | null;
}

/** The pause before each balance reading after the payments. */
export const READING_PAUSE_MS = 500;
/** How long after the payments a settle may take to show in the balance. */
export const SETTLE_DEADLINE_MS = 8000;
/**
 * The most readings after the payments: 16. With the one reading before them that is 17, within a read
 * budget of 20 requests.
 */
export const MAX_READINGS = SETTLE_DEADLINE_MS / READING_PAUSE_MS;

const PRICE = /^[1-9][0-9]{0,77}$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isLabel = (v: unknown) => typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const hasBegin = (v: unknown) => isPlain(v) && typeof v.begin === 'function';
const NOT_SENT: RacePayment = { sent: false, status: null, bodySha256: null, bodyLength: null };

/** A payOnce result as the judge needs it. A refusal before the paid send is not sent; a stop at stage send may have sent. */
export function summarisePayment(r: PayResult): RacePayment {
  const facts = replyFacts(r.ok ? r.paidRecord : null);
  return {
    sent: r.ok ? r.outcome !== 'send-failed' : r.stage === 'send',
    status: r.ok ? r.status : null,
    bodySha256: facts.bodySha256,
    bodyLength: facts.bodyLength,
    ...(r.ok && r.pending === true ? { pending: r.pending } : {}),
  };
}

/** A balance as a whole number of base units, or null for anything else. */
export function unitsOf(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v >= 0n ? v : null;
  if (typeof v === 'string' && DECIMAL.test(v)) return BigInt(v);
  return null;
}

/** The payments settled: the fall from before to after divided by the price, if exact and 0 or 1; else null. */
export function settledCount(before: bigint, after: bigint | null, price: bigint): 0 | 1 | null {
  if (after === null || after > before) return null;
  const fall = before - after;
  if (fall % price !== 0n) return null;
  const n = fall / price;
  return n === 0n ? 0 : n === 1n ? 1 : null;
}

/**
 * The inputs, checked before any request or payment: each an object; separate paid budgets and
 * separate journal handles (journal.ts has no lock, and each handle holds its own folder and run id);
 * the same route budget object, so its burst limit covers both; the same target origin, route, exact
 * path and settlement path label, the label one of the live labels; a price that is a positive whole
 * number; readBalance and sleep functions. Null if they pass.
 */
export function inputsProblem(
  first: unknown,
  second: unknown,
  price: unknown,
  readBalance: unknown,
  sleep: unknown,
  settlementPath: unknown,
): 'inputs-invalid' | null {
  if (!isPlain(first) || !isPlain(second)) return 'inputs-invalid';
  if (!hasBegin(first.paidBudget) || !hasBegin(second.paidBudget)) return 'inputs-invalid';
  if (first.paidBudget === second.paidBudget) return 'inputs-invalid';
  if (!isPlain(first.journal) || !isPlain(second.journal) || first.journal === second.journal) return 'inputs-invalid';
  if (!hasBegin(first.budget) || first.budget !== second.budget) return 'inputs-invalid';
  const originOf = (v: Record<string, unknown>) => (isPlain(v.target) ? v.target.origin : undefined);
  const origin = originOf(first);
  if (typeof origin !== 'string' || originOf(second) !== origin) return 'inputs-invalid';
  if (typeof first.route !== 'string' || typeof first.path !== 'string') return 'inputs-invalid';
  if (second.route !== first.route || second.path !== first.path) return 'inputs-invalid';
  if (!isLabel(settlementPath)) return 'inputs-invalid';
  if (first.settlementPath !== settlementPath || second.settlementPath !== settlementPath) return 'inputs-invalid';
  if (typeof price !== 'string' || !PRICE.test(price)) return 'inputs-invalid';
  if (typeof readBalance !== 'function' || typeof sleep !== 'function') return 'inputs-invalid';
  return null;
}

/** could-not-verify with the note not-run and zero counts, for a run that stopped. */
function stopped(checkVersion: number): Live02Result {
  return Object.freeze({
    checkId: 'X402-02',
    checkVersion,
    subCheckId: 'X402-02.balance-race',
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: null,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note: 'not-run',
  });
}

const done = (r: BalanceRaceRun): BalanceRaceRun => Object.freeze({ ...r });

/** Reads the funding, sends both payments together, then waits for the balance to settle. Never throws. */
export async function runBalanceRace(input: BalanceRaceInput): Promise<BalanceRaceRun> {
  let checkVersion = 0;
  let started = false;
  let paid: PayResult[] = [];
  try {
    // Every field read once, into copies the rest of the run uses.
    const fixed: Record<string, unknown> | null = isPlain(input) ? { ...input } : null;
    const part = (key: 'first' | 'second'): PayInput | null => {
      const v = fixed?.[key];
      return isPlain(v) ? ({ ...v } as unknown as PayInput) : null;
    };
    const version = fixed?.checkVersion;
    const label = fixed?.settlementPath;
    const price = fixed?.price;
    const readBalance = fixed?.readBalance;
    const sleep = fixed?.sleep;
    const firstIn = part('first');
    const secondIn = part('second');
    if (
      fixed === null ||
      !isVersion(version) ||
      firstIn === null ||
      secondIn === null ||
      inputsProblem(firstIn, secondIn, price, readBalance, sleep, label) !== null
    ) {
      // Refused before any request: nothing is sent and nothing is spent.
      const result = judgeBalanceRace({
        checkVersion: version,
        settlementPath: label,
        first: null,
        second: null,
        settled: null,
      });
      return done({ result, spent: '0', journaled: false, reason: 'inputs-invalid', settled: null });
    }
    checkVersion = version;
    const unit = BigInt(price as string);
    const read = async () => unitsOf(await (readBalance as () => unknown)());
    const wait = (ms: number) => (sleep as (ms: number) => unknown)(ms);

    // The wallet must hold exactly one price, or nothing is sent.
    const before = await read();
    if (before === null || before !== unit) {
      const result = judgeBalanceRace({
        checkVersion,
        settlementPath: label,
        first: NOT_SENT,
        second: NOT_SENT,
        settled: null,
      });
      return done({ result, spent: '0', journaled: false, reason: 'funding-unclear', settled: null });
    }

    // Both started together: neither waits for the other.
    started = true;
    paid = await Promise.all([payOnce(firstIn), payOnce(secondIn)]);

    // A reading after each pause, up to the deadline. Until the balance drops, keep reading; once it
    // has dropped, the next reading must agree (then stop) or the change is unknown. A failed reading,
    // or a balance above the starting one, ends the wait with nothing known.
    let known = true;
    let dropped: bigint | null = null;
    let confirmed: bigint | null = null;
    for (let i = 0; i < MAX_READINGS; i++) {
      await wait(READING_PAUSE_MS);
      const now = await read();
      if (now === null || now > before) {
        known = false;
        break;
      }
      if (dropped === null) {
        if (now < before) dropped = now;
        continue;
      }
      if (now === dropped) confirmed = now;
      else known = false;
      break;
    }
    // Never dropped by the deadline: nothing settled. Dropped but not confirmed: unknown.
    const settled = !known
      ? null
      : dropped === null
        ? settledCount(before, before, unit)
        : confirmed === null
          ? null
          : settledCount(before, confirmed, unit);

    // pay.ts counts each payment's value as spent, so this reads 2000 for two payments of 1000 even
    // when the wallet, funded for one, could only settle 1000.
    return done({
      result: judgeBalanceRace({
        checkVersion,
        settlementPath: label,
        first: summarisePayment(paid[0] as PayResult),
        second: summarisePayment(paid[1] as PayResult),
        settled,
      }),
      spent: spentOf(paid),
      journaled: paid.every((r) => r.journaled),
      reason: paid.map((r) => r.reason).find((r) => r !== null) ?? null,
      settled,
    });
  } catch {
    // What is known so far is passed on: nothing spent before the payments started; not known if they
    // started and gave no result.
    return done({
      result: stopped(checkVersion),
      spent: !started ? '0' : paid.length === 0 ? null : spentOf(paid),
      journaled: paid.length > 0 && paid.every((r) => r.journaled),
      reason: null,
      settled: null,
    });
  }
}

/** The payments' spent values added up as a decimal string; null if any is not a whole number. */
function spentOf(results: readonly PayResult[]): string | null {
  let total = 0n;
  for (const r of results) {
    if (typeof r.spent !== 'string' || !DECIMAL.test(r.spent)) return null;
    total += BigInt(r.spent);
  }
  return total.toString(10);
}
