// The report document: one source of wording for every format. Every sentence and label comes
// from REPORT_TEXT, MANIFEST_TEXT or the registry; the renderers (terminal, Markdown, JSON) add
// layout only and never add words.
import { BASE_SEPOLIA, type CheckEntry, getCheck, OUTCOME_LABEL, OUTCOMES, type Outcome } from '@dabsproof/registry';
import { type ManifestRoute, NOT_EXPORTED_TEXT } from '../manifest/schema.js';
import {
  LIVE_NOTE_TEXT,
  type LiveCheckResult,
  LiveCheckResultSchema,
  type LiveNoteCode,
  type LiveSettlementLabel,
} from '../results/live.js';
import type { CheckResult, ResultGroup, RouteRef } from '../results/types.js';
import { exitCodeFor, overallOf, type StaticReport } from '../static/analyse.js';
import { ref } from '../static/checks/x402-03.js';
import { LIVE_REPORT_TEXT as L, ROUTE_TERMS_TEXT as RT, SETTLEMENT_PATH_TEXT, REPORT_TEXT as T } from './text.js';

/** A run of text. code: shown as code (backticks in Markdown). strong: emphasised. */
export interface Segment {
  t: string;
  code?: true;
  strong?: true;
}
export type Line = Segment[];

export type Block =
  | { type: 'title'; text: Line }
  | { type: 'para'; text: Line }
  | { type: 'list'; lead?: Line; items: Line[] }
  | { type: 'numbered'; items: Line[] }
  | { type: 'table'; head: [string, string]; rows: [string, string][] }
  | { type: 'h2'; text: Line }
  | { type: 'h3'; text: Line }
  | { type: 'rule' };

export const REPORT_JSON_VERSION = 4;

export interface JsonRoute {
  route: string;
  tier: string | null;
  scheme: string | null;
  payee: string;
  earlierRoute: string | null;
}
export interface JsonResult {
  subCheckId: string;
  title: string;
  outcome: Outcome;
  label: string;
  severity: string | null;
  /** The outcome sentence, or null when the report does not show it (only "same mistake" groups). */
  text: string | null;
  routesHeading: string | null;
  groups: { routes: JsonRoute[] }[];
  sameMistake: { text: string; routes: JsonRoute[] }[];
}
export interface JsonCheck {
  checkId: string;
  title: string;
  version: number;
  status: string;
  results: JsonResult[];
  fix: {
    whatSomeoneCouldDo: string;
    escalation: string[];
    summary: string;
    steps: string[];
    guidance: string;
    notAFix: string[];
  } | null;
}
export interface ReportJson {
  formatVersion: number;
  kind: 'report';
  manifest: string;
  routesRead: number;
  networksChecked: string[];
  overall: { outcome: Outcome; label: string };
  exitCode: 0 | 1 | 2;
  counts: Record<Outcome, number>;
  notes: string[];
  information: { text: string; items: string[] }[];
  checks: JsonCheck[];
  coverage: string;
}
export interface InvalidManifestJson {
  formatVersion: number;
  kind: 'invalid-manifest';
  manifest: string;
  overall: { outcome: 'could-not-verify'; label: string };
  exitCode: 2;
  text: string;
  reason: string;
  issues: string[];
  coverage: string;
}

export interface ReportDocument<J> {
  blocks: Block[];
  json: J;
}

export interface PreviousManifests {
  /** Earlier manifests that were read, as the seller named them. */
  read: string[];
  /** Earlier manifests that could not be read, with a linted reason. */
  unreadable: { path: string; reason: string }[];
}

/**
 * A manifest is named by its file name only, never the path as typed, so a report shared with
 * others shows no folder names (which can include a user name).
 */
export const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** First 6 and last 4 characters, for example 0x0000…0010. */
export const shortAddress = (a: string): string => `${a.slice(0, 6)}…${a.slice(-4)}`;

const text = (t: string): Segment => ({ t });
const code = (t: string): Segment => ({ t, code: true });
/** Plain text of a line, as the terminal and JSON show it. */
export const plain = (line: Line): string => line.map((s) => s.t).join('');

