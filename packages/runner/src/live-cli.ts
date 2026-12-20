// The live script, with no process wrapper yet: parseLiveArgs reads the argument list as text and checks
// it, and prepareLiveRun checks the journal folder, makes its eleven payment folders if they are missing,
// and opens all eleven journals before anything is sent. runLiveCli then builds the live check entries,
// runs them one after another and gives back the report in the chosen format. Nothing here reads any
// setting from the shell, the home folder, a wallet file or the command line, or prints: everything is
// passed in (the arguments, the repo folder, the user id, a clock, a random source, a sleep function and
// three folder helpers), and the output is returned as text with its exit code.
//
// A refusal is one fixed code line on stderr, nothing on stdout, and exit code 2. A journal that cannot be
// opened because an attempt in it was left unfinished also gets the payment name, the run, the attempt,
// the last event and the command that closes an unfinished attempt; one that is corrupt or full gets the
// payment name only, as that command cannot help with it. A run's stdout is only the report; its exit code
// is the report's own (0, 1 or 2). No output ever holds an absolute path, the home folder, an address, or
// anything signed.
//
// X402-06 is always left out (it needs a test copy of the seller started against a stand-in), and X402-02
// is left out unless the race wallet and chain are given and the chain answers with Base Sepolia's chain
// id. A left-out check shows as could-not-verify rows with the note left-out, so such a run never exits 0.
import { join } from 'node:path';
import { brand } from '@dabsproof/brand';
import { buildLiveReportDocument, renderHtml, renderJson, renderMarkdown, renderTerminal } from '@dabsproof/core';
import { ACK_COMMAND } from './ack-cli.js';
import { MAX_PER_RUN_UNITS, MAX_PER_SIGNATURE_UNITS } from './authorise.js';
import { RequestBudget } from './budget.js';
import { FUND_SELECTORS, FUND_USDC_ADDRESS } from './fund.js';
import { type JournalHandle, openJournal } from './journal.js';
import {
  buildLiveEntries,
  LIVE_ENTRY_CHECKS,
  LIVE_PAYMENT_NAMES,
  type LiveEntryCheck,
  type LivePaymentName,
  leftOutResults,
} from './live-entries.js';
import { type LiveRunEntry, runLiveChecks } from './live-run-all.js';
import { sendLocalJson } from './send.js';
import { checkTarget, type LocalTarget } from './target.js';

export const LIVE_FORMATS = ['terminal', 'markdown', 'json', 'html'] as const;
export type LiveFormat = (typeof LIVE_FORMATS)[number];

/** The settlement label for a seller on a local facilitator. */
export const LIVE_SETTLEMENT = 'local-facilitator';
/**
 * The settlement label for a seller on the one public test facilitator. The label is the caller's word:
 * the script never talks to a facilitator itself. It needs --facilitator-authorised naming exactly
 * PUBLIC_FACILITATOR_URL, and X402-02's race wallet and chain are refused with it, as the public
 * facilitator settles on a chain the script's loopback reads cannot see.
 */
export const PUBLIC_SETTLEMENT = 'public-facilitator';
/** The one public facilitator address the script may be told the seller uses; the demo seller's matches it. */
export const PUBLIC_FACILITATOR_URL = 'https://x402.org/facilitator';
/** The other two labels: known, but refused until their settlement paths exist. */
const NOT_YET = ['own-relayer', 'seller-facilitator'];
const AUTHORISED_FLAG = '--facilitator-authorised';

/** The checked arguments. Only paths, addresses and numbers as given and checked; nothing read from disk. */
export interface LiveArgs {
  target: LocalTarget;
  settlement: typeof LIVE_SETTLEMENT | typeof PUBLIC_SETTLEMENT;
  format: LiveFormat;
  home: string;
  payer: string;
  payee: string;
  route: string;
  crossRoute: string;
  journal: string;
  /** Whole base units, as decimal text. */
  maxPrice: string;
  maxSpend: string;
  leaveOut: readonly LiveEntryCheck[];
  /** X402-02's wallet and chain: all three given, or none. */
  race: { home: string; payer: string; chain: LocalTarget } | null;
}

