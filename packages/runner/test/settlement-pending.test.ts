// A pending settlement is not a result. Each judge that takes the payment step's results gives
// could-not-verify with the note settlement-pending for a pending payment, so a pending payment is never
// the basis of a problem or a pass. Where a judge compares several copies of one payment (X402-01), a
// problem proven by the copies that are not pending still stands, and in X402-09 a pending ordinary
// payment never hides a success receipt on the lower payment; everywhere else pending comes first, and since
// version 4 of X402-09 a served bad payment is a problem only beside a paid ordinary one. Without the
// flag, each judge gives what it gave before, and a flag that is not exactly true is input of the wrong
// shape. The run modules pass the flag on only when true. All inputs are invented; nothing is sent.
import { LIVE_NOTE_CODES, LIVE_NOTE_TEXT, LiveCheckResultSchema } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { type CopySummary, judgeBurst, judgeLateReplay } from '../src/live-x402-01.js';
import { summariseCopies } from '../src/live-x402-01-run.js';
import { judgeBalanceRace, type RacePayment } from '../src/live-x402-02.js';
import { summarisePayment } from '../src/live-x402-02-run.js';
import { judgeQueryVariant, type PaidCopySummary, type VariantSummary } from '../src/live-x402-03.js';
import { type CrossSummary, judgeCrossRoute } from '../src/live-x402-03-cross.js';
import { summariseCross, summarisePaid as summarisePaidCross } from '../src/live-x402-03-cross-run.js';
import { summarisePaid as summarisePaid03, summariseVariant } from '../src/live-x402-03-run.js';
import { judgePaidHeaders, judgeUnpaidAfterPaid, type PaidSummary, type UnpaidSummary } from '../src/live-x402-04.js';
import { summarisePaid as summarisePaid04 } from '../src/live-x402-04-run.js';
import {
  type BadPaymentFacts,
  judgeInvalidSignature,
  judgeOwnTerms,
  type UnderpaymentFacts,
  underpaymentGotSuccess,
  underpaymentRefusedCleanly,
  WORKING_PAYMENT,
} from '../src/live-x402-09.js';
import { closingOf, underpaymentFacts } from '../src/live-x402-09-own-run.js';
import { workingOf } from '../src/live-x402-09-run.js';
import type { CopyResult, PayResult, ReplayResult } from '../src/pay.js';

const BASE = { checkVersion: 1, settlementPath: 'local-facilitator' };
const PENDING = { outcome: 'could-not-verify', note: 'settlement-pending' };
const verdict = (r: { outcome: string; note: string | null }) => ({ outcome: r.outcome, note: r.note });

const copy = (o: Partial<CopySummary> = {}): CopySummary => ({
  wave: 'first',
  sent: true,
  code: null,
  status: 402,
  paid: false,
  ...o,
});
const delivered = (o: Partial<CopySummary> = {}) => copy({ status: 200, paid: true, ...o });
const refused = (n: number) => Array.from({ length: n }, () => copy());
/** A copy whose receipt said its settlement was pending: never paid, whatever its status. */
const pendingCopy = (o: Partial<CopySummary> = {}) =>
  copy({ status: 200, code: 'settlement-pending', pending: true, ...o });

const race = (o: Partial<RacePayment> = {}): RacePayment => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const SERVED = { status: 200, bodySha256: 'digest-p', bodyLength: 31 };
/** The reply to a paid ordinary payment in X402-09, with the same body as SERVED. */
const PAID_REPLY = { bodySha256: 'digest-p', bodyLength: 31 };

