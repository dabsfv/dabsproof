// Opt-in, against a real fork: one paid request from the runner to the demo seller's /api/paid on a
// local anvil that forks Base Sepolia at a pinned block, settled by the local facilitator. It runs
// only when BOTH DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN (the binary's absolute path) are set
// on the command line; otherwise every test here is skipped with the reason "paid end-to-end test not
// asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)". CI sets neither. This file holds
// the one pin request: one batch POST of eth_chainId and eth_blockNumber to the public Base Sepolia
// endpoint, no credentials, no redirect followed, a 10 s deadline, the reply read in memory under
// 64 KiB and nothing saved. Everything else stays on 127.0.0.1: the chain on port 18551, the
// facilitator on a port the system picks, the demo seller on 4319. The buyer's key is made at run
// time in a temporary home and removed with it; the relayer is a random address with no key that the
// fork impersonates through fund.ts; the payee is the seller's own address for /api/paid. On failure
// only the step that failed and payOnce's outcome and reason code are printed; on success only the
// pinned block, the amounts and the transaction hash. No key, signature, nonce, header or body is
// printed. Every process is stopped and every temporary folder removed, whatever happens. This says
// nothing about a real facilitator, real money or mainnet.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext } from '@dabsproof/core';
import { publicKeyToAddress } from '@dabsproof/evm';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, it } from 'vitest';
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
import { payOnce } from '../src/pay.ts';
import { walletFolderParts } from '../src/wallet-path.ts';

const ASKED = process.env.DABSPROOF_PAID_E2E === '1';
const BIN = process.env.DABSPROOF_ANVIL_BIN;
const READY = ASKED && typeof BIN === 'string' && BIN !== '';
const run = READY ? describe : describe.skip;

const FORK_URL = 'https://sepolia.base.org';
const PORT = 18551;
const SELLER_PORT = 4319;
const ROUTE = '/api/paid';
const PRICE = 1000n;
const PIN_DEADLINE_MS = 10_000;
const PIN_MAX_BYTES = 64 * 1024;
const BLOCKS_BEHIND = 20n;
const UNITS = 10_000_000n;
const PREFIX = 'paid-e2e-';
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url))).replace(/\/$/, '');
/** The demo seller's whole paid body, as /api/paid sends it. */
const PAID_BODY = '{"content":"demo-paid-content"}';

const pad = (hex) => hex.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const selector = (signature) => `0x${bytesToHex(keccak_256(utf8ToBytes(signature))).slice(0, 8)}`;
// The token's event for a used authorization: the topic is the keccak-256 hash of its signature.
const AUTH_USED_TOPIC = `0x${bytesToHex(keccak_256(utf8ToBytes('AuthorizationUsed(address,bytes32)')))}`;
const AUTH_STATE = selector('authorizationState(address,bytes32)');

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