export type LiveArgsCode =
  | 'argument-empty'
  | 'argument-unknown'
  | 'argument-repeated'
  | 'value-missing'
  | 'local-flag-required'
  | 'target-missing'
  | 'settlement-missing'
  | 'format-missing'
  | 'home-missing'
  | 'payer-missing'
  | 'payee-missing'
  | 'route-missing'
  | 'cross-route-missing'
  | 'journal-missing'
  | 'max-price-missing'
  | 'max-spend-missing'
  | 'target-not-loopback'
  | 'target-invalid'
  | 'settlement-not-supported'
  | 'settlement-invalid'
  | 'format-invalid'
  | 'home-not-absolute'
  | 'payer-invalid'
  | 'payee-invalid'
  | 'route-invalid'
  | 'cross-route-invalid'
  | 'routes-same'
  | 'journal-not-absolute'
  | 'max-price-invalid'
  | 'max-spend-invalid'
  | 'max-price-over-max-spend'
  | 'leave-out-invalid'
  | 'leave-out-repeated'
  | 'leave-out-all'
  | 'public-facilitator-not-authorised'
  | 'public-facilitator-mismatch'
  | 'race-not-on-public-chain'
  | 'race-arguments-partial'
  | 'race-home-not-absolute'
  | 'race-payer-invalid'
  | 'chain-not-loopback'
  | 'chain-invalid';

export type LivePrepareCode =
  | 'prepare-input-invalid'
  | 'journal-in-repo'
  | 'journal-in-config-folder'
  | 'journal-folder-missing'
  | 'journal-folder-not-a-folder'
  | 'journal-folder-not-owned'
  | 'journal-folder-mode-wrong'
  | 'journal-subfolder-invalid'
  | 'journal-subfolder-failed'
  | 'run-id-failed'
  // The journal's own refusals, passed on as they are.
  | 'journal-dir-invalid'
  | 'journal-unwritable'
  | 'journal-full'
  | 'journal-corrupt'
  | 'journal-unfinished-entry'
  | 'value-not-allowed';

/** A run refused after its journals were opened: the entries could not be built. */
export type LiveRunCode = 'entries-not-built' | 'run-input-invalid';

/** What the script would write and its exit code. */
export interface LiveCliOutput {
  stdout: string;
  stderr: string;
  exitCode: 2;
}

/** What a run would write: the report on stdout and the report's own exit code, or a refusal. */
export interface LiveRunOutput {
  stdout: string;
  stderr: string;
  exitCode: 0 | 1 | 2;
}

/** A refusal: nothing on stdout, one code line on stderr, exit code 2. */
export const refusal = (code: LiveArgsCode | LivePrepareCode | LiveRunCode): LiveCliOutput => ({
  stdout: '',
  stderr: `${code}\n`,
  exitCode: 2,
});

// The flags that take one value, in the order a missing one is reported.
const REQUIRED = [
  '--target',
  '--settlement',
  '--format',
  '--home',
  '--payer',
  '--payee',
  '--route',
  '--cross-route',
  '--journal',
  '--max-price',
  '--max-spend',
] as const;
const RACE = ['--race-home', '--race-payer', '--chain'] as const;
const VALUE_FLAGS: readonly string[] = [...REQUIRED, ...RACE, '--leave-out', AUTHORISED_FLAG];

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = /^0x0{40}$/;
const WHOLE = /^[1-9][0-9]{0,15}$/;
// A plain path: a slash, then path characters only (no query, fragment, space or backslash), no empty,
// "." or ".." segment, and no trailing slash unless the path is "/" itself.
const PATH_CHARS = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;

const isAddress = (v: string) => ADDRESS.test(v) && !ZERO_ADDRESS.test(v);
const isPlainPath = (v: string) =>
  PATH_CHARS.test(v) &&
  (v === '/' ||
    v
      .slice(1)
      .split('/')
      .every((s) => s !== '' && s !== '.' && s !== '..'));