const paid03 = (o: Partial<PaidCopySummary> = {}): PaidCopySummary => ({
  paid: true,
  status: 200,
  bodySha256: 'digest-a',
  bodyLength: 31,
  ...o,
});
const variant = (o: Partial<VariantSummary> = {}): VariantSummary => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const cross = (o: Partial<CrossSummary> = {}): CrossSummary => ({
  sent: true,
  status: 402,
  paid: false,
  bodySha256: 'digest-r',
  bodyLength: 2,
  ...o,
});
const paid04 = (o: Partial<PaidSummary> = {}): PaidSummary => ({
  paid: true,
  status: 200,
  cacheControl: 'private, no-store',
  bodySha256: 'digest-a',
  bodyLength: 31,
  ...o,
});
const unpaid04 = (o: Partial<UnpaidSummary> = {}): UnpaidSummary => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-b',
  bodyLength: 2,
  ...o,
});
const bad = (o: Partial<BadPaymentFacts> = {}): BadPaymentFacts => ({
  unpaidSent: true,
  unpaidStatus: 402,
  sent: true,
  status: 402,
  bodySha256: 'digest-a',
  bodyLength: 2,
  ...o,
});
const under = (o: Partial<UnderpaymentFacts> = {}): UnderpaymentFacts => ({
  sent: true,
  status: 402,
  bodySha256: 'digest-a',
  bodyLength: 2,
  ...o,
});

type Judge = (pending: unknown) => { outcome: string; note: string | null };
type Verdict = { outcome: string; note: string | null };
/**
 * Each judge, given a case that is a problem without the flag and a case that is a pass without it.
 * pending is put on the payment the case names: undefined leaves the field out. problemPending is what
 * the problem case gives with the flag: settlement-pending unless the problem is proven without the
 * pending copy (X402-01.burst, whose pending copy is an extra one).
 */
const PROBLEM: Verdict = { outcome: 'found-a-problem', note: null };
const JUDGES: { name: string; problem: Judge; pass: Judge; problemPending?: Verdict }[] = [
  {
    name: 'X402-01.burst',
    problemPending: PROBLEM,
    problem: (p) =>
      judgeBurst({
        ...BASE,
        copies: [
          delivered(),
          delivered(),
          ...refused(7),
          p === undefined ? copy() : pendingCopy({ pending: p as true }),
        ],
      }),
    pass: (p) =>
      judgeBurst({
        ...BASE,
        copies: [delivered(), ...refused(8), p === undefined ? copy() : pendingCopy({ pending: p as true })],
      }),
  },
  {
    name: 'X402-01.late-replay',
    problem: (p) =>
      judgeLateReplay({
        ...BASE,
        copies: [delivered(), copy({ wave: 'later', status: 200, ...(p === undefined ? {} : { pending: p as true }) })],
      }),
    pass: (p) =>
      judgeLateReplay({
        ...BASE,
        copies: [delivered(p === undefined ? {} : { pending: p as true }), copy({ wave: 'later' })],
      }),
  },
  {
    name: 'X402-02.balance-race',
    problem: (p) =>
      judgeBalanceRace({
        ...BASE,
        first: race(SERVED),
        second: race({ ...SERVED, ...(p === undefined ? {} : { pending: p as true }) }),
        settled: 1,
      }),
    pass: (p) =>
      judgeBalanceRace({
        ...BASE,
        first: race({ ...SERVED, ...(p === undefined ? {} : { pending: p as true }) }),
        second: race(),
        settled: 1,
      }),
  },
  {
    name: 'X402-03.query-variants',
    problem: (p) =>
      judgeQueryVariant({
        ...BASE,
        baseline: paid03(p === undefined ? {} : { pending: p as true }),
        control: paid03(),
        variant: variant({ status: 200, bodySha256: 'digest-v', bodyLength: 31 }),
      }),
    pass: (p) =>
      judgeQueryVariant({
        ...BASE,
        baseline: paid03(),
        control: paid03(p === undefined ? {} : { pending: p as true }),
        variant: variant(),
      }),
  },
  {
    name: 'X402-03.cross-route',
    problem: (p) =>
      judgeCrossRoute({
        ...BASE,
        baseline: paid03(),
        control: paid03(),
        cross: cross({
          status: 200,
          paid: true,
          bodySha256: 'digest-x',
          bodyLength: 33,
          ...(p === undefined ? {} : { pending: p as true }),
        }),
      }),
    pass: (p) =>
      judgeCrossRoute({
        ...BASE,
        baseline: paid03(p === undefined ? {} : { pending: p as true }),
        control: paid03(),
        cross: cross(),
      }),
  },
  {
    name: 'X402-04.paid-headers',
    problem: (p) =>
      judgePaidHeaders({
        ...BASE,
        paid: paid04({ cacheControl: 'public, max-age=60', ...(p === undefined ? {} : { pending: p as true }) }),
      }),
    pass: (p) => judgePaidHeaders({ ...BASE, paid: paid04(p === undefined ? {} : { pending: p as true }) }),
  },
  {
    name: 'X402-04.unpaid-after-paid',
    problem: (p) =>
      judgeUnpaidAfterPaid({
        ...BASE,
        paid: paid04(p === undefined ? {} : { pending: p as true }),
        unpaid: unpaid04({ status: 200, bodySha256: 'digest-a', bodyLength: 31 }),
      }),
    pass: (p) =>
      judgeUnpaidAfterPaid({
        ...BASE,
        paid: paid04(p === undefined ? {} : { pending: p as true }),
        unpaid: unpaid04(),
      }),
  },
  {
    name: 'X402-09.own-terms',
    problem: (p) =>
      judgeOwnTerms({
        ...BASE,
        under: under({ ...SERVED, ...(p === undefined ? {} : { pending: p as true }) }),
        working: 'paid',
        paidReply: PAID_REPLY,
      }),
    pass: (p) =>
      judgeOwnTerms({ ...BASE, under: under(p === undefined ? {} : { pending: p as true }), working: 'paid' }),
  },
];

