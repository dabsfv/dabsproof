// The report on source files (X402-06.facilitator-config-source): its own kind, next to the log report and with
// the same way of naming a place. It shows fixed sentences, file names, line numbers and counts, and nothing else
// from a file.
import { OUTCOME_LABEL, type Outcome } from '@dabsproof/registry';
import type { CodeCheck, CodeReport } from '../material/check-code.js';
import type { LogPlace } from '../material/check-logs.js';
import {
  entryFor,
  fixBlocks,
  type JsonCheck,
  REPORT_JSON_VERSION,
  type ReportDocument,
  type Segment,
} from './document.js';
import { type JsonLogPlace, listOf, MAX_LISTED, placeLine, shown, unclearToList } from './material.js';
import { CODE_PROBLEM_TEXT, REPORT_TEXT, CODE_REPORT_TEXT as T, LOG_REPORT_TEXT as W } from './text.js';

export interface CodeReportJson {
  formatVersion: number;
  kind: 'code-report';
  files: { file: number; name: string | null; linesRead: number | null }[];
  places: number;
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
      fromRequest: LogPlace[];
      fromRequestNotListed: number;
      unclear: (JsonLogPlace & { reason: string })[];
      unclearNotListed: number;
      /** Information only: where an empty environment setting would leave the client with its own address. */
      emptySetting: { text: string; places: LogPlace[]; notListed: number } | null;
    }[];
    fix: JsonCheck['fix'];
  }[];
  coverage: string;
}

const text = (t: string): Segment => ({ t });

export function buildCodeReportDocument(productName: string, report: CodeReport): ReportDocument<CodeReportJson> {
  const entry = entryFor('X402-06');
  const sub = entry.subChecks.find((s) => s.id === 'X402-06.facilitator-config-source');
  if (!sub?.static) throw new Error('X402-06.facilitator-config-source has no static text in the registry');
  const { outcome } = report;
  const label = OUTCOME_LABEL[outcome];
  const severity = outcome === 'found-a-problem' ? entry.severity : null;
  const sentence = sub.static[outcome] ?? entry.outcomes[outcome];
  const place = (p: { file: number | null; line: number | null }) => placeLine(report.files, p);

  const fromRequest = report.fromRequest.slice(0, MAX_LISTED);
  const fromRequestNotListed = report.fromRequest.length - fromRequest.length;
  const emptySetting = report.emptySetting.slice(0, MAX_LISTED);
  const emptyNotListed = report.emptySetting.length - emptySetting.length;
  const { listed: unclear, more: unclearNotListed } = unclearToList(report.unclear);

  const heading = `${sub.id}: ${label}${severity ? ` (${REPORT_TEXT.severityLabel} ${severity})` : ''}`;
  const fix = outcome === 'found-a-problem' ? fixBlocks(entry, T.fromCode) : null;
  return {
    blocks: [
      { type: 'title', text: [text(`${productName} ${T.codeReportTitle}`)] },
      { type: 'para', text: [text(T.source)] },
      ...listOf(
        T.filesHeading,
        report.files.map((f, i) => [
          ...place({ file: i + 1, line: null }),
          text(`: ${f.lines === null ? W.notRead : `${W.linesReadLabel} ${f.lines}`}`),
        ]),
        0,
      ),
      { type: 'para', text: [text(`${T.placesLabel} ${report.places}`)] },
      {
        type: 'h2',
        text: [text(`${entry.id}: ${entry.title} (${REPORT_TEXT.versionLabel} ${entry.version}, ${entry.status})`)],
      },
      { type: 'h3', text: [text(heading)] },
      { type: 'para', text: [text(sub.title)] },
      { type: 'para', text: [text(sentence)] },
      ...listOf(T.requestHeading, fromRequest.map(place), fromRequestNotListed),
      ...listOf(
        W.unclearHeading,
        unclear.map((u) => [...place(u), text(`: ${CODE_PROBLEM_TEXT[u.problem]}`)]),
        unclearNotListed,
      ),
      ...listOf(T.emptySettingHeading, emptySetting.map(place), emptyNotListed),
      ...(fix?.blocks ?? []),
      { type: 'rule' },
      { type: 'para', text: [text(T.coverage)] },
    ],
    json: {
      formatVersion: REPORT_JSON_VERSION,
      kind: 'code-report',
      files: report.files.map((f, i) => ({
        file: i + 1,
        name: f.name === null ? null : shown(f.name),
        linesRead: f.lines,
      })),
      places: report.places,
      overall: { outcome, label },
      exitCode: report.exitCode,
      notes: [T.source],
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
              fromRequest: fromRequest.map(({ file, line }) => ({ file, line })),
              fromRequestNotListed,
              unclear: unclear.map((u) => ({ file: u.file, line: u.line, reason: CODE_PROBLEM_TEXT[u.problem] })),
              unclearNotListed,
              emptySetting:
                emptySetting.length === 0
                  ? null
                  : {
                      text: T.emptySettingHeading,
                      places: emptySetting.map(({ file, line }) => ({ file, line })),
                      notListed: emptyNotListed,
                    },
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
export function renderCodeReport(
  productName: string,
  { report, ctx }: CodeCheck,
  render: (doc: ReportDocument<unknown>) => string,
): string {
  const output = render(buildCodeReportDocument(productName, report));
  if (!ctx.holdsSecret(output)) return output;
  ctx.noteWithheld();
  const files = report.files.map((f) => ({ ...f, name: null }));
  return render(buildCodeReportDocument(productName, { ...report, files }));
}
