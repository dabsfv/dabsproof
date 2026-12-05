// The live check entries for X402-01 to X402-04, built in one place so that the report fork test and the
// live script share them. It gives back the entries for runLiveChecks, each pairing a run with its own
// converter, in the order the report fork test has always used: X402-01 (burst, then late replay),
// X402-02 (the balance race), X402-03 (query variants, then cross route) and X402-04 (cache). X402-06 is
// not here: it needs a stand-in and a second seller start, which stay with the caller.
//
// It sends nothing itself and starts nothing until runLiveChecks calls an entry's start. It reads no
// environment, no home folder and no command line, and holds no secret: each payment gets the buyer's
// folder and address as given, and the payment step does the rest. Every payment gets its own journal
// (opened by the caller before the run, one per name in LIVE_PAYMENT_NAMES), its own paid budget of one
// request, and attempt 0. The caller gives the per-signature cap and the per-run cap.
//
// One running total of what was spent is kept across the whole run and given to every payment as
// spentSoFar, so the per-run cap is added up across checks, not per check. Payments made together or
// prepared together (X402-02's two, and X402-03's three of one kind) count the earlier ones at one price
// each. If a run's spent value is not a whole number, nothing more is known, and every later payment is
// given spentSoFar equal to the per-run cap, so it is refused before anything is signed.
//
// A check in the leave-out list sends nothing and uses no journal: its entry gives leftOutResults instead,
// one could-not-verify row per live sub-check, with the note left-out. buildLiveEntries never throws: a
// refusal is one fixed code.
import { createRunContext, LIVE_SETTLEMENT_LABELS, type LiveCheckResult, LiveCheckResultSchema } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { RequestBudget } from './budget.js';
import { fromBalanceRaceRun, fromCacheRun, fromCrossRouteRun, fromQueryRun, fromReplayRun } from './live-report.js';
import type { ConvertedRun, LiveRunEntry, LiveRunPair } from './live-run-all.js';
import { runBurst, runLateReplay } from './live-x402-01-run.js';
import { runBalanceRace } from './live-x402-02-run.js';
import { runCrossRouteCheck } from './live-x402-03-cross-run.js';
import { runQueryCheck } from './live-x402-03-run.js';
import { runCacheCheck } from './live-x402-04-run.js';

/** The checks the builder gives entries for, in run order. */
export const LIVE_ENTRY_CHECKS = ['X402-01', 'X402-02', 'X402-03', 'X402-04'] as const;
export type LiveEntryCheck = (typeof LIVE_ENTRY_CHECKS)[number];

/** One fixed name per payment: each has its own journal, and its run id is made from it by the caller. */
export const LIVE_PAYMENT_NAMES = [
  'x402-01-burst',
  'x402-01-late',
  'x402-02-first',
  'x402-02-second',
  'x402-03-baseline',
  'x402-03-control',
  'x402-03-variant',
  'x402-03-cross-baseline',
  'x402-03-cross-control',
  'x402-03-cross-cross',
  'x402-04-cache',
] as const;
export type LivePaymentName = (typeof LIVE_PAYMENT_NAMES)[number];

/** The note code a left-out check's rows carry; core has it too (a test keeps the two in step). */
export type LeftOutNote = 'left-out';

const PAYMENTS_OF: Readonly<Record<LiveEntryCheck, readonly LivePaymentName[]>> = {
  'X402-01': ['x402-01-burst', 'x402-01-late'],
  'X402-02': ['x402-02-first', 'x402-02-second'],
  'X402-03': [
    'x402-03-baseline',
    'x402-03-control',
    'x402-03-variant',
    'x402-03-cross-baseline',
    'x402-03-cross-control',
    'x402-03-cross-cross',
  ],
  'X402-04': ['x402-04-cache'],
};

/** One payment's input, as the run modules take it. */
type PaymentInput = Parameters<typeof runBalanceRace>[0]['first'];

/** The run functions; a test may give its own, which then send nothing. */
export interface LiveRunners {
  runBurst: typeof runBurst;
  runLateReplay: typeof runLateReplay;
  runBalanceRace: typeof runBalanceRace;
  runQueryCheck: typeof runQueryCheck;
  runCrossRouteCheck: typeof runCrossRouteCheck;
  runCacheCheck: typeof runCacheCheck;
}
const RUNNERS: LiveRunners = {
  runBurst,
  runLateReplay,
  runBalanceRace,
  runQueryCheck,
  runCrossRouteCheck,
  runCacheCheck,
};