describe('a pending payment is never a pass, and gives settlement-pending unless a problem is proven without it', () => {
  it.each(JUDGES)(
    '$name: a problem and a pass without the flag; with it, never a pass',
    ({ problem, pass, problemPending }) => {
      expect(verdict(problem(undefined))).toEqual(PROBLEM);
      expect(verdict(pass(undefined))).toEqual({ outcome: 'found-no-problem', note: null });
      expect(verdict(problem(true))).toEqual(problemPending ?? PENDING);
      expect(verdict(pass(true))).toEqual(PENDING);
    },
  );

  it.each(JUDGES)('$name: a flag that is not exactly true is input of the wrong shape', ({ problem, pass }) => {
    for (const p of [false, 'true', 1, null]) {
      expect(verdict(problem(p)), String(p)).toEqual({ outcome: 'could-not-verify', note: 'input-invalid' });
      expect(verdict(pass(p)), String(p)).toEqual({ outcome: 'could-not-verify', note: 'input-invalid' });
    }
  });

  it('X402-09.invalid-signature: a served bad payment is a problem beside a paid ordinary one, and settlement-pending beside a pending one', () => {
    const judge = (b: BadPaymentFacts, working: string) =>
      verdict(judgeInvalidSignature({ ...BASE, bad: b, working, paidReply: working === 'paid' ? PAID_REPLY : null }));
    const served = bad({ status: 200, bodySha256: 'digest-p', bodyLength: 31 });
    expect(judge(bad(), 'paid')).toEqual({ outcome: 'found-no-problem', note: null });
    expect(judge(served, 'paid')).toEqual(PROBLEM);
    expect(judge(served, 'pending')).toEqual(PENDING);
    // A refused or unclear bad payment with a pending ordinary payment is settlement-pending.
    expect(judge(bad(), 'pending')).toEqual(PENDING);
    expect(judge(bad({ status: 402, unavailable: true }), 'pending')).toEqual(PENDING);
    expect(judge(bad({ status: 503 }), 'pending')).toEqual(PENDING);
    expect(judge(bad({ sent: false, status: null }), 'pending')).toEqual(PENDING);
  });

  it('X402-09.own-terms: a pending ordinary payment never hides a success receipt on the lower payment', () => {
    expect(WORKING_PAYMENT).toEqual(['paid', 'not-paid', 'not-made', 'pending']);
    const judge = (u: UnderpaymentFacts, working: string) => verdict(judgeOwnTerms({ ...BASE, under: u, working }));
    const served = under({ status: 200, bodySha256: 'digest-p', bodyLength: 31 });
    expect(judge({ ...served, receipt: true, settled: true }, 'pending')).toEqual(PROBLEM);
    // A success receipt that fails the ordinary payment's tests counts no more than none.
    expect(judge({ ...served, receipt: true }, 'pending')).toEqual(PENDING);
    // Served with no receipt: only a paid ordinary payment could show that it was the paid content.
    expect(judge(served, 'pending')).toEqual(PENDING);
    expect(judge(under(), 'pending')).toEqual(PENDING);
    expect(judge(under({ status: 402, unavailable: true }), 'pending')).toEqual(PENDING);
    expect(judge(under({ status: 503 }), 'pending')).toEqual(PENDING);
  });

  it('X402-09.own-terms: a pending lower payment is settlement-pending first, even with a 2xx', () => {
    const judge = (u: UnderpaymentFacts, working: string) => verdict(judgeOwnTerms({ ...BASE, under: u, working }));
    const servedPending = under({ status: 200, bodySha256: 'digest-p', bodyLength: 31, pending: true });
    for (const working of ['paid', 'not-paid', 'not-made', 'pending']) {
      expect(judge(servedPending, working), working).toEqual(PENDING);
      expect(judge({ ...servedPending, receipt: true, settled: true }, working), working).toEqual(PENDING);
      expect(judge(under({ pending: true }), working), working).toEqual(PENDING);
    }
  });

  it('a pending lower payment is never refused cleanly or a success, so no ordinary payment is made after it alone', () => {
    expect(underpaymentRefusedCleanly(under())).toBe(true);
    expect(underpaymentRefusedCleanly(under({ pending: true }))).toBe(false);
    expect(underpaymentGotSuccess(under(SERVED))).toBe(true);
    expect(underpaymentGotSuccess(under({ ...SERVED, pending: true }))).toBe(false);
  });

  it('every settlement-pending result fits core’s result schema, and the note has its fixed sentence', () => {
    expect(LIVE_NOTE_CODES.includes('settlement-pending')).toBe(true);
    expect(LIVE_NOTE_TEXT['settlement-pending']).toBe(
      "The payment service said a payment's settlement was still pending, so it was not counted as paid or refused. This is not a finding about your service.",
    );
    for (const j of JUDGES) {
      for (const r of [j.problem(true), j.pass(true)]) {
        expect(LiveCheckResultSchema.safeParse(r).success, j.name).toBe(true);
      }
    }
    for (const outcome of ['found-a-problem', 'found-no-problem', 'not-applicable']) {
      const r = { ...(JUDGES[0]?.pass(true) as object), outcome };
      expect(LiveCheckResultSchema.safeParse(r).success, outcome).toBe(false);
    }
  });
});

