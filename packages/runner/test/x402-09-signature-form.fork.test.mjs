// Opt-in, against a real fork: a known miss of the invalid-signature part of the bad-payment check X402-09,
// pinned as it is today. The part runs end to end against the demo seller's /api/paid started with
// DEMO_SIGNATURE_CHECK=form, on a local anvil that forks Base Sepolia at a pinned block, settled by the local
// facilitator. It runs only when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's absolute
// path) are set on the command line; otherwise the test here is skipped with the reason "signature-form
// bad-payment check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets
// neither. The test makes its one pin request: one batch POST of eth_chainId and eth_blockNumber to the public
// Base Sepolia endpoint, no credentials, no redirect followed, a 10 s deadline, the reply read in memory under
// 64 KiB and nothing saved. Everything else the test sends stays on 127.0.0.1: the chain on port 18565, the
// facilitator on a port the system picks, the demo seller on 4319.
//
// The planted fault: this seller checks that a payment names its terms and that the signature has the right
// form, and never who signed. The right form is r on the curve, a low s, and a last byte of 27 or 28. It serves
// such a payment whatever the facilitator's settle answers.
//
// The miss: the check's bad payment carries 65 random bytes as its signature. They almost never have the right
// form, so this seller refuses them with a 402 for their form alone. The ordinary payment after it is paid, and
// the part says found-no-problem, although this seller does not check who signed.
//
// The miss is not certain on every run. About 1 run in 512, the random bytes have the right form by luck (a
// last byte of 27 or 28 is 2 in 256, a low s about 1 in 2, r on the curve about 1 in 2). This seller then
// serves the bad payment, the part says found-a-problem with one delivered, no ordinary payment is made, and
// this test fails. That one result is the check finding the fault by luck: run the test again.
//
// The control, after the check has finished: one request of this test's own, which is no part of the check. It
// has its own budget, and the check's requests, payments and spent figure are read before it. It carries the
// route's terms, the run's own test wallet as payer, and one fixed signature of the right form that nobody
// made: r is 1, s is 1 and the last byte is 27. This seller must serve the content with no receipt, and no test
// USDC may move: the payer's and the payee's balances are read before and after it. So the pass shows both that
// the fault is there and that the check did not find it.
//
// The paying wallet must have no contract code, read with eth_getCode on the fork before the check runs: a
// wallet that is a contract can be asked about a signature in another way.
//
// A pass means every pinned field matched, and nothing more: it says nothing about any real seller,
// facilitator or money, or about mainnet. Any other result, but for the one above, is a finding about the check
// or the seller, not something to tune away. Only fixed fields are printed, before the assertions: no key,
// signature, nonce, header, digest or body. "Paid" rests on the seller's receipt; the balances are the chain's
// own record. Every process is stopped and every temporary folder removed, whatever happens.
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
  sendLocal,
  sendLocalJson,
  startChain,
} from '../src/index.ts';
import { openJournal } from '../src/journal.ts';
import {
  BAD_SIGNATURE_RUN_PAYMENTS,
  BAD_SIGNATURE_RUN_REQUESTS,
  runBadSignatureCheck,
} from '../src/live-x402-09-run.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18565;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
const UNITS = 10_000_000n;
const PREFIX = 'x402-09-signature-form-fork-';
const TAG = 'x402-09 signature-form';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');

const pad = (hex) => hex.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const now = () => Math.floor(Date.now() / 1000);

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
 * The control's payment header: the route's own terms, this payer, and the one fixed signature nobody made.
 * Nothing is signed and no key is read. It is given to sendLocal only, and never printed or kept.
 */
function controlHeader(payer, payTo) {
  const amount = String(PRICE);
  return btoa(
    JSON.stringify({
      x402Version: 2,
      payload: {
        signature: `0x${pad('1')}${pad('1')}1b`,
        authorization: {
          from: payer,
          to: payTo,
          value: amount,
          validAfter: '0',
          validBefore: String(now() + 300),
          nonce: `0x${randomBytes(32).toString('hex')}`,
        },
      },
      accepted: {
        scheme: 'exact',
        network: 'eip155:84532',
        asset: FUND_USDC_ADDRESS,
        amount,
        payTo,
        maxTimeoutSeconds: 300,
        extra: { name: 'USDC', version: '2' },
      },
    }),
  );
}

/** True only for the demo seller's fixed paid body. */
function isPaidContent(body) {
  try {
    return JSON.parse(Buffer.from(body).toString('utf8')).content === 'demo-paid-content';
  } catch {
    return false;
  }
}

/**
 * One run of the invalid-signature part of the bad-payment check against the seller that checks a signature's
 * form only, then the one control request: its own fork, key, relayer, facilitator, seller, journal and
 * budgets, all stopped and removed at the end. Returns the fixed fields to print and assert (the control's are
 * null if it did not finish), and the step and code that failed, if one did.
 */
