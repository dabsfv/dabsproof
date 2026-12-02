// Runs the settlement check X402-02.balance-race on one paid route. The buyer's wallet must hold exactly
// one price when the run starts; the balance is read through a function the caller passes in, so this
// file has no chain code of its own. If the starting balance is not exactly one price, or cannot be
// read, nothing is sent. Otherwise two separate payments, each with its own paid budget, journal and
// attempt, are started together through payOnce, so neither waits for the other; they share the
// caller's route budget, so its burst limit covers both. Then the balance is read again until two
// readings in a row agree, with a fixed pause between readings (through the caller's sleep function,
// so this file keeps no clock), up to a fixed number of readings. The number of payments the chain
// settled is the fall in the balance divided by the price, only if that is exact and 0 or 1; anything
// else is unknown, and the judge then says balance-unclear.
//
// From each payment this keeps only whether it was sent, its status, and its reply's digest and
// length through replyFacts; it reads no reply content and no receipt of its own. The judge in
// live-x402-02.ts gives the result by its own rules. An outage or a stopped run is could-not-verify,
// never a problem. It never throws. Nothing calls this yet.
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
}

/** The pause between balance readings, and the most readings taken after the payments. */
export const READING_PAUSE_MS = 500;
export const MAX_READINGS = 20;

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
      return done({ result, spent: '0', journaled: false, reason: 'inputs-invalid' });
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
      return done({ result, spent: '0', journaled: false, reason: 'funding-unclear' });
    }

    // Both started together: neither waits for the other.
    started = true;
    paid = await Promise.all([payOnce(firstIn), payOnce(secondIn)]);

    // Read until two readings in a row agree; an unreadable reading ends the wait with nothing known.
    let after: bigint | null = null;
    let last = await read();
    for (let i = 1; i < MAX_READINGS && last !== null; i++) {
      await wait(READING_PAUSE_MS);
      const next = await read();
      if (next !== null && next === last) {
        after = next;
        break;
      }
      last = next;
    }

    // pay.ts counts each payment's value as spent, so this reads 2000 for two payments of 1000 even
    // when the wallet, funded for one, could only settle 1000.
    return done({
      result: judgeBalanceRace({
        checkVersion,
        settlementPath: label,
        first: summarisePayment(paid[0] as PayResult),
        second: summarisePayment(paid[1] as PayResult),
        settled: settledCount(before, after, unit),
      }),
      spent: spentOf(paid),
      journaled: paid.every((r) => r.journaled),
      reason: paid.map((r) => r.reason).find((r) => r !== null) ?? null,
    });
  } catch {
    // What is known so far is passed on: nothing spent before the payments started; not known if they
    // started and gave no result.
    return done({
      result: stopped(checkVersion),
      spent: !started ? '0' : paid.length === 0 ? null : spentOf(paid),
      journaled: paid.length > 0 && paid.every((r) => r.journaled),
      reason: null,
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
