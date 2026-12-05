// Opt-in, against a real fork: every live check, run one after another through runLiveChecks against the
// demo seller in its default mode, then the live report built from all the results and rendered in all
// three formats. It runs only when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's
// absolute path) are set on the command line; otherwise the test here is skipped with the reason "report
// fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets neither. Each
// run holds one pin request: one batch POST of eth_chainId and eth_blockNumber to the public Base Sepolia
// endpoint, no credentials, no redirect followed, a 10 s deadline, the reply read in memory under 64 KiB
// and nothing saved. Everything else stays on 127.0.0.1: the chain on port 18555, the facilitator and the
// X402-06 stand-in on ports the system picks, the demo seller on 4319.
//
// One fork, one relayer, one local facilitator and one seller build. Two throwaway buyer wallets: A,
// funded with 100,000 units, pays for X402-01, X402-03 and X402-04; B, funded with exactly one price
// (1,000 units), pays for X402-02. The minting cap counts both. Each check is one runLiveChecks entry with
// its own budget from the registry; its start makes its own paid budgets, journal folders and run ids,
// and pairs each run with its own converter. X402-06 runs last: it stops the default seller, checks the
// seller port is free, starts the stand-in and a second seller pointed at it, and stops both whatever
// happens. Nothing settles under X402-06. The expected result of every check is asserted exactly, so any
// other result fails and is a finding about the demo seller or the checks, not something to tune away.
// Only fixed fields are printed: no key, signature, nonce, header, digest or body, and no text of the
// report itself. The requests-counted figure is the slots the budgets granted, an upper bound on the
// requests sent. Every process is stopped and every temporary folder removed, whatever happens. This says
// nothing about a real facilitator, real money or mainnet.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '@dabsproof/brand';
import {
  buildLiveReportDocument,
  createRunContext,
  ReportJsonSchema,
  renderJson,
  renderMarkdown,
  renderTerminal,
} from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { checks, getCheck } from '@dabsproof/registry';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { PORT as HARNESS_PORT, runBuildScript, startServer } from '../../../apps/demo-seller/e2e/harness.mjs';
import { expectedAt, TEST_XPUB, XPUB_VARIABLE } from '../../../apps/demo-seller/e2e/helpers.mjs';
import { LIVE_REPORT_TEXT } from '../../core/src/report/text.ts';
import { startLocalFacilitator } from '../../facilitator-local/src/index.ts';
import { impersonateRelayer } from '../src/fund.ts';
import {
  checkTarget,
  FUND_SELECTORS,
  FUND_USDC_ADDRESS,
  fundBuyer,
  RequestBudget,
  sendLocalJson,
  startChain,
  startStandIn,
} from '../src/index.ts';
import { openJournal } from '../src/journal.ts';
import {
  fromBalanceRaceRun,
  fromCacheRun,
  fromCrossRouteRun,
  fromFacilitatorRun,
  fromQueryRun,
  fromReplayRun,
} from '../src/live-report.ts';
import { runLiveChecks } from '../src/live-run-all.ts';
import { runBurst, runLateReplay } from '../src/live-x402-01-run.ts';
import { runBalanceRace } from '../src/live-x402-02-run.ts';
import { runCrossRouteCheck } from '../src/live-x402-03-cross-run.ts';
import { runQueryCheck } from '../src/live-x402-03-run.ts';
import { runCacheCheck } from '../src/live-x402-04-run.ts';
import { runFacilitatorCheck } from '../src/live-x402-06-run.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18555;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const BETA = '/api/beta';
const PATH_A = '/api/paid?a=1';
const VARIANT_PATH = '/api/paid?a=2';
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
// Wallet A pays for X402-01, 03 and 04 (about 10,000 units between them); wallet B holds exactly one
// price for X402-02. Together well under the minting cap.
const FUND_A = 100_000n;
const FUND_B = PRICE;
const LABEL = 'local-facilitator';
const PREFIX = 'x402-report-fork-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');

const pad = (hex) => hex.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A failure that carries only a fixed code. */
class StepError extends Error {}
const check = (ok, code) => {
  if (!ok) throw new StepError(code);
};

const portRefuses = (port) =>
  new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(false);
    });
    s.once('error', () => resolve(true));
  });