async function runOnce() {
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
    const readChain = async (method, params) => {
      id += 1;
      const body = { jsonrpc: '2.0', id, method, params };
      const r = await sendLocalJson(target.target, readBudget, 'x402-09-signature-form-read', '/', body);
      check(r.ok && r.status === 200, 'read-failed');
      return JSON.parse(Buffer.from(r.body).toString('utf8')).result;
    };
    const balanceOf = async (a) => {
      const call = { to: FUND_USDC_ADDRESS, data: `${FUND_SELECTORS.balanceOf}${pad(a)}` };
      const result = await readChain('eth_call', [call, 'latest']);
      check(typeof result === 'string' && /^0x[0-9a-fA-F]{64}$/.test(result), 'read-bad-shape');
      return BigInt(result);
    };
    const hasCode = async (a) => {
      const result = await readChain('eth_getCode', [a, 'latest']);
      check(typeof result === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(result), 'code-bad-shape');
      return result !== '0x';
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

    // The seller never asks the local facilitator to verify, and asks it to settle each payment it serves.
    step = 'seller';
    seller = await startServer({
      [XPUB_VARIABLE]: TEST_XPUB,
      DEMO_FACILITATOR_URL: f.origin,
      DEMO_SIGNATURE_CHECK: 'form',
    });
    const sellerTarget = checkTarget(`http://127.0.0.1:${SELLER_PORT}`, { local: true });
    check(sellerTarget.ok, 'seller-target-invalid');

    step = 'balance-before';
    const before = await balanceOf(buyer);
    check(before === UNITS, 'buyer-not-funded');

    step = 'payer-code';
    const payerHasCode = await hasCode(buyer);

    step = 'journal';
    const journalDir = join(root, 'journal');
    mkdirSync(journalDir);
    chmodSync(journalDir, 0o700);
    const opened = openJournal({ dir: journalDir, repoRoot: REPO, run: 'x402-09-signature-form' });
    check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
    journal = opened.journal;

    step = 'run';
    const entry = getCheck('X402-09');
    check(entry !== undefined && 'version' in entry, 'registry-entry-missing');
    // The run's stated numbers exactly: four requests under the one route, one at a time, and one payment.
    const budget = new RequestBudget({ requestsPerRoute: BAD_SIGNATURE_RUN_REQUESTS, burst: 0 });
    const paidBudget = new RequestBudget({ requestsPerRoute: BAD_SIGNATURE_RUN_PAYMENTS, burst: 0 });
    const r = await runBadSignatureCheck({
      target: { origin: sellerTarget.target.origin },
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
      clock: now,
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
      outcome: r.invalidSignature.outcome,
      note: r.invalidSignature.note,
      counts: r.invalidSignature.counts,
      settlementPath: r.invalidSignature.settlementPath,
      spent: r.spent,
      journaled: r.journaled,
      reason: r.reason,
      walletSpent: String(before - after),
      // Whether either budget still had room after the run: no, if all four requests and the one
      // payment were used. A refused begin takes no slot and sends nothing.
      requestLeft: budget.begin(ROUTE).ok,
      paymentLeft: paidBudget.begin(ROUTE).ok,
      payerHasCode,
      control: null,
      pinnedBlock: forkBlock,
    };

    // The check is over and its figures are kept above. The control is this test's own one request.
    step = 'control';
    const payeeBefore = await balanceOf(payee);
    const controlBudget = new RequestBudget({ requestsPerRoute: 1, burst: 0 });
    const reply = await sendLocal(sellerTarget.target, controlBudget, ROUTE, ROUTE, {
      'payment-signature': controlHeader(buyer, payee),
    });
    check(reply.ok, `control-not-answered-${reply.ok ? '' : reply.code}`);
    fields.control = {
      status: reply.status,
      content: isPaidContent(reply.body),
      receipt: 'payment-response' in reply.headers,
      payerMoved: String(after - (await balanceOf(buyer))),
      payeeMoved: String((await balanceOf(payee)) - payeeBefore),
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

/** Prints only the fixed fields, and the step and code that failed, if one did. */
function print(out) {
  if (out.fields !== null) {
    const f = out.fields;
    const c = f.counts;
    console.log(
      `${TAG}: outcome ${f.outcome}, note ${f.note ?? 'none'}, copies ${c.copies}, sent ${c.sent}, delivered ${c.delivered}, refused ${c.refused}, unclear ${c.unclear}, path ${f.settlementPath}, spent ${f.spent}, journaled ${f.journaled}, reason ${f.reason ?? 'none'}, wallet spent ${f.walletSpent}, request left ${f.requestLeft}, payment left ${f.paymentLeft}, payer has code ${f.payerHasCode}, pinned block ${f.pinnedBlock}`,
    );
    const k = f.control;
    if (k !== null) {
      console.log(
        `${TAG} control: status ${k.status}, content ${k.content}, receipt ${k.receipt}, payer moved ${k.payerMoved}, payee moved ${k.payeeMoved}`,
      );
    }
  }
  if (out.failure !== null) console.log(`${TAG} fork test failed at step ${out.step}: ${out.failure}`);
}

run(
  READY
    ? 'the bad-payment check X402-09 and a seller that checks a signature by its form only, on a fork of Base Sepolia at 127.0.0.1:18565'
    : 'signature-form bad-payment check fork test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    // A pass means every pinned field below matched, and nothing more: it says nothing about any real
    // seller, facilitator or money. The lines are printed before the assertions, so a different result still
    // shows what the run gave. The comment at the top says what the 1 run in 512 looks like.
    it('DEMO_SIGNATURE_CHECK=form: the check misses the fault (found-no-problem), and the control payment nobody signed is served', async () => {
      const out = await runOnce();
      print(out);
      expect(out.failure).toBe(null);
      expect(out.fields).toMatchObject({
        outcome: 'found-no-problem',
        note: null,
        counts: { copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 },
        settlementPath: 'local-facilitator',
        spent: String(PRICE),
        journaled: true,
        reason: null,
        walletSpent: String(PRICE),
        requestLeft: false,
        paymentLeft: false,
        payerHasCode: false,
        // The test's own request, not the check's: served, with no receipt, and nothing moved.
        control: { status: 200, content: true, receipt: false, payerMoved: '0', payeeMoved: '0' },
      });
    }, 600_000);
  },
);
