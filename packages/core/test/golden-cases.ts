// The report cases used by the golden-file and format tests: every manifest fixture, the two
// runs with an earlier manifest, and one invalid manifest.
import { brand } from '@dabsproof/brand';
import {
  analyse,
  buildCodeReportDocument,
  buildInvalidManifestDocument,
  buildLiveReportDocument,
  buildLogReportDocument,
  buildStaticReportDocument,
  type CodeReport,
  describeIssues,
  type LiveCheckResult,
  type LogReport,
  loadManifest,
  MANIFEST_TEXT,
  ManifestSchema,
  type ReportDocument,
} from '../src/index.js';
import { FIXTURES, fixturePath, shownPath } from './fixtures.js';

export interface Case {
  name: string;
  doc: () => ReportDocument<unknown>;
}

const load = (name: string) => {
  const r = loadManifest(fixturePath(name));
  if (!r.ok) throw new Error(`${name} did not load`);
  return r.manifest;
};

const withPrevious = (name: string, prevName: string): Case => ({
  name: `${name}--previous-${prevName}`,
  doc: () =>
    buildStaticReportDocument(brand.productName, shownPath(name), analyse(load(name), { previous: [load(prevName)] }), {
      read: [shownPath(prevName)],
      unreadable: [],
    }),
});

/** A fixed invalid manifest, so its issues are the same on every run. */
const INVALID = {
  manifestVersion: 1,
  routes: [{ route: '/api/a', price: 'one', asset: '0x1', network: 'eip155:84532', index: 0, extra: 1 }],
};

export const CASES: Case[] = [
  ...FIXTURES.map(
    (name): Case => ({
      name,
      doc: () => buildStaticReportDocument(brand.productName, shownPath(name), analyse(load(name))),
    }),
  ),
  withPrevious('stale-reuse', 'stale-previous'),
  withPrevious('hd-moved', 'hd'),
  {
    name: 'invalid-manifest',
    doc: () => {
      const r = ManifestSchema.safeParse(INVALID);
      if (r.success) throw new Error('the invalid case parsed');
      return buildInvalidManifestDocument(
        brand.productName,
        'fixtures/manifests/invalid.json',
        MANIFEST_TEXT.wrongFormat,
        describeIssues(r.error.issues),
      );
    },
  },
];

// ---- Live report cases ----
// Kept apart from CASES: the format tests read CASES, and a live report's JSON carries codes (such as
// a settlement label) that its text does not show. Every input is invented and fixed: no time, digest,
// address or key, and the service is named only by its loopback address and port.

const SERVICE = '127.0.0.1:4319';
const counts = (copies: number, sent: number, delivered: number, refused: number, unclear: number) => ({
  copies,
  sent,
  delivered,
  refused,
  unclear,
});
const live = (o: Partial<LiveCheckResult>): LiveCheckResult => ({
  checkId: 'X402-02',
  checkVersion: 2,
  subCheckId: 'X402-02.balance-race',
  outcome: 'found-no-problem',
  verifiedBy: 'run',
  settlementPath: 'local-facilitator',
  counts: counts(2, 2, 1, 1, 0),
  note: null,
  ...o,
});
const liveCase = (name: string, results: readonly unknown[], requestsCounted?: number): Case => ({
  name,
  doc: () =>
    buildLiveReportDocument(brand.productName, SERVICE, results as readonly LiveCheckResult[], requestsCounted),
});

export const LIVE_CASES: Case[] = [
  liveCase('live-all-clear', [
    live({ checkId: 'X402-01', checkVersion: 1, subCheckId: 'X402-01.burst', counts: counts(10, 10, 1, 9, 0) }),
    live({}),
    live({ checkId: 'X402-04', checkVersion: 1, subCheckId: 'X402-04.paid-headers', counts: counts(1, 1, 1, 0, 0) }),
  ]),
  liveCase('live-balance-race-problem', [live({ outcome: 'found-a-problem', counts: counts(2, 2, 2, 0, 0) })]),
  liveCase('live-cache-problem', [
    live({
      checkId: 'X402-04',
      checkVersion: 1,
      subCheckId: 'X402-04.paid-headers',
      outcome: 'found-a-problem',
      counts: counts(1, 1, 1, 0, 0),
    }),
  ]),
  liveCase('live-could-not-verify', [
    live({
      checkId: 'X402-03',
      checkVersion: 6,
      subCheckId: 'X402-03.query-variants',
      outcome: 'could-not-verify',
      settlementPath: 'public-facilitator',
      counts: counts(2, 2, 0, 0, 2),
      note: 'no-reply',
    }),
  ]),
  liveCase('live-input-invalid', [
    live({
      checkId: 'X402-01',
      checkVersion: 0,
      subCheckId: 'X402-01.late-replay',
      outcome: 'could-not-verify',
      settlementPath: null,
      counts: counts(0, 0, 0, 0, 0),
      note: 'input-invalid',
    }),
  ]),
  liveCase('live-empty', []),
  liveCase('live-mixed', [
    live({
      checkId: 'X402-06',
      subCheckId: 'X402-06.standin-always-valid',
      outcome: 'found-a-problem',
      counts: counts(1, 1, 1, 0, 0),
    }),
    live({ checkId: 'X402-03', checkVersion: 6, subCheckId: 'X402-03.cross-route', counts: counts(3, 3, 2, 1, 0) }),
    live({ outcome: 'could-not-verify', counts: counts(2, 2, 2, 0, 0), note: 'balance-unclear' }),
    // A result that cannot be read: a static sub-check given as a live result.
    { ...live({}), subCheckId: 'X402-02.code-order' },
  ]),
  // The same results as live-all-clear, with a fixed count of payment requests.
  liveCase(
    'live-with-count',
    [
      live({ checkId: 'X402-01', checkVersion: 1, subCheckId: 'X402-01.burst', counts: counts(10, 10, 1, 9, 0) }),
      live({}),
      live({ checkId: 'X402-04', checkVersion: 1, subCheckId: 'X402-04.paid-headers', counts: counts(1, 1, 1, 0, 0) }),
    ],
    39,
  ),
];

