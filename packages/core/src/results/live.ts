// One result of a live run, as the report will read it. The runner's judges give results of this shape;
// core cannot import the runner, so the shape, the settlement labels and the note codes are written out
// here and checked with a strict schema. Only a live or both sub-check of a registry entry may carry a
// live result. The settlement label may be missing only when the run was refused before anything was
// sent (the note input-invalid). Every note code has one fixed, plain sentence for the report; the
// wording lint reads them through reportSentences(). Nothing calls this yet.
import { getCheck, OUTCOMES } from '@dabsproof/registry';
import { z } from 'zod';

/** The four settlement path labels a live result may carry. */
export const LIVE_SETTLEMENT_LABELS = [
  'public-facilitator',
  'local-facilitator',
  'own-relayer',
  'seller-facilitator',
] as const;
export type LiveSettlementLabel = (typeof LIVE_SETTLEMENT_LABELS)[number];

/**
 * Every note code the runner's live judges give, from all seven live modules, and core's own two:
 * result-unreadable for a result the report could not read, and left-out for a check the caller left
 * out of a run. A note comes only with could-not-verify.
 */
export const LIVE_NOTE_CODES = [
  'not-run',
  'input-invalid',
  'no-delivery',
  'copies-unclear',
  'first-not-paid',
  'later-not-sent',
  'later-unclear',
  'payment-not-sent',
  'balance-unclear',
  'reply-unclear',
  'nothing-settled',
  'settled-not-served',
  'baseline-not-paid',
  'control-not-paid',
  'content-varies',
  'no-reply',
  'variant-not-sent',
  'query-ignored',
  'variant-unclear',
  'cross-not-sent',
  'same-content',
  'no-receipt',
  'cross-unclear',
  'cache-needs-review',
  'cache-unreadable',
  'unpaid-not-sent',
  'unpaid-2xx-different',
  'unpaid-unclear',
  'not-a-paid-route',
  'standin-not-called',
  'facilitator-unavailable',
  'served-without-settlement',
  'settlement-pending',
  'success-not-matched',
  'refusal-not-clear',
  // Core's own: given by the report to a result it could not read, never by a check.
  'result-unreadable',
  // Core's own: for a check the caller left out of a run, so nothing was sent for it.
  'left-out',
  // For runs against an outside site.
  'outside-no-query',
  'working-payment-failed',
  'other-part-ran',
] as const;
export type LiveNoteCode = (typeof LIVE_NOTE_CODES)[number];

const NOT_A_FINDING = 'This is not a finding about your service.';

