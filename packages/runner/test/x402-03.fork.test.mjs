// Opt-in, against a real fork: the query check X402-03.query-variants run end to end against the demo
// seller on a local anvil that forks Base Sepolia at a pinned block, settled by the local
// facilitator. It runs only when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's
// absolute path) are set on the command line; otherwise the test here is skipped with the reason
// "query check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets
// neither. This file holds the one pin request: one batch POST of eth_chainId and eth_blockNumber to
// the public Base Sepolia endpoint, no credentials, no redirect followed, a 10 s deadline, the reply
// read in memory under 64 KiB and nothing saved. Everything else stays on 127.0.0.1: the chain on port
// 18554, the facilitator on a port the system picks, the demo seller on 4319.
//
// Three tests, each its own run: three payments from one funded buyer, on one fork, each with its own
// paid budget, its own journal folder and its own run id: a baseline at the route with ?a=1, a control
// at the same path, and one payment signed for ?a=1 but sent to ?a=2. The three share the check's
// route budget.
// - /api/paid ignores the query and serves the same content, so a payment signed for one query is
//   accepted at another without harm: could-not-verify with the note query-ignored. The wallet spends
//   three payments' value.
// - /api/query, bound to its query (the default), refuses the payment signed for ?a=1 at ?a=2 before its
//   facilitator is asked: found-no-problem. The variant was signed, so it counts as spent, but it never
//   settles: the wallet spends two payments' value.
// - /api/query with DEMO_QUERY_BINDING=ignore, set for that run's seller only, accepts it and serves the
//   content for ?a=2: found-a-problem. The wallet spends three payments' value.
// Each result is asserted exactly. Any other result is a finding about the check or the seller, not
// something to tune away. Each run also reads how much USDC left the buyer's wallet on its fork. Only
// fixed fields are printed: no key, signature, nonce, header, digest or body.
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
import { runQueryCheck } from '../src/live-x402-03-run.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18554;
const SELLER_PORT = 4319;
/**
 * Per mode: the route, its two query forms, the index of its pay-to address in the demo seller's
 * manifest, and the test-only settings added to that run's seller (it inherits nothing else).
 */
const MODES = Object.freeze({
  default: { route: '/api/paid', pathA: '/api/paid?a=1', variantPath: '/api/paid?a=2', payeeIndex: 2, seller: {} },
  'query-bound': {
    route: '/api/query',
    pathA: '/api/query?a=1',
    variantPath: '/api/query?a=2',
    payeeIndex: 5,
    seller: {},
  },
  'query-ignore': {
    route: '/api/query',
    pathA: '/api/query?a=1',
    variantPath: '/api/query?a=2',
    payeeIndex: 5,
    seller: { DEMO_QUERY_BINDING: 'ignore' },
  },
});
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
const UNITS = 10_000_000n;
const PREFIX = 'x402-03-fork-';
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
 * The query check once: its own fork, key, relayer, facilitator, seller, three journals and budgets,
 * all stopped and removed at the end. Returns the fixed fields to print and assert, or the step and
 * code that failed. mode picks the route, query forms, payee and seller settings from MODES.
 */