export interface LiveBuyer {
  /** The folder the buyer's wallet folder lives under, as given; the payment step checks it. */
  home: string;
  /** The buyer's address, as given; the payment step checks it against the wallet. */
  payer: string;
}

export interface LiveEntriesInput {
  /** The seller, as every payment is given it; the payment step checks it. */
  target: unknown;
  /** The paid route, a path with no query; X402-03's query variants add ?a=1 and ?a=2 to it. */
  route: string;
  /** The other paid route, for X402-03's cross-route run. */
  crossRoute: string;
  /** The one address payments may go to. */
  payee: string;
  /** Addresses a payment must never go to. */
  excluded?: readonly string[];
  /** Pays for X402-01, X402-03 and X402-04. */
  buyer: LiveBuyer;
  /** Pays for X402-02: a wallet that can pay for only one; needed unless X402-02 is left out. */
  raceBuyer?: LiveBuyer | null;
  /** Reads the race buyer's balance; needed unless X402-02 is left out. */
  readBalance?: (() => Promise<bigint | null>) | null;
  sleep: (ms: number) => Promise<unknown>;
  /** One payment's price in base units, a decimal string. */
  price: string;
  /** Base units, decimal strings: price <= perSignatureCap <= perRunCap. */
  perSignatureCap: string;
  perRunCap: string;
  /** The settlement label the caller declares for every run. */
  label: string;
  /** One open journal per payment name, for every check that is not left out. */
  journals: Partial<Record<LivePaymentName, PaymentInput['journal']>>;
  clock: () => number;
  random: (n: number) => Uint8Array;
  /** Checks to leave out: each gives left-out rows and sends nothing. */
  leaveOut?: readonly string[];
  runners?: Partial<LiveRunners>;
}

export type LiveEntriesCode =
  | 'input-invalid'
  | 'label-invalid'
  | 'leave-out-invalid'
  | 'route-invalid'
  | 'payee-invalid'
  | 'buyer-invalid'
  | 'price-invalid'
  | 'caps-invalid'
  | 'race-inputs-missing'
  | 'journals-missing'
  | 'registry-entry-missing';

export type LiveEntriesResult = { ok: true; entries: readonly LiveRunEntry[] } | { ok: false; code: LiveEntriesCode };

