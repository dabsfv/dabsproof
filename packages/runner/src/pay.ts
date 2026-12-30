// payOnce sends one paid request to a checked local target, at most once, with every step journalled
// first; payThenReplay takes the same steps for one signed payment and then sends deliberate copies of
// its header (below). The order: one unpaid GET; the seller's PAYMENT-REQUIRED terms; the cheapest
// entry the policy allows; a slot on the run's shared budget and on its paid budget; the fingerprint;
// the intent line; the signature; the signed line; the header; the send-begin line; one paid GET on a
// budget of its own; the outcome line. No step is retried. Nothing is sent while a journal line before it is missing:
// a refusal before send-begin writes a refused line, and once send-begin is written only an outcome
// can close the attempt. Paid means a 2xx reply whose settlement receipt says success, names a
// transaction (0x and 64 hex) on the signed network, and gives either no amount or the signed value.
// That is still the seller's word: it is not checked against the chain. A receipt that fails one of
// those is could-not-verify, with receipt-no-transaction, receipt-network-mismatch or
// receipt-amount-mismatch. Payment-refused means a 402 after the paid request left; the payment may
// still settle later, so its value counts as spent. Anything else after the paid request left is
// could-not-verify, and its value counts as spent too. So does a payment that was signed and never
// sent: the value counts from the moment of signing, whatever happens next. Raw replies go through
// core's recordRequest and are then dropped. No result holds the signature, the nonce, the header
// text, a raw body or raw headers. Every result carries the settlement path the caller declared (one
// of SETTLEMENT_PATHS); it is the caller's word, not something seen here, and any other value is
// refused before anything is sent.
//
// payThenReplay, for replay checks: the same steps and the same four journal lines, but the budget
// step takes one shared slot for each first-wave copy (1 to 10), all or none, and the send step
// sends that many copies of the one header at once, each on a budget of its own. Only if those
// copies, taken together, are paid does it then send the later copies (0 to 9), each taking a new
// shared slot. Copies are deliberate, never retries. The header is taken once and held only inside
// this file while the copies are sent. One outcome line closes the attempt: paid if any copy is paid,
// payment-refused if every copy that left got a 402, send-failed if none left, otherwise
// could-not-verify with the first other copy's code. The value counts as spent once, never per copy.
// For the query check, an optional firstPath or laterPath sends that wave's copies to a variant of
// input.path that differs only in its query (checked before anything is signed); the unpaid request,
// the terms, the journal route and the budget key stay with input.path.
//
// A paid request answered with a 402 whose payment terms carry core's FACILITATOR_UNAVAILABLE code, exactly,
// gets unavailable: true on its result or copy. The field is absent otherwise. It is the seller's word,
// and it changes no outcome, spent value or journal line here.
//
// A paid reply whose settlement receipt gives core's SETTLEMENT_PENDING reason code, exactly, says the
// settlement is not final. Whatever its status or success field, it is then never paid and never a
// refusal: the outcome is could-not-verify with the reason settlement-pending, its value counts as spent,
// and the result or copy gets pending: true. The field is absent otherwise, and every other reply is
// judged as before.
//
// payUnderOnce, for the bad-payment check's own-terms part: payOnce's steps for ONE payment correctly
// signed for less than the chosen entry asks. The amount is passed in by the caller as input.underpay, a
// whole number of base units over 0 and at most the per-signature hard limit; a caller's fixed constant
// is for local use only (127.0.0.1 or a local fork), like every target here. It must be strictly below
// the chosen entry's amount, checked after the terms and before any slot, fingerprint or signature, and
// authorise then runs again on the lower amount, so every policy check applies to the amount signed. The
// echoed accepted entry carries the same lower amount, so the header builder's own check (the signed
// value must equal the echoed amount) runs unchanged. One underpayment per run context; a second is
// refused before anything is sent. payOnce, payThenReplay and the route check never sign a lower amount:
// they pass no underpay, so they sign the chosen entry's own amount and echo that entry unchanged.
import {
  FACILITATOR_UNAVAILABLE,
  type RequestRecord,
  RunContext,
  recordRequest,
  SETTLEMENT_PENDING,
} from '@dabsproof/core';
import { authorise, MAX_PER_SIGNATURE_UNITS } from './authorise.js';
import { HARD_LIMITS, RequestBudget } from './budget.js';
import type { JournalHandle } from './journal.js';
import { buildPaymentHeader } from './payment-header.js';
import { sendLocal } from './send.js';
import { planFingerprint, signPlan } from './signer.js';
import { checkTarget, type LocalTarget } from './target.js';
import { parseRequiredHeader } from './terms.js';

export type PayOutcome = 'paid' | 'payment-refused' | 'send-failed' | 'could-not-verify';
/** How the payment is settled, as the caller declares it: this file does not observe or check it. */
export const SETTLEMENT_PATHS = [
  'public-facilitator',
  'local-facilitator',
  'own-relayer',
  'seller-facilitator',
] as const;
export type SettlementPath = (typeof SETTLEMENT_PATHS)[number];
const isSettlementPath = (v: unknown): v is SettlementPath =>
  typeof v === 'string' && (SETTLEMENT_PATHS as readonly string[]).includes(v);