/** A plain absolute folder path as text: starts with /, no NUL or backslash, no empty, "." or ".." segment. */
const isPlainAbsolute = (v: string) =>
  v.startsWith('/') &&
  v.length > 1 &&
  !v.includes('\0') &&
  !v.includes('\\') &&
  v
    .slice(1)
    .split('/')
    .every((s) => s !== '' && s !== '.' && s !== '..');

/** A loopback origin through the runner's target check, with the local flag already required. */
function loopback(v: string): { ok: true; target: LocalTarget } | { ok: false; notLoopback: boolean } {
  const t = checkTarget(v, { local: true });
  return t.ok ? { ok: true, target: t.target } : { ok: false, notLoopback: t.code === 'host-not-loopback-literal' };
}

/**
 * Checks the argument list, as text only. Every flag but --leave-out at most once; --local takes no
 * value; every other flag takes the next item as its value. Never throws: anything unreadable is a code.
 */
export function parseLiveArgs(args: unknown): { ok: true; args: LiveArgs } | { ok: false; code: LiveArgsCode } {
  const no = (code: LiveArgsCode) => ({ ok: false as const, code });
  try {
    if (!Array.isArray(args)) return no('argument-empty');
    const list = [...args] as unknown[];
    const given = new Map<string, string>();
    const leaveOutGiven: string[] = [];
    let local = false;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (typeof a !== 'string' || a === '') return no('argument-empty');
      if (a === '--local') {
        if (local) return no('argument-repeated');
        local = true;
        continue;
      }
      if (!VALUE_FLAGS.includes(a)) return no('argument-unknown');
      const value = list[i + 1];
      if (value === undefined) return no('value-missing');
      // An empty authorisation value is kept, so that it is refused below as not the one address.
      if (typeof value !== 'string' || (value === '' && a !== AUTHORISED_FLAG)) return no('argument-empty');
      if (value.startsWith('--')) return no('value-missing');
      i += 1;
      if (a === '--leave-out') {
        if (leaveOutGiven.includes(value)) return no('leave-out-repeated');
        leaveOutGiven.push(value);
        continue;
      }
      if (given.has(a)) return no('argument-repeated');
      given.set(a, value);
    }
    if (!local) return no('local-flag-required');
    for (const flag of REQUIRED) {
      if (!given.has(flag)) return no(`${flag.slice(2)}-missing` as LiveArgsCode);
    }
    const value = (flag: string) => given.get(flag) as string;

    const target = loopback(value('--target'));
    if (!target.ok) return no(target.notLoopback ? 'target-not-loopback' : 'target-invalid');

    const settlement = value('--settlement');
    if (settlement !== LIVE_SETTLEMENT && settlement !== PUBLIC_SETTLEMENT) {
      return no(NOT_YET.includes(settlement) ? 'settlement-not-supported' : 'settlement-invalid');
    }
    // The public label needs the one address, exactly; the address argument goes with that label only.
    // The value given is compared, never shown.
    const authorised = given.get(AUTHORISED_FLAG);
    const isPublic = settlement === PUBLIC_SETTLEMENT;
    if (isPublic && authorised === undefined) return no('public-facilitator-not-authorised');
    if (isPublic && authorised !== PUBLIC_FACILITATOR_URL) return no('public-facilitator-mismatch');
    if (!isPublic && authorised !== undefined) return no('argument-unknown');
    const format = value('--format');
    if (!(LIVE_FORMATS as readonly string[]).includes(format)) return no('format-invalid');
    const home = value('--home');
    if (!isPlainAbsolute(home)) return no('home-not-absolute');
    const payer = value('--payer');
    if (!isAddress(payer)) return no('payer-invalid');
    const payee = value('--payee');
    if (!isAddress(payee)) return no('payee-invalid');
    const route = value('--route');
    if (!isPlainPath(route)) return no('route-invalid');
    const crossRoute = value('--cross-route');
    if (!isPlainPath(crossRoute)) return no('cross-route-invalid');
    if (route === crossRoute) return no('routes-same');
    const journal = value('--journal');
    if (!isPlainAbsolute(journal)) return no('journal-not-absolute');

    const maxPrice = value('--max-price');
    if (!WHOLE.test(maxPrice) || BigInt(maxPrice) > MAX_PER_SIGNATURE_UNITS) return no('max-price-invalid');
    const maxSpend = value('--max-spend');
    if (!WHOLE.test(maxSpend) || BigInt(maxSpend) > MAX_PER_RUN_UNITS) return no('max-spend-invalid');
    if (BigInt(maxPrice) > BigInt(maxSpend)) return no('max-price-over-max-spend');

    for (const c of leaveOutGiven) {
      if (!(LIVE_ENTRY_CHECKS as readonly string[]).includes(c)) return no('leave-out-invalid');
    }
    if (leaveOutGiven.length === LIVE_ENTRY_CHECKS.length) return no('leave-out-all');
    const leaveOut = LIVE_ENTRY_CHECKS.filter((c) => leaveOutGiven.includes(c));

    const raceCount = RACE.filter((f) => given.has(f)).length;
    // The public facilitator settles on a chain the loopback --chain cannot be: X402-02 is left out.
    if (isPublic && raceCount !== 0) return no('race-not-on-public-chain');
    if (raceCount !== 0 && raceCount !== RACE.length) return no('race-arguments-partial');
    let race: LiveArgs['race'] = null;
    if (raceCount === RACE.length) {
      const raceHome = value('--race-home');
      if (!isPlainAbsolute(raceHome)) return no('race-home-not-absolute');
      const racePayer = value('--race-payer');
      if (!isAddress(racePayer)) return no('race-payer-invalid');
      const chain = loopback(value('--chain'));
      if (!chain.ok) return no(chain.notLoopback ? 'chain-not-loopback' : 'chain-invalid');
      race = { home: raceHome, payer: racePayer, chain: chain.target };
    }

    return {
      ok: true,
      args: Object.freeze({
        target: target.target,
        settlement: isPublic ? PUBLIC_SETTLEMENT : LIVE_SETTLEMENT,
        format: format as LiveFormat,
        home,
        payer,
        payee,
        route,
        crossRoute,
        journal,
        maxPrice,
        maxSpend,
        leaveOut: Object.freeze(leaveOut),
        race,
      }),
    };
  } catch {
    return no('argument-empty');
  }
}