describe('several copies of one payment (X402-01): a pending copy is neither a delivery nor a refusal', () => {
  const burst = (copies: CopySummary[]) => judgeBurst({ ...BASE, copies });
  const late = (copies: CopySummary[]) => judgeLateReplay({ ...BASE, copies });
  const laterCopy = (o: Partial<CopySummary> = {}) => copy({ wave: 'later', ...o });

  it('burst: a pending copy and two deliveries by other copies is a problem', () => {
    expect(verdict(burst([pendingCopy(), delivered(), delivered(), ...refused(7)]))).toEqual(PROBLEM);
    // The order of the copies makes no difference.
    expect(verdict(burst([delivered(), ...refused(7), delivered(), pendingCopy()]))).toEqual(PROBLEM);
  });

  it('burst: a pending copy and one delivery is settlement-pending, not a pass', () => {
    expect(verdict(burst([pendingCopy(), delivered(), ...refused(8)]))).toEqual(PENDING);
    // Without the pending copy the same delivery and refusals pass.
    expect(verdict(burst([copy(), delivered(), ...refused(8)]))).toEqual({ outcome: 'found-no-problem', note: null });
  });

  it('burst: pending copies only, or with refusals only, is settlement-pending', () => {
    expect(verdict(burst([pendingCopy()]))).toEqual(PENDING);
    expect(verdict(burst([pendingCopy(), pendingCopy({ status: 402 })]))).toEqual(PENDING);
    expect(verdict(burst([pendingCopy(), ...refused(9)]))).toEqual(PENDING);
  });

  it('burst: a pending copy is counted as unclear, never as delivered or refused, whatever its status', () => {
    const r = burst([pendingCopy(), pendingCopy({ status: 402 }), delivered(), ...refused(7)]);
    expect(r.counts).toEqual({ copies: 10, sent: 10, delivered: 1, refused: 7, unclear: 2 });
  });

  it('late-replay: a paid first copy and a 2xx to a later copy that is not pending is a problem, beside a pending one', () => {
    expect(verdict(late([delivered(), laterCopy({ status: 200, pending: true }), laterCopy({ status: 200 })]))).toEqual(
      PROBLEM,
    );
  });

  it('late-replay: a pending first copy is never the paid copy, so a 2xx later is settlement-pending', () => {
    expect(verdict(late([delivered({ pending: true }), laterCopy({ status: 200 })]))).toEqual(PENDING);
    expect(verdict(late([delivered(), laterCopy({ status: 200, pending: true })]))).toEqual(PENDING);
    expect(verdict(late([delivered(), laterCopy({ pending: true })]))).toEqual(PENDING);
  });

  it('late-replay: a pending copy only is settlement-pending', () => {
    expect(verdict(late([pendingCopy()]))).toEqual(PENDING);
    expect(verdict(late([pendingCopy(), laterCopy({ pending: true })]))).toEqual(PENDING);
  });
});

