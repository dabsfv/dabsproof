// Static analysis, results, evidence and reports.
import { brand } from '@dabsproof/brand';
import { checks } from '@dabsproof/registry';

export { registryText, type TextPart } from './lint/registry-text.js';
export { FORBIDDEN_WORDS, lintWording, US_SPELLINGS, type WordingProblem, withoutCode } from './lint/wording.js';
export {
  type ExportOptions,
  exportManifest,
  type PaymentOptionLike,
  type RouteConfigLike,
  type RoutesConfigLike,
} from './manifest/export.js';
export { type ImportOptions, type ImportResult, importDemoConfig } from './manifest/import-demo.js';
export { type LoadResult, loadManifest, MAX_MANIFEST_BYTES } from './manifest/load.js';
export { MANIFEST_TEXT } from './manifest/messages.js';
export { dollarsToUnits, type PriceResult } from './manifest/price.js';
export {
  describeIssues,
  isDynamic,
  MAX_INDEX,
  type Manifest,
  type ManifestRoute,
  ManifestSchema,
  NOT_EXPORTED_REASONS,
  NOT_EXPORTED_TEXT,
  type NotExported,
  type NotExportedReason,
  SCHEMES,
  type Scheme,
} from './manifest/schema.js';
export { serialiseManifest } from './manifest/serialise.js';
export {
  type CodeCheck,
  type CodeProblem,
  type CodeReport,
  type CodeUnclear,
  checkCodeFiles,
} from './material/check-code.js';
export {
  checkLogFiles,
  isLogMarker,
  type LogCheck,
  type LogFile,
  type LogPlace,
  type LogProblem,
  type LogReport,
  type LogUnclear,
} from './material/check-logs.js';
export {
  findFacilitatorSources,
  MAX_WORK,
  SOURCE_PROBLEMS,
  type SourceFindings,
  type SourceProblem,
} from './material/facilitator-source.js';
export { findLogPayments, type LogFindings } from './material/log-payments.js';
export { MAX_SOURCE_BYTES, type ParsedSource, parseSource } from './material/parse-source.js';
export { MAX_TEXT_BYTES, type ReadProblem, type ReadResult, readNamedText, refusedName } from './material/read-text.js';
export { buildCodeReportDocument, type CodeReportJson, renderCodeReport } from './report/code.js';
export {
  type Block,
  buildInvalidManifestDocument,
  buildLiveReportDocument,
  buildStaticReportDocument,
  type InvalidManifestJson,
  type Line,
  type LiveJsonCheck,
  type LiveJsonResult,
  type LiveReportJson,
  type LiveRouteTerms,
  PAYMENT_FLOWS,
  type PreviousManifests,
  plain,
  REPORT_JSON_VERSION,
  type ReportDocument,
  type ReportJson,
  type Segment,
  shortAddress,
  TRANSFER_METHODS,
} from './report/document.js';
export { renderHtml } from './report/html.js';
export { type ReportJsonOutput, ReportJsonSchema, refusedJson, renderJson, usageErrorJson } from './report/json.js';
export { renderInvalidManifest, renderMarkdown, renderStaticReport } from './report/markdown.js';
export {
  buildLogReportDocument,
  type JsonLogPlace,
  type LogReportJson,
  MAX_LISTED,
  renderLogReport,
} from './report/material.js';
export { renderTerminal } from './report/terminal.js';
export {
  CODE_PROBLEM_TEXT,
  CODE_REPORT_TEXT,
  LOG_PROBLEM_TEXT,
  LOG_REPORT_TEXT,
  REPORT_TEXT,
  ROUTE_TERMS_TEXT,
  reportSentences,
} from './report/text.js';
export {
  LIVE_NOTE_CODES,
  LIVE_NOTE_TEXT,
  LIVE_SETTLEMENT_LABELS,
  type LiveCheckResult,
  LiveCheckResultSchema,
  type LiveNoteCode,
  type LiveSettlementLabel,
} from './results/live.js';
export type { CheckResult, ResultGroup, RouteRef, StaticContext } from './results/types.js';
export { type AnalyseOptions, analyse, exitCodeFor, type StaticReport, staticNetworkFilter } from './static/analyse.js';
export { type HistoryChanges, historyChanges } from './static/checks/x402-03.js';
export { STATIC_IMPLEMENTATIONS } from './static/implementations.js';

export function summary(): string {
  return `${brand.productName}: ${checks.length} checks loaded`;
}

// Evidence (step 1.5).
export * from './evidence/index.js';
