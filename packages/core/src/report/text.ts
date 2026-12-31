// Every fixed sentence the report prints. pnpm lint:wording checks all of them.
import { MANIFEST_TEXT } from '../manifest/messages.js';
import type { CodeProblem } from '../material/check-code.js';
import type { LogProblem } from '../material/check-logs.js';
import { LIVE_NOTE_TEXT, type LiveSettlementLabel } from '../results/live.js';

export const REPORT_TEXT = Object.freeze({
  reportTitle: 'check report',
  fromManifest: 'Found from your route manifest, not from a live run.',
  nothingChecked: 'Nothing was checked: only Base Sepolia is checked.',
  skippedRoutes: 'These routes were not checked, because only Base Sepolia (eip155:84532) is checked:',
  sameMistake: 'Same mistake as above: fixing the repeated index fixes both.',
  noIndex: 'No route in this manifest uses an address index.',
  sharedHeading: 'These routes, as written in your manifest:',
  whatSomeoneCouldDo: 'What someone could do:',
  howToFix: 'How to fix',
  notAFix: 'Not a fix:',
  coverage:
    'This report covers only the manifest given. Nothing was sent to any server, and routes or settings that the manifest does not hold were not looked at.',
  invalidManifest: 'The manifest could not be checked, so nothing was checked.',
  manifestLabel: 'Manifest:',
  routesReadLabel: 'Routes read:',
  networkLabel: 'Network checked:',
  networksLabel: 'Networks checked:',
  escalationLead: 'The severity could rise to',
  escalationIf: 'if',
  severityLabel: 'severity:',
  versionLabel: 'version',
  schemesSeparate:
    'Routes with different payment schemes were compared separately. This report says nothing about whether a payment made under one scheme works on a route that uses another.',
  nothingFixed: 'Nothing was checked: no route had fixed payment terms in the configuration.',
  notExportedHeading: 'These routes could not be checked, because the configuration does not fix their payment terms:',
  notExportedOverall: 'Because of these routes, the overall result is could not verify.',
  perResourceLeftOut:
    'These routes give each item its own address. X402-03.cross-route and X402-03.dup-index did not compare them with any other route; X402-03.index-range-overlap below says whether their address ranges could be compared:',
  otherNetworks:
    'These routes are on networks other than Base Sepolia. They were checked from your route manifest only; live checks run on Base Sepolia only:',
  queryVariantsNotTried:
    'Tiers chosen by details of the request, such as a query string, were not tried; that is part of the live checks.',
  sharedPayout:
    'These routes are paid to the same address, and not all of them have the same price and terms. This is information, not a finding: this report did not check whether a payment for one works on another.',
  previousLabel: 'Earlier manifests compared:',
  previousUnreadableHeading: 'These earlier manifests could not be read:',
  movedHeading: 'These routes have a different payment address or index than in your earlier manifest:',
  reusedOtherTermsHeading:
    'These payment addresses or address indexes belonged to a different route in your earlier manifest, which had a different price or other terms:',
  earlierGivenTo: 'earlier given to',
  wasLabel: 'was',
  nowLabel: 'now',
  tierLabel: 'tier',
  schemeLabel: 'scheme',
  addressIndexLabel: 'address index',
  addressIndexesLabel: 'address indexes',
  rangeTo: 'to',
  baseIndexLabel: 'base address index',
  outcomeCount: 'Outcome',
  count: 'Count',
});

/** Fixed text for a report of a live run. Only buildLiveReportDocument uses it, and nothing calls that yet. */
export const LIVE_REPORT_TEXT = Object.freeze({
  fromLiveRun: 'From a live run.',
  settlementPathLabel: 'Settlement path:',
  settlementPathNotGiven: 'Settlement path: not given, because the run was refused before anything was sent.',
  liveReportTitle: 'live check report',
  serviceLabel: 'Service checked:',
  countsLabel: 'Payment requests in this result:',
  countMade: 'made',
  countSent: 'sent',
  countDelivered: 'answered with content',
  countRefused: 'refused with a request for payment',
  countUnclear: 'unclear',
  testCopy: 'This check was run against a test copy of a seller, pointed at our test facilitator.',
  unreadableHeading: 'Results that could not be read',
  leftOutLabel: 'Left out (could not verify)',
  noneRun: 'No live checks produced a result, so this report cannot say anything about your service.',
  requestsCountedLabel: "Payment requests counted against the checks' budgets:",
  requestsCountedUpperBound: 'This is an upper bound on the requests that were sent.',
  coverage:
    'This report covers only what these checks tried, through the settlement path shown with each result. It does not cover checks that were not run.',
});

/**
 * The one line a live report gives for the route's own payment flow and transfer method, when the run
 * states at least one. A value not on the fixed lists is shown as other, so the route's own text never
 * reaches a report.
 */
export const ROUTE_TERMS_TEXT = Object.freeze({
  paymentFlowLabel: 'Payment flow stated by the route:',
  transferMethodLabel: 'Transfer method stated by the route:',
  other: 'other',
});

/** Fixed text for a report on log files. */
export const LOG_REPORT_TEXT = Object.freeze({
  logReportTitle: 'log check report',
  source: 'This report comes from the log files you named, not from a live run.',
  fromLogs: 'Found from the log files you named, not from a live run.',
  filesHeading: 'Log files named:',
  fileLabel: 'file',
  ofLabel: 'of',
  lineLabel: 'line',
  linesReadLabel: 'lines read:',
  notRead: 'not read',
  nameWithheld: 'name not shown',
  markerLinesLabel: 'Lines that hold the marker word:',
  markerMeaning: 'You state that the request with the marker word was paid. This check cannot tell whether it was.',
  paymentsHeading: 'Lines that hold a signed payment:',
  unclearHeading: 'What could not be judged:',
  allFiles: 'all files',
  moreLabel: 'More, not listed here:',
  coverage:
    'This report covers only the log files named. They were read on this computer, and nothing was sent to any server. Logs kept anywhere else, such as a proxy or an error-tracking service, were not looked at.',
});