/** Reads a reply body in memory, refusing anything over the cap. */
async function readCapped(res, cap) {
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      throw new StepError('pin-reply-too-large');
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

/** The one pin request: chain id and head block in one batch, matched by id. */
async function pinBlock() {
  const res = await fetch(FORK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'repo-check' },
    body: JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] },
      { jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] },
    ]),
    credentials: 'omit',
    redirect: 'manual',
    signal: AbortSignal.timeout(PIN_DEADLINE_MS),
  });
  check(res.status === 200, 'pin-request-status');
  const answers = JSON.parse(await readCapped(res, PIN_MAX_BYTES));
  check(Array.isArray(answers), 'pin-reply-not-a-batch');
  const byId = (id) => answers.find((a) => a && a.id === id)?.result;
  const chainId = byId(1);
  const head = byId(2);
  check(typeof chainId === 'string' && typeof head === 'string' && /^0x[0-9a-f]+$/i.test(head), 'pin-reply-bad-shape');
  return { chainId: BigInt(chainId), block: BigInt(head) - BLOCKS_BEHIND };
}

/** A throwaway buyer: 32 random bytes checked valid, written 0600 in its own temporary home, never printed. */
function makeBuyer(root, name) {
  const home = join(root, `home-${name}`);
  const keyFolder = join(home, ...walletFolderParts());
  mkdirSync(keyFolder, { recursive: true });
  chmodSync(keyFolder, 0o700);
  let key = new Uint8Array(randomBytes(32));
  while (!secp256k1.utils.isValidSecretKey(key)) key = new Uint8Array(randomBytes(32));
  const keyFile = join(keyFolder, 'buyer.key');
  writeFileSync(keyFile, `0x${bytesToHex(key)}\n`);
  chmodSync(keyFile, 0o600);
  const address = publicKeyToAddress(secp256k1.getPublicKey(key, true)).toLowerCase();
  key.fill(0);
  return { home, address };
}

const versionOf = (id) => {
  const entry = getCheck(id);
  check(entry !== undefined && 'version' in entry, `registry-entry-missing-${id}`);
  return entry.version;
};

/** Every static sentence of every sub-check in the registry. */
const STATIC = checks.flatMap((e) =>
  e.status === 'active' || e.status === 'experimental' ? e.subChecks.flatMap((s) => Object.values(s.static ?? {})) : [],
);
const SECRET_LIKE = [/0x[0-9a-fA-F]{40}/, /[0-9a-fA-F]{64}/];

/**
 * Every live check once, through runLiveChecks, then the report. Returns the fixed fields to print and
 * assert, or the step and code that failed.
 */