run(
  READY
    ? 'one paid request to the demo seller on a fork of Base Sepolia at 127.0.0.1:18551'
    : 'paid end-to-end test not asked for (needs DABSPROOF_PAID_E2E=1 and DABSPROOF_ANVIL_BIN)',
  () => {
    it('pays /api/paid once, settles through the local facilitator, and every check agrees', async () => {
      let step = 'start';
      let outcome = null;
      let failure = null;
      let chain = null;
      let relayerHold = null;
      let facilitator = null;
      let seller = null;
      let journal = null;
      let facilitatorPort = null;
      const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX)));
      try {
        step = 'ports-free';
        check(SELLER_PORT === HARNESS_PORT, 'seller-port-not-the-harness-port');
        check(await portRefuses(PORT), 'fork-port-in-use');
        check(await portRefuses(SELLER_PORT), 'seller-port-in-use');

        // The seller's build first: it needs no network, and the fork is then idle for less time.
        step = 'seller-build';
        check(runBuildScript().status === 0, 'seller-build-failed');

        step = 'pin';
        const pin = await pinBlock();
        check(pin.chainId === 84532n, 'pin-chain-id-not-base-sepolia');
        check(pin.block > 0n, 'pin-block-invalid');
        const forkBlock = Number(pin.block);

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
        const budget = new RequestBudget({ requestsPerRoute: 20, burst: 1 });
        let id = 0;
        const call = async (method, params) => {
          id += 1;
          const r = await sendLocalJson(target.target, budget, 'paid-e2e-read', '/', {
            jsonrpc: '2.0',
            id,
            method,
            params,
          });
          check(r.ok && r.status === 200, `read-failed-${method}`);
          return JSON.parse(Buffer.from(r.body).toString('utf8')).result;
        };
        const word = async (data) => {
          const result = await call('eth_call', [{ to: FUND_USDC_ADDRESS, data }, 'latest']);
          check(typeof result === 'string' && /^0x[0-9a-fA-F]{64}$/.test(result), 'read-bad-shape');
          return BigInt(result);
        };
        const balanceOf = (a) => word(`${FUND_SELECTORS.balanceOf}${pad(a)}`);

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
        seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: f.origin });

        step = 'balances-before';
        const buyerBefore = await balanceOf(buyer);
        const payeeBefore = await balanceOf(payee);
        check(buyerBefore === UNITS, 'buyer-not-funded');

        step = 'journal';
        const journalDir = join(root, 'journal');
        mkdirSync(journalDir);
        chmodSync(journalDir, 0o700);
        const opened = openJournal({ dir: journalDir, repoRoot: REPO, run: 'paid-e2e' });
        check(opened.ok, `journal-not-opened-${opened.ok ? '' : opened.reason}`);
        journal = opened.journal;

        step = 'pay';
        const ctx = createRunContext();
        const r = await payOnce({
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
          budget: new RequestBudget({ requestsPerRoute: 20, burst: 10 }),
          paidBudget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }),
          ctx,
          // Its own facilitator is the local one.
          settlementPath: 'local-facilitator',
        });
        outcome = r.ok
          ? { outcome: r.outcome, reason: r.reason }
          : { outcome: `refused-at-${r.stage}`, reason: r.reason };
        check(r.ok, 'pay-refused');
        check(r.outcome === 'paid', 'pay-not-paid');
        check(r.status === 200 && r.journaled === true && r.spent === String(PRICE), 'pay-result-unexpected');

        step = 'receipt';
        const settlement = r.paidRecord?.settlement;
        check(settlement?.decoded === true && settlement.success === true, 'receipt-not-success');
        check(settlement.network === 'eip155:84532', 'receipt-network');
        const tx = settlement.transactionHash;
        check(typeof tx === 'string' && /^0x[0-9a-fA-F]{64}$/.test(tx), 'receipt-transaction');

        step = 'body';
        const expected = createHash('sha256').update(PAID_BODY).digest('hex');
        check(
          r.paidRecord.body?.sha256 === expected && r.paidRecord.body.length === PAID_BODY.length,
          'body-not-the-paid-body',
        );

        step = 'balances-after';
        check((await balanceOf(buyer)) === buyerBefore - PRICE, 'buyer-balance-not-down-by-price');
        check((await balanceOf(payee)) === payeeBefore + PRICE, 'payee-balance-not-up-by-price');

        step = 'journal-lines';
        const lines = readFileSync(join(journalDir, 'journal.jsonl'), 'utf8')
          .split('\n')
          .filter((l) => l !== '')
          .map((l) => JSON.parse(l));
        const events = lines.map((l) => (l.ev === 'outcome' ? `outcome:${l.result}` : l.ev));
        check(
          JSON.stringify(events) === JSON.stringify(['intent', 'signed', 'send-begin', 'outcome:paid']),
          'journal-lines',
        );
        check(
          lines.every((l) => l.fp === r.fp),
          'journal-fp',
        );

        // The token's own record of the used authorization: its log names the buyer, and its state says used.
        step = 'authorization-used';
        const receipt = await call('eth_getTransactionReceipt', [tx]);
        check(receipt && receipt.status === '0x1' && Array.isArray(receipt.logs), 'transaction-receipt');
        const used = receipt.logs.filter(
          (l) =>
            String(l.address).toLowerCase() === FUND_USDC_ADDRESS.toLowerCase() && l.topics?.[0] === AUTH_USED_TOPIC,
        );
        check(used.length === 1, 'authorization-used-log-count');
        check(`0x${String(used[0].topics[1]).slice(-40)}`.toLowerCase() === buyer, 'authorization-used-not-the-buyer');
        const nonceTopic = String(used[0].topics[2]);
        check(/^0x[0-9a-fA-F]{64}$/.test(nonceTopic), 'authorization-used-nonce-shape');
        check((await word(`${AUTH_STATE}${pad(buyer)}${pad(nonceTopic)}`)) === 1n, 'authorization-state-not-used');

        console.log(
          `paid e2e: pinned block ${forkBlock}, price ${PRICE}, buyer ${buyerBefore} to ${buyerBefore - PRICE}, payee ${payeeBefore} to ${payeeBefore + PRICE}, transaction ${tx}`,
        );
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
      if (failure !== null) {
        const said = outcome === null ? '' : `, payOnce outcome ${outcome.outcome}, reason ${outcome.reason ?? 'none'}`;
        console.log(`paid e2e failed at step ${step}: ${failure}${said}`);
        throw new Error(`paid-e2e-failed-at-${step}`);
      }
    }, 600_000);
  },
);
