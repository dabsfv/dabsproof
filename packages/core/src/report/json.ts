// JSON output. It holds only what the report already shows: the same sentences, shortened
// addresses, and no prices, assets or full addresses. formatVersion changes whenever the shape does.
import { OUTCOMES } from '@dabsproof/registry';
import { z } from 'zod';
import { LIVE_NOTE_CODES, LIVE_NOTE_TEXT, LIVE_SETTLEMENT_LABELS, type LiveSettlementLabel } from '../results/live.js';
import { fileName, REPORT_JSON_VERSION, type ReportDocument } from './document.js';
import { CODE_PROBLEM_TEXT, LIVE_REPORT_TEXT, LOG_PROBLEM_TEXT, SETTLEMENT_PATH_TEXT } from './text.js';

const Outcome = z.enum(OUTCOMES);
const Version = z.literal(REPORT_JSON_VERSION);
const ExitCode = z.union([z.literal(0), z.literal(1), z.literal(2)]);

const JsonRouteSchema = z
  .object({
    route: z.string(),
    tier: z.string().nullable(),
    scheme: z.string().nullable(),
    payee: z.string(),
    earlierRoute: z.string().nullable(),
  })
  .strict();

const JsonResultSchema = z
  .object({
    subCheckId: z.string(),
    title: z.string(),
    outcome: Outcome,
    label: z.string(),
    severity: z.string().nullable(),
    text: z.string().nullable(),
    routesHeading: z.string().nullable(),
    groups: z.array(z.object({ routes: z.array(JsonRouteSchema) }).strict()),
    sameMistake: z.array(z.object({ text: z.string(), routes: z.array(JsonRouteSchema) }).strict()),
  })
  .strict();

const JsonCheckSchema = z
  .object({
    checkId: z.string(),
    title: z.string(),
    version: z.number().int(),
    status: z.string(),
    results: z.array(JsonResultSchema),
    fix: z
      .object({
        whatSomeoneCouldDo: z.string(),
        escalation: z.array(z.string()),
        summary: z.string(),
        steps: z.array(z.string()),
        guidance: z.string(),
        notAFix: z.array(z.string()),
      })
      .strict()
      .nullable(),
  })
  .strict();

const ReportKind = z
  .object({
    formatVersion: Version,
    kind: z.literal('report'),
    manifest: z.string(),
    routesRead: z.number().int(),
    networksChecked: z.array(z.string()),
    overall: z.object({ outcome: Outcome, label: z.string() }).strict(),
    exitCode: ExitCode,
    counts: z
      .object({
        'found-a-problem': z.number().int(),
        'found-no-problem': z.number().int(),
        'could-not-verify': z.number().int(),
        'not-applicable': z.number().int(),
      })
      .strict(),
    notes: z.array(z.string()),
    information: z.array(z.object({ text: z.string(), items: z.array(z.string()) }).strict()),
    checks: z.array(JsonCheckSchema),
    coverage: z.string(),
  })
  .strict();

const InvalidManifestKind = z
  .object({
    formatVersion: Version,
    kind: z.literal('invalid-manifest'),
    manifest: z.string(),
    overall: z.object({ outcome: z.literal('could-not-verify'), label: z.string() }).strict(),
    exitCode: z.literal(2),
    text: z.string(),
    reason: z.string(),
    issues: z.array(z.string()),
    coverage: z.string(),
  })
  .strict();

const RefusedKind = z
  .object({
    formatVersion: Version,
    kind: z.literal('refused'),
    manifest: z.string(),
    exitCode: z.literal(2),
    reason: z.string(),
    usage: z.string(),
  })
  .strict();

const UsageErrorKind = z
  .object({ formatVersion: Version, kind: z.literal('usage-error'), exitCode: z.literal(2), usage: z.string() })
  .strict();

// The live report (format version 2): its own kind, so a live result and a static one are never mixed.
// It holds only what the live report shows. Each result carries its sentences and, so that a program
// need not match English, the codes behind them: settlementPath (a label code, or null) and noteCode (a
// note code, or null). The rules are checked by code: a missing label only with input-invalid; no note
// code exactly when there is no note; each sentence exactly the fixed sentence for its code.
const SETTLEMENT_LINES = [
  ...Object.values(SETTLEMENT_PATH_TEXT).map((s) => `${LIVE_REPORT_TEXT.settlementPathLabel} ${s}`),
  LIVE_REPORT_TEXT.settlementPathNotGiven,
];
const settlementLineFor = (path: LiveSettlementLabel | null): string =>
  path === null
    ? LIVE_REPORT_TEXT.settlementPathNotGiven
    : `${LIVE_REPORT_TEXT.settlementPathLabel} ${SETTLEMENT_PATH_TEXT[path]}`;

