// Opt-in, against a real fork: the built live script (the runner's dist/live-cli.js), spawned three times
// against the demo seller in its default mode, with the JSON report read from its stdout. It runs only
// when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's absolute path) are set on the
// command line; otherwise the test here is skipped with the reason "live script fork test not asked for
// (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets neither. It never builds the runner: if
// the built script is missing it fails with one message saying to build the runner first. Each run holds
// one pin request: one batch POST of eth_chainId and eth_blockNumber to the public Base Sepolia endpoint,
// no credentials, no redirect followed, a 10 s deadline, the reply read in memory under 64 KiB and nothing
// saved. Everything else stays on 127.0.0.1: the chain on port 18559, the facilitator on a port the system
// picks, the demo seller on 4319.
//
// One fork, one relayer, one local facilitator and one default seller, as the report fork test sets them
// up. Two throwaway buyer wallets: A, funded with 100,000 units, pays for X402-01, X402-03 and X402-04; B,
// funded with exactly one price (1,000 units), pays for X402-02. The script is spawned with the current
// node, an empty environment and no shell, and its stdout and stderr are kept apart.
//   Run 1: every check the script runs. The first seven rows are the report fork test's; X402-06's two
//     sub-checks are left out; overall could not verify, exit code 2.
//   Run 2: the same journal folder, with X402-02 left out: the folder is reused, X402-02 shows as left out,
//     and wallet B's balance does not move.
//   Run 3: the own-relayer label, not yet supported: refused with one code line, and the journal folder is unchanged.
// The script's output is checked for anything secret-like, a temporary path or the home folder, and only
// fixed fields are printed. Every process is stopped and every temporary folder removed, whatever happens.
// This says nothing about a real facilitator, real money or mainnet.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReportJsonSchema } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { getCheck } from '@dabsproof/registry';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { PORT as HARNESS_PORT, runBuildScript, startServer } from '../../../apps/demo-seller/e2e/harness.mjs';
import { expectedAt, TEST_XPUB, XPUB_VARIABLE } from '../../../apps/demo-seller/e2e/helpers.mjs';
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
} from '../src/index.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18559;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const BETA = '/api/beta';
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
const FUND_A = 100_000n;
const FUND_B = PRICE;
const LABEL = 'local-facilitator';
const PREFIX = 'x402-live-script-fork-';
/** The built live script, found from this test file's own place only. */
const SCRIPT = fileURLToPath(new URL('../dist/live-cli.js', import.meta.url));
/** stdin closed; stdout and stderr each read on their own. */
const STDIO = ['ignore', 'pipe', 'pipe'];
/** A script run that has not finished by then is stopped and counts as a failure. */
const SCRIPT_DEADLINE_MS = 600_000;
const OUTPUT_MAX_BYTES = 1024 * 1024;

const pad = (hex) => hex.toLowerCase().replace(/^0x/, '').padStart(64, '0');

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

/**
 * Spawns the built script once: the current node, the script and the arguments as an array, an empty
 * environment, no shell. Gives back its stdout, its stderr and its exit code; stops it at the deadline.
 */
function runScript(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: {}, shell: false, stdio: STDIO });
    const out = [];
    const err = [];
    let size = 0;
    let over = false;
    const keep = (list) => (chunk) => {
      size += chunk.byteLength;
      if (size > OUTPUT_MAX_BYTES) over = true;
      else list.push(chunk);
    };
    child.stdout.on('data', keep(out));
    child.stderr.on('data', keep(err));
    const timer = setTimeout(() => child.kill('SIGKILL'), SCRIPT_DEADLINE_MS);
    child.once('error', () => {
      clearTimeout(timer);
      resolve({ stdout: '', stderr: '', exitCode: null, failed: true });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        exitCode: code,
        failed: over,
      });
    });
  });
}

/** The names and contents of every file under a folder, as a sorted list of names and hashes; read only. */
function folderPrint(dir) {
  return readdirSync(dir, { recursive: true })
    .map((f) => String(f))
    .filter((f) => statSync(join(dir, f)).isFile())
    .sort()
    .map(
      (f) =>
        `${f} ${createHash('sha256')
          .update(readFileSync(join(dir, f)))
          .digest('hex')}`,
    );
}

/** The JSON report from a run's stdout, checked against core's schema; null if it is not one. */
function reportOf(stdout) {
  try {
    const value = JSON.parse(stdout);
    return ReportJsonSchema.safeParse(value).success && value.kind === 'live-report' ? value : null;
  } catch {
    return null;
  }
}