/** What the folder helper gives for a path, without following a link; null if nothing is there. */
export interface FolderFacts {
  isDirectory: boolean;
  isSymbolicLink: boolean;
  uid: number;
  mode: number;
}

export interface LivePrepareDeps {
  /** The repo folder, so the journal folder can be kept out of it. */
  repoRoot: string;
  /** The current user's id, for the ownership checks. */
  uid: number;
  /** Whole seconds now; part of each run id. */
  clock: () => number;
  /** n random bytes; part of each run id. */
  random: (n: number) => Uint8Array;
  folders: {
    look: (path: string) => FolderFacts | null;
    /** Makes one folder (not its parents). */
    make: (path: string) => void;
    setMode: (path: string, mode: number) => void;
  };
}

export type LivePrepared = {
  ok: true;
  /** This prepare's run id stem; each payment's run id is the stem and its name. */
  run: string;
  journals: Readonly<Record<LivePaymentName, JournalHandle>>;
  /** Closes every journal. */
  close: () => void;
};

const FOLDER_MODE = 0o700;
/** The product's own config folder name, as journal.ts reads it. */
const CONFIG_FOLDER = (brand.configDir.split('/').pop() ?? '').toLowerCase();
const RUN_STEM = /^live-[0-9]{1,15}-[0-9a-f]{8}$/;

const goodFolder = (f: FolderFacts | null, uid: number) =>
  f?.isDirectory === true && !f.isSymbolicLink && f.uid === uid && (f.mode & 0o7777) === FOLDER_MODE;

/**
 * The lines about a journal that could not be opened, then its code line. No path is shown. With an
 * unfinished attempt: the payment, its run, attempt and last event, and the command that closes it.
 * Without one (a corrupt or full journal): the payment only, and no command, as it cannot help.
 */
