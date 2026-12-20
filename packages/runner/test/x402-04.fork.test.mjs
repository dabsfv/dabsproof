// Opt-in, against a real fork: the cache check X402-04 run end to end against the demo seller's
// /api/paid on a local anvil that forks Base Sepolia at a pinned block, settled by the local
// facilitator. It runs only when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's
// absolute path) are set on the command line; otherwise the tests here are skipped with the reason
// "cache check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets
// neither. Each test makes one pin request: one batch POST of eth_chainId and eth_blockNumber to
// the public Base Sepolia endpoint, no credentials, no redirect followed, a 10 s deadline, the reply
// read in memory under 64 KiB and nothing saved. Everything else stays on 127.0.0.1: the chain on port
// 18553, the facilitator on a port the system picks, the demo seller on 4319.
//
// Three tests: the default seller; the weakened seller (DEMO_MODE=weakened), which sends no cache
// header; and the seller with DEMO_UNPAID_AFTER_PAID=serve, which gives the fixed paid body once to the
// next request without payment after a paid one. Each is one payment with its own fork, buyer key,
// relayer, journal folder and budgets: one paid request, then one request without payment to the same
// URL. The default seller must give found-no-problem for both; the weakened one must give found-a-problem
// for the paid reply's headers only; the serve-unpaid one must give found-a-problem for the request
// without payment only. Any other
// result fails and is a finding about the check or the seller, not something to tune away. Locally there is no
// shared cache: this judges the demo seller's own Cache-Control and whether it serves the paid content
// again without payment. It also reads how much USDC left the buyer's wallet on the fork (expected: one
// payment's value). Only fixed fields are printed: no key, signature, nonce, header, digest or body.
// "Paid" rests on the seller's receipt; the wallet reading is the chain's own record. Every process is
// stopped and every temporary folder removed, whatever happens. This says nothing about a real
// facilitator, real money or mainnet.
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
import { runCacheCheck } from '../src/live-x402-04-run.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18553;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
const UNITS = 10_000_000n;
const PREFIX = 'x402-04-fork-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');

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

/**
 * One payment through the cache check: its own fork, key, relayer, facilitator, seller, journal and
 * budgets, all stopped and removed at the end. Returns the fixed fields to print and assert, or the
 * step and code that failed. mode 'weakened' adds DEMO_MODE=weakened to the demo seller's settings for
 * this run only, and mode 'serve-unpaid' adds DEMO_UNPAID_AFTER_PAID=serve; the default adds nothing,
 * and the seller inherits nothing in any mode.
 */