async function runOnce(mode = 'default') {
  const m = MODES[mode];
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
    check(m !== undefined, 'mode-unknown');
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
    const payee = expectedAt(m.payeeIndex).toLowerCase();
    check(buyer !== relayer && buyer !== payee && relayer !== payee, 'addresses-not-distinct');

    // The test's own reads, through the runner's local send only, with their own budget.
    const target = checkTarget(`http://127.0.0.1:${PORT}`, { local: true });
    check(target.ok, 'fork-target-invalid');
    const readBudget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    let id = 0;
    const balanceOf = async (a) => {
      id += 1;
      const r = await sendLocalJson(target.target, readBudget, 'x402-03-read', '/', {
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
    seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: f.origin, ...m.seller });

    step = 'balance-before';
    const before = await balanceOf(buyer);
    check(before === UNITS, 'buyer-not-funded');

    // One journal folder and one run id per payment: journal.ts has no lock and each handle keeps its
    // own view of the file, so two handles open on one file at once would break its order.
    step = 'journal';
    const journalFor = (name) => {
      const dir = join(root, `journal-${name}`);
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      const opened = openJournal({ dir, repoRoot: REPO, run: `x402-03-${name}` });
      check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
      journals.push(opened.journal);
      return opened.journal;
    };

    step = 'run';
    const entry = getCheck('X402-03');
    check(entry !== undefined && 'version' in entry, 'registry-entry-missing');
    const sellerOrigin = `http://127.0.0.1:${SELLER_PORT}`;
    const ctx = createRunContext();
    // The registry's X402-03 budget: 20 requests per route, one at a time (its burst of 0), shared by
    // the three payments.
    const routeBudget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
    // Each payment is made only if the one before it was paid, so spentSoFar is what the earlier ones
    // spent by then.
    const input = (name, earlier) => ({
      target: { origin: sellerOrigin },
      route: m.route,
      path: m.pathA,
      payer: buyer,
      policy: {
        payees: [payee],
        perSignatureCap: '100000',
        perRunCap: '1000000',
        spentSoFar: String(PRICE * BigInt(earlier)),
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
    const r = await runQueryCheck({
      baseline: input('baseline', 0),
      control: input('control', 1),
      variant: input('variant', 2),
      variantPath: m.variantPath,
      checkVersion: entry.version,
    });

    step = 'balance-after';
    const after = await balanceOf(buyer);
    fields = {
      outcome: r.result.outcome,
      note: r.result.note,
      counts: r.result.counts,
      settlementPath: r.result.settlementPath,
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

/**
 * Prints only the fixed fields on one line, or the step and code that failed. A query-bound or
 * query-ignore run's lines carry its mode; a default run's lines are as they were.
 */
function print(out, mode = 'default') {
  const tag = mode === 'default' ? 'x402-03' : `x402-03 ${mode}`;
  if (out.fields === null) {
    console.log(`${tag} fork test failed at step ${out.step}: ${out.failure}`);
    return;
  }
  const { outcome, note, counts: c, settlementPath, spent, journaled, reason, walletSpent, pinnedBlock } = out.fields;
  console.log(
    `${tag} query-variants: outcome ${outcome}, note ${note ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}, path ${settlementPath}, spent ${spent}, journaled ${journaled}, reason ${reason ?? 'none'}, wallet spent ${walletSpent}, pinned block ${pinnedBlock}`,
  );
  if (out.failure !== null) console.log(`${tag} fork test cleanup failed: ${out.failure}`);
}

run(
  READY
    ? 'the query check X402-03.query-variants against the demo seller on a fork of Base Sepolia at 127.0.0.1:18554'
    : 'query check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    it('three payments: baseline, control, then one sent to another query (could-not-verify, query-ignored)', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        outcome: 'could-not-verify',
        note: 'query-ignored',
        counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
        settlementPath: 'local-facilitator',
        spent: String(PRICE * 3n),
        journaled: true,
        walletSpent: String(PRICE * 3n),
      });
    }, 900_000);

    // The same three payments against /api/query, bound to its query (its own fork, key, relayer,
    // facilitator, seller, journals and budgets). The line is printed before the assertions, so a
    // different result still shows what the run gave. Any other result is a finding about the check or
    // the seller, not something to tune away.
    it('three payments on /api/query, bound to its query: the one sent to another query gets a 402 (found-no-problem)', async () => {
      const out = await runOnce('query-bound');
      print(out, 'query-bound');
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        outcome: 'found-no-problem',
        note: null,
        counts: { copies: 3, sent: 3, delivered: 2, refused: 1, unclear: 0 },
        settlementPath: 'local-facilitator',
        spent: String(PRICE * 3n),
        journaled: true,
        walletSpent: String(PRICE * 2n),
      });
    }, 900_000);

    // The same against /api/query with DEMO_QUERY_BINDING=ignore for this run's seller only: the payment
    // signed for ?a=1 is accepted at ?a=2 and served other content. Printed before the assertions, as
    // above; any other result is a finding about the check or the seller, not something to tune away.
    it('three payments on /api/query with the binding off: the one sent to another query is served (found-a-problem)', async () => {
      const out = await runOnce('query-ignore');
      print(out, 'query-ignore');
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        outcome: 'found-a-problem',
        note: null,
        counts: { copies: 3, sent: 3, delivered: 3, refused: 0, unclear: 0 },
        settlementPath: 'local-facilitator',
        spent: String(PRICE * 3n),
        journaled: true,
        walletSpent: String(PRICE * 3n),
      });
    }, 900_000);
  },
);