/** One plain sentence for each reason something in the log files could not be judged. */
export const LOG_PROBLEM_TEXT: Readonly<Record<LogProblem, string>> = Object.freeze({
  'no-files': 'No log file was named.',
  'no-marker': 'No line holds the marker word, so the logs may not cover the paid request.',
  'env-refused': MANIFEST_TEXT.envRefused,
  'key-refused': 'Files with a name that suggests a key are never read.',
  'cannot-open': 'The file could not be opened.',
  'not-a-file': 'This is not a file. Name each log file, never a folder.',
  'too-large': 'The file is larger than 20 MB.',
  compressed: 'The file is compressed. Unpack it first.',
  'not-text': 'The file is not plain text.',
  'lone-signature':
    'This line holds a value shaped like a signature, and this check could not tell whether it belongs to a payment.',
  'cut-short': 'This line holds something that looks like a payment that was cut short or broken up.',
  incomplete: 'The file took too much work to read to the end.',
  'name-withheld': 'The name of this file is not shown, because it may hold a value that must stay private.',
});

/** Fixed text for a report on source files. The words for a place are the log report's. */
export const CODE_REPORT_TEXT = Object.freeze({
  codeReportTitle: 'code check report',
  source: 'This report comes from reading the source files you named. Nothing was run.',
  fromCode: 'Found by reading the source files you named, not from a live run.',
  filesHeading: 'Source files named:',
  placesLabel: 'Places found where a facilitator address is used:',
  requestHeading: 'Places where the address may come from the request:',
  emptySettingHeading:
    'In these places the address comes from an environment setting. If that setting is empty or missing, the published client uses a facilitator address built into it, which you did not choose. This is information, not a finding:',
  coverage:
    'This report covers only the source files named. They were read on this computer as text, and nothing was sent to any server. Other files, and the values of your settings, were not looked at.',
});

/** One plain sentence for each reason something in the source files could not be judged. */
export const CODE_PROBLEM_TEXT: Readonly<Record<CodeProblem, string>> = Object.freeze({
  'no-files': 'No source file was named.',
  'no-place': 'No place where a facilitator address is used was found.',
  'env-refused': MANIFEST_TEXT.envRefused,
  'key-refused': LOG_PROBLEM_TEXT['key-refused'],
  'cannot-open': LOG_PROBLEM_TEXT['cannot-open'],
  'not-a-file': 'This is not a file. Name each source file, never a folder.',
  'too-large': 'The file is larger than 1 MB.',
  compressed: LOG_PROBLEM_TEXT.compressed,
  'not-text': LOG_PROBLEM_TEXT['not-text'],
  'cannot-parse':
    'The file could not be read as JavaScript or TypeScript. It may use syntax this check does not read, or be nested too deeply.',
  incomplete: LOG_PROBLEM_TEXT.incomplete,
  'no-url':
    'No address is given to the client here, or none may be given. The published client then uses a facilitator address built into it, which you did not choose.',
  'no-client':
    'The published resource server is given no client here, or may be given none. It then makes one that uses a facilitator address built into it, which you did not choose.',
  'request-tested':
    'The address used here comes from the request, after a test that may limit what it can be. This check does not judge that test.',
  'request-picks': 'Something in the request chooses which address is used here, or what comes after its host.',
  'not-followed':
    'The address used here comes from somewhere this check does not follow, such as another file, a function or its parameter.',
  'client-not-followed':
    'The client is used here in a way this check does not follow, or may not be the published client.',
  'fetch-not-followed': 'This check could not tell whether the address fetched here is a facilitator address.',
  'address-not-followed':
    'An address that looks like a facilitator address is made here, and this check could not tell where it is used.',
  'name-withheld': LOG_PROBLEM_TEXT['name-withheld'],
});

/** One plain line for each settlement label, shown after "Settlement path:". */
export const SETTLEMENT_PATH_TEXT: Readonly<Record<LiveSettlementLabel, string>> = Object.freeze({
  'public-facilitator': 'Through a public facilitator (the payment service that checks and settles payments).',
  'local-facilitator': 'Through our own facilitator, on a local copy of the test network.',
  'own-relayer': 'Through our own relayer, with no facilitator.',
  'seller-facilitator': 'Through the facilitator your service uses.',
});

/**
 * Every fixed sentence a seller can read: the static report text, the manifest messages, the log and code
 * report text, and the live report text, settlement lines and note sentences.
 */
export const reportSentences = (): string[] => [
  ...Object.values(REPORT_TEXT),
  ...Object.values(MANIFEST_TEXT),
  ...Object.values(LIVE_REPORT_TEXT),
  ...Object.values(ROUTE_TERMS_TEXT),
  ...Object.values(LOG_REPORT_TEXT),
  ...Object.values(LOG_PROBLEM_TEXT),
  ...Object.values(CODE_REPORT_TEXT),
  ...Object.values(CODE_PROBLEM_TEXT),
  ...Object.values(SETTLEMENT_PATH_TEXT),
  ...Object.values(LIVE_NOTE_TEXT),
];