function payeeSegment(r: { address?: string; index?: number; range?: { first: number; last: number }; base?: number }) {
  if (r.address !== undefined) return code(shortAddress(r.address));
  if (r.range) return text(`${T.addressIndexesLabel} ${r.range.first} ${T.rangeTo} ${r.range.last}`);
  if (r.index !== undefined) return text(`${T.addressIndexLabel} ${r.index}`);
  return text(`${T.baseIndexLabel} ${r.base}`);
}
function manifestPayee(r: ManifestRoute): Segment {
  const p = r.perResource;
  const range =
    p && p.firstId !== undefined && p.lastId !== undefined
      ? { first: p.baseIndex + p.firstId, last: p.baseIndex + p.lastId }
      : undefined;
  return payeeSegment({
    ...(r.address !== undefined ? { address: r.address } : {}),
    ...(r.index !== undefined ? { index: r.index } : {}),
    ...(range ? { range } : {}),
    ...(p ? { base: p.baseIndex } : {}),
  });
}
const tierSuffix = (r: ManifestRoute): Segment[] => (r.tier !== undefined ? [text(` (${T.tierLabel} ${r.tier})`)] : []);

function routeItem(r: RouteRef, showScheme: boolean): { line: Line; json: JsonRoute } {
  const parts: Segment[] = [];
  if (r.tier !== undefined) parts.push(text(`${T.tierLabel} ${r.tier}`));
  if (showScheme) parts.push(text(`${T.schemeLabel} ${r.scheme}`));
  const payee = payeeSegment(r);
  parts.push(payee);
  const line: Line = [code(r.route), text(' (')];
  parts.forEach((p, i) => {
    if (i) line.push(text(', '));
    line.push(p);
  });
  if (r.earlierRoute !== undefined) line.push(text(`; ${T.earlierGivenTo} `), code(r.earlierRoute));
  line.push(text(')'));
  return {
    line,
    json: {
      route: r.route,
      tier: r.tier ?? null,
      scheme: showScheme ? r.scheme : null,
      payee: payee.t,
      earlierRoute: r.earlierRoute ?? null,
    },
  };
}

export function entryFor(checkId: string): CheckEntry {
  const e = getCheck(checkId);
  if (!e || (e.status !== 'active' && e.status !== 'experimental')) throw new Error(`${checkId} is not a check`);
  return e;
}
function subFor(entry: CheckEntry, subCheckId: string) {
  const sub = entry.subChecks.find((s) => s.id === subCheckId);
  if (!sub?.static) throw new Error(`${subCheckId} has no static text in the registry`);
  return { ...sub, static: sub.static };
}

function resultText(entry: CheckEntry, r: CheckResult): string {
  const sub = subFor(entry, r.subCheckId);
  if (r.outcome === 'found-a-problem') return sub.static['found-a-problem'];
  // Static results compare routes within one payment scheme (X402-03 version 3 texts).
  if (r.outcome === 'found-no-problem')
    return sub.static['found-no-problem-within-scheme'] ?? sub.static['found-no-problem'];
  if (r.outcome === 'not-applicable') {
    return r.note === 'no-index' ? T.noIndex : (sub.static['not-applicable'] ?? entry.outcomes['not-applicable']);
  }
  const fixed = r.note === 'nothing-checked' ? T.nothingChecked : r.note === 'nothing-fixed' ? T.nothingFixed : null;
  return fixed ?? sub.static['could-not-verify'] ?? entry.outcomes['could-not-verify'];
}

