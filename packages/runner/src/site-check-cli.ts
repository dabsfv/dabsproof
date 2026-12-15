// The paid command for an outside site: the only built code that can spend there. In order, with nothing sent before
// the paid run: the arguments; the two files; the authorisation read and the plan; the plan shown and the
// number of payments asked for, which must be typed by a person at a terminal and must be the plan's total;
// the wallet checked by metadata only; the journal folder, which must be empty; the bundle file made, then the
// report file if one is asked for; the journal opened, new and for this run alone; then the paid run, the
// results, the report, the bundle and the report file, which holds exactly the report printed.
//
// A refusal before the paid run sends nothing, and one before the bundle file is made leaves no file. Nothing
// here reads the key, the environment or a setting: the key is read only by the signer, from the wallet folder
// below --home, when it signs. Nothing from the site, no header, no body and no part of a payment is printed
// or written. The plan, the question and every refusal go to stderr; the report goes to stdout.
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { brand } from '@dabsproof/brand';
import { buildLiveReportDocument, createRunContext, renderTerminal } from '@dabsproof/core';
import { type JournalHandle, openJournal } from './journal.js';
import { createReportFile } from './report-file.js';
import { readSiteAuthorisation, SITE_CHECKS } from './site-authorisation.js';
import { BUNDLE_SENTENCES, createBundleFile } from './site-bundle.js';
import { readSmall } from './site-cli.js';
import { GATE_SENTENCES } from './site-gate.js';
import { buildPaidBundle } from './site-paid-bundle.js';
import { runSitePaidChecks } from './site-paid-run.js';
import { PAY_TEXT } from './site-pay.js';
import { PLAN_SENTENCES, type PlanChoice, planRequests } from './site-plan.js';
import { PREFLIGHT_SENTENCES } from './site-preflight.js';
import { collectSiteResults } from './site-results.js';
import { walletFolderParts } from './wallet-path.js';

/** Words in capitals are filled in. */
export const PAID_CLI_SENTENCES = Object.freeze({
  usage:
    'Use: --authorisation FILE --signature FILE --bundle FILE --journal FOLDER --home FOLDER --payer ADDRESS --check CHECK, with --check once for each check, --burst only for a burst, and --report FILE only to keep the report in a new file. Every path must be a full path.',
  'authorisation-not-read': 'The authorisation file could not be read, so nothing was sent.',
  'signature-not-read': 'The signature file could not be read, so nothing was sent.',
  'plan-heading': 'Paid checks on HOST, with test USDC on Base Sepolia (eip155:84532)',
  'plan-check': 'Payments for CHECK: COUNT',
  'plan-payee': 'PATH pays ADDRESS',
  'plan-burst': 'X402-01 sends one payment as ten copies at once, as the authorisation allows.',
  'plan-total': 'Payments in all: COUNT. At most SPEND test USDC can be spent.',
  'plan-ask': 'Type the number of payments in all to go on. Anything else stops the run, and nothing is sent: ',
  'paid-no-terminal': 'This command needs a person at a terminal to type the number of payments, so nothing was sent.',
  'paid-no-answer': 'No number was typed, so nothing was sent.',
  'paid-typed': 'The number typed is not the number of payments in the plan, so nothing was sent.',
  'paid-none': 'No paid check was chosen, so nothing was sent.',
  'paid-input': 'The paid run was not set up correctly, so nothing was sent.',
  'wallet-not-ready': 'The wallet folder or key file is missing, is a link, or is open to others, so nothing was sent.',
  'journal-not-new': 'The journal folder must be new and empty, so nothing was sent.',
  'journal-not-opened': 'The journal could not be opened, so nothing was sent.',
  'paid-ran': 'Every chosen check ran.',
  'ended-early': 'The run ended early (CODE). The report shows what was found before that.',
  'payments-made': 'Payments signed: COUNT, of the TYPED you typed, for SPEND test USDC in all.',
  'payments-unknown': 'The number of payments made could not be read. Look at the journal before running again.',
  'paid-over': 'More payments were signed than were typed. Look at the journal before running again.',
  'not-checked': 'This run did not look at the chain: a payment counts as paid when the seller says so.',
  'report-not-written': 'The run has ended, but the report file could not be written. The report is still printed.',
  failed: 'Something went wrong, so it stopped.',
});
const T = PAID_CLI_SENTENCES;

export type PaidAnswer =
  | { readonly kind: 'no-terminal' }
  | { readonly kind: 'no-answer' }
  | { readonly kind: 'text'; readonly text: string };
