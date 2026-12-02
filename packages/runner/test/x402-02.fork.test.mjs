// Opt-in, against a real fork: the settlement check X402-02.balance-race run end to end against the demo
// seller's /api/paid on a local anvil that forks Base Sepolia at a pinned block, settled by the local
// facilitator. It runs only when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's
// absolute path) are set on the command line; otherwise the tests here are skipped with the reason
// "settlement check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI
// sets neither. Each run holds one pin request: one batch POST of eth_chainId and eth_blockNumber to the
// public Base Sepolia endpoint, no credentials, no redirect followed, a 10 s deadline, the reply read in
// memory under 64 KiB and nothing saved. Everything else stays on 127.0.0.1: the chain on port 18557,
// the facilitator on a port the system picks, the demo seller on 4319.
//
// The buyer's wallet is funded with exactly one price (1000 units). Two payments, each with its own
// paid budget, its own journal folder and its own run id, are started together by runBalanceRace and
// share the check's route budget. The default seller settles before it serves, so only one payment can
// be served: found-no-problem. The seller with DEMO_SETTLE_ORDER=after serves right after verify and
// settles 2 s later, so both are served though only one can settle: found-a-problem. Any other result
// is a finding about the check or the seller, not something to tune away.
//
// Which values come from where: the outcome, note, counts (delivered is the number of 2xx replies),
// label, version, spent, journaled, reason and settled (the run's own count from its balance readings)
// come from what runBalanceRace returns. The wallet's own change, read by this test before and after
// the run, is the chain's record: 1000 spent means one payment settled, and it must agree with settled. Only fixed fields are printed: no key, signature, nonce, header, digest or body.
// Every process is stopped and every temporary folder removed, whatever happens. This says nothing
// about a real facilitator, real money or mainnet.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { getCheck } from '@dabsproof/registry';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { PORT as HARNESS_PORT, runBuildScript, startServer } from '../../../apps/demo-seller/e2e/harness.mjs';
import { expectedAt, TEST_XPUB, XPUB_VARIABLE } from '../../../apps/demo-seller/e2e/helpers.mjs';
import { SETTLE_DELAY_MS } from '../../../apps/demo-seller/lib/mode.js';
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
import { openJournal } from '../src/journal.ts';
import { runBalanceRace } from '../src/live-x402-02-run.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18557;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
// The wallet holds exactly one price: it can pay for one of the two payments, never both.
const UNITS = PRICE;
// After the run, this test waits out the weakened seller's settle delay, and a margin, before its own
// last reading, so a settle that comes after the replies is counted in the wallet's change.
const AFTER_RUN_WAIT_MS = SETTLE_DELAY_MS + 3000;
const PREFIX = 'x402-02-fork-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');

const pad = (hex) => hex.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * The settlement check once: its own fork, key, relayer, facilitator, seller, two journals and budgets,
 * all stopped and removed at the end. order 'after' adds DEMO_SETTLE_ORDER=after to the demo seller's
 * settings for this run only; the default adds nothing, and the seller inherits nothing either way.
 * Returns the fixed fields to print and assert, or the step and code that failed.
 */