function resultBlocks(entry: CheckEntry, r: CheckResult, all: CheckResult[], showScheme: boolean) {
  const sub = subFor(entry, r.subCheckId);
  const heading: Line = [text(`${r.subCheckId}: ${OUTCOME_LABEL[r.outcome]}`)];
  if (r.severity) heading.push(text(` (${T.severityLabel} ${r.severity})`));
  const blocks: Block[] = [
    { type: 'h3', text: heading },
    { type: 'para', text: [text(sub.title)] },
  ];
  const sentence = resultText(entry, r);
  const json: JsonResult = {
    subCheckId: r.subCheckId,
    title: sub.title,
    outcome: r.outcome,
    label: OUTCOME_LABEL[r.outcome],
    severity: r.severity ?? null,
    text: sentence,
    routesHeading: null,
    groups: [],
    sameMistake: [],
  };
  if (r.outcome !== 'found-a-problem') {
    blocks.push({ type: 'para', text: [text(sentence)] });
    return { blocks, json };
  }
  const causeFound = (g: ResultGroup) =>
    g.sameMistakeAs !== undefined &&
    all.some((o) => o.subCheckId === g.sameMistakeAs && o.outcome === 'found-a-problem');
  const own = r.groups.filter((g) => !causeFound(g));
  const repeats = r.groups.filter(causeFound);
  if (!own.length) json.text = null;
  if (own.length) {
    blocks.push({ type: 'para', text: [text(sentence)] });
    json.routesHeading = T.sharedHeading;
    own.forEach((g, i) => {
      const items = g.routes.map((x) => routeItem(x, showScheme));
      blocks.push(
        i === 0
          ? { type: 'list', lead: [text(T.sharedHeading)], items: items.map((x) => x.line) }
          : { type: 'list', items: items.map((x) => x.line) },
      );
      json.groups.push({ routes: items.map((x) => x.json) });
    });
  }
  for (const g of repeats) {
    const items = g.routes.map((x) => routeItem(x, showScheme));
    blocks.push({ type: 'list', lead: [text(T.sameMistake)], items: items.map((x) => x.line) });
    json.sameMistake.push({ text: T.sameMistake, routes: items.map((x) => x.json) });
  }
  return { blocks, json };
}

/** The fix section; from is the sentence that says where the finding came from (manifest, live run, logs or code). */
export function fixBlocks(entry: CheckEntry, from: string): { blocks: Block[]; json: NonNullable<JsonCheck['fix']> } {
  const rem = entry.remediation;
  const escalation = (entry.escalation ?? []).map((e) => `${T.escalationLead} ${e.to} ${T.escalationIf} ${e.when}.`);
  const blocks: Block[] = [
    { type: 'para', text: [text(`${T.whatSomeoneCouldDo} ${entry.whatSomeoneCouldDo}`)] },
    ...escalation.map((s): Block => ({ type: 'para', text: [text(s)] })),
    { type: 'para', text: [text(from)] },
    { type: 'h3', text: [text(T.howToFix)] },
    { type: 'para', text: [text(rem.summary)] },
    { type: 'numbered', items: rem.steps.map((s) => [text(s)]) },
    { type: 'para', text: [text(rem.generalGuidance)] },
    ...(rem.notAFix ?? []).map((n): Block => ({ type: 'para', text: [text(`${T.notAFix} ${n}`)] })),
  ];
  return {
    blocks,
    json: {
      whatSomeoneCouldDo: entry.whatSomeoneCouldDo,
      escalation,
      summary: rem.summary,
      steps: [...rem.steps],
      guidance: rem.generalGuidance,
      notAFix: [...(rem.notAFix ?? [])],
    },
  };
}

/** The networks of the routes actually checked (Base Sepolia when none were checked). */
const networksOf = (report: StaticReport): string[] => {
  const networks = [...new Set(report.checkedRoutes.map((r) => r.network))];
  return networks.length ? networks : [BASE_SEPOLIA];
};

