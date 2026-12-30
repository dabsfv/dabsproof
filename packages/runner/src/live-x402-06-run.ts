// Runs the facilitator check X402-06 on one route, against a seller pointed at our stand-in
// facilitator. Nothing settles, no money moves, nothing is signed and nothing is journaled: each step is
// one request without payment and one request with an unsigned fake payment (fakePaymentGet), six
// requests in all. The stand-in is driven through a handle the caller passes in ({ setMode,
// requestCount }), so this file names no facilitator package. Order: the stand-in approving everything,
// then answering with an error, then not answering in time; for the last two, whether the stand-in was
// asked is read from its request count before and after. The judges in live-x402-06.ts give the two
// results, by their own rules only; the facilitator-error judge is also given the digest of any content
// served in the always-valid step, so that it can tell that content in a gateway error. The stand-in is
// always set back to approving everything at the end.
//
// RequestBudget cannot say whether it has room without taking it, so the six requests are first counted
// against the caller's budget under the route (each begun and released at once); if any cannot be, the
// run is refused before any request. Each fakePaymentGet then sends on a private budget of two. An
// outage or a stopped run is could-not-verify, never a problem. It never throws. No command calls this yet.
import { RequestBudget } from './budget.js';
import { type FakePaymentGetResult, fakePaymentGet } from './fake-payment-get.js';
import { LIVE_SETTLEMENT_PATHS } from './live-x402-01.js';
import {
  judgeFacilitatorError,
  judgeStandinAlwaysValid,
  type Live06Result,
  type Live06SubCheck,
} from './live-x402-06.js';

/** The stand-in, as the caller passes it: switch its mode for later requests, and read how many it has answered. */
export interface StandinHandle {
  setMode: (mode: 'always-valid' | 'error' | 'timeout') => unknown;
  requestCount: () => number;
}

export interface FacilitatorRunInput {
  target: unknown;
  route: unknown;
  path: unknown;
  budget: unknown;
  ctx: unknown;
  standin: unknown;
  /** The registry entry's version, passed in by the caller. */
  checkVersion: unknown;
  /** The label for the results; nothing settles under it. */
  settlementPath: unknown;
}

export interface FacilitatorRun {
  alwaysValid: Live06Result;
  facilitatorError: Live06Result;
  spent: '0';
  journaled: false;
}

/** Requests per run: three steps of two. */
export const FACILITATOR_RUN_REQUESTS = 6;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isVersion = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isLabel = (v: unknown) => typeof v === 'string' && (LIVE_SETTLEMENT_PATHS as readonly string[]).includes(v);
const isPath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');

const run = (r: Omit<FacilitatorRun, 'spent' | 'journaled'>): FacilitatorRun =>
  Object.freeze({ alwaysValid: r.alwaysValid, facilitatorError: r.facilitatorError, spent: '0', journaled: false });

/** Both results refused as input-invalid, each carrying the version and label only if valid. */
function refused(checkVersion: unknown, settlementPath: unknown): FacilitatorRun {
  return run({
    alwaysValid: judgeStandinAlwaysValid({ checkVersion, settlementPath, fake: null }),
    facilitatorError: judgeFacilitatorError({ checkVersion, settlementPath, error: null, timeout: null }),
  });
}

/** could-not-verify with the note not-run, for a run that stopped. */
function notRun(sub: Live06SubCheck, checkVersion: number): Live06Result {
  return Object.freeze({
    checkId: 'X402-06',
    checkVersion,
    subCheckId: sub,
    outcome: 'could-not-verify',
    verifiedBy: 'run',
    settlementPath: null,
    counts: Object.freeze({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 }),
    note: 'not-run',
  });
}

/** Three steps against the stand-in's three modes; never throws. */
export async function runFacilitatorCheck(input: FacilitatorRunInput): Promise<FacilitatorRun> {
  let handle: StandinHandle | null = null;
  let version = 0;
  try {
    // Every field read once.
    const fixed: Record<string, unknown> | null = isPlain(input) ? { ...input } : null;
    const checkVersion = fixed?.checkVersion;
    const settlementPath = fixed?.settlementPath;
    const sh = isPlain(fixed?.standin) ? { ...(fixed.standin as Record<string, unknown>) } : null;
    const budget = fixed?.budget;
    if (
      fixed === null ||
      !isVersion(checkVersion) ||
      !isLabel(settlementPath) ||
      !isPath(fixed.route) ||
      !isPath(fixed.path) ||
      !isPlain(fixed.target) ||
      sh === null ||
      typeof sh.setMode !== 'function' ||
      typeof sh.requestCount !== 'function' ||
      typeof (budget as { begin?: unknown } | null)?.begin !== 'function'
    ) {
      // Refused before any request: nothing is sent.
      return refused(checkVersion, settlementPath);
    }
    const route = fixed.route as string;
    // The six requests, counted against the caller's budget first; refused before any request if not.
    for (let i = 0; i < FACILITATOR_RUN_REQUESTS; i++) {
      const slot = (budget as RequestBudget).begin(route);
      if (!slot.ok) return refused(checkVersion, settlementPath);
      slot.release();
    }
    version = checkVersion;
    handle = { setMode: sh.setMode as StandinHandle['setMode'], requestCount: sh.requestCount as () => number };
    const h = handle;
    const setMode = (mode: 'always-valid' | 'error' | 'timeout') => {
      const r = h.setMode(mode);
      if (!isPlain(r) || r.ok !== true) throw new Error('mode-not-set');
    };
    const count = () => {
      const n = h.requestCount();
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error('count-unreadable');
      return n;
    };
    const step = (): Promise<FakePaymentGetResult> =>
      fakePaymentGet({
        target: fixed.target,
        budget: new RequestBudget({ requestsPerRoute: 2, burst: 1 }),
        route,
        path: fixed.path,
        ctx: fixed.ctx,
      });
    const asked = async () => {
      const before = count();
      const fake = await step();
      return { fake, standinAsked: count() > before };
    };

    setMode('always-valid');
    const avFake = await step();
    const alwaysValid = judgeStandinAlwaysValid({ checkVersion, settlementPath, fake: avFake });
    // The paid content's digest: only from a 2xx with content in the always-valid step, else null.
    const paidSha256 =
      avFake.status !== null && avFake.status >= 200 && avFake.status <= 299 && avFake.bodyLength !== null
        ? avFake.bodySha256
        : null;
    setMode('error');
    const error = await asked();
    setMode('timeout');
    const timeout = await asked();
    const facilitatorError = judgeFacilitatorError({ checkVersion, settlementPath, error, timeout, paidSha256 });
    return run({ alwaysValid, facilitatorError });
  } catch {
    // Not expected: every step above returns a value. Neither result is known.
    return run({
      alwaysValid: notRun('X402-06.standin-always-valid', version),
      facilitatorError: notRun('X402-06.facilitator-error', version),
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
