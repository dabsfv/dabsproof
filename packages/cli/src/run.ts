// The CLI, as a pure function so tests can call it. It reads only the manifests, log files or source
// files named on the command line and sends nothing anywhere. With --format json, standard output holds only the
// JSON document, whatever happens, and nothing is written to standard error.
import { brand } from '@dabsproof/brand';
import {
  analyse,
  buildInvalidManifestDocument,
  buildStaticReportDocument,
  checkCodeFiles,
  checkLogFiles,
  isLogMarker,
  loadManifest,
  type Manifest,
  type ReadResult,
  type ReportDocument,
  refusedJson,
  renderCodeReport,
  renderHtml,
  renderJson,
  renderLogReport,
  renderMarkdown,
  renderTerminal,
  usageErrorJson,
} from '@dabsproof/core';

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: 0 | 1 | 2;
}

export const FORMATS = ['terminal', 'markdown', 'json', 'html'] as const;
export type Format = (typeof FORMATS)[number];

export const usage = (): string =>
  `Usage: ${brand.cliName} check <manifest.json> [--previous <earlier-manifest.json>]... [--format terminal|markdown|json|html]`;

/** The usage of check-logs, with the marker's rule. An argument is never repeated back. */
export const logsUsage = (): string =>
  `Usage: ${brand.cliName} check-logs <log-file>... --marker <word> [--format terminal|markdown|json|html]
The marker is a word you put in your paid test request, for example in the query string. It needs at least 8 characters: letters, digits, hyphens and underscores only, starting with a letter or digit.`;

/** The usage of check-code. An argument is never repeated back. */
export const codeUsage = (): string =>
  `Usage: ${brand.cliName} check-code <source-file>... [--format terminal|markdown|json|html]`;

/** Takes --format out of the arguments first, so a JSON request is honoured even when the rest is wrong. */
function takeFormat(argv: readonly string[]): { format: Format; rest: string[] } | null {
  const rest: string[] = [];
  let format: Format = 'terminal';
  let seen = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--format') {
      rest.push(argv[i] as string);
      continue;
    }
    const value = argv[i + 1];
    if (seen || !value || !(FORMATS as readonly string[]).includes(value)) return null;
    format = value as Format;
    seen = true;
    i++;
  }
  return { format, rest };
}

/** check <manifest> followed by any number of --previous <file>, oldest first. */
function parse(argv: readonly string[]): { file: string; previous: string[] } | null {
  const [command, file, ...rest] = argv;
  if (command !== 'check' || !file || file.startsWith('--')) return null;
  const previous: string[] = [];
  for (let i = 0; i < rest.length; i += 2) {
    const value = rest[i + 1];
    if (rest[i] !== '--previous' || !value || value.startsWith('--')) return null;
    previous.push(value);
  }
  return { file, previous };
}

/** check-logs followed by one or more files and one --marker <word>, in any order. */
function parseLogs(args: readonly string[]): { files: string[]; marker: string } | null {
  const files: string[] = [];
  let marker: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--marker') {
      const value = args[++i];
      if (marker !== null || !isLogMarker(value)) return null;
      marker = value;
    } else if (arg === '' || arg.startsWith('--')) return null;
    else files.push(arg);
  }
  return marker === null || files.length === 0 ? null : { files, marker };
}

const RENDER = { terminal: renderTerminal, markdown: renderMarkdown, json: renderJson, html: renderHtml } as const;
const render = (format: Format, doc: ReportDocument<unknown>): string => RENDER[format](doc);

function runLogs(argv: readonly string[], readLog?: (path: string) => ReadResult): RunResult {
  const taken = takeFormat(argv);
  const args = taken && parseLogs(taken.rest.slice(1));
  if (!args) {
    return taken?.format === 'json'
      ? { stdout: usageErrorJson(logsUsage()), stderr: '', exitCode: 2 }
      : { stdout: '', stderr: `${logsUsage()}\n`, exitCode: 2 };
  }
  const checked = checkLogFiles(args.files, args.marker, readLog);
  const stdout = renderLogReport(brand.productName, checked, RENDER[taken.format]);
  return { stdout, stderr: '', exitCode: checked.report.exitCode };
}

/** check-code followed by one or more files. */
function runCode(argv: readonly string[], readCode?: (path: string) => ReadResult): RunResult {
  const taken = takeFormat(argv);
  const files = taken?.rest.slice(1) ?? [];
  if (!taken || files.length === 0 || files.some((f) => f === '' || f.startsWith('--'))) {
    return taken?.format === 'json'
      ? { stdout: usageErrorJson(codeUsage()), stderr: '', exitCode: 2 }
      : { stdout: '', stderr: `${codeUsage()}\n`, exitCode: 2 };
  }
  const checked = checkCodeFiles(files, readCode);
  const stdout = renderCodeReport(brand.productName, checked, RENDER[taken.format]);
  return { stdout, stderr: '', exitCode: checked.report.exitCode };
}

/** readNamed is for tests only: the command itself always reads the files named. */
export function run(argv: readonly string[], readNamed?: (path: string) => ReadResult): RunResult {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    return { stdout: `${usage()}\n${logsUsage()}\n${codeUsage()}\n`, stderr: '', exitCode: 0 };
  }
  const command = (takeFormat(argv)?.rest ?? argv)[0];
  if (command === 'check-logs') return runLogs(argv, readNamed);
  if (command === 'check-code') return runCode(argv, readNamed);
  const taken = takeFormat(argv);
  if (!taken) return { stdout: '', stderr: `${usage()}\n`, exitCode: 2 };
  const { format, rest } = taken;
  const args = parse(rest);
  if (!args) {
    return format === 'json'
      ? { stdout: usageErrorJson(usage()), stderr: '', exitCode: 2 }
      : { stdout: '', stderr: `${usage()}\n`, exitCode: 2 };
  }
  const loaded = loadManifest(args.file);
  if (!loaded.ok) {
    if (loaded.kind === 'refused') {
      return format === 'json'
        ? { stdout: refusedJson(args.file, loaded.reason, usage()), stderr: '', exitCode: 2 }
        : { stdout: '', stderr: `${loaded.reason}\n${usage()}\n`, exitCode: 2 };
    }
    const doc = buildInvalidManifestDocument(brand.productName, args.file, loaded.reason, loaded.issues);
    return { stdout: render(format, doc), stderr: '', exitCode: 2 };
  }
  const previous: Manifest[] = [];
  const read: string[] = [];
  const unreadable: { path: string; reason: string }[] = [];
  for (const path of args.previous) {
    const p = loadManifest(path);
    if (p.ok) {
      previous.push(p.manifest);
      read.push(path);
    } else unreadable.push({ path, reason: p.reason });
  }
  const report = analyse(loaded.manifest, { previous, previousUnreadable: unreadable.length });
  const doc = buildStaticReportDocument(brand.productName, args.file, report, { read, unreadable });
  return { stdout: render(format, doc), stderr: '', exitCode: report.exitCode };
}