async function runOnce(order = 'default') {
  let step = 'start';
  let failure = null;
  let chain = null;
  let relayerHold = null;
  let facilitator = null;
  let seller = null;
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

    // The throwaway buyer key: 32 random bytes checked valid, in a temporary home, never printed.
    step = 'buyer-key';
    const home = join(root, 'home');
    const keyFolder = join(home, ...walletFolderParts());
    mkdirSync(keyFolder, { recursive: true });
    chmodSync(keyFolder, 0o700);
    let key = new Uint8Array(randomBytes(32));
    while (!secp256k1.utils.isValidSecretKey(key)) key = new Uint8Array(randomBytes(32));
    const keyFile = join(keyFolder, 'buyer.key');
    writeFileSync(keyFile, `0x${bytesToHex(key)}\n`);
    chmodSync(keyFile, 0o600);
    const buyer = publicKeyToAddress(secp256k1.getPublicKey(key, true)).toLowerCase();
    key.fill(0);
    const relayer = `0x${randomBytes(20).toString('hex')}`;
    // The /api/paid address (index 2).
    const payee = expectedAt(2).toLowerCase();
    check(buyer !== relayer && buyer !== payee && relayer !== payee, 'addresses-not-distinct');

    // The test's own reads, through the runner's local send only, with their own budget.
    const target = checkTarget(`http://127.0.0.1:${PORT}`, { local: true });
    check(target.ok, 'fork-target-invalid');
    const balanceReader = (budget, route) => {
      let id = 0;
      return async (a) => {
        id += 1;
        const r = await sendLocalJson(target.target, budget, route, '/', {
          jsonrpc: '2.0',
          id,
          method: 'eth_call',
          params: [{ to: FUND_USDC_ADDRESS, data: `${FUND_SELECTORS.balanceOf}${pad(a)}` }, 'latest'],
        });
        check(r.ok && r.status === 200, 'read-failed');
        const result = JSON.parse(Buffer.from(r.body).toString('utf8')).result;
        check(typeof result === 'string' && /^0x[0-9a-fA-F]{64}$/.test(result), 'read-bad-shape');
        return BigInt(result);
      };
    };
    // The test's own two readings (before and after the run) on one budget, and the run's readings
    // (one before and at most 20 after) on another, so neither uses up the other's.
    const balanceOf = balanceReader(new RequestBudget({ requestsPerRoute: 20, burst: 1 }), 'x402-02-read');
    const runRead = balanceReader(new RequestBudget({ requestsPerRoute: 20, burst: 1 }), 'x402-02-run-read');
    // The run's reader: null when a reading fails, as runBalanceRace expects.
    const readBalance = async () => {
      try {
        return await runRead(buyer);
      } catch {
        return null;
      }
    };

    step = 'fund';
    const funded = await fundBuyer({ chain, buyer, relayer, usdcUnits: UNITS, relayerEthWei: 10n ** 17n });
    check(funded.ok, `fund-failed-${funded.ok ? '' : funded.reason}`);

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
    seller = await startServer({
      [XPUB_VARIABLE]: TEST_XPUB,
      DEMO_FACILITATOR_URL: f.origin,
      ...(order === 'after' ? { DEMO_SETTLE_ORDER: 'after' } : {}),
    });

    step = 'balance-before';
    const before = await balanceOf(buyer);
    check(before === UNITS, 'buyer-not-funded-for-one');

    // One journal folder and one run id per payment: journal.ts has no lock and the two payments run
    // at the same time.
    step = 'journal';
    const journalFor = (name) => {
      const dir = join(root, `journal-${name}`);
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      const opened = openJournal({ dir, repoRoot: REPO, run: `x402-02-${name}` });
      check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
      journals.push(opened.journal);
      return opened.journal;
    };

    step = 'run';
    const entry = getCheck('X402-02');
    check(entry !== undefined && 'version' in entry, 'registry-entry-missing');
    const sellerOrigin = `http://127.0.0.1:${SELLER_PORT}`;
    const ctx = createRunContext();
    // The registry's X402-02 budget: 4 requests per route, 2 at a time, shared by the two payments
    // (each one request without payment and one paid request).
    const routeBudget = new RequestBudget({ requestsPerRoute: 4, burst: 2 });
    const input = (name) => ({
      target: { origin: sellerOrigin },
      route: ROUTE,
      path: ROUTE,
      payer: buyer,
      policy: {
        payees: [payee],
        perSignatureCap: '100000',
        perRunCap: '1000000',
        spentSoFar: '0',
        excluded: [relayer],
      },
      home,
      journal: journalFor(name),
      att: 0,
      clock: () => Math.floor(Date.now() / 1000),
      random: (n) => new Uint8Array(randomBytes(n)),
      budget: routeBudget,
      // Each payment its own paid budget: one paid request.
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx,
      // Its own facilitator is the local one.
      settlementPath: 'local-facilitator',
    });
    const r = await runBalanceRace({
      first: input('first'),
      second: input('second'),
      price: String(PRICE),
      readBalance,
      sleep,
      checkVersion: entry.version,
      settlementPath: 'local-facilitator',
    });

    step = 'balance-after';
    await sleep(AFTER_RUN_WAIT_MS);
    const after = await balanceOf(buyer);
    fields = {
      // From what runBalanceRace returns.
      outcome: r.result.outcome,
      note: r.result.note,
      subCheckId: r.result.subCheckId,
      checkVersion: r.result.checkVersion,
      counts: r.result.counts,
      settlementPath: r.result.settlementPath,
      spent: r.spent,
      journaled: r.journaled,
      reason: r.reason,
      settled: r.settled,
      // From this test's own wallet readings: the chain's record of what settled.
      walletSpent: String(before - after),
      pinnedBlock: forkBlock,
      registryVersion: entry.version,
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
    await attempt('facilitator-close', async () => facilitator?.close());
    await attempt('fork-stop', async () => {
      if (chain) await chain.stop();
    });
    await attempt('temp-remove', async () => rmSync(root, { recursive: true, force: true }));
    await attempt('ports-closed', async () => {
      check(await portRefuses(PORT), 'fork-port-open');
      check(await portRefuses(SELLER_PORT), 'seller-port-open');
      if (facilitatorPort !== null) check(await portRefuses(facilitatorPort), 'facilitator-port-open');
    });
    if (cleanup.length > 0 && failure === null) failure = `cleanup-${cleanup.join('-')}`;
  }
  return { step, failure, fields };
}