export type PayStage =
  | 'input'
  | 'unpaid'
  | 'terms'
  | 'choice'
  | 'budget'
  | 'fingerprint'
  | 'intent'
  | 'sign'
  | 'signed'
  | 'header'
  | 'send-begin'
  | 'send';

export interface PayInput {
  target: unknown;
  /** The manifest route: the budget key and the journal's route. */
  route: unknown;
  /** The path asked for, sent on both requests and compared with the seller's resource path. */
  path: unknown;
  /** Plain request headers such as x-demo-tier, sent on both requests. Never a payment header. */
  headers?: unknown;
  /** The buyer's address, for the policy check; the signer checks it against the key. */
  payer: unknown;
  policy: unknown;
  home: unknown;
  journal: JournalHandle;
  /** This run's attempt number for the journal; the caller gives each attempt its own. */
  att: unknown;
  clock: () => number;
  random: (n: number) => Uint8Array;
  budget: RequestBudget;
  /** The run's paid budget: at most one paid request per route. */
  paidBudget: RequestBudget;
  ctx: RunContext;
  /** The settlement path this run declares; one of SETTLEMENT_PATHS, or nothing is sent. */
  settlementPath: unknown;
}

export type PayTerms = { network: string; asset: string; payTo: string; value: string; validBefore: string };
export type PayResult =
  | {
      ok: true;
      att: number;
      route: string;
      fp: string;
      outcome: PayOutcome;
      status: number | null;
      reason: string | null;
      terms: PayTerms;
      /** The value, whatever the outcome: it counts from the moment of signing. */
      spent: string;
      unpaidRecord: RequestRecord;
      paidRecord: RequestRecord | null;
      journaled: boolean;
      settlementPath: SettlementPath;
      /** Present only when true: the paid request got a 402 with the FACILITATOR_UNAVAILABLE code. */
      unavailable?: true;
      /** Present only when true: the paid reply's receipt gave the SETTLEMENT_PENDING reason code. */
      pending?: true;
    }
  | {
      ok: false;
      stage: PayStage;
      reason: string;
      policyReason?: string;
      unpaidRecord: RequestRecord | null;
      /** '0' if it stopped before anything was signed; otherwise the value. */
      spent: string;
      journaled: boolean;
      /** The declared settlement path; null only if the input, or the path itself, was refused at input. */
      settlementPath: SettlementPath | null;
    };

const PAYMENT_HEADERS = ['payment-signature', 'x-payment', 'payment-required'];
/** sendLocal codes given before anything left the machine. */
const NOTHING_SENT = ['path-invalid', 'host-header-not-allowed', 'route-request-limit', 'burst-limit'];
const DECIMAL = /^(?:0|[1-9][0-9]{0,77})$/;
/** An underpay amount's shape: digits only, no sign, point, exponent, space or leading zero, and not 0. */
const WHOLE = /^[1-9][0-9]{0,77}$/;
/** The run contexts that have made, or begun, their one underpayment. */
const underpaid = new WeakSet<RunContext>();

/** The underpay amount read from the caller, or null: a string over 0 and at most the per-signature hard limit. */
function underpayOf(v: unknown): bigint | null {
  if (typeof v !== 'string' || !WHOLE.test(v)) return null;
  const n = BigInt(v);
  return n > 0n && n <= MAX_PER_SIGNATURE_UNITS ? n : null;
}

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    for (const child of Object.values(v)) deepFreeze(child);
    Object.freeze(v);
  }
  return v;
}

/** Step 0: every input checked before anything is sent; no journal line. The path was read once, by payOnce. */
function checkInput(input: PayInput, settlementPath: SettlementPath | null) {
  if (!isPlain(input)) return 'pay-input-invalid' as const;
  if (settlementPath === null) return 'settlement-path-invalid' as const;
  const target = checkTarget((input.target as { origin?: unknown } | null)?.origin, { local: true });
  const { route, path, headers = {}, payer, home, journal, att, clock, random, budget, paidBudget, ctx } = input;
  if (!target.ok || typeof route !== 'string' || !route.startsWith('/') || typeof path !== 'string') {
    return 'pay-input-invalid' as const;
  }
  if (!isPlain(headers) || !Object.values(headers).every((v) => typeof v === 'string')) {
    return 'pay-input-invalid' as const;
  }
  if (Object.keys(headers).some((n) => PAYMENT_HEADERS.includes(n.toLowerCase()))) {
    return 'payment-header-not-allowed' as const;
  }
  if (typeof payer !== 'string' || typeof home !== 'string' || typeof journal?.append !== 'function') {
    return 'pay-input-invalid' as const;
  }
  if (typeof att !== 'number' || !Number.isSafeInteger(att) || att < 0) return 'pay-input-invalid' as const;
  if (typeof clock !== 'function' || typeof random !== 'function') return 'pay-input-invalid' as const;
  if (!(budget instanceof RequestBudget) || !(paidBudget instanceof RequestBudget)) return 'pay-input-invalid' as const;
  if (!(ctx instanceof RunContext)) return 'pay-input-invalid' as const;
  return {
    ...input,
    target: target.target,
    route,
    path,
    headers: { ...(headers as Record<string, string>) },
    att,
    settlementPath,
  };
}