// ---- Log report cases ----
// Results written here by hand: file names, line numbers and codes. No log text and no payment is needed.
const logCase = (name: string, o: Partial<LogReport>): Case => ({
  name,
  doc: () =>
    buildLogReportDocument(brand.productName, {
      files: [{ name: 'app.log', lines: 120 }],
      markerLines: 1,
      payments: [],
      unclear: [],
      outcome: 'found-no-problem',
      exitCode: 0,
      ...o,
    }),
});

export const LOG_CASES: Case[] = [
  logCase('logs-all-clear', {}),
  logCase('logs-problem', {
    files: [
      { name: 'app.log', lines: 120 },
      { name: 'app.log', lines: 45 },
    ],
    payments: [
      { file: 1, line: 12 },
      { file: 2, line: 3 },
    ],
    unclear: [{ problem: 'lone-signature', file: 2, line: 40 }],
    outcome: 'found-a-problem',
    exitCode: 1,
  }),
  logCase('logs-could-not-verify', {
    files: [
      { name: 'app.log', lines: 120 },
      { name: 'old.log.gz', lines: null },
      { name: null, lines: null },
    ],
    markerLines: 0,
    unclear: [
      { problem: 'cut-short', file: 1, line: 7 },
      { problem: 'compressed', file: 2, line: null },
      { problem: 'cannot-open', file: 3, line: null },
      { problem: 'name-withheld', file: 3, line: null },
      { problem: 'no-marker', file: null, line: null },
    ],
    outcome: 'could-not-verify',
    exitCode: 2,
  }),
];

// ---- Code report cases ----
// Results written here by hand, as for the log report. No source text is needed.
const codeCase = (name: string, o: Partial<CodeReport>): Case => ({
  name,
  doc: () =>
    buildCodeReportDocument(brand.productName, {
      files: [{ name: 'server.ts', lines: 80 }],
      places: 1,
      fromRequest: [],
      emptySetting: [],
      unclear: [],
      outcome: 'found-no-problem',
      exitCode: 0,
      ...o,
    }),
});

export const CODE_CASES: Case[] = [
  codeCase('code-all-clear', {}),
  codeCase('code-setting', { emptySetting: [{ file: 1, line: 9 }] }),
  codeCase('code-problem', {
    files: [
      { name: 'route.ts', lines: 80 },
      { name: 'route.ts', lines: 31 },
    ],
    places: 4,
    fromRequest: [
      { file: 1, line: 12 },
      { file: 2, line: 3 },
    ],
    emptySetting: [{ file: 1, line: 40 }],
    unclear: [{ problem: 'not-followed', file: 2, line: 20 }],
    outcome: 'found-a-problem',
    exitCode: 1,
  }),
  codeCase('code-could-not-verify', {
    files: [
      { name: 'server.ts', lines: 80 },
      { name: 'page.tsx', lines: null },
      { name: null, lines: null },
    ],
    places: 5,
    unclear: [
      { problem: 'no-url', file: 1, line: 4 },
      { problem: 'no-client', file: 1, line: 9 },
      { problem: 'request-tested', file: 1, line: 12 },
      { problem: 'request-picks', file: 1, line: 15 },
      { problem: 'not-followed', file: 1, line: 22 },
      { problem: 'client-not-followed', file: 1, line: 30 },
      { problem: 'fetch-not-followed', file: 1, line: 41 },
      { problem: 'address-not-followed', file: 1, line: 52 },
      { problem: 'cannot-parse', file: 2, line: null },
      { problem: 'cannot-open', file: 3, line: null },
      { problem: 'name-withheld', file: 3, line: null },
    ],
    outcome: 'could-not-verify',
    exitCode: 2,
  }),
  codeCase('code-no-place', {
    places: 0,
    unclear: [{ problem: 'no-place', file: null, line: null }],
    outcome: 'could-not-verify',
    exitCode: 2,
  }),
];

/** Golden files hold <productName> instead of the name, so the name stays only in brand. */
export const withoutName = (s: string): string => s.split(brand.productName).join('<productName>');
