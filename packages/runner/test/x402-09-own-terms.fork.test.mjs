// Opt-in, against a real fork: both parts of the bad-payment check X402-09 run end to end against the demo
// seller's /api/paid, with no switch and then with DEMO_TERMS_SOURCE=payment, on a local anvil that forks
// Base Sepolia at a pinned block, settled by the local facilitator. It runs only when BOTH
// DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's absolute path) are set on the command line;
// otherwise every test here is skipped with the reason "own-terms bad-payment check fork test not asked for
// (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets neither. Each test makes its one pin
// request: one batch POST of eth_chainId and eth_blockNumber to the public Base Sepolia endpoint, no
// credentials, no redirect followed, a 10 s deadline, the reply read in memory under 64 KiB and nothing
// saved. Everything else stays on 127.0.0.1: the chain on port 18564, the facilitator on a port the system
// picks, the demo seller on 4319.
//
// Two tests, one after the other on the same ports. Each has its own fork, buyer key, relayer, journal
// folder and budgets. The run module first sends the invalid-signature part's two requests: one for the
// terms, then one payment that copies those terms and names the buyer as its payer, but is signed by nobody:
// its signature has the right form and was built from random bytes with no key. Then the own-terms part: one
// request for the terms, then one payment correctly signed by the buyer for 500 base units, less than the
// 1000 the route asks. If either bad payment is refused or gets a 2xx, one ordinary payment for 1000 follows.
//
// Test a, the seller with no switch: the seller sends the facilitator its own terms, so both bad payments
// are refused with a 402, and the ordinary payment is paid on the fork. Both parts are found-no-problem.
// The run counts 1500 as spent, because a signed payment that was refused still counts until it expires,
// but only the ordinary payment's 1000 leaves the buyer's wallet. No request or payment slot is left.
//
// Test b, the seller started with DEMO_TERMS_SOURCE=payment, a planted fault that sends the facilitator the
// terms the payment carries instead of the route's own. The payment signed by nobody still fails, so the
// invalid-signature part is found-no-problem; the lower payment matches its own terms, so the local
// facilitator accepts and settles it and the seller sends the paid content, and the own-terms part is
// found-a-problem. The ordinary payment is still made, so 1500 leaves the buyer's wallet, all on the fork.
// That reply carries a receipt that says the payment settled. Since version 4 that is enough on its own if the
// receipt names a transaction on the right network, gives no amount but the one signed and gives no error reason.
// This seller's receipt gives only the transaction, the network and the payer.
//
// The invalid-signature fork test's runs, in x402-09-invalid-signature.fork.test.mjs, were made when the
// registry was at version 1 of X402-09; that part is unchanged in version 2. Version 3 changed the payment it
// sends, from a random signature and payer to a well-formed signature and the buyer as payer. The
// own-terms payment is the same in version 3, and so is every value pinned here, but both parts now name the
// same wallet, so a seller's answer to one can affect the other. Version 4 changed when a 2xx is a problem, and
// makes the ordinary payment after a 2xx too. Both payments and every value pinned here are the same.
//
// A pass means every pinned field matched, and nothing more: it says nothing about any real seller,
// facilitator or money, or about mainnet. Any other result fails and is a finding about the check or the
// seller, not something to tune away. The reason is printed by both tests; test a also asserts that it is
// null, and test b does not assert it. Only fixed fields are printed, before the assertions: no key,
// signature, nonce, header, digest or body. "Paid" rests on the seller's receipt; the wallet reading is the
// chain's own record. Every process is stopped and every temporary folder removed, whatever happens.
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
import { BAD_PAYMENT_RUN_PAYMENTS, BAD_PAYMENT_RUN_REQUESTS, runBadPaymentCheck } from '../src/live-x402-09-own-run.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18564;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const PRICE = 1000n;
const UNDERPAY = 500n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
const UNITS = 10_000_000n;
const PREFIX = 'x402-09-own-terms-fork-';
const TAG = 'x402-09 own-terms';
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

/** The fixed fields of one part's result. */
const partFields = (r) => ({
  outcome: r.outcome,
  note: r.note,
  counts: r.counts,
  settlementPath: r.settlementPath,
});