/** Entries by amount, then by the seller's order (so the first of equal prices wins). Non-decimal amounts go last. */
const byAmount = (a: { amount: bigint | null; i: number }, b: { amount: bigint | null; i: number }): number => {
  if (a.amount === null || b.amount === null) return a.amount === b.amount ? a.i - b.i : a.amount === null ? 1 : -1;
  return a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : a.i - b.i;
};

/** One copy's reply judged by the paid rule; the record is core's, or null if none could be made. */
type Judged = {
  outcome: PayOutcome;
  status: number | null;
  reason: string | null;
  record: RequestRecord | null;
  unavailable?: true;
  pending?: true;
};
/** The unavailable field to spread into a result: there only when true. */
const flagOf = (unavailable: boolean | undefined): { unavailable?: true } =>
  unavailable === true ? { unavailable } : {};
/** The pending field to spread into a result: there only when true. */
const pendingOf = (pending: boolean | undefined): { pending?: true } => (pending === true ? { pending } : {});
/** The receipt was decoded and gave the SETTLEMENT_PENDING reason code exactly: the settlement is not final. */
const isPendingReceipt = (record: RequestRecord | null): boolean => {
  const s = record?.settlement;
  if (s?.decoded !== true || s.errorReason === undefined || !('code' in s.errorReason)) return false;
  return s.errorReason.code === SETTLEMENT_PENDING;
};
type Closing = { outcome: PayOutcome; status: number | null; reason: string | null };
type Failure = Extract<PayResult, { ok: false }>;

/** What the send phase gets. It never leaves this module: paidHeaders holds the payment header. */
interface Ready {
  target: LocalTarget;
  route: string;
  path: string;
  url: string;
  ctx: RunContext;
  terms: PayTerms;
  paidHeaders: Readonly<Record<string, string>>;
  budget: RequestBudget;
  /** The run's shared slots reserved for this attempt; each may be released early, all are at the end. */
  slots: readonly { release: () => void }[];
}

/** An attempt that reached the send phase: the closing facts, and what the send phase gave back. */
type Done<T> = {
  ok: true;
  att: number;
  route: string;
  fp: string;
  terms: PayTerms;
  spent: string;
  unpaidRecord: RequestRecord;
  journaled: boolean;
  settlementPath: SettlementPath;
  closing: Closing;
  payload: T;
};

/** One paid request on a budget of its own, judged by the paid rule. Never retried. */
async function sendCopy(r: Ready): Promise<Judged> {
  // A budget of its own for this one request; the run's slots for it are already held.
  const once = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
  const reply = await sendLocal(r.target, once, r.route, r.path, r.paidHeaders);
  if (!reply.ok) {
    return {
      outcome: NOTHING_SENT.includes(reply.code) ? 'send-failed' : 'could-not-verify',
      status: null,
      reason: reply.code,
      record: null,
    };
  }
  const status = reply.status;
  let record: RequestRecord | null = null;
  try {
    record = recordRequest(r.ctx, {
      method: 'GET',
      url: r.url,
      requestHeaders: r.paidHeaders,
      status,
      responseHeaders: reply.headers,
      body: reply.body,
    });
  } catch {
    // The paid request has left: the attempt still closes, with nothing read from the reply.
    record = null;
  }
  const ok2xx = status >= 200 && status < 300;
  // A pending settlement first: never paid and never a refusal, whatever the status or success field says.
  if (isPendingReceipt(record)) {
    const unavailable = status === 402 && record?.paymentRequired?.errorCode === FACILITATOR_UNAVAILABLE;
    return {
      outcome: 'could-not-verify',
      status,
      reason: 'settlement-pending',
      record,
      ...flagOf(unavailable),
      pending: true,
    };
  }
  if (status === 402) {
    const unavailable = record?.paymentRequired?.errorCode === FACILITATOR_UNAVAILABLE;
    return { outcome: 'payment-refused', status, reason: null, record, ...flagOf(unavailable) };
  }
  if (record === null) return { outcome: 'could-not-verify', status, reason: 'record-failed', record };
  if (ok2xx && record.settlement?.decoded === true && record.settlement.success === true) {
    // Still the seller's word, not a chain check: the receipt must name a transaction on the
    // signed network, and an amount, if it gives one, must be the signed value.
    const receipt = record.settlement;
    const problem =
      receipt.transactionHash === undefined
        ? 'receipt-no-transaction'
        : receipt.network !== r.terms.network
          ? 'receipt-network-mismatch'
          : receipt.amount !== undefined && receipt.amount !== r.terms.value
            ? 'receipt-amount-mismatch'
            : null;
    return { outcome: problem === null ? 'paid' : 'could-not-verify', status, reason: problem, record };
  }
  return {
    outcome: 'could-not-verify',
    status,
    reason: ok2xx ? 'no-settlement-receipt' : 'unexpected-status',
    record,
  };
}