async function runOnce() {
  let step = 'start';
  let failure = null;
  let chain = null;
  let relayerHold = null;
  let facilitator = null;
  let seller = null;
  let standinSeller = null;
  let standin = null;
  const journals = [];
  let facilitatorPort = null;
  let fields = null;
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  try {
    step = 'ports-free';
    check(SELLER_PORT === HARNESS_PORT, 'seller-port-not-the-harness-port');
    check(await portRefuses(PORT), 'fork-port-in-use');
    check(await portRefuses(SELLER_PORT), 'seller-port-in-use');

    step = 'seller-build';
    check(runBuildScript().status === 0, 'seller-build-failed');

    step = 'pin';
    const pinned = await pinBlock();
    check(pinned.chainId === 84532n, 'pin-chain-id-not-base-sepolia');
    check(pinned.block > 0n, 'pin-block-invalid');
    const forkBlock = Number(pinned.block);

    step = 'fork';
    const started = await startChain({
      binaryPath: BIN,
      port: PORT,
      forkUrl: FORK_URL,
      forkBlock,
      allowedForkUrls: [FORK_URL],
    });
    check(started.ok, `fork-not-started-${started.ok ? '' : started.reason}`);
    chain = started;
    check(chain.fork === true, 'fork-not-a-fork');

    step = 'buyer-keys';
    const buyerA = makeBuyer(root, 'a');
    const buyerB = makeBuyer(root, 'b');
    const relayer = `0x${randomBytes(20).toString('hex')}`;
    // The /api/paid address (index 2).
    const payee = expectedAt(2).toLowerCase();
    const addresses = [buyerA.address, buyerB.address, relayer, payee];
    check(new Set(addresses).size === addresses.length, 'addresses-not-distinct');

    // The chain reads X402-02's run makes of wallet B, through the runner's local send only, on their own
    // budget. A failed read is null, as runBalanceRace expects.
    const target = checkTarget(`http://127.0.0.1:${PORT}`, { local: true });
    check(target.ok, 'fork-target-invalid');
    const readBudget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    let readId = 0;
    const readBalanceB = async () => {
      try {
        readId += 1;
        const r = await sendLocalJson(target.target, readBudget, 'x402-report-read', '/', {
          jsonrpc: '2.0',
          id: readId,
          method: 'eth_call',
          params: [{ to: FUND_USDC_ADDRESS, data: `${FUND_SELECTORS.balanceOf}${pad(buyerB.address)}` }, 'latest'],
        });
        if (!r.ok || r.status !== 200) return null;
        const result = JSON.parse(Buffer.from(r.body).toString('utf8')).result;
        return typeof result === 'string' && /^0x[0-9a-fA-F]{64}$/.test(result) ? BigInt(result) : null;
      } catch {
        return null;
      }
    };

    step = 'fund';
    for (const [buyer, units] of [
      [buyerA, FUND_A],
      [buyerB, FUND_B],
    ]) {
      const funded = await fundBuyer({
        chain,
        buyer: buyer.address,
        relayer,
        usdcUnits: units,
        relayerEthWei: 10n ** 17n,
      });
      check(funded.ok, `fund-failed-${funded.ok ? '' : funded.reason}`);
    }

    step = 'impersonate-relayer';
    const held = await impersonateRelayer(chain, relayer);
    check(held.ok, `impersonate-failed-${held.ok ? '' : held.reason}`);
    relayerHold = held;

    step = 'facilitator';
    const f = await startLocalFacilitator({
      host: '127.0.0.1',
      chainOrigin: `http://127.0.0.1:${PORT}`,
      relayer,
    });
    check(f.ok, `facilitator-not-started-${f.ok ? '' : f.code}`);
    facilitator = f;
    facilitatorPort = Number(new URL(f.origin).port);

    step = 'seller';
    seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: f.origin });

    // One journal folder and one run id per payment: journal.ts has no lock, and X402-02's two payments
    // run at the same time.
    const journalFor = (name) => {
      const dir = join(root, `journal-${name}`);
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      const opened = openJournal({ dir, repoRoot: REPO, run: `x402-report-${name}` });
      check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
      journals.push(opened.journal);
      return opened.journal;
    };
    const sellerOrigin = `http://127.0.0.1:${SELLER_PORT}`;
    /** One payment's input: its own journal and paid budget; the check's route budget and run context. */
    const payInput = ({ buyer, name, budget, ctx, path = ROUTE, earlier = 0 }) => ({
      target: { origin: sellerOrigin },
      route: ROUTE,
      path,
      payer: buyer.address,
      policy: {
        payees: [payee],
        perSignatureCap: '100000',
        perRunCap: '1000000',
        spentSoFar: String(PRICE * BigInt(earlier)),
        excluded: [relayer],
      },
      home: buyer.home,
      journal: journalFor(name),
      att: 0,
      clock: () => Math.floor(Date.now() / 1000),
      random: (n) => new Uint8Array(randomBytes(n)),
      budget,
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx,
      settlementPath: LABEL,
    });

    step = 'run';
    const entries = [
      {
        checkId: 'X402-01',
        declaredLabel: LABEL,
        start: async ({ budget }) => {
          const checkVersion = versionOf('X402-01');
          const one = (name) => ({
            ...payInput({ buyer: buyerA, name, budget, ctx: createRunContext() }),
            checkVersion,
          });
          const burst = await runBurst(one('x402-01-burst'));
          const late = await runLateReplay(one('x402-01-late'));
          return [
            { run: burst, convert: fromReplayRun },
            { run: late, convert: fromReplayRun },
          ];
        },
      },
      {
        checkId: 'X402-02',
        declaredLabel: LABEL,
        start: async ({ budget }) => {
          const ctx = createRunContext();
          const race = await runBalanceRace({
            first: payInput({ buyer: buyerB, name: 'x402-02-first', budget, ctx }),
            second: payInput({ buyer: buyerB, name: 'x402-02-second', budget, ctx }),
            price: String(PRICE),
            readBalance: readBalanceB,
            sleep,
            checkVersion: versionOf('X402-02'),
            settlementPath: LABEL,
          });
          return { run: race, convert: fromBalanceRaceRun };
        },
      },
      {
        checkId: 'X402-03',
        declaredLabel: LABEL,
        start: async ({ budget }) => {
          const checkVersion = versionOf('X402-03');
          const q = createRunContext();
          const query = await runQueryCheck({
            baseline: payInput({ buyer: buyerA, name: 'x402-03-baseline', budget, ctx: q, path: PATH_A }),
            control: payInput({ buyer: buyerA, name: 'x402-03-control', budget, ctx: q, path: PATH_A, earlier: 1 }),
            variant: payInput({ buyer: buyerA, name: 'x402-03-variant', budget, ctx: q, path: PATH_A, earlier: 2 }),
            variantPath: VARIANT_PATH,
            checkVersion,
          });
          const c = createRunContext();
          const cross = await runCrossRouteCheck({
            baseline: payInput({ buyer: buyerA, name: 'x402-03-cross-baseline', budget, ctx: c }),
            control: payInput({ buyer: buyerA, name: 'x402-03-cross-control', budget, ctx: c, earlier: 1 }),
            cross: payInput({ buyer: buyerA, name: 'x402-03-cross-cross', budget, ctx: c, earlier: 2 }),
            crossRoute: BETA,
            crossPath: BETA,
            checkVersion,
            settlementPath: LABEL,
          });
          return [
            { run: query, convert: fromQueryRun },
            { run: cross, convert: fromCrossRouteRun },
          ];
        },
      },
      {
        checkId: 'X402-04',
        declaredLabel: LABEL,
        start: async ({ budget }) => {
          const cache = await runCacheCheck({
            ...payInput({ buyer: buyerA, name: 'x402-04-cache', budget, ctx: createRunContext() }),
            checkVersion: versionOf('X402-04'),
          });
          return { run: cache, convert: fromCacheRun };
        },
      },
      {
        // Last: the default seller is stopped and a second one, pointed at the stand-in, takes its port.
        checkId: 'X402-06',
        declaredLabel: LABEL,
        start: async ({ budget }) => {
          check((await seller.stop()).processesLeft === false, 'default-seller-stop');
          seller = null;
          check(await portRefuses(SELLER_PORT), 'seller-port-not-freed');
          const s = await startStandIn({ host: '127.0.0.1', mode: 'always-valid', holdMs: 2000 });
          check(s.ok, `standin-not-started-${s.ok ? '' : s.code}`);
          standin = s;
          try {
            standinSeller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: s.origin });
            const handle = {
              setMode: (m) => s.setMode(m),
              requestCount: () => Object.values(s.seen().counts).reduce((a, b) => a + b, 0),
            };
            const r = await runFacilitatorCheck({
              target: { origin: sellerOrigin },
              route: ROUTE,
              path: ROUTE,
              budget,
              ctx: createRunContext(),
              standin: handle,
              checkVersion: versionOf('X402-06'),
              settlementPath: LABEL,
            });
            return { run: r, convert: fromFacilitatorRun };
          } finally {
            if (standinSeller) check((await standinSeller.stop()).processesLeft === false, 'standin-seller-stop');
            standinSeller = null;
            await s.stop();
            standin = null;
            check(await portRefuses(SELLER_PORT), 'seller-port-open-after-x402-06');
          }
        },
      },
    ];
    const out = await runLiveChecks(entries);

    step = 'report';
    const doc = buildLiveReportDocument(
      brand.productName,
      '127.0.0.1:4319',
      [...out.results, ...out.rejects],
      out.requests.counted,
    );
    const countedLine = `${LIVE_REPORT_TEXT.requestsCountedLabel} ${out.requests.counted}. ${LIVE_REPORT_TEXT.requestsCountedUpperBound}`;
    const renders = { terminal: renderTerminal(doc), markdown: renderMarkdown(doc), json: renderJson(doc) };
    const all = Object.values(renders);
    const parsedJson = ReportJsonSchema.safeParse(JSON.parse(renders.json));
    const rows = doc.json.checks.flatMap((c) => c.results.map((r) => ({ checkId: c.checkId, ...r })));
    fields = {
      results: out.results.map((r) => ({
        subCheckId: r.subCheckId,
        outcome: r.outcome,
        note: r.note,
        settlementPath: r.settlementPath,
        counts: r.counts,
      })),
      rejectStages: out.rejects.map((r) =>
        isPlain(r) && typeof r.stage === 'string' ? `${r.checkId}:${r.stage}` : 'result',
      ),
      overall: doc.json.overall.outcome,
      exitCode: doc.json.exitCode,
      outcomeCounts: doc.json.counts,
      perCheck: out.requests.perCheck.map((p) => ({ checkId: p.checkId, counted: p.counted })),
      counted: out.requests.counted,
      staticSentence: all.some((t) => STATIC.some((s) => t.includes(s))),
      secretLike: all.some((t) => SECRET_LIKE.some((re) => re.test(t))),
      testCopyOnX402_06Only: rows.every((r) => r.testCopy === (r.checkId === 'X402-06')),
      testCopyLineShown: renders.terminal.includes(LIVE_REPORT_TEXT.testCopy),
      endsWithCoverage:
        renders.terminal.endsWith(`${LIVE_REPORT_TEXT.coverage}\n`) &&
        renders.markdown.endsWith(`${LIVE_REPORT_TEXT.coverage}\n`) &&
        doc.json.coverage === LIVE_REPORT_TEXT.coverage,
      jsonValid: parsedJson.success,
      jsonExitCode: parsedJson.success ? parsedJson.data.exitCode : null,
      countedLineShown: renders.terminal.includes(countedLine) && renders.markdown.includes(countedLine),
      jsonRequestsCounted: parsedJson.success ? parsedJson.data.requestsCounted : null,
      pinnedBlock: forkBlock,
    };
  } catch (e) {
    failure = e instanceof StepError ? e.message : 'unexpected-error';
  } finally {
    // Every step is tried, even if one before it failed.
    const cleanup = [];
    const attempt = async (code, fn) => {
      try {
        await fn();
      } catch {
        cleanup.push(code);
      }
    };
    await attempt('relayer-stop', async () => {
      if (relayerHold) check((await relayerHold.stop()).ok, 'relayer-stop');
    });
    for (const j of journals) await attempt('journal-close', async () => j.close());
    await attempt('seller-stop', async () => {
      if (seller) check((await seller.stop()).processesLeft === false, 'seller-stop');
    });
    await attempt('standin-seller-stop', async () => {
      if (standinSeller) check((await standinSeller.stop()).processesLeft === false, 'standin-seller-stop');
    });
    await attempt('standin-stop', async () => standin?.stop());
    await attempt('facilitator-close', async () => facilitator?.close());
    await attempt('fork-stop', async () => {
      if (chain) await chain.stop();
    });
    await attempt('temp-remove', async () => rmSync(root, { recursive: true, force: true }));
    // No key file or journal folder is left: the whole temporary folder is gone.
    await attempt('temp-left', async () => check(!existsSync(root), 'temp-left'));
    await attempt('ports-closed', async () => {
      check(await portRefuses(PORT), 'fork-port-open');
      check(await portRefuses(SELLER_PORT), 'seller-port-open');
      if (facilitatorPort !== null) check(await portRefuses(facilitatorPort), 'facilitator-port-open');
    });
    if (cleanup.length > 0 && failure === null) failure = `cleanup-${cleanup.join('-')}`;
  }
  return { step, failure, fields };
}