/**
 * One run of both parts of the bad-payment check: its own fork, key, relayer, facilitator, seller, journal
 * and budgets, all stopped and removed at the end. mode 'payment' adds DEMO_TERMS_SOURCE=payment to the demo
 * seller's settings; the default adds no switch. Returns the fixed fields to print and assert, or the step
 * and code that failed.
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
      const r = await sendLocalJson(target.target, readBudget, 'x402-09-own-terms-read', '/', {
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

    // The seller asks the local facilitator about every payment. With mode 'payment' it sends the terms the
    // payment carries instead of the route's own.
    step = 'seller';
    seller = await startServer({
      [XPUB_VARIABLE]: TEST_XPUB,
      DEMO_FACILITATOR_URL: f.origin,
      ...(mode === 'payment' ? { DEMO_TERMS_SOURCE: 'payment' } : {}),
    });

    step = 'balance-before';
    const before = await balanceOf(buyer);
    check(before === UNITS, 'buyer-not-funded');

    step = 'journal';
    const journalDir = join(root, 'journal');
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    const opened = openJournal({ dir: journalDir, repoRoot: REPO, run: 'x402-09-own-terms' });
    check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
    journal = opened.journal;

    step = 'run';
    const entry = getCheck('X402-09');
    check(entry !== undefined && 'version' in entry, 'registry-entry-missing');
    // The run's stated numbers exactly: six requests under the one route, one at a time, and two payments.
    check(BAD_PAYMENT_RUN_REQUESTS === 6 && BAD_PAYMENT_RUN_PAYMENTS === 2, 'run-numbers-not-six-and-two');
    const budget = new RequestBudget({ requestsPerRoute: BAD_PAYMENT_RUN_REQUESTS, burst: 0 });
    const paidBudget = new RequestBudget({ requestsPerRoute: BAD_PAYMENT_RUN_PAYMENTS, burst: 0 });
    const r = await runBadPaymentCheck({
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
      budget,
      paidBudget,
      ctx: createRunContext(),
      // Its own facilitator is the local one.
      settlementPath: 'local-facilitator',
      checkVersion: entry.version,
    });

    step = 'balance-after';
    const after = await balanceOf(buyer);
    fields = {
      invalidSignature: partFields(r.invalidSignature),
      ownTerms: partFields(r.ownTerms),
      spent: r.spent,
      journaled: r.journaled,
      reason: r.reason,
      walletSpent: String(before - after),
      // Whether either budget still had room after the run: no, if all six requests and both payments
      // were used. A refused begin takes no slot and sends nothing.
      requestLeft: budget.begin(ROUTE).ok,
      paymentLeft: paidBudget.begin(ROUTE).ok,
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

/** One part's fixed fields as text. */
function partLine(name, p) {
  const c = p.counts;
  return `${name} outcome ${p.outcome}, note ${p.note ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}, path ${p.settlementPath}`;
}

/** Prints only the fixed fields, or the step and code that failed. */
function print(out) {
  if (out.fields === null) {
    console.log(`${TAG} fork test failed at step ${out.step}: ${out.failure}`);
    return;
  }
  const { invalidSignature, ownTerms, spent, journaled, reason, walletSpent, requestLeft, paymentLeft } = out.fields;
  console.log(
    `${TAG}: ${partLine('invalid-signature', invalidSignature)}; ${partLine('own-terms', ownTerms)}; spent ${spent}, journaled ${journaled}, reason ${reason ?? 'none'}, wallet spent ${walletSpent}, request left ${requestLeft}, payment left ${paymentLeft}, pinned block ${out.fields.pinnedBlock}`,
  );
  if (out.failure !== null) console.log(`${TAG} fork test cleanup failed: ${out.failure}`);
}

run(
  READY
    ? 'the bad-payment check X402-09, both parts, against the demo seller on a fork of Base Sepolia at 127.0.0.1:18564'
    : 'own-terms bad-payment check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    // A pass means every pinned field below matched, and nothing more: it says nothing about any real
    // seller, facilitator or money. The line is printed before the assertions, so a different result still
    // shows what the run gave. Any other result is a finding about the check or the seller, not something
    // to tune away.
    it('default seller: a payment signed by nobody and a payment for less than the route asks each get a 402, then an ordinary payment is paid (found-no-problem)', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        invalidSignature: {
          outcome: 'found-no-problem',
          note: null,
          counts: { copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 },
          settlementPath: 'local-facilitator',
        },
        ownTerms: {
          outcome: 'found-no-problem',
          note: null,
          counts: { copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 },
          settlementPath: 'local-facilitator',
        },
        // The lower payment was signed, so it counts as spent until it expires; only the ordinary payment
        // leaves the wallet.
        spent: String(UNDERPAY + PRICE),
        journaled: true,
        reason: null,
        walletSpent: String(PRICE),
        requestLeft: false,
        paymentLeft: false,
      });
    }, 600_000);

    // The same check against a seller started with DEMO_TERMS_SOURCE=payment (its own fork, key, relayer,
    // facilitator, seller, journal and budgets). All six requests and both payments are used.
    it('DEMO_TERMS_SOURCE=payment: a payment for less than the route asks gets the paid content (found-a-problem)', async () => {
      const out = await runOnce('payment');
      print(out);
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        invalidSignature: {
          outcome: 'found-no-problem',
          note: null,
          counts: { copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 },
        },
        ownTerms: {
          outcome: 'found-a-problem',
          note: null,
          counts: { copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 },
        },
        // The ordinary payment is made: the payment signed by nobody was refused, and the lower one got a 200.
        spent: String(UNDERPAY + PRICE),
        walletSpent: String(UNDERPAY + PRICE),
        requestLeft: false,
        paymentLeft: false,
      });
    }, 600_000);
  },
);