/** Each row of a report, flat, with only the fields this test checks. */
const rowsOf = (report) =>
  report.checks.flatMap((c) =>
    c.results.map((r) => ({
      subCheckId: r.subCheckId,
      outcome: r.outcome,
      note: r.noteCode,
      settlementPath: r.settlementPath,
      counts: r.counts,
    })),
  );

const SECRET_LIKE = [/0x[0-9a-fA-F]{40}/, /[0-9a-fA-F]{64}/];

/**
 * The three runs of the built script. Returns the fixed fields to print and assert, or the step and code
 * that failed.
 */
async function runOnce() {
  let step = 'start';
  let failure = null;
  let chain = null;
  let relayerHold = null;
  let facilitator = null;
  let seller = null;
  let facilitatorPort = null;
  let fields = null;
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
  try {
    step = 'built-script';
    check(existsSync(SCRIPT), 'runner-not-built: build the runner first, then run this test again');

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
    const chainOrigin = `http://127.0.0.1:${PORT}`;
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

    // Wallet B's balance, read through the runner's local send only, on its own budget, as the report
    // fork test reads it. A failed read is null.
    const target = checkTarget(chainOrigin, { local: true });
    check(target.ok, 'fork-target-invalid');
    const readBudget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    let readId = 0;
    const readBalanceB = async () => {
      try {
        readId += 1;
        const r = await sendLocalJson(target.target, readBudget, 'x402-live-script-read', '/', {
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
    const f = await startLocalFacilitator({ host: '127.0.0.1', chainOrigin, relayer });
    check(f.ok, `facilitator-not-started-${f.ok ? '' : f.code}`);
    facilitator = f;
    facilitatorPort = Number(new URL(f.origin).port);

    step = 'seller';
    seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: f.origin });
    const sellerOrigin = `http://127.0.0.1:${SELLER_PORT}`;

    step = 'journal-folder';
    const journal = join(root, 'journals');
    mkdirSync(journal);
    chmodSync(journal, 0o700);

    const args = [
      '--local',
      '--target',
      sellerOrigin,
      '--settlement',
      LABEL,
      '--format',
      'json',
      '--home',
      buyerA.home,
      '--payer',
      buyerA.address,
      '--payee',
      payee,
      '--route',
      ROUTE,
      '--cross-route',
      BETA,
      '--journal',
      journal,
      '--max-price',
      String(PRICE),
      '--max-spend',
      '20000',
      '--race-home',
      buyerB.home,
      '--race-payer',
      buyerB.address,
      '--chain',
      chainOrigin,
    ];
    /** True if the text holds a secret-like value, a temporary path or the home folders. */
    const leaks = (text) =>
      SECRET_LIKE.some((re) => re.test(text)) ||
      [root, tmpdir(), buyerA.home, buyerB.home, journal].some((p) => text.includes(p));

    step = 'run-1';
    const one = await runScript(args);
    check(!one.failed, 'run-1-did-not-finish');
    const report1 = reportOf(one.stdout);
    check(report1 !== null, 'run-1-stdout-not-a-report');
    const rows1 = rowsOf(report1);
    const balanceAfter1 = await readBalanceB();

    step = 'run-2';
    const two = await runScript([...args, '--leave-out', 'X402-02']);
    check(!two.failed, 'run-2-did-not-finish');
    const report2 = reportOf(two.stdout);
    check(report2 !== null, 'run-2-stdout-not-a-report');
    const balanceAfter2 = await readBalanceB();
    const printAfter2 = folderPrint(journal);

    step = 'run-3';
    const ownRelayerArgs = [...args];
    ownRelayerArgs[ownRelayerArgs.indexOf('--settlement') + 1] = 'own-relayer';
    const three = await runScript(ownRelayerArgs);
    check(!three.failed, 'run-3-did-not-finish');
    const printAfter3 = folderPrint(journal);

    fields = {
      run1: {
        exitCode: one.exitCode,
        stderr: one.stderr,
        overall: report1.overall.outcome,
        jsonExitCode: report1.exitCode,
        counts: report1.counts,
        rows: rows1,
        requestsCounted: report1.requestsCounted,
        sentTotal: rows1.reduce((n, r) => n + r.counts.sent, 0),
        leaks: leaks(one.stdout) || leaks(one.stderr),
      },
      run2: {
        exitCode: two.exitCode,
        stderr: two.stderr,
        x402_02: rowsOf(report2).filter((r) => r.subCheckId.startsWith('X402-02.')),
        balanceBefore: balanceAfter1,
        balanceAfter: balanceAfter2,
        leaks: leaks(two.stdout) || leaks(two.stderr),
      },
      run3: {
        exitCode: three.exitCode,
        stdout: three.stdout,
        stderr: three.stderr,
        journalUnchanged: printAfter2.length > 0 && JSON.stringify(printAfter2) === JSON.stringify(printAfter3),
        leaks: leaks(three.stdout) || leaks(three.stderr),
      },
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
    await attempt('seller-stop', async () => {
      if (seller) check((await seller.stop()).processesLeft === false, 'seller-stop');
    });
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
  const tag = 'x402 live script';
  if (out.fields === null) {
    console.log(`${tag} fork test failed at step ${out.step}: ${out.failure}`);
    return;
  }
  const { run1, run2, run3 } = out.fields;
  for (const r of run1.rows) {
    const c = r.counts;
    console.log(
      `${tag} run 1: ${r.subCheckId} ${r.outcome}, note ${r.note ?? 'none'}, path ${r.settlementPath ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}`,
    );
  }
  console.log(
    `${tag} run 1: overall ${run1.overall}, exit code ${run1.exitCode}, JSON exit code ${run1.jsonExitCode}, requests counted ${run1.requestsCounted}, sent in all rows ${run1.sentTotal}, stderr empty ${run1.stderr === ''}, leaks ${run1.leaks}`,
  );
  console.log(
    `${tag} run 2: exit code ${run2.exitCode}, X402-02 rows ${run2.x402_02.map((r) => `${r.subCheckId} ${r.outcome} ${r.note ?? 'none'}`).join(', ')}, wallet B unchanged ${run2.balanceBefore !== null && run2.balanceBefore === run2.balanceAfter}, stderr empty ${run2.stderr === ''}, leaks ${run2.leaks}`,
  );
  console.log(
    `${tag} run 3: exit code ${run3.exitCode}, stdout empty ${run3.stdout === ''}, stderr ${JSON.stringify(run3.stderr)}, journal unchanged ${run3.journalUnchanged}, leaks ${run3.leaks}`,
  );
  console.log(`${tag}: pinned block ${out.fields.pinnedBlock}`);
  if (out.failure !== null) console.log(`${tag} fork test cleanup failed: ${out.failure}`);
}

const counts = (copies, sent, delivered, refused, unclear) => ({ copies, sent, delivered, refused, unclear });
/** The report fork test's first seven rows: every check the script runs, on the default seller. */
const EXPECTED_RUN = [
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
].map((e) => ({ ...e, settlementPath: LABEL }));

/** A left-out check's rows: one per live sub-check in the registry, could not verify, note left-out, counts 0. */
const leftOutRows = (checkId) =>
  (getCheck(checkId)?.subChecks ?? [])
    .filter((s) => s.kind !== 'static')
    .map((s) => ({
      subCheckId: s.id,
      outcome: 'could-not-verify',
      note: 'left-out',
      settlementPath: LABEL,
      counts: counts(0, 0, 0, 0, 0),
    }));

run(
  READY
    ? 'the built live script: three runs against the demo seller on a fork of Base Sepolia at 127.0.0.1:18559'
    : 'live script fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    it('run 1 gives the report fork test’s rows with X402-06 left out (exit code 2); run 2 reuses the journal with X402-02 left out; run 3 is refused', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      const { run1, run2, run3 } = out.fields;
      // Run 1.
      expect(leftOutRows('X402-06').length).toBe(2);
      expect(run1.rows).toEqual([...EXPECTED_RUN, ...leftOutRows('X402-06')]);
      expect([run1.overall, run1.exitCode, run1.jsonExitCode, run1.stderr]).toEqual(['could-not-verify', 2, 2, '']);
      expect(run1.counts['found-a-problem']).toBe(0);
      // No fixed figure: a whole number, at least every request the rows say were sent.
      expect(Number.isSafeInteger(run1.requestsCounted) && run1.requestsCounted >= run1.sentTotal).toBe(true);
      expect(run1.leaks).toBe(false);
      // Run 2.
      expect([run2.exitCode, run2.stderr, run2.leaks]).toEqual([2, '', false]);
      expect(run2.x402_02).toEqual(leftOutRows('X402-02'));
      expect(run2.balanceBefore !== null && run2.balanceAfter === run2.balanceBefore).toBe(true);
      // Run 3.
      expect([run3.exitCode, run3.stdout, run3.stderr]).toEqual([2, '', 'settlement-not-supported\n']);
      expect([run3.journalUnchanged, run3.leaks]).toEqual([true, false]);
    }, 1_800_000);
  },
);