function journalRefusal(
  name: LivePaymentName,
  code: LivePrepareCode,
  attempt: { run: string; att: number; last: string } | null,
): LiveCliOutput {
  const head = ['The journal for one payment could not be opened, so nothing was sent.', `  payment: ${name}`];
  const lines =
    attempt === null
      ? [...head, code]
      : [
          ...head,
          `  run: ${attempt.run}`,
          `  attempt: ${String(attempt.att)}`,
          `  last event: ${attempt.last}`,
          'To see or close an unfinished attempt, once no run is using the journal:',
          `  ${ACK_COMMAND} <journal folder>/${name}`,
          code,
        ];
  return { stdout: '', stderr: `${lines.join('\n')}\n`, exitCode: 2 };
}

/**
 * Checks the journal folder, makes any missing payment folder at 0700, and opens all eleven journals
 * with a fresh run id. Any refusal closes the journals already opened and sends nothing. Never throws.
 */
export function prepareLiveRun(
  args: LiveArgs,
  deps: LivePrepareDeps,
): LivePrepared | { ok: false; output: LiveCliOutput } {
  const opened: JournalHandle[] = [];
  const closeAll = () => {
    for (const j of opened) {
      try {
        j.close();
      } catch {
        // Nothing more can be done with it.
      }
    }
  };
  const no = (output: LiveCliOutput) => {
    closeAll();
    return { ok: false as const, output };
  };
  try {
    const { repoRoot, uid, clock, random, folders } = deps;
    if (
      typeof repoRoot !== 'string' ||
      !Number.isInteger(uid) ||
      typeof clock !== 'function' ||
      typeof random !== 'function' ||
      typeof folders?.look !== 'function' ||
      typeof folders.make !== 'function' ||
      typeof folders.setMode !== 'function'
    ) {
      return no(refusal('prepare-input-invalid'));
    }
    const root = args.journal;
    if (typeof root !== 'string' || !isPlainAbsolute(root)) return no(refusal('prepare-input-invalid'));
    // Before anything on disk is looked at or made: never inside the repo or the product's config folder.
    const lower = root.toLowerCase();
    const repo = repoRoot.toLowerCase();
    if (lower === repo || lower.startsWith(`${repo}/`)) return no(refusal('journal-in-repo'));
    const segments = lower.split('/');
    if (CONFIG_FOLDER === '' || segments.some((s, i) => s === '.config' && segments[i + 1] === CONFIG_FOLDER)) {
      return no(refusal('journal-in-config-folder'));
    }

    const top = folders.look(root);
    if (top === null) return no(refusal('journal-folder-missing'));
    if (top.isSymbolicLink || !top.isDirectory) return no(refusal('journal-folder-not-a-folder'));
    if (top.uid !== uid) return no(refusal('journal-folder-not-owned'));
    if ((top.mode & 0o7777) !== FOLDER_MODE) return no(refusal('journal-folder-mode-wrong'));

    for (const name of LIVE_PAYMENT_NAMES) {
      const dir = join(root, name);
      const there = folders.look(dir);
      if (there === null) {
        try {
          folders.make(dir);
          folders.setMode(dir, FOLDER_MODE);
        } catch {
          return no(refusal('journal-subfolder-failed'));
        }
        if (!goodFolder(folders.look(dir), uid)) return no(refusal('journal-subfolder-failed'));
      } else if (!goodFolder(there, uid)) {
        return no(refusal('journal-subfolder-invalid'));
      }
    }

    const now = clock();
    const bytes = random(4);
    if (!Number.isSafeInteger(now) || now < 0 || !(bytes instanceof Uint8Array) || bytes.length !== 4) {
      return no(refusal('run-id-failed'));
    }
    const run = `live-${now}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    if (!RUN_STEM.test(run)) return no(refusal('run-id-failed'));

    const journals: Partial<Record<LivePaymentName, JournalHandle>> = {};
    for (const name of LIVE_PAYMENT_NAMES) {
      const r = openJournal({ dir: join(root, name), repoRoot, run: `${run}-${name}` });
      if (r.ok) {
        opened.push(r.journal);
        journals[name] = r.journal;
        continue;
      }
      if (r.reason === 'journal-unfinished-entry') {
        const first = r.unfinished[0];
        return no(journalRefusal(name, r.reason, first === undefined ? null : first));
      }
      if (r.reason === 'journal-corrupt' || r.reason === 'journal-full') {
        return no(journalRefusal(name, r.reason, null));
      }
      return no(refusal(r.reason));
    }
    return {
      ok: true,
      run,
      journals: Object.freeze(journals as Record<LivePaymentName, JournalHandle>),
      close: closeAll,
    };
  } catch {
    return no(refusal('prepare-input-invalid'));
  }
}

// ---- the run ----

/** Base Sepolia's chain id: the race wallet's chain must answer with it before X402-02 is run. */
const RACE_CHAIN_ID = 84532n;
/** The race reader's own budget: at most 20 readings in all, one at a time. */
const READ_LIMITS = { requestsPerRoute: 20, burst: 1 } as const;
const READ_ROUTE = 'race-balance';
/** The check that is always left out of a run from the script. */
const ALWAYS_LEFT_OUT = 'X402-06';

/** Sends one JSON request to a local target within a budget, as send.ts does. */
export type LocalJsonSender = typeof sendLocalJson;

/** The race wallet's chain readings: the chain id first, then the balance as runBalanceRace takes it. */
export interface RaceReader {
  /** True only if the chain answers with Base Sepolia's chain id. Must be called before readBalance. */
  chainIdMatches: () => Promise<boolean>;
  /** The race wallet's test USDC balance, or null if it cannot be read or the chain id did not match. */
  readBalance: () => Promise<bigint | null>;
  /** The readings the reader's budget has granted. */
  readings: () => number;
}

const HEX_QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
const WORD = /^0x[0-9a-fA-F]{64}$/;

/**
 * The race wallet's reader, on the --chain address only, through send.ts, with its own budget of 20
 * readings, one at a time. The first reading is the chain id; balances are read only after it matched.
 * Every failed reading is null (or false), never an error. The sender is send.ts's unless a test gives one.
 */
export function raceReader(chain: LocalTarget, payer: string, send: LocalJsonSender = sendLocalJson): RaceReader {
  const budget = new RequestBudget(READ_LIMITS);
  let id = 0;
  let matched = false;
  const call = async (method: string, params: readonly unknown[]): Promise<string | null> => {
    try {
      id += 1;
      const asked = id;
      const r = await send(chain, budget, READ_ROUTE, '/', { jsonrpc: '2.0', id: asked, method, params });
      if (!r.ok || r.status !== 200) return null;
      const reply: unknown = JSON.parse(new TextDecoder().decode(r.body));
      if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) return null;
      const { id: answered, result } = reply as { id?: unknown; result?: unknown };
      return answered === asked && typeof result === 'string' ? result : null;
    } catch {
      return null;
    }
  };
  return {
    chainIdMatches: async () => {
      if (id !== 0) return matched;
      const result = await call('eth_chainId', []);
      matched = result !== null && HEX_QUANTITY.test(result) && BigInt(result) === RACE_CHAIN_ID;
      return matched;
    },
    readBalance: async () => {
      if (!matched) return null;
      const word = payer.toLowerCase().replace(/^0x/, '').padStart(64, '0');
      const result = await call('eth_call', [
        { to: FUND_USDC_ADDRESS, data: `${FUND_SELECTORS.balanceOf}${word}` },
        'latest',
      ]);
      return result !== null && WORD.test(result) ? BigInt(result) : null;
    },
    readings: () => budget.sent(),
  };
}

/** What a run needs besides the journal step's helpers: a sleep function for the race's pauses. */
export interface LiveRunDeps extends LivePrepareDeps {
  sleep: (ms: number) => Promise<unknown>;
}

/** The entry for a check that is always left out: its left-out rows, and nothing sent. */
const leftOutEntry = (checkId: string, label: string): LiveRunEntry => ({
  checkId,
  declaredLabel: label,
  start: async () => {
    const rows = leftOutResults(checkId, label);
    return { run: rows, convert: () => rows };
  },
});

/**
 * The entries a run starts: the builder's four, in its order, then X402-06 left out, last. X402-02 is
 * left out unless the race trio was given and its chain answered with Base Sepolia's chain id; the chain
 * is not asked at all if X402-02 was left out anyway. Internal: runLiveCli passes the reader it makes.
 */
export async function liveRunEntries(
  args: LiveArgs,
  prepared: LivePrepared,
  deps: Pick<LiveRunDeps, 'clock' | 'random' | 'sleep'>,
  reader: RaceReader | null,
): Promise<
  { ok: true; entries: readonly LiveRunEntry[]; leftOut: readonly string[] } | { ok: false; code: LiveRunCode }
> {
  const leaveOut: string[] = [...args.leaveOut];
  let race: { home: string; payer: string } | null = null;
  if (!leaveOut.includes('X402-02')) {
    if (args.race !== null && reader !== null && (await reader.chainIdMatches())) {
      race = { home: args.race.home, payer: args.race.payer };
    } else {
      leaveOut.push('X402-02');
    }
  }
  const leftOut = LIVE_ENTRY_CHECKS.filter((c) => leaveOut.includes(c));
  const built = buildLiveEntries({
    target: args.target,
    route: args.route,
    crossRoute: args.crossRoute,
    payee: args.payee,
    buyer: { home: args.home, payer: args.payer },
    raceBuyer: race,
    readBalance: race === null || reader === null ? null : reader.readBalance,
    sleep: deps.sleep,
    // One payment's price is taken as the per-signature cap: the race wallet must hold exactly that, and
    // earlier payments are counted at it, so the per-run cap is reached no later than with the real price.
    price: args.maxPrice,
    perSignatureCap: args.maxPrice,
    perRunCap: args.maxSpend,
    label: args.settlement,
    journals: prepared.journals,
    clock: deps.clock,
    random: deps.random,
    leaveOut: leftOut,
  });
  if (!built.ok) return { ok: false, code: 'entries-not-built' };
  return {
    ok: true,
    entries: Object.freeze([...built.entries, leftOutEntry(ALWAYS_LEFT_OUT, args.settlement)]),
    leftOut: Object.freeze([...leftOut, ALWAYS_LEFT_OUT]),
  };
}

const RENDER = { terminal: renderTerminal, markdown: renderMarkdown, json: renderJson, html: renderHtml } as const;

/**
 * Runs already-built entries and gives back the report in the chosen format, with the report's own exit
 * code. The journals are closed whatever happens. Internal: runLiveCli passes the builder's entries; the
 * tests pass entries of their own that send nothing.
 */
export async function runPreparedEntries(
  args: LiveArgs,
  prepared: Pick<LivePrepared, 'close'>,
  entries: readonly LiveRunEntry[],
): Promise<LiveRunOutput> {
  try {
    const out = await runLiveChecks(entries);
    const doc = buildLiveReportDocument(
      brand.productName,
      `${args.target.host}:${args.target.port}`,
      [...out.results, ...out.rejects] as Parameters<typeof buildLiveReportDocument>[2],
      out.requests.counted,
    );
    return { stdout: RENDER[args.format](doc), stderr: '', exitCode: doc.json.exitCode };
  } catch {
    return refusal('run-input-invalid');
  } finally {
    prepared.close();
  }
}

/**
 * The whole run: the argument check, the journal step (nothing is sent before it), the entries, the run
 * and the report. The journals are closed on every path. Never throws.
 */
export async function runLiveCli(args: unknown, deps: LiveRunDeps): Promise<LiveRunOutput> {
  const parsed = parseLiveArgs(args);
  if (!parsed.ok) return refusal(parsed.code);
  const prepared = prepareLiveRun(parsed.args, deps);
  if (!prepared.ok) return prepared.output;
  try {
    const race = parsed.args.race;
    const reader = race === null ? null : raceReader(race.chain, race.payer);
    const built = await liveRunEntries(parsed.args, prepared, deps, reader);
    if (!built.ok) return refusal(built.code);
    return await runPreparedEntries(parsed.args, prepared, built.entries);
  } catch {
    return refusal('run-input-invalid');
  } finally {
    prepared.close();
  }
}