/** One plain sentence per note code. Every note is on a could-not-verify result, so each says it is not a finding. */
export const LIVE_NOTE_TEXT: Readonly<Record<LiveNoteCode, string>> = Object.freeze({
  'not-run': `The run stopped before it could finish. ${NOT_A_FINDING}`,
  'input-invalid': `The run was refused before anything was sent, because its own settings could not be used. ${NOT_A_FINDING}`,
  'no-delivery': `No copy of the payment was answered with the paid content, so the check had nothing to compare. ${NOT_A_FINDING}`,
  'copies-unclear': `Some copies of the payment got no clear answer, so the result could not be read. ${NOT_A_FINDING}`,
  'first-not-paid': `The first payment was not accepted and settled, so the rest of the check could not run. ${NOT_A_FINDING}`,
  'later-not-sent': `The later copy of the payment could not be sent. ${NOT_A_FINDING}`,
  'later-unclear': `The later copy of the payment got no clear answer. ${NOT_A_FINDING}`,
  'payment-not-sent': `Not every payment could be sent, so the check could not compare them. ${NOT_A_FINDING}`,
  'balance-unclear': `The test wallet's balance could not be read clearly, so the settled payments could not be counted. ${NOT_A_FINDING}`,
  'reply-unclear': `A reply could not be read clearly. ${NOT_A_FINDING}`,
  'nothing-settled': `No payment was settled, not even the first, so the check had nothing to compare. ${NOT_A_FINDING}`,
  'settled-not-served': `A payment was settled but no paid content came back. This check cannot judge that case, so this is not a finding about your service.`,
  'baseline-not-paid': `The payment made for comparison was not accepted and settled, so the check could not go on. ${NOT_A_FINDING}`,
  'control-not-paid': `The repeat payment, made to see whether the content stays the same, was not accepted and settled. ${NOT_A_FINDING}`,
  'content-varies': `The paid content changed between identical payments, so a difference could not be judged. ${NOT_A_FINDING}`,
  'no-reply': `A paid request got no reply that could be read. ${NOT_A_FINDING}`,
  'variant-not-sent': `The payment with a different query string could not be sent. ${NOT_A_FINDING}`,
  'query-ignored': `The same content came back for a different query string, so the query string may not choose the content. ${NOT_A_FINDING}`,
  'variant-unclear': `The reply for a different query string could not be read clearly. ${NOT_A_FINDING}`,
  'cross-not-sent': `The payment made for one route could not be sent to the other route. ${NOT_A_FINDING}`,
  'same-content': `The other route sent the same content as the paid route, so they could not be told apart. ${NOT_A_FINDING}`,
  'no-receipt': `The other route answered without a settlement receipt, so the check could not tell whether it took the payment. ${NOT_A_FINDING}`,
  'cross-unclear': `The reply from the other route could not be read clearly. ${NOT_A_FINDING}`,
  'cache-needs-review': `The paid reply asks caches to check back before reuse, or gives no-store a value, which this check cannot judge. ${NOT_A_FINDING}`,
  'cache-unreadable': `The caching instructions on the paid reply could not be read. ${NOT_A_FINDING}`,
  'unpaid-not-sent': `The later request without payment could not be sent. ${NOT_A_FINDING}`,
  'unpaid-2xx-different': `The later request without payment got different content, which this check cannot judge. ${NOT_A_FINDING}`,
  'unpaid-unclear': `The reply to the later request without payment could not be read clearly. ${NOT_A_FINDING}`,
  'not-a-paid-route': `The route did not ask for payment, so this check could not run on it. ${NOT_A_FINDING}`,
  'standin-not-called': `The test copy of your service never asked our test facilitator, so the error case was not tried. ${NOT_A_FINDING}`,
  'facilitator-unavailable': `The seller said its payment service gave no usable answer, so a refusal could not be told apart from an outage. ${NOT_A_FINDING}`,
  'served-without-settlement': `Content came back, but our test facilitator settled no payment for that request, so this check cannot judge it. ${NOT_A_FINDING}`,
  'settlement-pending': `The payment service said a payment's settlement was still pending, so it was not counted as paid or refused. ${NOT_A_FINDING}`,
  'success-not-matched': `The success reply to a bad payment could not be matched to the paid reply, so this check cannot judge it. ${NOT_A_FINDING}`,
  'refusal-not-clear': `The refusal of a bad payment came with the paid reply or a success receipt, so this check cannot judge it. ${NOT_A_FINDING}`,
  'result-unreadable': `A result from a check could not be read, so nothing is known about it. ${NOT_A_FINDING}`,
  'left-out': `This check was left out of this run, so this report says nothing about it. ${NOT_A_FINDING}`,
  'outside-no-query': `This part cannot run on an outside site, so this report says nothing about it. ${NOT_A_FINDING}`,
  'working-payment-failed': `An ordinary payment made afterwards was not accepted and settled, so a refusal could not be told apart from an outage. ${NOT_A_FINDING}`,
  'other-part-ran': `The other part of this check ran instead of this one, so this report says nothing about it. ${NOT_A_FINDING}`,
});

const Count = z.number().int().min(0);

const LiveCountsSchema = z
  .object({ copies: Count, sent: Count, delivered: Count, refused: Count, unclear: Count })
  .strict()
  .refine(
    (c) => c.sent <= c.copies && c.delivered + c.refused <= c.sent && c.delivered + c.refused + c.unclear === c.copies,
    { message: 'counts do not add up' },
  );

/**
 * A live result. Refused unless: the sub-check is a live or both sub-check of that registry entry; the
 * settlement label is present, except with the note input-invalid; the version is at least 1, except with
 * the note input-invalid or not-run; and a note comes only with could-not-verify.
 */
export const LiveCheckResultSchema = z
  .object({
    checkId: z.string(),
    checkVersion: z.number().int().min(0),
    subCheckId: z.string(),
    outcome: z.enum(OUTCOMES),
    verifiedBy: z.literal('run'),
    settlementPath: z.enum(LIVE_SETTLEMENT_LABELS).nullable(),
    counts: LiveCountsSchema,
    note: z.enum(LIVE_NOTE_CODES).nullable(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const entry = getCheck(r.checkId);
    const sub =
      entry && (entry.status === 'active' || entry.status === 'experimental')
        ? entry.subChecks.find((s) => s.id === r.subCheckId)
        : undefined;
    if (sub === undefined || sub.kind === 'static') {
      ctx.addIssue({ code: 'custom', message: 'not a live sub-check of this check', path: ['subCheckId'] });
    }
    if (r.settlementPath === null && r.note !== 'input-invalid') {
      ctx.addIssue({
        code: 'custom',
        message: 'the settlement label may be missing only with input-invalid',
        path: ['settlementPath'],
      });
    }
    if (r.checkVersion === 0 && r.note !== 'input-invalid' && r.note !== 'not-run') {
      ctx.addIssue({ code: 'custom', message: 'version 0 only for a refused or stopped run', path: ['checkVersion'] });
    }
    if (r.note !== null && r.outcome !== 'could-not-verify') {
      ctx.addIssue({ code: 'custom', message: 'a note comes only with could-not-verify', path: ['note'] });
    }
    if (r.note === 'result-unreadable') {
      ctx.addIssue({ code: 'custom', message: 'result-unreadable is given only by the report', path: ['note'] });
    }
  });

export type LiveCheckResult = z.infer<typeof LiveCheckResultSchema>;