/**
 * The steps payOnce and payThenReplay share, in order, up to and including the closing line: the
 * input, the unpaid GET, the terms, the choice, `slots` shared slots and one paid slot, the
 * fingerprint, intent, sign, signed, the header (each take() once), send-begin, then `send`, then one
 * outcome line. inputProblem, when given, refuses at stage input after the input checks pass.
 * underpay is null for every entry point but payUnderOnce; only then is a lower amount signed.
 */
async function attempt<T>(
  input: PayInput,
  slots: number,
  inputProblem: string | null,
  send: (ready: Ready) => Promise<{ closing: Closing; payload: T }>,
  underpay: bigint | null,
): Promise<Done<T> | Failure> {
  // Read once, before anything else: every result after this check carries it.
  const declared = (() => {
    try {
      const v = isPlain(input) ? input.settlementPath : undefined;
      return isSettlementPath(v) ? v : null;
    } catch {
      return null;
    }
  })();
  const checked = (() => {
    try {
      const c = checkInput(input, declared);
      if (typeof c === 'string') return c;
      if (inputProblem !== null) return inputProblem;
      // Underpay only: one per run context, marked here, before anything is sent and with no await before
      // it, so two calls on one context cannot both pass.
      if (underpay !== null) {
        if (underpaid.has(c.ctx)) return 'underpay-already-made' as const;
        underpaid.add(c.ctx);
      }
      return c;
    } catch {
      return 'pay-input-invalid' as const;
    }
  })();
  if (typeof checked === 'string') {
    return deepFreeze({
      ok: false,
      stage: 'input',
      reason: checked,
      unpaidRecord: null,
      spent: '0',
      journaled: false,
      settlementPath: declared,
    });
  }
  const {
    target,
    route,
    path,
    headers,
    payer,
    policy,
    home,
    journal,
    att,
    clock,
    random,
    budget,
    paidBudget,
    ctx,
    settlementPath,
  } = checked;
  const url = `${target.origin}${path}`;
  const fingerprint = (p: string, n: string, v: string) => ctx.fingerprint(p, n, v);
  const line = (entry: Record<string, unknown>) => {
    try {
      return journal.append({ ...entry, att, t: clock() });
    } catch {
      return { ok: false as const, reason: 'journal-write-failed' };
    }
  };
  let stage: PayStage = 'unpaid';
  let unpaidRecord: RequestRecord | null = null;
  /** What counts as spent: '0' until a payment is signed. */
  let value = '0';
  const fail = (reason: string, journaled: boolean, policyReason?: string): Failure =>
    deepFreeze({
      ok: false,
      stage,
      reason,
      ...(policyReason === undefined ? {} : { policyReason }),
      unpaidRecord,
      spent: value,
      journaled,
      settlementPath,
    });
  /** A refusal before send-begin: one refused line, then stop. */
  const refused = (reason: string, policyReason?: string): Failure =>
    fail(reason, line({ ev: 'refused', reason, route }).ok, policyReason);

  try {
    const unpaid = await sendLocal(target, budget, route, path, headers);
    if (!unpaid.ok) return refused(unpaid.code);
    unpaidRecord = recordRequest(ctx, {
      method: 'GET',
      url,
      requestHeaders: headers,
      status: unpaid.status,
      responseHeaders: unpaid.headers,
      body: unpaid.body,
    });
    if (unpaid.status !== 402) return refused('unpaid-not-402');
    stage = 'terms';
    const raw = unpaid.headers['payment-required'];
    if (typeof raw !== 'string') return refused('terms-missing');
    const parsed = parseRequiredHeader(raw, { expectedPath: path.split('?')[0] });
    if (!parsed.ok) return refused(parsed.reason);

    stage = 'choice';
    const order = parsed.required.entries
      .map((e, i) => ({ e, i, amount: DECIMAL.test(e.terms.amount) ? BigInt(e.terms.amount) : null }))
      .sort(byAmount);
    let chosen: (typeof order)[number] | undefined;
    let plan: Extract<ReturnType<typeof authorise>, { ok: true }>['plan'] | undefined;
    let policyReason: string | undefined;
    for (const c of order) {
      const a = authorise({ requirements: c.e.terms, payer, policy, clock, random });
      if (a.ok) {
        chosen = c;
        plan = a.plan;
        break;
      }
      policyReason ??= a.reason;
    }
    if (chosen === undefined || plan === undefined) return refused('no-acceptable-entry', policyReason);
    // The entry echoed in the header: the seller's own, unchanged, unless this is the one underpayment.
    let accepted: unknown = chosen.e.accepted;
    if (underpay !== null) {
      // Underpay only, before any slot, fingerprint or signature: strictly between 0 and the chosen
      // entry's amount, which authorise has just accepted as a whole number within the caps.
      const asked = BigInt(chosen.e.terms.amount);
      if (!(0n < underpay && underpay < asked)) return refused('underpay-not-below-terms');
      // authorise again on the amount actually signed, so every policy check applies to it. The plan
      // above is dropped unsigned: no slot, journal line or spent value was taken for it.
      const lower = authorise({
        requirements: { ...chosen.e.terms, amount: String(underpay) },
        payer,
        policy,
        clock,
        random,
      });
      if (!lower.ok) return refused('underpay-not-authorised', lower.reason);
      plan = lower.plan;
      accepted = isPlain(chosen.e.accepted) ? { ...chosen.e.accepted, amount: String(underpay) } : chosen.e.accepted;
    }

    // The slots come before the fingerprint and the intent line, so a full budget costs no key read.
    // Every shared slot the attempt needs is taken here, or none: a refusal releases those taken.
    stage = 'budget';
    const shared: { release: () => void }[] = [];
    try {
      for (let i = 0; i < slots; i++) {
        const slot = budget.begin(route);
        if (!slot.ok) return refused(slot.code);
        shared.push(slot);
      }
      const paidSlot = paidBudget.begin(route);
      if (!paidSlot.ok) return refused(paidSlot.code);
      try {
        stage = 'fingerprint';
        const fpResult = planFingerprint(plan, fingerprint);
        if (!fpResult.ok) return refused(fpResult.reason);
        const fp = fpResult.fp;
        const terms: PayTerms = {
          network: plan.network,
          asset: plan.asset,
          payTo: plan.to,
          value: plan.value,
          validBefore: plan.validBefore,
        };
        stage = 'intent';
        const intent = line({ ev: 'intent', ...terms, route, fp });
        if (!intent.ok) return fail(intent.reason, false);

        stage = 'sign';
        const signedPlan = signPlan({ home, plan, fingerprint });
        if (!signedPlan.ok) return refused(signedPlan.reason);
        value = terms.value;
        stage = 'signed';
        const signedLine = line({ ev: 'signed', fp });
        if (!signedLine.ok) return fail(signedLine.reason, false);

        stage = 'header';
        const taken = signedPlan.payment.take();
        if (!('signature' in taken)) return refused(taken.reason);
        const built = buildPaymentHeader({ taken, accepted, resource: parsed.required.resource });
        if (!built.ok) return refused(built.reason);
        const headerValue = built.header.take();
        if (typeof headerValue !== 'string') return refused(headerValue.reason);

        stage = 'send-begin';
        const begin = line({ ev: 'send-begin', fp });
        if (!begin.ok) return fail(begin.reason, false);

        stage = 'send';
        // The header text lives in this object and the send phase only; it is never returned or kept.
        const paidHeaders = { ...headers, [built.header.name]: headerValue };
        const sent = await send({ target, route, path, url, ctx, terms, paidHeaders, budget, slots: shared });
        const { outcome, status, reason } = sent.closing;
        const closing = line({
          ev: 'outcome',
          fp,
          result: outcome,
          ...(status === null ? {} : { status }),
          ...(reason === null ? {} : { reason }),
        });
        return {
          ok: true,
          att,
          route,
          fp,
          terms,
          spent: value,
          unpaidRecord,
          journaled: closing.ok,
          settlementPath,
          closing: sent.closing,
          payload: sent.payload,
        };
      } finally {
        paidSlot.release();
      }
    } finally {
      for (const slot of shared) slot.release();
    }
  } catch {
    // Not expected: every step above returns a code. After send-begin it counts as could-not-verify.
    return fail('pay-failed', false);
  }
}