export function buildStaticReportDocument(
  productName: string,
  manifestPath: string,
  report: StaticReport,
  previous: PreviousManifests = { read: [], unreadable: [] },
): ReportDocument<ReportJson> {
  const manifestName = fileName(manifestPath);
  const networks = networksOf(report);
  const blocks: Block[] = [
    { type: 'title', text: [text(`${productName} ${T.reportTitle}`)] },
    {
      type: 'para',
      text: [
        text(`${T.manifestLabel} `),
        code(manifestName),
        text(
          ` · ${T.routesReadLabel} ${report.routesRead} · ${networks.length > 1 ? T.networksLabel : T.networkLabel} ${networks.join(', ')}`,
        ),
      ],
    },
    { type: 'para', text: [text(T.fromManifest)] },
  ];
  const notes: string[] = [T.fromManifest];
  const information: ReportJson['information'] = [];
  const infoList = (lead: string, items: Line[]) => {
    blocks.push({ type: 'list', lead: [text(lead)], items });
    information.push({ text: lead, items: items.map(plain) });
  };
  const note = (s: string, strong = false) => {
    blocks.push({ type: 'para', text: [strong ? { t: s, strong: true } : text(s)] });
    notes.push(s);
  };

  if (previous.read.length)
    infoList(
      T.previousLabel,
      previous.read.map((p) => [code(fileName(p))]),
    );
  if (previous.unreadable.length) {
    infoList(
      T.previousUnreadableHeading,
      previous.unreadable.map((p) => [code(fileName(p.path)), text(`: ${p.reason}`)]),
    );
  }
  if (report.mixedSchemes) note(T.schemesSeparate);
  if (!report.checkedRoutes.length) note(report.routesRead ? T.nothingChecked : T.nothingFixed, true);
  if (report.skippedRoutes.length) {
    infoList(
      T.skippedRoutes,
      report.skippedRoutes.map((r) => [code(r.route), text(` (${r.network})`)]),
    );
  }
  if (report.otherNetworkRoutes.length) {
    infoList(
      T.otherNetworks,
      report.otherNetworkRoutes.map((r) => [code(r.route), ...tierSuffix(r), text(` (${r.network})`)]),
    );
  }
  if (report.notExported.length) {
    infoList(
      T.notExportedHeading,
      report.notExported.map((n) => [code(n.route), text(`: ${NOT_EXPORTED_TEXT[n.reason]}`)]),
    );
    note(T.notExportedOverall, true);
  }
  if (report.perResourceRoutes.length) {
    infoList(
      T.perResourceLeftOut,
      report.perResourceRoutes.map((r) => [code(r.route), text(' ('), manifestPayee(r), text(')')]),
    );
  }
  if (report.hasTiers) note(T.queryVariantsNotTried);
  for (const group of report.sharedPayout) {
    infoList(
      T.sharedPayout,
      group.map((r) => routeItem(ref(r), report.mixedSchemes).line),
    );
  }
  if (report.history.moved.length) {
    infoList(
      T.movedHeading,
      report.history.moved.map(({ now, earlier }) => [
        code(now.route),
        ...tierSuffix(now),
        text(` (${T.wasLabel} `),
        manifestPayee(earlier),
        text(`, ${T.nowLabel} `),
        manifestPayee(now),
        text(')'),
      ]),
    );
  }
  if (report.history.reusedOtherTerms.length) {
    infoList(
      T.reusedOtherTermsHeading,
      report.history.reusedOtherTerms.map(({ now, earlier }) => [
        code(now.route),
        ...tierSuffix(now),
        text(' ('),
        manifestPayee(now),
        text(`; ${T.earlierGivenTo} `),
        code(earlier.route),
        text(')'),
      ]),
    );
  }
  const counts = Object.fromEntries(
    OUTCOMES.map((o) => [o, report.results.filter((r) => r.outcome === o).length]),
  ) as Record<Outcome, number>;
  blocks.push({
    type: 'table',
    head: [T.outcomeCount, T.count],
    rows: OUTCOMES.map((o) => [OUTCOME_LABEL[o], String(counts[o])]),
  });

  const checks: JsonCheck[] = [];
  for (const id of [...new Set(report.results.map((r) => r.checkId))]) {
    const entry = entryFor(id);
    const results = report.results.filter((r) => r.checkId === id);
    blocks.push({
      type: 'h2',
      text: [text(`${entry.id}: ${entry.title} (${T.versionLabel} ${entry.version}, ${entry.status})`)],
    });
    const jsonResults: JsonResult[] = [];
    for (const r of results) {
      const built = resultBlocks(entry, r, results, report.mixedSchemes);
      blocks.push(...built.blocks);
      jsonResults.push(built.json);
    }
    let fix: JsonCheck['fix'] = null;
    if (results.some((r) => r.outcome === 'found-a-problem')) {
      const built = fixBlocks(entry, T.fromManifest);
      blocks.push(...built.blocks);
      fix = built.json;
    }
    checks.push({
      checkId: entry.id,
      title: entry.title,
      version: entry.version,
      status: entry.status,
      results: jsonResults,
      fix,
    });
  }
  blocks.push({ type: 'rule' }, { type: 'para', text: [text(T.coverage)] });
  return {
    blocks,
    json: {
      formatVersion: REPORT_JSON_VERSION,
      kind: 'report',
      manifest: manifestName,
      routesRead: report.routesRead,
      networksChecked: networks,
      overall: { outcome: report.overall, label: OUTCOME_LABEL[report.overall] },
      exitCode: report.exitCode,
      counts,
      notes,
      information,
      checks,
      coverage: T.coverage,
    },
  };
}