/** Prints only the fixed fields on one line, or the step and code that failed. A weakened run's line says so. */
function print(out, order = 'default') {
  const tag = order === 'after' ? 'x402-02 balance-race settle-after' : 'x402-02 balance-race';
  if (out.fields === null) {
    console.log(`${tag} fork test failed at step ${out.step}: ${out.failure}`);
    return;
  }
  const {
    outcome,
    note,
    counts: c,
    settlementPath,
    spent,
    journaled,
    reason,
    settled,
    walletSpent,
    pinnedBlock,
  } = out.fields;
  console.log(
    `${tag}: outcome ${outcome}, note ${note ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}, path ${settlementPath}, spent ${spent}, journaled ${journaled}, reason ${reason ?? 'none'}, settled ${settled ?? 'unknown'}, wallet spent ${walletSpent}, pinned block ${pinnedBlock}`,
  );
  if (out.failure !== null) console.log(`${tag} fork test cleanup failed: ${out.failure}`);
}

/** The registry's live text for this outcome on .balance-race, or undefined. */
const liveTextFor = (outcome) =>
  getCheck('X402-02')?.subChecks?.find((s) => s.id === 'X402-02.balance-race')?.live?.[outcome];

run(
  READY
    ? 'the settlement check X402-02.balance-race against the demo seller on a fork of Base Sepolia at 127.0.0.1:18557'
    : 'settlement check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    it('default seller: of two payments from a wallet funded for one, one is served and settled (found-no-problem)', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        outcome: 'found-no-problem',
        note: null,
        subCheckId: 'X402-02.balance-race',
        checkVersion: 2,
        registryVersion: 2,
        // delivered 1: one 2xx reply; the other payment was refused with a 402.
        counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
        settlementPath: 'local-facilitator',
        journaled: true,
        settled: 1,
      });
      // The two numbers differ on purpose: the runner counts a refused payment's value as spent, to be
      // safe, but the chain only moves what is settled. A wallet spend of exactly 1000 is 1 settled,
      // and the run's own settled count must say the same.
      expect(out.fields?.spent).toBe(String(PRICE * 2n));
      expect(out.fields?.walletSpent).toBe(String(PRICE));
      expect(out.fields?.walletSpent).toBe(String(PRICE * BigInt(out.fields?.settled ?? -1)));
      expect(typeof liveTextFor(out.fields?.outcome)).toBe('string');
    }, 600_000);

    it('DEMO_SETTLE_ORDER=after: both payments are served, only one settles (found-a-problem)', async () => {
      const out = await runOnce('after');
      print(out, 'after');
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        outcome: 'found-a-problem',
        note: null,
        subCheckId: 'X402-02.balance-race',
        checkVersion: 2,
        registryVersion: 2,
        // delivered 2: both payments got a 2xx reply with the content.
        counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
        settlementPath: 'local-facilitator',
        journaled: true,
        settled: 1,
      });
      // Both payments are counted as spent by the runner; the wallet, funded for one, can settle only
      // one: a wallet spend of exactly 1000 is 1 settled, while 2 were served. The seller settles 2 s
      // after it replies; the run's waiting rule sees that late settle, so its settled count agrees.
      expect(out.fields?.spent).toBe(String(PRICE * 2n));
      expect(out.fields?.walletSpent).toBe(String(PRICE));
      expect(out.fields?.walletSpent).toBe(String(PRICE * BigInt(out.fields?.settled ?? -1)));
      expect(typeof liveTextFor(out.fields?.outcome)).toBe('string');
    }, 600_000);
  },
);