export interface PaidDeps {
  /** The time in whole seconds. */
  readonly now: () => number;
  readonly uid: number;
  readonly repoRoot: string;
  /** Shows the plan and asks once. Only the entry file gives the real one. */
  readonly ask: (plan: readonly string[]) => Promise<PaidAnswer>;
}
export interface PaidOutput {
  readonly exitCode: 0 | 1 | 2;
  readonly stdout: string;
  readonly stderr: readonly string[];
}

const VALUE_FLAGS = ['--authorisation', '--signature', '--bundle', '--journal', '--home', '--payer'] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TYPED = /^(?:0|[1-9][0-9]{0,2})$/;
// The signer's own name and size for the key file; it does not export them.
const KEY_FILE = 'buyer.key';
const KEY_FILE_BYTES = 67;
const isFullPath = (p: unknown): p is string =>
  typeof p === 'string' && !p.includes('\0') && isAbsolute(p) && resolve(p) === p;
const stop = (...lines: string[]): PaidOutput => ({ exitCode: 2, stdout: '', stderr: lines });

type Args = Readonly<Record<ValueFlag, string>> & { readonly choice: PlanChoice; readonly report: string | null };

/** Every flag once (--check one to three times, --report at most once), --burst with no value. Null for anything else. */
function parse(argv: readonly string[]): Args | null {
  const given = new Map<string, string>();
  const checks: string[] = [];
  let burst = false;
  let report: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--burst') {
      if (burst) return null;
      burst = true;
      continue;
    }
    const value = argv[i + 1];
    if (typeof value !== 'string' || value === '' || value.startsWith('--')) return null;
    i += 1;
    if (a === '--check') {
      if (checks.includes(value) || !(SITE_CHECKS as readonly string[]).includes(value)) return null;
      checks.push(value);
    } else if (a === '--report') {
      if (report !== null || !isFullPath(value)) return null;
      report = value;
    } else if ((VALUE_FLAGS as readonly (string | undefined)[]).includes(a) && !given.has(a as string)) {
      given.set(a as string, value);
    } else {
      return null;
    }
  }
  if (checks.length === 0 || VALUE_FLAGS.some((f) => !given.has(f))) return null;
  const v = Object.fromEntries(given) as Record<ValueFlag, string>;
  const paths = [v['--authorisation'], v['--signature'], v['--bundle'], v['--journal'], v['--home']];
  if (!paths.every(isFullPath) || !ADDRESS.test(v['--payer'])) return null;
  return { ...v, choice: Object.freeze({ checks: Object.freeze(checks), burst }), report };
}

/** The wallet folder and key file by metadata only, as the signer will check them. The key is not read. */
function walletReady(home: string, uid: number): boolean {
  try {
    const folder = join(home, ...walletFolderParts());
    const dir = lstatSync(folder, { throwIfNoEntry: false });
    if (dir === undefined || dir.isSymbolicLink() || !dir.isDirectory() || dir.uid !== uid) return false;
    if ((dir.mode & 0o7777) !== 0o700) return false;
    const key = lstatSync(join(folder, KEY_FILE), { throwIfNoEntry: false });
    if (key === undefined || key.isSymbolicLink() || !key.isFile() || key.uid !== uid) return false;
    return (key.mode & 0o7777) === 0o600 && key.nlink === 1 && key.size === KEY_FILE_BYTES;
  } catch {
    return false;
  }
}