export function buildInvalidManifestDocument(
  productName: string,
  manifestPath: string,
  reason: string,
  issues: string[],
): ReportDocument<InvalidManifestJson> {
  const manifestName = fileName(manifestPath);
  const label = OUTCOME_LABEL['could-not-verify'];
  const cleanIssues = issues.map((i) => i.replace(/`/g, "'"));
  const blocks: Block[] = [
    { type: 'title', text: [text(`${productName} ${T.reportTitle}`)] },
    { type: 'para', text: [text(`${T.manifestLabel} `), code(manifestName)] },
    { type: 'para', text: [{ t: label, strong: true }, text(`: ${T.invalidManifest}`)] },
    { type: 'para', text: [text(reason)] },
    ...(cleanIssues.length ? [{ type: 'list', items: cleanIssues.map((i) => [code(i)]) } as Block] : []),
    { type: 'rule' },
    { type: 'para', text: [text(T.coverage)] },
  ];
  return {
    blocks,
    json: {
      formatVersion: REPORT_JSON_VERSION,
      kind: 'invalid-manifest',
      manifest: manifestName,
      overall: { outcome: 'could-not-verify', label },
      exitCode: 2,
      text: T.invalidManifest,
      reason,
      issues: cleanIssues,
      coverage: T.coverage,
    },
  };
}

// ---- Live runs ----
//
// A report of live results, kept apart from the static report (a separate kind). For each result it
// shows the registry's live text for its outcome when the sub-check has one, otherwise the entry's
// outcome text, and never a static text. Every result that does not pass LiveCheckResultSchema is
// shown, as could not verify, under its own heading; nothing is dropped. Its JSON is the kind
// 'live-report', checked by ReportJsonSchema in json.ts. Nothing calls this yet.

/** One live result as the report shows it. */
export interface LiveJsonResult {
  subCheckId: string;
  title: string;
  outcome: Outcome;
  label: string;
  severity: string | null;
  text: string;
  note: string | null;
  /** The note's code, for a program to read; null exactly when there is no note. */
  noteCode: LiveNoteCode | null;
  settlement: string;
  /** The settlement label's code, for a program to read; null only with the note input-invalid. */
  settlementPath: LiveSettlementLabel | null;
  counts: LiveCheckResult['counts'];
  testCopy: boolean;
}
export interface LiveJsonCheck {
  checkId: string;
  title: string;
  version: number;
  status: string;
  results: LiveJsonResult[];
  fix: JsonCheck['fix'];
}
export interface LiveReportJson {
  formatVersion: number;
  kind: 'live-report';
  service: string;
  overall: { outcome: Outcome; label: string };
  exitCode: 0 | 1 | 2;
  counts: Record<Outcome, number>;
  notes: string[];
  checks: LiveJsonCheck[];
  unreadable: { outcome: 'could-not-verify'; label: string; note: string; noteCode: 'result-unreadable' }[];
  /** The payment requests counted against the checks' budgets (an upper bound on those sent), or null. */
  requestsCounted: number | null;
  coverage: string;
}

/** A whole number 0 or more; anything else counts as not given (null). */
const requestsCountOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;

/** The requests-counted line and the sentence after it, or nothing when no count was given. */
const requestsCountedBlocks = (n: number | null): Block[] =>
  n === null ? [] : [{ type: 'para', text: [text(`${L.requestsCountedLabel} ${n}. ${L.requestsCountedUpperBound}`)] }];

/** The payment flows a live report names; a route that states any other shows as other. */
export const PAYMENT_FLOWS: readonly string[] = Object.freeze(['upfront', 'escrow', 'authorization']);
/**
 * The transfer methods a live report names: the three the x402 EVM exact-scheme file names. The main
 * specification calls the values mechanism-defined, so the list is open: a route that states any other,
 * transaction-proof and a spelling such as eip-3009 included, shows as other.
 */
export const TRANSFER_METHODS: readonly string[] = Object.freeze(['eip3009', 'permit2', 'erc7710']);

/** What the run says the route itself stated: information only, never part of any outcome or note. */
export interface LiveRouteTerms {
  paymentFlow?: unknown;
  transferMethod?: unknown;
}

/** Not stated (undefined or null), a value on the list as it is, or other: never the route's own text. */
const shownAs = (v: unknown, known: readonly string[]): string | null => {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' && known.includes(v) ? v : RT.other;
};

/** The one information line, or nothing when neither is stated or the facts cannot be read. */
function routeTermsBlocks(terms: unknown): Block[] {
  try {
    if (typeof terms !== 'object' || terms === null) return [];
    const t = terms as LiveRouteTerms;
    const flow = shownAs(t.paymentFlow, PAYMENT_FLOWS);
    const method = shownAs(t.transferMethod, TRANSFER_METHODS);
    const parts = [
      ...(flow === null ? [] : [`${RT.paymentFlowLabel} ${flow}.`]),
      ...(method === null ? [] : [`${RT.transferMethodLabel} ${method}.`]),
    ];
    return parts.length === 0 ? [] : [{ type: 'para', text: [text(parts.join(' '))] }];
  } catch {
    return [];
  }
}

/** The sub-checks whose live results carry the extra line about a test copy of a seller. */
const TEST_COPY_CHECKS = ['X402-06'];

/** Each input checked once; a value that cannot be read, or fails the schema, is null. */
function readLiveResults(results: unknown): (LiveCheckResult | null)[] {
  let items: unknown[];
  try {
    items = Array.isArray(results) ? Array.from(results as unknown[]) : [results];
  } catch {
    return [null];
  }
  return items.map((v) => {
    try {
      const parsed = LiveCheckResultSchema.safeParse(v);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  });
}

function liveEntry(checkId: string): CheckEntry | null {
  const e = getCheck(checkId);
  return e && (e.status === 'active' || e.status === 'experimental') ? e : null;
}

/**
 * The outcome text. A could-not-verify result with a note shows only its note sentence. Otherwise the
 * live text for this outcome if the sub-check has one, else the entry's outcome text. Never a static text.
 */
function liveResultText(entry: CheckEntry, r: LiveCheckResult): string {
  if (r.outcome === 'could-not-verify' && r.note !== null) return LIVE_NOTE_TEXT[r.note];
  const sub = entry.subChecks.find((s) => s.id === r.subCheckId);
  return sub?.live?.[r.outcome] ?? entry.outcomes[r.outcome];
}

const settlementLine = (r: LiveCheckResult): string =>
  r.settlementPath === null
    ? L.settlementPathNotGiven
    : `${L.settlementPathLabel} ${SETTLEMENT_PATH_TEXT[r.settlementPath]}`;

const countsLine = (c: LiveCheckResult['counts']): string =>
  `${L.countsLabel} ${c.copies} ${L.countMade}, ${c.sent} ${L.countSent}, ${c.delivered} ${L.countDelivered}, ${c.refused} ${L.countRefused}, ${c.unclear} ${L.countUnclear}.`;

/** Notes for a part that was never tried. Only its heading differs: its outcome is still could-not-verify. */
const NOT_TRIED: readonly (string | null)[] = ['left-out', 'outside-no-query', 'other-part-ran'];
const liveLabel = (r: LiveCheckResult): string =>
  NOT_TRIED.includes(r.note) ? L.leftOutLabel : OUTCOME_LABEL[r.outcome];

function liveResultBlocks(entry: CheckEntry, r: LiveCheckResult): { blocks: Block[]; json: LiveJsonResult } {
  const sub = entry.subChecks.find((s) => s.id === r.subCheckId);
  const title = sub?.title ?? r.subCheckId;
  const severity = r.outcome === 'found-a-problem' ? entry.severity : null;
  const heading: Line = [text(`${r.subCheckId}: ${liveLabel(r)}`)];
  if (severity) heading.push(text(` (${T.severityLabel} ${severity})`));
  const sentence = liveResultText(entry, r);
  const note = r.note === null ? null : LIVE_NOTE_TEXT[r.note];
  const settlement = settlementLine(r);
  const testCopy = TEST_COPY_CHECKS.includes(r.checkId);
  const blocks: Block[] = [
    { type: 'h3', text: heading },
    { type: 'para', text: [text(title)] },
    // The note sentence is the outcome text when there is one, so it is shown once.
    { type: 'para', text: [text(sentence)] },
    ...(note === null || note === sentence ? [] : [{ type: 'para', text: [text(note)] } as Block]),
    { type: 'para', text: [text(settlement)] },
    ...(testCopy ? [{ type: 'para', text: [text(L.testCopy)] } as Block] : []),
    { type: 'para', text: [text(countsLine(r.counts))] },
    { type: 'para', text: [text(L.fromLiveRun)] },
  ];
  return {
    blocks,
    json: {
      subCheckId: r.subCheckId,
      title,
      outcome: r.outcome,
      label: OUTCOME_LABEL[r.outcome],
      severity,
      text: sentence,
      note,
      noteCode: r.note,
      settlement,
      settlementPath: r.settlementPath,
      counts: { ...r.counts },
      testCopy,
    },
  };
}

/** A report that says only that the results could not be read; used if building the full report fails. */
function unreadableOnly(
  productName: string,
  service: string,
  requestsCounted: number | null,
): ReportDocument<LiveReportJson> {
  const label = OUTCOME_LABEL['could-not-verify'];
  const note = LIVE_NOTE_TEXT['result-unreadable'];
  return {
    blocks: [
      { type: 'title', text: [text(`${productName} ${L.liveReportTitle}`)] },
      { type: 'para', text: [text(`${L.serviceLabel} `), code(service)] },
      { type: 'para', text: [text(L.fromLiveRun)] },
      { type: 'h2', text: [text(L.unreadableHeading)] },
      { type: 'h3', text: [text(label)] },
      { type: 'para', text: [text(note)] },
      ...requestsCountedBlocks(requestsCounted),
      { type: 'rule' },
      { type: 'para', text: [text(L.coverage)] },
    ],
    json: {
      formatVersion: REPORT_JSON_VERSION,
      kind: 'live-report',
      service,
      overall: { outcome: 'could-not-verify', label },
      exitCode: 2,
      counts: { 'found-a-problem': 0, 'found-no-problem': 0, 'could-not-verify': 1, 'not-applicable': 0 },
      notes: [L.fromLiveRun],
      checks: [],
      unreadable: [{ outcome: 'could-not-verify', label, note, noteCode: 'result-unreadable' }],
      requestsCounted,
      coverage: L.coverage,
    },
  };
}

/**
 * The report of live results. Pure and never throws. Overall outcome and exit code come from the
 * same rules as the static report: a problem gives 1, anything that could not be verified gives 2,
 * otherwise 0. A result that cannot be read counts as could not verify, and so does an empty list.
 * Every live report ends with the coverage line. requestsCounted, when it is a whole number 0 or more,
 * is shown just before that line; anything else counts as not given and shows nothing. routeTerms, the
 * payment flow and transfer method the route stated, gives one information line before that, only when
 * at least one is stated: a value off the fixed lists shows as other. It changes no outcome, count,
 * note, exit code or JSON field.
 */
export function buildLiveReportDocument(
  productName: string,
  targetName: string,
  results: readonly LiveCheckResult[],
  requestsCounted?: number,
  routeTerms?: LiveRouteTerms,
): ReportDocument<LiveReportJson> {
  const product = typeof productName === 'string' ? productName : '';
  const service = typeof targetName === 'string' ? targetName : '';
  const counted = requestsCountOf(requestsCounted);
  try {
    const read = readLiveResults(results);
    const valid = read.filter((r): r is LiveCheckResult => r !== null && liveEntry(r.checkId) !== null);
    const unreadableCount = read.length - valid.length;
    const outcomes = [
      ...valid.map((r) => ({ outcome: r.outcome })),
      ...Array.from({ length: unreadableCount }, () => ({ outcome: 'could-not-verify' as const })),
    ];
    const counts = Object.fromEntries(
      OUTCOMES.map((o) => [o, outcomes.filter((r) => r.outcome === o).length]),
    ) as Record<Outcome, number>;
    // No result at all says nothing about the service: could not verify, exit 2.
    const noneRun = read.length === 0;
    const notes = noneRun ? [L.fromLiveRun, L.noneRun] : [L.fromLiveRun];
    const blocks: Block[] = [
      { type: 'title', text: [text(`${product} ${L.liveReportTitle}`)] },
      { type: 'para', text: [text(`${L.serviceLabel} `), code(service)] },
      { type: 'para', text: [text(L.fromLiveRun)] },
      // With no result there is nothing to count: the overall label and the reason replace the table,
      // as in the invalid-manifest report. The JSON still holds the counts, all zero.
      noneRun
        ? {
            type: 'para',
            text: [{ t: OUTCOME_LABEL['could-not-verify'], strong: true }, text(`: ${L.noneRun}`)],
          }
        : {
            type: 'table',
            head: [T.outcomeCount, T.count],
            rows: OUTCOMES.map((o) => [OUTCOME_LABEL[o], String(counts[o])]),
          },
    ];
    const checks: LiveJsonCheck[] = [];
    for (const id of [...new Set(valid.map((r) => r.checkId))]) {
      const entry = liveEntry(id) as CheckEntry;
      const results = valid.filter((r) => r.checkId === id);
      blocks.push({
        type: 'h2',
        text: [text(`${entry.id}: ${entry.title} (${T.versionLabel} ${entry.version}, ${entry.status})`)],
      });
      const jsonResults: LiveJsonResult[] = [];
      for (const r of results) {
        const built = liveResultBlocks(entry, r);
        blocks.push(...built.blocks);
        jsonResults.push(built.json);
      }
      let fix: JsonCheck['fix'] = null;
      if (results.some((r) => r.outcome === 'found-a-problem')) {
        const built = fixBlocks(entry, L.fromLiveRun);
        blocks.push(...built.blocks);
        fix = built.json;
      }
      checks.push({
        checkId: entry.id,
        title: entry.title,
        version: entry.version,
        status: entry.status,
        results: jsonResults,
        fix,
      });
    }
    const unreadable: LiveReportJson['unreadable'] = [];
    if (unreadableCount > 0) {
      blocks.push({ type: 'h2', text: [text(L.unreadableHeading)] });
      for (let i = 0; i < unreadableCount; i++) {
        const label = OUTCOME_LABEL['could-not-verify'];
        const note = LIVE_NOTE_TEXT['result-unreadable'];
        blocks.push({ type: 'h3', text: [text(label)] }, { type: 'para', text: [text(note)] });
        unreadable.push({ outcome: 'could-not-verify', label, note, noteCode: 'result-unreadable' });
      }
    }
    blocks.push(
      ...routeTermsBlocks(routeTerms),
      ...requestsCountedBlocks(counted),
      { type: 'rule' },
      { type: 'para', text: [text(L.coverage)] },
    );
    const overall: Outcome = noneRun ? 'could-not-verify' : overallOf(outcomes);
    return {
      blocks,
      json: {
        formatVersion: REPORT_JSON_VERSION,
        kind: 'live-report',
        service,
        overall: { outcome: overall, label: OUTCOME_LABEL[overall] },
        exitCode: noneRun ? 2 : exitCodeFor(outcomes),
        counts,
        notes,
        checks,
        unreadable,
        requestsCounted: counted,
        coverage: L.coverage,
      },
    };
  } catch {
    return unreadableOnly(product, service, counted);
  }
}