async function runOnce(mode = 'default') {
  let step = 'start';
  let failure = null;
  let chain = null;
  let relayerHold = null;
  let facilitator = null;
  let seller = null;
  let journal = null;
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
    const payee = expectedAt(2).toLowerCase();
    check(buyer !== relayer && buyer !== payee && relayer !== payee, 'addresses-not-distinct');

    // The test's own reads, through the runner's local send only, with their own budget.
    const target = checkTarget(`http://127.0.0.1:${PORT}`, { local: true });
    check(target.ok, 'fork-target-invalid');
    const readBudget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    let id = 0;
    const balanceOf = async (a) => {
      id += 1;
      const r = await sendLocalJson(target.target, readBudget, 'x402-04-read', '/', {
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
      ...(mode === 'weakened' ? { DEMO_MODE: 'weakened' } : {}),
      ...(mode === 'serve-unpaid' ? { DEMO_UNPAID_AFTER_PAID: 'serve' } : {}),
    });

    step = 'balance-before';
    const before = await balanceOf(buyer);
    check(before === UNITS, 'buyer-not-funded');

    step = 'journal';
    const journalDir = join(root, 'journal');
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    const opened = openJournal({ dir: journalDir, repoRoot: REPO, run: 'x402-04-cache' });
    check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
    journal = opened.journal;

    step = 'run';
    const entry = getCheck('X402-04');
    check(entry !== undefined && 'version' in entry, 'registry-entry-missing');
    const r = await runCacheCheck({
      target: { origin: `http://127.0.0.1:${SELLER_PORT}` },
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
      journal,
      att: 0,
      clock: () => Math.floor(Date.now() / 1000),
      random: (n) => new Uint8Array(randomBytes(n)),
      // The registry's X402-04 budget: 6 requests per route, one at a time (its burst of 0).
      budget: new RequestBudget({ requestsPerRoute: 6, burst: 1 }),
      paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
      ctx: createRunContext(),
      // Its own facilitator is the local one.
      settlementPath: 'local-facilitator',
      checkVersion: entry.version,
    });

    step = 'balance-after';
    const after = await balanceOf(buyer);
    const facts = (x) => ({ outcome: x.outcome, note: x.note, counts: x.counts, settlementPath: x.settlementPath });
    fields = {
      paidHeaders: facts(r.paidHeaders),
      unpaidAfterPaid: facts(r.unpaidAfterPaid),
      spent: r.spent,
      journaled: r.journaled,
      reason: r.reason,
      walletSpent: String(before - after),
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
    await attempt('journal-close', async () => journal?.close());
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

/**
 * Prints only the fixed fields, one line per sub-check, or the step and code that failed. A weakened
 * run's lines carry the word weakened, a serve-unpaid run's lines carry serve-unpaid, and a default
 * run's lines are as they were.
 */
function print(out, mode = 'default') {
  const tag = mode === 'default' ? 'x402-04' : `x402-04 ${mode}`;
  if (out.fields === null) {
    console.log(`${tag} fork test failed at step ${out.step}: ${out.failure}`);
    return;
  }
  const { spent, journaled, reason, walletSpent, pinnedBlock } = out.fields;
  for (const name of ['paidHeaders', 'unpaidAfterPaid']) {
    const { outcome, note, counts: c, settlementPath } = out.fields[name];
    console.log(
      `${tag} ${name}: outcome ${outcome}, note ${note ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}, path ${settlementPath}, spent ${spent}, journaled ${journaled}, reason ${reason ?? 'none'}, wallet spent ${walletSpent}, pinned block ${pinnedBlock}`,
    );
  }
  if (out.failure !== null) console.log(`${tag} fork test cleanup failed: ${out.failure}`);
}

run(
  READY
    ? 'the cache check X402-04 against the demo seller on a fork of Base Sepolia at 127.0.0.1:18553'
    : 'cache check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    it('one payment: a paid reply marked not to be stored, then a 402 without payment (found-no-problem)', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        paidHeaders: { outcome: 'found-no-problem', note: null, settlementPath: 'local-facilitator' },
        unpaidAfterPaid: {
          outcome: 'found-no-problem',
          note: null,
          counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
          settlementPath: 'local-facilitator',
        },
        spent: String(PRICE),
        journaled: true,
        walletSpent: String(PRICE),
      });
    }, 600_000);

    // The same payment against a seller started with DEMO_MODE=weakened (its own fork, key, relayer,
    // facilitator, seller, journal and budgets). The weakened seller sends no cache header, so the check
    // must find a problem in the paid reply's headers; the request without payment is still refused.
    // This reproduces the 16 Nov result that caching differed only in the weakened mode. Any other
    // result is a finding about the check or the seller, not something to tune away.
    it('one payment, weakened seller: a paid reply with no cache header (found-a-problem), then a 402 without payment', async () => {
      const out = await runOnce('weakened');
      print(out, 'weakened');
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        paidHeaders: { outcome: 'found-a-problem', note: null, settlementPath: 'local-facilitator' },
        unpaidAfterPaid: {
          outcome: 'found-no-problem',
          note: null,
          counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
          settlementPath: 'local-facilitator',
        },
        spent: String(PRICE),
        journaled: true,
        walletSpent: String(PRICE),
      });
    }, 600_000);

    // The same payment against a seller started with DEMO_UNPAID_AFTER_PAID=serve (its own fork, key,
    // relayer, facilitator, seller, journal and budgets). After the paid reply, this seller gives the same
    // fixed paid body once to the next request without payment, so the check must find a problem there;
    // the paid reply's headers are as in the default. The line is printed before the assertions, so a
    // different result still shows what the run gave. Any other result is a finding about the check or
    // the seller, not something to tune away.
    it('one payment, serve-unpaid seller: the unpaid request after a paid one gets the paid content (found-a-problem)', async () => {
      const out = await runOnce('serve-unpaid');
      print(out, 'serve-unpaid');
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        paidHeaders: { outcome: 'found-no-problem', note: null, settlementPath: 'local-facilitator' },
        unpaidAfterPaid: {
          outcome: 'found-a-problem',
          note: null,
          counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
          settlementPath: 'local-facilitator',
        },
        spent: String(PRICE),
        journaled: true,
        walletSpent: String(PRICE),
      });
    }, 600_000);
  },
);