/** Prints only the fixed fields, one line each, or the step and code that failed. */
function print(out) {
  const tag = 'x402 live report';
  if (out.fields === null) {
    console.log(`${tag} fork test failed at step ${out.step}: ${out.failure}`);
    return;
  }
  const f = out.fields;
  for (const r of f.results) {
    const c = r.counts;
    console.log(
      `${tag}: ${r.subCheckId} ${r.outcome}, note ${r.note ?? 'none'}, path ${r.settlementPath ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}`,
    );
  }
  const o = f.outcomeCounts;
  console.log(
    `${tag}: overall ${f.overall}, exit code ${f.exitCode}, found a problem ${o['found-a-problem']}, found no problem ${o['found-no-problem']}, could not verify ${o['could-not-verify']}, not applicable ${o['not-applicable']}`,
  );
  console.log(
    `${tag}: requests counted (slots granted, an upper bound) ${f.counted}: ${f.perCheck.map((p) => `${p.checkId} ${p.counted}`).join(', ')}`,
  );
  console.log(`${tag}: rejects ${f.rejectStages.length === 0 ? 'none' : f.rejectStages.join(', ')}`);
  console.log(
    `${tag}: static sentence ${f.staticSentence}, secret-like value ${f.secretLike}, test-copy line on X402-06 only ${f.testCopyOnX402_06Only}, test-copy line shown ${f.testCopyLineShown}, ends with coverage ${f.endsWithCoverage}, JSON valid ${f.jsonValid}, JSON exit code ${f.jsonExitCode ?? 'none'}, counted line shown ${f.countedLineShown}, JSON requests counted ${f.jsonRequestsCounted ?? 'none'}, pinned block ${f.pinnedBlock}`,
  );
  if (out.failure !== null) console.log(`${tag} fork test cleanup failed: ${out.failure}`);
}