const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
const ROUTE = /^\/[^?#\s]*$/;
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isLabel = (v: unknown): v is string =>
  typeof v === 'string' && (LIVE_SETTLEMENT_LABELS as readonly string[]).includes(v);
const isBuyer = (v: unknown): v is LiveBuyer => isPlain(v) && isText(v.home) && isText(v.payer);
const isJournal = (v: unknown): v is PaymentInput['journal'] => isPlain(v) && typeof v.append === 'function';
const no = (code: LiveEntriesCode): LiveEntriesResult => ({ ok: false, code });

/** The registry entry, if it is one the report can show live results for. */
function liveEntry(checkId: unknown) {
  const e = typeof checkId === 'string' ? getCheck(checkId) : undefined;
  return e && (e.status === 'active' || e.status === 'experimental') ? e : null;
}

/**
 * One could-not-verify row per live sub-check of the check, from the registry, with its current version,
 * every count 0, the note left-out and the declared label. A row that fails core's schema goes to rejects
 * as it was made; an unknown check gives one reject. Never throws.
 */
export function leftOutResults(checkId: unknown, label: unknown): ConvertedRun {
  const done = (results: LiveCheckResult[], rejects: unknown[]): ConvertedRun =>
    Object.freeze({ results: Object.freeze(results), rejects: Object.freeze(rejects) });
  try {
    const entry = liveEntry(checkId);
    if (entry === null) return done([], [Object.freeze({ checkId: null, stage: 'left-out' })]);
    const results: LiveCheckResult[] = [];
    const rejects: unknown[] = [];
    for (const sub of entry.subChecks) {
      if (sub.kind === 'static') continue;
      const row = {
        checkId: entry.id,
        checkVersion: entry.version,
        subCheckId: sub.id,
        outcome: 'could-not-verify',
        verifiedBy: 'run',
        settlementPath: label,
        counts: { copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 },
        note: 'left-out' satisfies LeftOutNote,
      };
      const parsed = LiveCheckResultSchema.safeParse(row);
      if (parsed.success) results.push(Object.freeze({ ...parsed.data, counts: Object.freeze(parsed.data.counts) }));
      else rejects.push(Object.freeze(row));
    }
    if (results.length === 0 && rejects.length === 0)
      rejects.push(Object.freeze({ checkId: entry.id, stage: 'left-out' }));
    return done(results, rejects);
  } catch {
    return done([], [Object.freeze({ checkId: null, stage: 'left-out' })]);
  }
}

/** The entries for X402-01 to X402-04, or one fixed code. Never throws. */
export function buildLiveEntries(input: unknown): LiveEntriesResult {
  try {
    if (!isPlain(input)) return no('input-invalid');
    const i = input as Partial<LiveEntriesInput> & Record<string, unknown>;
    if (!isLabel(i.label)) return no('label-invalid');
    const label = i.label;

    const leaveOutGiven = i.leaveOut === undefined ? [] : i.leaveOut;
    if (!Array.isArray(leaveOutGiven)) return no('leave-out-invalid');
    const leaveOut = new Set<string>();
    for (const c of [...leaveOutGiven]) {
      if (!(LIVE_ENTRY_CHECKS as readonly unknown[]).includes(c)) return no('leave-out-invalid');
      leaveOut.add(c as string);
    }
    const runs = (c: LiveEntryCheck) => !leaveOut.has(c);

    if (typeof i.route !== 'string' || !ROUTE.test(i.route)) return no('route-invalid');
    if (typeof i.crossRoute !== 'string' || !ROUTE.test(i.crossRoute) || i.crossRoute === i.route) {
      return no('route-invalid');
    }
    const route = i.route;
    const crossRoute = i.crossRoute;
    if (!isText(i.payee)) return no('payee-invalid');
    const payee = i.payee;
    const excludedGiven = i.excluded === undefined ? [] : i.excluded;
    if (!Array.isArray(excludedGiven) || !excludedGiven.every(isText)) return no('payee-invalid');
    const excluded = [...excludedGiven] as string[];

    if (!isBuyer(i.buyer)) return no('buyer-invalid');
    const buyer = { home: i.buyer.home, payer: i.buyer.payer };

    if (typeof i.price !== 'string' || !DECIMAL.test(i.price) || BigInt(i.price) === 0n) return no('price-invalid');
    const caps = [i.perSignatureCap, i.perRunCap];
    if (!caps.every((c) => typeof c === 'string' && DECIMAL.test(c))) return no('caps-invalid');
    const price = BigInt(i.price);
    const perSignatureCap = i.perSignatureCap as string;
    const perRunCap = i.perRunCap as string;
    if (price > BigInt(perSignatureCap) || BigInt(perSignatureCap) > BigInt(perRunCap)) return no('caps-invalid');

    if (typeof i.clock !== 'function' || typeof i.random !== 'function' || typeof i.sleep !== 'function') {
      return no('input-invalid');
    }
    const { clock, random, sleep } = i as LiveEntriesInput;

    let raceBuyer: LiveBuyer | null = null;
    let readBalance: (() => Promise<bigint | null>) | null = null;
    if (runs('X402-02')) {
      if (!isBuyer(i.raceBuyer) || typeof i.readBalance !== 'function') return no('race-inputs-missing');
      raceBuyer = { home: i.raceBuyer.home, payer: i.raceBuyer.payer };
      readBalance = i.readBalance;
    }

    if (!isPlain(i.journals)) return no('journals-missing');
    const journals: Partial<Record<LivePaymentName, PaymentInput['journal']>> = {};
    for (const c of LIVE_ENTRY_CHECKS) {
      if (!runs(c)) continue;
      for (const name of PAYMENTS_OF[c]) {
        const j = (i.journals as Record<string, unknown>)[name];
        if (!isJournal(j)) return no('journals-missing');
        journals[name] = j;
      }
    }

    const runnersGiven = i.runners === undefined ? {} : i.runners;
    if (!isPlain(runnersGiven)) return no('input-invalid');
    for (const [k, v] of Object.entries(runnersGiven)) {
      if (!(k in RUNNERS) || typeof v !== 'function') return no('input-invalid');
    }
    const r: LiveRunners = { ...RUNNERS, ...(runnersGiven as Partial<LiveRunners>) };

    const versions: Partial<Record<LiveEntryCheck, number>> = {};
    for (const c of LIVE_ENTRY_CHECKS) {
      const e = liveEntry(c);
      if (e === null || !Number.isInteger(e.version) || e.version < 1) return no('registry-entry-missing');
      versions[c] = e.version;
    }

    // The running total of what was spent, across every check of this run.
    let spent = 0n;
    let known = true;
    const spentSoFar = (earlier: number): string => (known ? String(spent + price * BigInt(earlier)) : perRunCap);
    const add = (v: unknown) => {
      if (typeof v === 'string' && DECIMAL.test(v)) spent += BigInt(v);
      else known = false;
    };

    const payment = (
      name: LivePaymentName,
      who: LiveBuyer,
      budget: RequestBudget,
      ctx: PaymentInput['ctx'],
      path: string,
      earlier: number,
    ): PaymentInput => ({
      target: i.target,
      route,
      path,
      payer: who.payer,
      policy: { payees: [payee], perSignatureCap, perRunCap, spentSoFar: spentSoFar(earlier), excluded: [...excluded] },
      home: who.home,
      journal: journals[name] as PaymentInput['journal'],
      att: 0,
      clock,
      random,
      budget,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx,
      settlementPath: label,
    });

    const leftOut = (c: LiveEntryCheck): LiveRunPair => {
      const rows = leftOutResults(c, label);
      return { run: rows, convert: () => rows };
    };

    const starts: Record<LiveEntryCheck, LiveRunEntry['start']> = {
      'X402-01': async ({ budget }) => {
        const checkVersion = versions['X402-01'];
        const burst = await r.runBurst({
          ...payment('x402-01-burst', buyer, budget, createRunContext(), route, 0),
          checkVersion,
        });
        add(burst.spent);
        const late = await r.runLateReplay({
          ...payment('x402-01-late', buyer, budget, createRunContext(), route, 0),
          checkVersion,
        });
        add(late.spent);
        return [
          { run: burst, convert: fromReplayRun },
          { run: late, convert: fromReplayRun },
        ];
      },
      'X402-02': async ({ budget }) => {
        const ctx = createRunContext();
        const who = raceBuyer as LiveBuyer;
        const race = await r.runBalanceRace({
          first: payment('x402-02-first', who, budget, ctx, route, 0),
          second: payment('x402-02-second', who, budget, ctx, route, 0),
          price: String(price),
          readBalance,
          sleep,
          checkVersion: versions['X402-02'],
          settlementPath: label,
        });
        add(race.spent);
        return { run: race, convert: fromBalanceRaceRun };
      },
      'X402-03': async ({ budget }) => {
        const checkVersion = versions['X402-03'];
        const pathA = `${route}?a=1`;
        const q = createRunContext();
        const query = await r.runQueryCheck({
          baseline: payment('x402-03-baseline', buyer, budget, q, pathA, 0),
          control: payment('x402-03-control', buyer, budget, q, pathA, 1),
          variant: payment('x402-03-variant', buyer, budget, q, pathA, 2),
          variantPath: `${route}?a=2`,
          checkVersion,
        });
        add(query.spent);
        const c = createRunContext();
        const cross = await r.runCrossRouteCheck({
          baseline: payment('x402-03-cross-baseline', buyer, budget, c, route, 0),
          control: payment('x402-03-cross-control', buyer, budget, c, route, 1),
          cross: payment('x402-03-cross-cross', buyer, budget, c, route, 2),
          crossRoute,
          crossPath: crossRoute,
          checkVersion,
          settlementPath: label,
        });
        add(cross.spent);
        return [
          { run: query, convert: fromQueryRun },
          { run: cross, convert: fromCrossRouteRun },
        ];
      },
      'X402-04': async ({ budget }) => {
        const cache = await r.runCacheCheck({
          ...payment('x402-04-cache', buyer, budget, createRunContext(), route, 0),
          checkVersion: versions['X402-04'],
        });
        add(cache.spent);
        return { run: cache, convert: fromCacheRun };
      },
    };

    const entries: LiveRunEntry[] = LIVE_ENTRY_CHECKS.map((c) => ({
      checkId: c,
      declaredLabel: label,
      start: runs(c) ? starts[c] : async () => leftOut(c),
    }));
    return { ok: true, entries: Object.freeze(entries) };
  } catch {
    return no('input-invalid');
  }
}
