// The report on log files (X402-05.logging), kept apart from the manifest and live reports: its own kind.
// It shows fixed sentences, file names, line numbers and counts, and nothing else from a file. The rendered
// text is checked against the run's private values before it is returned.
import { OUTCOME_LABEL, type Outcome } from '@dabsproof/registry';
import type { LogCheck, LogFile, LogPlace, LogReport, LogUnclear } from '../material/check-logs.js';
import {
  type Block,
  entryFor,
  fixBlocks,
  type JsonCheck,
  type Line,
  REPORT_JSON_VERSION,
  type ReportDocument,
  type Segment,
} from './document.js';
import { LOG_PROBLEM_TEXT, REPORT_TEXT, LOG_REPORT_TEXT as T } from './text.js';

/** The most lines listed under one heading; the rest are counted. */
export const MAX_LISTED = 100;

export interface JsonLogPlace {
  /** The file's place in the order given, from 1; null when the reason is about all the files together. */
  file: number | null;
  line: number | null;
}
export interface LogReportJson {
  formatVersion: number;
  kind: 'log-report';
  files: { file: number; name: string | null; linesRead: number | null }[];
  markerLines: number;
  overall: { outcome: Outcome; label: string };
  exitCode: 0 | 1 | 2;
  notes: string[];
  checks: {
    checkId: string;
    title: string;
    version: number;
    status: string;
    results: {
      subCheckId: string;
      title: string;
      outcome: Outcome;
      label: string;
      severity: string | null;
      text: string;
      payments: JsonLogPlace[];
      paymentsNotListed: number;
      unclear: (JsonLogPlace & { reason: string })[];
      unclearNotListed: number;
    }[];
    fix: JsonCheck['fix'];
  }[];
  coverage: string;
}

const text = (t: string): Segment => ({ t });
/** A file name as shown: no control characters, line breaks or backticks. */
export const shown = (name: string): string => name.replace(/[\p{C}\p{Zl}\p{Zp}`]/gu, '?');

/** "file 2 of 3, app.log, line 12": the place as well as the name, because many files share a name. */
export function placeLine(files: readonly LogFile[], p: { file: number | null; line: number | null }): Line {
  if (p.file === null) return [text(T.allFiles)];
  const name = files[p.file - 1]?.name ?? null;
  return [
    text(`${T.fileLabel} ${p.file} ${T.ofLabel} ${files.length}, `),
    name === null ? text(T.nameWithheld) : { t: shown(name), code: true },
    ...(p.line === null ? [] : [text(`, ${T.lineLabel} ${p.line}`)]),
  ];
}

/** A heading and its list, with a count of what is not listed; nothing at all when the list is empty. */
export function listOf(lead: string, items: Line[], more: number): Block[] {
  if (items.length === 0) return [];
  const list: Block = { type: 'list', lead: [text(lead)], items };
  return more > 0 ? [list, { type: 'para', text: [text(`${T.moreLabel} ${more}`)] }] : [list];
}

/** What to list as unclear. Reasons about whole files, or all of them, come first, so no long list hides one. */
export function unclearToList<U extends { line: number | null }>(all: readonly U[]): { listed: U[]; more: number } {
  const ordered = [...all].sort((a, b) => Number(a.line !== null) - Number(b.line !== null));
  const wholeFiles = ordered.filter((u) => u.line === null).length;
  const listed = ordered.slice(0, Math.max(MAX_LISTED, wholeFiles));
  return { listed, more: ordered.length - listed.length };
}

export function buildLogReportDocument(productName: string, report: LogReport): ReportDocument<LogReportJson> {
  const entry = entryFor('X402-05');
  const sub = entry.subChecks.find((s) => s.id === 'X402-05.logging');
  if (!sub?.static) throw new Error('X402-05.logging has no static text in the registry');
  const { outcome } = report;
  const label = OUTCOME_LABEL[outcome];
  const severity = outcome === 'found-a-problem' ? entry.severity : null;
  const sentence = sub.static[outcome] ?? entry.outcomes[outcome];

  const place = (p: { file: number | null; line: number | null }) => placeLine(report.files, p);
  const payments: LogPlace[] = report.payments.slice(0, MAX_LISTED);
  const paymentsNotListed = report.payments.length - payments.length;
  const { listed: unclear, more: unclearNotListed } = unclearToList<LogUnclear>(report.unclear);

  const heading = `X402-05.logging: ${label}${severity ? ` (${REPORT_TEXT.severityLabel} ${severity})` : ''}`;
  const fix = outcome === 'found-a-problem' ? fixBlocks(entry, T.fromLogs) : null;
  const notes = [T.source, T.markerMeaning];
  return {
    blocks: [
      { type: 'title', text: [text(`${productName} ${T.logReportTitle}`)] },
      { type: 'para', text: [text(T.source)] },
      ...listOf(
        T.filesHeading,
        report.files.map((f, i) => [
          ...place({ file: i + 1, line: null }),
          text(`: ${f.lines === null ? T.notRead : `${T.linesReadLabel} ${f.lines}`}`),
        ]),
        0,
      ),
      { type: 'para', text: [text(`${T.markerLinesLabel} ${report.markerLines}`)] },
      { type: 'para', text: [text(T.markerMeaning)] },
      {
        type: 'h2',
        text: [text(`${entry.id}: ${entry.title} (${REPORT_TEXT.versionLabel} ${entry.version}, ${entry.status})`)],
      },
      { type: 'h3', text: [text(heading)] },
      { type: 'para', text: [text(sub.title)] },
      { type: 'para', text: [text(sentence)] },
      ...listOf(T.paymentsHeading, payments.map(place), paymentsNotListed),
      ...listOf(
        T.unclearHeading,
        unclear.map((u) => [...place(u), text(`: ${LOG_PROBLEM_TEXT[u.problem]}`)]),
        unclearNotListed,
      ),
      ...(fix?.blocks ?? []),
      { type: 'rule' },
      { type: 'para', text: [text(T.coverage)] },
    ],
    json: {
      formatVersion: REPORT_JSON_VERSION,
      kind: 'log-report',
      files: report.files.map((f, i) => ({
        file: i + 1,
        name: f.name === null ? null : shown(f.name),
        linesRead: f.lines,
      })),
      markerLines: report.markerLines,
      overall: { outcome, label },
      exitCode: report.exitCode,
      notes,
      checks: [
        {
          checkId: entry.id,
          title: entry.title,
          version: entry.version,
          status: entry.status,
          results: [
            {
              subCheckId: sub.id,
              title: sub.title,
              outcome,
              label,
              severity,
              text: sentence,
              payments: payments.map(({ file, line }) => ({ file, line })),
              paymentsNotListed,
              unclear: unclear.map((u) => ({ file: u.file, line: u.line, reason: LOG_PROBLEM_TEXT[u.problem] })),
              unclearNotListed,
            },
          ],
          fix: fix?.json ?? null,
        },
      ],
      coverage: T.coverage,
    },
  };
}

/**
 * Renders the report, and checks the result for every private value of the run. If one is there, the report
 * is made again with no file name, the only text in it that is not fixed.
 */
export function renderLogReport(
  productName: string,
  { report, ctx }: LogCheck,
  render: (doc: ReportDocument<unknown>) => string,
): string {
  const output = render(buildLogReportDocument(productName, report));
  if (!ctx.holdsSecret(output)) return output;
  ctx.noteWithheld();
  const files = report.files.map((f) => ({ ...f, name: null }));
  return render(buildLogReportDocument(productName, { ...report, files }));
}