/** The send step of payOnce and payUnderOnce: one copy, judged by the paid rule. */
async function sendOne(ready: Ready): Promise<{ closing: Closing; payload: Judged }> {
  const j = await sendCopy(ready);
  return { closing: { outcome: j.outcome, status: j.status, reason: j.reason }, payload: j };
}

/** Sends one paid request at most once; never retries and never throws. */
export async function payOnce(input: PayInput): Promise<PayResult> {
  return onceResult(await attempt(input, 1, null, sendOne, null));
}

/**
 * payOnce for ONE payment signed for less than the chosen entry asks: input.underpay, in base units,
 * passed in by the caller (see the top of this file). Refused at input, before anything is sent, with
 * underpay-invalid for any other form, or underpay-already-made for a second call on the same run
 * context; refused after the unpaid request only, with nothing signed, with underpay-not-below-terms
 * when it is not strictly below the chosen entry's amount, or underpay-not-authorised when authorise
 * refuses the lower amount. Every other step, guard and journal line is payOnce's. Never throws.
 */
export async function payUnderOnce(input: PayInput & { underpay: unknown }): Promise<PayResult> {
  let under: bigint | null = null;
  try {
    // Read once; attempt checks the rest of the input as it does for payOnce.
    under = underpayOf(isPlain(input) ? input.underpay : undefined);
  } catch {
    under = null;
  }
  const problem = under === null ? 'underpay-invalid' : null;
  return onceResult(await attempt(input, 1, problem, sendOne, under));
}