const LiveJsonResultSchema = z
  .object({
    subCheckId: z.string(),
    title: z.string(),
    outcome: Outcome,
    label: z.string(),
    severity: z.string().nullable(),
    text: z.string(),
    note: z.string().nullable(),
    noteCode: z.enum(LIVE_NOTE_CODES).nullable(),
    settlement: z.string(),
    settlementPath: z.enum(LIVE_SETTLEMENT_LABELS).nullable(),
    counts: z
      .object({
        copies: z.number().int().min(0),
        sent: z.number().int().min(0),
        delivered: z.number().int().min(0),
        refused: z.number().int().min(0),
        unclear: z.number().int().min(0),
      })
      .strict(),
    testCopy: z.boolean(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (!SETTLEMENT_LINES.includes(r.settlement)) {
      ctx.addIssue({ code: 'custom', message: 'not a settlement line', path: ['settlement'] });
    }
    if (r.settlement === LIVE_REPORT_TEXT.settlementPathNotGiven && r.note !== LIVE_NOTE_TEXT['input-invalid']) {
      ctx.addIssue({
        code: 'custom',
        message: 'the settlement path may be missing only for a run refused before anything was sent',
        path: ['settlement'],
      });
    }
    if (r.settlementPath === null && r.noteCode !== 'input-invalid') {
      ctx.addIssue({
        code: 'custom',
        message: 'settlementPath may be null only with the note code input-invalid',
        path: ['settlementPath'],
      });
    }
    if (r.settlement !== settlementLineFor(r.settlementPath)) {
      ctx.addIssue({
        code: 'custom',
        message: 'the settlement sentence does not match its code',
        path: ['settlement'],
      });
    }
    if ((r.noteCode === null) !== (r.note === null)) {
      ctx.addIssue({ code: 'custom', message: 'a note sentence needs a note code, and only then', path: ['noteCode'] });
    }
    if (r.noteCode !== null && r.note !== LIVE_NOTE_TEXT[r.noteCode]) {
      ctx.addIssue({ code: 'custom', message: 'the note sentence does not match its code', path: ['note'] });
    }
    if (r.noteCode === 'result-unreadable') {
      ctx.addIssue({
        code: 'custom',
        message: 'result-unreadable belongs only to the unreadable list',
        path: ['noteCode'],
      });
    }
    // A could-not-verify result with a note shows only its note sentence as its text.
    if (r.outcome === 'could-not-verify' && r.note !== null && r.text !== r.note) {
      ctx.addIssue({ code: 'custom', message: 'the text must be the note sentence', path: ['text'] });
    }
  });

const LiveJsonCheckSchema = z
  .object({
    checkId: z.string(),
    title: z.string(),
    version: z.number().int(),
    status: z.string(),
    results: z.array(LiveJsonResultSchema),
    fix: z
      .object({
        whatSomeoneCouldDo: z.string(),
        escalation: z.array(z.string()),
        summary: z.string(),
        steps: z.array(z.string()),
        guidance: z.string(),
        notAFix: z.array(z.string()),
      })
      .strict()
      .nullable(),
  })
  .strict();

const LiveReportKind = z
  .object({
    formatVersion: Version,
    kind: z.literal('live-report'),
    service: z.string(),
    overall: z.object({ outcome: Outcome, label: z.string() }).strict(),
    exitCode: ExitCode,
    counts: z
      .object({
        'found-a-problem': z.number().int(),
        'found-no-problem': z.number().int(),
        'could-not-verify': z.number().int(),
        'not-applicable': z.number().int(),
      })
      .strict(),
    notes: z.array(z.string()),
    checks: z.array(LiveJsonCheckSchema),
    unreadable: z.array(
      z
        .object({
          outcome: z.literal('could-not-verify'),
          label: z.string(),
          note: z.string(),
          noteCode: z.literal('result-unreadable'),
        })
        .strict()
        .refine((u) => u.note === LIVE_NOTE_TEXT['result-unreadable'], {
          message: 'the note sentence does not match its code',
          path: ['note'],
        }),
    ),
    // The payment requests counted against the checks' budgets: a whole number 0 or more, or null.
    requestsCounted: z.number().int().min(0).nullable(),
    coverage: z.string(),
  })
  .strict();

// The report on log files (format version 3): its own kind. A place is a file's position in the order given and
// a line number. Nothing from inside a file is ever here.
const Position = z.number().int().min(1);
const LogReportKind = z
  .object({
    formatVersion: Version,
    kind: z.literal('log-report'),
    files: z.array(
      z.object({ file: Position, name: z.string().nullable(), linesRead: z.number().int().min(0).nullable() }).strict(),
    ),
    markerLines: z.number().int().min(0),
    overall: z.object({ outcome: Outcome, label: z.string() }).strict(),
    exitCode: ExitCode,
    notes: z.array(z.string()),
    checks: z.array(
      z
        .object({
          checkId: z.string(),
          title: z.string(),
          version: z.number().int(),
          status: z.string(),
          results: z.array(
            z
              .object({
                subCheckId: z.string(),
                title: z.string(),
                outcome: Outcome,
                label: z.string(),
                severity: z.string().nullable(),
                text: z.string(),
                payments: z.array(z.object({ file: Position, line: Position }).strict()),
                paymentsNotListed: z.number().int().min(0),
                unclear: z.array(
                  z
                    .object({
                      file: Position.nullable(),
                      line: Position.nullable(),
                      reason: z.enum(Object.values(LOG_PROBLEM_TEXT) as [string, ...string[]]),
                    })
                    .strict(),
                ),
                unclearNotListed: z.number().int().min(0),
              })
              .strict()
              .refine((r) => (r.outcome === 'found-a-problem') === r.payments.length > 0, {
                message: 'a problem needs a line that holds a payment, and only then',
                path: ['payments'],
              })
              .refine((r) => r.outcome !== 'found-no-problem' || r.unclear.length === 0, {
                message: 'found no problem leaves nothing unclear',
                path: ['unclear'],
              }),
          ),
          fix: JsonCheckSchema.shape.fix,
        })
        .strict(),
    ),
    coverage: z.string(),
  })
  .strict();

// The report on source files (format version 4): its own kind. As with log files, a place is a file's position in
// the order given and a line number, and nothing from inside a file is ever here.
const Place = z.object({ file: Position, line: Position }).strict();
const CodeReportKind = z
  .object({
    formatVersion: Version,
    kind: z.literal('code-report'),
    files: LogReportKind.shape.files,
    places: z.number().int().min(0),
    overall: z.object({ outcome: Outcome, label: z.string() }).strict(),
    exitCode: ExitCode,
    notes: z.array(z.string()),
    checks: z.array(
      z
        .object({
          checkId: z.string(),
          title: z.string(),
          version: z.number().int(),
          status: z.string(),
          results: z.array(
            z
              .object({
                subCheckId: z.string(),
                title: z.string(),
                outcome: Outcome,
                label: z.string(),
                severity: z.string().nullable(),
                text: z.string(),
                fromRequest: z.array(Place),
                fromRequestNotListed: z.number().int().min(0),
                unclear: z.array(
                  z
                    .object({
                      file: Position.nullable(),
                      line: Position.nullable(),
                      reason: z.enum(Object.values(CODE_PROBLEM_TEXT) as [string, ...string[]]),
                    })
                    .strict(),
                ),
                unclearNotListed: z.number().int().min(0),
                // Information only: the note is there exactly when there is a place to list.
                emptySetting: z
                  .object({ text: z.string(), places: z.array(Place).min(1), notListed: z.number().int().min(0) })
                  .strict()
                  .nullable(),
              })
              .strict()
              .refine((r) => (r.outcome === 'found-a-problem') === r.fromRequest.length > 0, {
                message: 'a problem needs a place where the address may come from the request, and only then',
                path: ['fromRequest'],
              })
              .refine((r) => r.outcome !== 'found-no-problem' || r.unclear.length === 0, {
                message: 'found no problem leaves nothing unclear',
                path: ['unclear'],
              }),
          ),
          fix: JsonCheckSchema.shape.fix,
        })
        .strict(),
    ),
    coverage: z.string(),
  })
  .strict()
  .refine((r) => r.overall.outcome !== 'found-no-problem' || r.places > 0, {
    message: 'found no problem needs at least one place',
    path: ['places'],
  });

export const ReportJsonSchema = z.discriminatedUnion('kind', [
  ReportKind,
  InvalidManifestKind,
  RefusedKind,
  UsageErrorKind,
  LiveReportKind,
  LogReportKind,
  CodeReportKind,
]);
export type ReportJsonOutput = z.infer<typeof ReportJsonSchema>;

const stringify = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The document's JSON, checked against the schema before it is written. */
export const renderJson = (doc: ReportDocument<unknown>): string => stringify(ReportJsonSchema.parse(doc.json));

/** The main manifest could not be opened or was refused (for example an environment file). */
export const refusedJson = (manifestPath: string, reason: string, usage: string): string =>
  stringify(
    ReportJsonSchema.parse({
      formatVersion: REPORT_JSON_VERSION,
      kind: 'refused',
      manifest: fileName(manifestPath),
      exitCode: 2,
      reason,
      usage,
    }),
  );

/** The command line could not be read. */
export const usageErrorJson = (usage: string): string =>
  stringify(ReportJsonSchema.parse({ formatVersion: REPORT_JSON_VERSION, kind: 'usage-error', exitCode: 2, usage }));