/** True only for a folder that can be listed and holds nothing. */
function emptyFolder(dir: string): boolean {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** Base units of test USDC (6 decimals) as plain text: 10000 is 0.01. */
const usdc = (units: bigint): string => {
  const digits = units.toString().padStart(7, '0');
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`.replace(/\.?0+$/, '');
};

/** The sentence for a code the paid run gives, from the list it belongs to. */
const SENTENCE_OF: Readonly<Record<string, string>> = Object.freeze({
  ...BUNDLE_SENTENCES,
  ...PLAN_SENTENCES,
  ...PREFLIGHT_SENTENCES,
  ...GATE_SENTENCES,
  ...PAY_TEXT,
  ...T,
});
const sentenceOf = (code: string): string => SENTENCE_OF[code] ?? T['ended-early'].replace('CODE', code);

/** The whole paid command. Never throws. */
export async function runPaidCli(argv: readonly string[], deps: PaidDeps): Promise<PaidOutput> {
  let journal: JournalHandle | null = null;
  try {
    const args = parse(argv);
    if (args === null) return stop(T.usage);
    const file = readSmall(args['--authorisation']);
    if (file === null) return stop(T['authorisation-not-read']);
    const signature = readSmall(args['--signature']);
    if (signature === null) return stop(T['signature-not-read']);
    const read = readSiteAuthorisation(file, deps.now());
    if (!read.ok) return stop(read.sentence);
    const a = read.authorisation;
    const planned = planRequests(a, args.choice);
    if (!planned.ok) return stop(planned.sentence);
    const { plan } = planned;
    const total = plan.payments[0] + plan.payments[1];
    if (total < 1) return stop(T['paid-none']);
    const ceiling = BigInt(total) * BigInt(a.limits.perSignature);
    const most = ceiling < BigInt(a.limits.perRun) ? ceiling : BigInt(a.limits.perRun);

    // The plan, then one question. Nothing has been sent, made or opened before the answer.
    const answer = await deps.ask([
      T['plan-heading'].replace('HOST', a.host),
      ...plan.perCheck.map((c) => T['plan-check'].replace('CHECK', c.check).replace('COUNT', String(c.payments))),
      ...a.routes.map((r) => T['plan-payee'].replace('PATH', r.path).replace('ADDRESS', r.payTo)),
      ...(args.choice.burst ? [T['plan-burst']] : []),
      T['plan-total'].replace('COUNT', String(total)).replace('SPEND', usdc(most)),
    ]);
    if (answer.kind === 'no-terminal') return stop(T['paid-no-terminal']);
    if (answer.kind === 'no-answer') return stop(T['paid-no-answer']);
    const typed = TYPED.test(answer.text) ? Number(answer.text) : null;
    if (typed !== total) return stop(T['paid-typed']);

    if (!walletReady(args['--home'], deps.uid)) return stop(T['wallet-not-ready']);
    // The journal folder before the bundle file, so that a journal refusal leaves no file.
    const dir = args['--journal'];
    if (!emptyFolder(dir)) return stop(T['journal-not-new']);
    const made = createBundleFile(args['--bundle']);
    if (!made.ok) return stop(made.sentence);
    // The report file at the same step, before anything is sent. A refusal here leaves the bundle file empty.
    const report = args.report === null ? null : createReportFile(args.report);
    if (report !== null && !report.ok) return stop(report.sentence);
    const opened = openJournal({ dir, repoRoot: deps.repoRoot, run: `site-${randomBytes(8).toString('hex')}` });
    if (!opened.ok) return stop(T['journal-not-opened']);
    journal = opened.journal;
    if (lstatSync(join(dir, 'journal.jsonl')).size !== 0) return stop(T['journal-not-new']);

    const startedAt = new Date(deps.now() * 1000).toISOString();
    const run = await runSitePaidChecks({
      authorisationFile: file,
      signatureFile: signature,
      now: deps.now(),
      choice: args.choice,
      typed,
      payer: args['--payer'],
      home: args['--home'],
      journal,
      ctx: createRunContext(),
    });
    journal.close();
    journal = null;
    const endedAt = new Date(deps.now() * 1000).toISOString();
    const collected = collectSiteResults(run.runs);
    const doc = buildLiveReportDocument(brand.productName, a.host, collected.results, run.requests.total);
    const over = run.made > typed;
    const exitCode = over ? 2 : doc.json.exitCode;
    const code = over ? 'paid-over' : (run.code ?? 'paid-ran');
    const bundle = buildPaidBundle({
      authorisation: a,
      authorisationSha256: createHash('sha256').update(file).digest('hex'),
      startedAt,
      endedAt,
      proofChecks: run.proof === null ? [] : [{ at: startedAt, code: run.proof }],
      routes: run.routes,
      requests: run.requests,
      choice: args.choice,
      typed,
      signed: run.made,
      payments: collected.payments,
      checks: collected.checks,
      unreadable: collected.unreadable,
      outcome: { code, sentence: sentenceOf(code), exitCode },
    });
    const written = made.file.write(bundle);
    const spent =
      collected.payments === null
        ? T['payments-unknown']
        : T['payments-made']
            .replace('COUNT', String(run.made))
            .replace('TYPED', String(typed))
            .replace('SPEND', usdc(BigInt(collected.payments.spent)));
    const stdout = renderTerminal(doc);
    // The same text as printed, byte for byte. If it cannot be written, the report is still printed.
    const reported = report === null || report.file.write(stdout);
    return {
      exitCode: written && reported ? exitCode : 2,
      stdout,
      stderr: [
        ...(run.code === null ? [] : [sentenceOf(run.code)]),
        ...(over ? [T['paid-over']] : []),
        spent,
        T['not-checked'],
        ...(written ? [] : [BUNDLE_SENTENCES['bundle-not-written']]),
        ...(reported ? [] : [T['report-not-written']]),
      ],
    };
  } catch {
    return stop(T.failed);
  } finally {
    journal?.close();
  }
}