const counts = (copies, sent, delivered, refused, unclear) => ({ copies, sent, delivered, refused, unclear });
/** The expected result of every check on the default seller, in run order. */
const EXPECTED = [
  { subCheckId: 'X402-01.burst', outcome: 'found-no-problem', note: null, counts: counts(10, 10, 1, 9, 0) },
  { subCheckId: 'X402-01.late-replay', outcome: 'found-no-problem', note: null, counts: counts(2, 2, 1, 1, 0) },
  { subCheckId: 'X402-02.balance-race', outcome: 'found-no-problem', note: null, counts: counts(2, 2, 1, 1, 0) },
  {
    subCheckId: 'X402-03.query-variants',
    outcome: 'could-not-verify',
    note: 'query-ignored',
    counts: counts(3, 3, 3, 0, 0),
  },
  { subCheckId: 'X402-03.cross-route', outcome: 'found-no-problem', note: null, counts: counts(3, 3, 2, 1, 0) },
  { subCheckId: 'X402-04.paid-headers', outcome: 'found-no-problem', note: null, counts: counts(1, 1, 1, 0, 0) },
  { subCheckId: 'X402-04.unpaid-after-paid', outcome: 'found-no-problem', note: null, counts: counts(2, 2, 1, 1, 0) },
  { subCheckId: 'X402-06.standin-always-valid', outcome: 'found-a-problem', note: null, counts: counts(1, 1, 1, 0, 0) },
  { subCheckId: 'X402-06.facilitator-error', outcome: 'found-no-problem', note: null, counts: counts(2, 2, 0, 2, 0) },
].map((e) => ({ ...e, settlementPath: LABEL }));