/** The frozen result of payOnce or payUnderOnce from one attempt. */
function onceResult(r: Done<Judged> | Failure): PayResult {
  if (!r.ok) return r;
  return deepFreeze({
    ok: true,
    att: r.att,
    route: r.route,
    fp: r.fp,
    outcome: r.closing.outcome,
    status: r.closing.status,
    reason: r.closing.reason,
    terms: r.terms,
    spent: r.spent,
    unpaidRecord: r.unpaidRecord,
    paidRecord: r.payload.record,
    journaled: r.journaled,
    settlementPath: r.settlementPath,
    ...flagOf(r.payload.unavailable),
    ...pendingOf(r.payload.pending),
  });
}

/** The two waves: `first` copies at once (1 to 10), then `later` copies (0 to 9) after a paid first wave. */
export interface ReplayCopies {
  first: unknown;
  later: unknown;
}
export type CopyResult = {
  wave: 'first' | 'later';
  /** False when the copy did not leave the machine, or was not sent at all. */
  sent: boolean;
  /** The send or budget code, a receipt or status reason, later-skipped or copy-failed; null when paid or 402. */
  code: string | null;
  status: number | null;
  body: { sha256: string; length: number } | null;
  /** The receipt decoded and said success (before the paid rule's other checks). */
  receiptSuccess: boolean;
  /** Paid under the same rule as payOnce. */
  paid: boolean;
  /** Core's record of this copy's request and reply, or null; it holds no header, signature, nonce or body text. */
  record: RequestRecord | null;
  /** Present only when true: this copy got a 402 with the FACILITATOR_UNAVAILABLE code. */
  unavailable?: true;
  /** Present only when true: this copy's receipt gave the SETTLEMENT_PENDING reason code. */
  pending?: true;
};
export type ReplayResult =
  | {
      ok: true;
      att: number;
      route: string;
      fp: string;
      outcome: PayOutcome;
      reason: string | null;
      status: number | null;
      terms: PayTerms;
      /** The value once, whatever the outcome: it counts from the moment of signing. */
      spent: string;
      journaled: boolean;
      settlementPath: SettlementPath;
      copies: CopyResult[];
    }
  | {
      ok: false;
      stage: PayStage;
      reason: string;
      policyReason?: string;
      spent: string;
      journaled: boolean;
      settlementPath: SettlementPath | null;
      copies: CopyResult[];
    };

const MAX_LATER = 9;

/** Where the paid copies go, for the query check: each defaults to input.path. */
export interface ReplayPaths {
  firstPath?: unknown;
  laterPath?: unknown;
  /**
   * For the route check: another route on the same seller that the first wave is sent to, at firstPath
   * (which must then have a different pathname from input.path). Only with firstPath and no later
   * copies. The unpaid request, the terms, the signature and the paid slot stay on input.route.
   */
  firstRoute?: unknown;
}

/** The longest variant path allowed: core keeps a path up to this many characters. input.path itself is not limited here. */
export const PATH_VARIANT_MAX_CHARS = 256;