describe('the run modules pass the flag on only when true', () => {
  const ok = (o: Record<string, unknown>) =>
    ({
      ok: true,
      outcome: 'could-not-verify',
      status: 200,
      reason: null,
      paidRecord: null,
      ...o,
    }) as unknown as PayResult;
  const copyResult = (o: Record<string, unknown>) =>
    ({ wave: 'first', sent: true, code: null, status: 200, paid: false, record: null, ...o }) as unknown as CopyResult;
  const replay = (c: CopyResult) => ({ ok: true, copies: [c] }) as unknown as ReplayResult;

  it('the summaries of a pending payment or copy carry pending: true', () => {
    const p = ok({ pending: true });
    for (const s of [summarisePayment(p), summarisePaid03(p), summarisePaidCross(p), summarisePaid04(p)]) {
      expect(s).toMatchObject({ pending: true });
    }
    expect(underpaymentFacts(p)).toMatchObject({ pending: true });
    const c = copyResult({ pending: true });
    expect(summariseCopies([c])[0]).toMatchObject({ pending: true });
    expect(summariseVariant(replay(c))).toMatchObject({ pending: true });
    expect(summariseCross(replay(c))).toMatchObject({ pending: true });
  });

  it('the summaries of a payment or copy that is not pending have no pending field', () => {
    for (const o of [{}, { pending: false }, { pending: 'true' }]) {
      const p = ok(o);
      for (const s of [
        summarisePayment(p),
        summarisePaid03(p),
        summarisePaidCross(p),
        summarisePaid04(p),
        underpaymentFacts(p),
      ]) {
        expect('pending' in s).toBe(false);
      }
      const c = copyResult(o);
      expect('pending' in (summariseCopies([c])[0] as object)).toBe(false);
      expect('pending' in summariseVariant(replay(c))).toBe(false);
      expect('pending' in summariseCross(replay(c))).toBe(false);
    }
  });

  it('the ordinary payment is pending only when the step says so, and otherwise as before', () => {
    expect(workingOf(ok({ pending: true }))).toBe('pending');
    expect(closingOf(ok({ pending: true }))).toBe('pending');
    for (const f of [workingOf, closingOf]) {
      expect(f(null)).toBe('not-made');
      expect(f(ok({ outcome: 'paid' }))).toBe('paid');
      expect(f(ok({ outcome: 'paid', pending: false }))).toBe('paid');
      expect(f(ok({}))).toBe('not-paid');
      expect(f(ok({ outcome: 'payment-refused' }))).toBe('not-paid');
    }
  });
});