run(
  READY
    ? 'the live report: every live check through runLiveChecks against the demo seller on a fork of Base Sepolia at 127.0.0.1:18555'
    : 'report fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    it('default seller: every check gives its expected result, and the report says found a problem (exit code 1)', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      const f = out.fields;
      expect(f?.results).toEqual(EXPECTED);
      expect(f?.rejectStages).toEqual([]);
      expect([f?.overall, f?.exitCode, f?.jsonValid, f?.jsonExitCode]).toEqual(['found-a-problem', 1, true, 1]);
      // The report shows the same count of payment requests that is printed, in every render and the JSON.
      expect([f?.countedLineShown, f?.jsonRequestsCounted]).toEqual([true, f?.counted]);
      expect(f?.outcomeCounts).toEqual({
        'found-a-problem': 1,
        'found-no-problem': 7,
        'could-not-verify': 1,
        'not-applicable': 0,
      });
      expect([f?.staticSentence, f?.secretLike]).toEqual([false, false]);
      expect([f?.testCopyOnX402_06Only, f?.testCopyLineShown, f?.endsWithCoverage]).toEqual([true, true, true]);
      // Printed only, not asserted: the slots granted per check and in total.
      expect(f?.perCheck.map((p) => p.checkId)).toEqual(['X402-01', 'X402-02', 'X402-03', 'X402-04', 'X402-06']);
    }, 900_000);
  },
);