// The same path shape send.ts's buildRequest accepts, copied here so that pay.ts imports nothing new;
// a test compares the two on a table of paths so they cannot drift apart.
const SEND_PATH = /^\/[^\\@#\s]*$/;
const hasControl = (s: string): boolean =>
  [...s].some((c) => {
    const n = c.charCodeAt(0);
    return n < 0x20 || n === 0x7f;
  });

/** True if buildRequest would send this path to this origin: a leading /, none of \ @ # or white space, no //, no control character, same origin. */
export function sendablePath(origin: string, path: unknown): boolean {
  if (typeof path !== 'string' || !SEND_PATH.test(path) || path.includes('//') || hasControl(path)) return false;
  try {
    return new URL(`${origin}${path}`).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

const pathnameOf = (p: string): string => p.split('?')[0] ?? '';

/** A variant of base: a string, not empty, at most PATH_VARIANT_MAX_CHARS, sendable, the same pathname, and not base itself. */
function isVariant(origin: string, base: string, candidate: unknown): candidate is string {
  if (typeof candidate !== 'string' || candidate === '' || candidate.length > PATH_VARIANT_MAX_CHARS) return false;
  if (!sendablePath(origin, candidate)) return false;
  return pathnameOf(candidate) === pathnameOf(base) && candidate !== base;
}

/**
 * The paths for the two waves, checked against a copy of the input read once. Null means a given path
 * is not a valid variant. A copy whose own target or path is not usable is left to the input checks.
 */
function pathsOf(
  input: PayInput,
  options: unknown,
): { input: PayInput; first: string | null; later: string | null } | null {
  try {
    if (!isPlain(options)) return null;
    const { firstPath, laterPath } = options;
    if (!isPlain(input)) return { input, first: null, later: null };
    const copy = { ...input } as PayInput;
    const target = checkTarget((copy.target as { origin?: unknown } | null)?.origin, { local: true });
    if (!target.ok || typeof copy.path !== 'string') return { input: copy, first: null, later: null };
    const origin = target.target.origin;
    const base = copy.path;
    if (firstPath !== undefined && !isVariant(origin, base, firstPath)) return null;
    if (laterPath !== undefined && !isVariant(origin, base, laterPath)) return null;
    return {
      input: copy,
      first: firstPath === undefined ? null : (firstPath as string),
      later: laterPath === undefined ? null : (laterPath as string),
    };
  } catch {
    return null;
  }
}

/** The send phase's facts for copies sent to another path: the path and the records' URL change, nothing else. */
const atPath = (r: Ready, path: string | null): Ready =>
  path === null ? r : { ...r, path, url: `${r.target.origin}${path}` };

/** A route key for firstRoute: a leading /, at most PATH_VARIANT_MAX_CHARS, and no white space, \, # or control character. */
const isRouteKey = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= PATH_VARIANT_MAX_CHARS && /^\/[^\s\\#]*$/.test(v) && !hasControl(v);

/**
 * The other route for the first wave, from options and a copy of the input read once. 'unchecked'
 * when the copy's own target, route or path is not usable (the input checks refuse it); null when
 * firstRoute, or what must go with it, is not allowed.
 */
function crossOf(
  input: PayInput,
  options: Record<string, unknown>,
  later: number,
): { route: string; path: string } | 'unchecked' | null {
  try {
    const { firstRoute, firstPath, laterPath } = options;
    if (!isPlain(input)) return 'unchecked';
    const target = checkTarget((input.target as { origin?: unknown } | null)?.origin, { local: true });
    const { route, path } = input;
    if (!target.ok || typeof route !== 'string' || !route.startsWith('/') || typeof path !== 'string') {
      return 'unchecked';
    }
    if (later !== 0 || laterPath !== undefined) return null;
    if (!isRouteKey(firstRoute) || firstRoute === route) return null;
    if (typeof firstPath !== 'string' || firstPath === '' || firstPath.length > PATH_VARIANT_MAX_CHARS) return null;
    if (!sendablePath(target.target.origin, firstPath)) return null;
    if (pathnameOf(firstPath) === pathnameOf(path)) return null;
    return { route: firstRoute, path: firstPath };
  } catch {
    return null;
  }
}

/** The waves, read once; null if either is not a whole number in range. */
function wavesOf(copies: unknown): { first: number; later: number } | null {
  try {
    if (!isPlain(copies)) return null;
    const { first, later } = copies;
    if (typeof first !== 'number' || typeof later !== 'number') return null;
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(later)) return null;
    if (first < 1 || first > HARD_LIMITS.burst || later < 0 || later > MAX_LATER) return null;
    return { first, later };
  } catch {
    return null;
  }
}

const notSent = (wave: 'first' | 'later', code: string): CopyResult => ({
  wave,
  sent: false,
  code,
  status: null,
  body: null,
  receiptSuccess: false,
  paid: false,
  record: null,
});

/** One copy; never throws, and releases its shared slot when it is done. */
async function copyTask(r: Ready, wave: 'first' | 'later', release: () => void): Promise<CopyResult> {
  try {
    const j = await sendCopy(r);
    return {
      wave,
      sent: j.outcome !== 'send-failed',
      code: j.reason,
      status: j.status,
      body: j.record?.body ?? null,
      receiptSuccess: j.record?.settlement?.decoded === true && j.record.settlement.success === true,
      paid: j.outcome === 'paid',
      record: j.record,
      ...flagOf(j.unavailable),
      ...pendingOf(j.pending),
    };
  } catch {
    // Not expected: sendCopy returns codes. The request may have left, so the copy counts as sent.
    return { ...notSent(wave, 'copy-failed'), sent: true };
  } finally {
    release();
  }
}

/**
 * The closing facts for all copies (later-skipped ones left out): send-failed if none left the
 * machine; paid if any is paid; payment-refused if every one that left got a 402 and none is pending;
 * otherwise could-not-verify, with the code and status of the first copy that was neither paid nor a
 * plain 402 (a pending copy is never a refusal).
 */
function combine(copies: readonly CopyResult[]): Closing {
  const tried = copies.filter((c) => c.code !== 'later-skipped');
  const left = tried.filter((c) => c.sent);
  if (left.length === 0) return { outcome: 'send-failed', status: null, reason: tried[0]?.code ?? 'copies-not-sent' };
  const paid = left.find((c) => c.paid);
  if (paid) return { outcome: 'paid', status: paid.status, reason: null };
  const refusal = (c: CopyResult) => c.status === 402 && c.pending !== true;
  if (left.every(refusal)) return { outcome: 'payment-refused', status: 402, reason: null };
  const other = tried.find((c) => !c.paid && !refusal(c));
  return { outcome: 'could-not-verify', status: other?.status ?? null, reason: other?.code ?? 'copies-mixed' };
}

/**
 * Signs one payment and journals it as payOnce does, then sends `first` copies of the same header at
 * once and, only if that wave is paid, `later` copies. Each copy is a deliberate send that takes its
 * own shared slot; nothing is retried. One outcome line closes the attempt. Never throws.
 */
export async function payThenReplay(
  input: PayInput,
  copies: ReplayCopies,
  options?: ReplayPaths,
): Promise<ReplayResult> {
  const waves = wavesOf(copies);
  const w = waves ?? { first: 1, later: 0 };
  // firstRoute (the route check) takes its own path below; without it nothing here changes.
  let fixed: Record<string, unknown> | null = null;
  try {
    if (isPlain(options) && options.firstRoute !== undefined) fixed = { ...options };
  } catch {
    // A getter that throws: left to pathsOf, which refuses it as before.
  }
  if (fixed !== null) return replayElsewhere(input, waves, fixed);
  // With no options, the input goes to attempt exactly as given; with options, a copy read once.
  const paths = options === undefined ? { input, first: null, later: null } : pathsOf(input, options);
  const problem = waves === null ? 'copies-invalid' : paths === null ? 'path-variant-invalid' : null;
  const sendWaves = async (sent: Ready): Promise<{ closing: Closing; payload: CopyResult[] }> => {
    const ready = atPath(sent, paths?.first ?? null);
    const laterReady = atPath(sent, paths?.later ?? null);
    const firstWave = await Promise.all(ready.slots.map((slot) => copyTask(ready, 'first', slot.release)));
    const laterWave: Promise<CopyResult>[] = [];
    const firstPaid = combine(firstWave).outcome === 'paid';
    for (let i = 0; i < w.later; i++) {
      if (!firstPaid) {
        laterWave.push(Promise.resolve(notSent('later', 'later-skipped')));
        continue;
      }
      const slot = laterReady.budget.begin(laterReady.route);
      laterWave.push(
        slot.ok ? copyTask(laterReady, 'later', slot.release) : Promise.resolve(notSent('later', slot.code)),
      );
    }
    const all = [...firstWave, ...(await Promise.all(laterWave))];
    return { closing: combine(all), payload: all };
  };
  const r = await attempt(paths?.input ?? input, w.first, problem, sendWaves, null);
  return replayResult(r);
}

/**
 * The route check's send: one signature for input.route, exactly as payThenReplay makes it, with the
 * first wave sent to firstPath on firstRoute instead. Every check is made at stage input, before any
 * request or signature: a bad firstRoute or firstPath, later copies, or no free slot for firstRoute in
 * the shared budget. The first wave's slots are taken from the shared budget under firstRoute before
 * anything is sent (RequestBudget cannot look without taking) and held until the copies are done, so
 * a refusal after this point counts them without sending. The paid slot stays on input.route.
 */
async function replayElsewhere(
  input: PayInput,
  waves: { first: number; later: number } | null,
  options: Record<string, unknown>,
): Promise<ReplayResult> {
  const copy = pathsOf(input, {})?.input ?? input;
  const cross = waves === null ? null : crossOf(copy, options, waves.later);
  let problem: string | null = waves === null ? 'copies-invalid' : cross === null ? 'route-variant-invalid' : null;
  const held: { release: () => void }[] = [];
  try {
    if (problem === null && waves !== null && cross !== null && cross !== 'unchecked') {
      const budget = (copy as { budget?: unknown }).budget;
      if (budget instanceof RequestBudget) {
        for (let i = 0; i < waves.first && problem === null; i++) {
          const slot = budget.begin(cross.route);
          if (slot.ok) held.push(slot);
          else problem = slot.code;
        }
      }
    }
    // A refusal here frees the slots taken above at once; their counts stay, as nothing was sent.
    if (problem !== null) for (const slot of held.splice(0)) slot.release();
    const sendFirstWave = async (sent: Ready): Promise<{ closing: Closing; payload: CopyResult[] }> => {
      const ready =
        cross !== null && cross !== 'unchecked'
          ? { ...sent, route: cross.route, path: cross.path, url: `${sent.target.origin}${cross.path}` }
          : sent;
      const firstWave = await Promise.all(held.map((slot) => copyTask(ready, 'first', slot.release)));
      return { closing: combine(firstWave), payload: firstWave };
    };
    const r = await attempt(copy, 0, problem, sendFirstWave, null);
    return replayResult(r);
  } finally {
    for (const slot of held) slot.release();
  }
}

/** payThenReplay's frozen result from one attempt. */
function replayResult(r: Done<CopyResult[]> | Failure): ReplayResult {
  if (!r.ok) {
    return deepFreeze({
      ok: false,
      stage: r.stage,
      reason: r.reason,
      ...(r.policyReason === undefined ? {} : { policyReason: r.policyReason }),
      spent: r.spent,
      journaled: r.journaled,
      settlementPath: r.settlementPath,
      copies: [],
    });
  }
  return deepFreeze({
    ok: true,
    att: r.att,
    route: r.route,
    fp: r.fp,
    outcome: r.closing.outcome,
    reason: r.closing.reason,
    status: r.closing.status,
    terms: r.terms,
    spent: r.spent,
    journaled: r.journaled,
    settlementPath: r.settlementPath,
    copies: r.payload,
  });
}
