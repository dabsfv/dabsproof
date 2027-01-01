// The local facilitator against a fake chain: a JSON-RPC server on 127.0.0.1 (port 0, in this test
// only) that plays a tiny EIP-3009 token at the Base Sepolia USDC address. It answers eth_chainId,
// eth_getCode, eth_call (balanceOf, authorizationState, name, version, transferWithAuthorization and
// Multicall3 aggregate3), eth_sendTransaction from the impersonated relayer only, receipts and
// transactions. The buyer's key is a fake made at run time; no real key, signature or nonce. No
// request leaves 127.0.0.1.
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { inspect } from 'node:util';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  type Hex,
  hashTypedData,
  keccak256,
  multicall3Abi,
  parseAbi,
  recoverAddress,
  toHex,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterEach, describe, expect, it } from 'vitest';
import { startLocalFacilitator } from '../src/index.js';

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const NETWORK = 'eip155:84532';
const tokenAbi = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function authorizationState(address, bytes32) view returns (bool)',
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)',
]);
const TRANSFER_TOPIC = keccak256(toHex('Transfer(address,address,uint256)'));
const TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;
const DOMAIN = { name: 'USDC', version: '2', chainId: 84532, verifyingContract: USDC } as const;
const word = (n: bigint | number) => toHex(BigInt(n), { size: 32 });
const pad32 = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}` as Hex;

type Chain = {
  origin: string;
  balances: Map<string, bigint>;
  used: Set<string>;
  sends: number;
  methods: Set<string>;
  close: () => Promise<void>;
};
const chains: Chain[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  for (const c of chains.splice(0)) await c.close();
});

/** The fake token's transfer check: the reason it would revert, or null. */
function transferProblem(c: Chain, args: readonly unknown[], now: bigint): string | null {
  const [from, to, value, validAfter, validBefore, nonce] = args as [Hex, Hex, bigint, bigint, bigint, Hex];
  if (now <= validAfter) return 'FiatTokenV2: authorization is not yet valid';
  if (now >= validBefore) return 'FiatTokenV2: authorization is expired';
  if (c.used.has(`${from.toLowerCase()}/${nonce}`)) return 'FiatTokenV2: authorization is used or canceled';
  if ((c.balances.get(from.toLowerCase()) ?? 0n) < value) return 'ERC20: transfer amount exceeds balance';
  return to === undefined ? 'bad' : null;
}
async function signatureOk(args: readonly unknown[]): Promise<boolean> {
  const [from, to, value, validAfter, validBefore, nonce] = args as [Hex, Hex, bigint, bigint, bigint, Hex];
  const signature =
    args.length === 9
      ? (`0x${(args[7] as Hex).slice(2)}${(args[8] as Hex).slice(2)}${(args[6] as number).toString(16)}` as Hex)
      : (args[6] as Hex);
  const digest = hashTypedData({
    domain: DOMAIN,
    types: TYPES,
    primaryType: 'TransferWithAuthorization',
    message: { from, to, value, validAfter, validBefore, nonce },
  });
  try {
    return (await recoverAddress({ hash: digest, signature })).toLowerCase() === from.toLowerCase();
  } catch {
    return false;
  }
}

/** Starts the fake chain; relayer is the only sender it accepts. */
async function startFakeChain(relayer: string, chainId = 84532): Promise<Chain> {
  const receipts = new Map<string, Record<string, unknown>>();
  const c: Chain = {
    origin: '',
    balances: new Map(),
    used: new Set(),
    sends: 0,
    methods: new Set(),
    close: async () => {},
  };
  const now = () => BigInt(Math.floor(Date.now() / 1000));
  async function tokenCall(data: Hex): Promise<{ ok: true; result: Hex } | { ok: false; message: string }> {
    const call = decodeFunctionData({ abi: tokenAbi, data });
    const args = (call.args ?? []) as readonly unknown[];
    switch (call.functionName) {
      case 'balanceOf':
        return { ok: true, result: word(c.balances.get(String(args[0]).toLowerCase()) ?? 0n) };
      case 'authorizationState':
        return { ok: true, result: word(c.used.has(`${String(args[0]).toLowerCase()}/${args[1]}`) ? 1 : 0) };
      case 'name':
        return { ok: true, result: encodeFunctionResult({ abi: tokenAbi, functionName: 'name', result: 'USDC' }) };
      case 'version':
        return { ok: true, result: encodeFunctionResult({ abi: tokenAbi, functionName: 'version', result: '2' }) };
      case 'transferWithAuthorization': {
        if (!(await signatureOk(args))) return { ok: false, message: 'FiatTokenV2: invalid signature' };
        const problem = transferProblem(c, args, now());
        return problem === null ? { ok: true, result: '0x' } : { ok: false, message: problem };
      }
    }
    return { ok: false, message: 'unknown function' };
  }
  async function rpc(method: string, params: unknown[]): Promise<{ result: unknown } | { error: unknown }> {
    c.methods.add(method);
    switch (method) {
      case 'eth_chainId':
        return { result: toHex(chainId) };
      case 'eth_blockNumber':
        return { result: '0x10' };
      case 'eth_getCode': {
        const a = String(params[0]).toLowerCase();
        return { result: a === USDC.toLowerCase() || a === MULTICALL3.toLowerCase() ? '0x6080' : '0x' };
      }
      case 'eth_call': {
        const { to, data } = params[0] as { to: string; data: Hex };
        if (to.toLowerCase() === USDC.toLowerCase()) {
          const r = await tokenCall(data);
          return r.ok ? { result: r.result } : { error: { code: 3, message: `execution reverted: ${r.message}` } };
        }
        if (to.toLowerCase() === MULTICALL3.toLowerCase()) {
          const { args } = decodeFunctionData({ abi: multicall3Abi, data });
          const calls = (args?.[0] ?? []) as readonly { target: string; callData: Hex }[];
          const out: { success: boolean; returnData: Hex }[] = [];
          for (const call of calls) {
            const r = call.target.toLowerCase() === USDC.toLowerCase() ? await tokenCall(call.callData) : null;
            out.push(r?.ok ? { success: true, returnData: r.result } : { success: false, returnData: '0x' });
          }
          return { result: encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: out }) };
        }
        return { error: { code: 3, message: 'execution reverted' } };
      }
      case 'eth_sendTransaction': {
        const tx = params[0] as { from: string; to: string; data: Hex };
        if (tx.from.toLowerCase() !== relayer.toLowerCase())
          return { error: { code: -32000, message: 'unknown account' } };
        if (tx.to.toLowerCase() !== USDC.toLowerCase())
          return { error: { code: -32000, message: 'unexpected target' } };
        const call = decodeFunctionData({ abi: tokenAbi, data: tx.data });
        const args = (call.args ?? []) as readonly unknown[];
        if (call.functionName !== 'transferWithAuthorization' || !(await signatureOk(args))) {
          return { error: { code: 3, message: 'execution reverted: FiatTokenV2: invalid signature' } };
        }
        const problem = transferProblem(c, args, now());
        if (problem !== null) return { error: { code: 3, message: `execution reverted: ${problem}` } };
        const [from, to, value, , , nonce] = args as [Hex, Hex, bigint, bigint, bigint, Hex];
        c.balances.set(from.toLowerCase(), (c.balances.get(from.toLowerCase()) ?? 0n) - value);
        c.balances.set(to.toLowerCase(), (c.balances.get(to.toLowerCase()) ?? 0n) + value);
        c.used.add(`${from.toLowerCase()}/${nonce}`);
        c.sends += 1;
        // A fake transaction hash, keccak-256 of the call data and a counter, made at run time.
        const hash = keccak256(`${tx.data}${c.sends.toString(16).padStart(2, '0')}` as Hex);
        const blockHash = keccak256(hash);
        const log = {
          address: USDC,
          topics: [TRANSFER_TOPIC, pad32(from), pad32(to)],
          data: encodeAbiParameters([{ type: 'uint256' }], [value]),
          blockNumber: '0x10',
          blockHash,
          transactionHash: hash,
          transactionIndex: '0x0',
          logIndex: '0x0',
          removed: false,
        };
        receipts.set(hash, {
          transactionHash: hash,
          transactionIndex: '0x0',
          blockHash,
          blockNumber: '0x10',
          from: relayer,
          to: USDC,
          cumulativeGasUsed: '0x5208',
          gasUsed: '0x5208',
          effectiveGasPrice: '0x1',
          contractAddress: null,
          logs: [log],
          logsBloom: `0x${'0'.repeat(512)}`,
          status: '0x1',
          type: '0x2',
        });
        return { result: hash };
      }
      case 'eth_getTransactionReceipt':
        return { result: receipts.get(String(params[0])) ?? null };
      case 'eth_getTransactionByHash': {
        const r = receipts.get(String(params[0]));
        if (r === undefined) return { result: null };
        return {
          result: {
            hash: r.transactionHash,
            blockHash: r.blockHash,
            blockNumber: '0x10',
            transactionIndex: '0x0',
            from: relayer,
            to: USDC,
            input: '0x',
            value: '0x0',
            nonce: '0x0',
            gas: '0x5208',
            gasPrice: '0x1',
            type: '0x0',
            chainId: toHex(chainId),
            v: '0x1b',
            r: word(1),
            s: word(1),
          },
        };
      }
    }
    return { error: { code: -32601, message: 'method not found' } };
  }
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', async () => {
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      const one = async (m: { id: unknown; method: string; params?: unknown[] }) => ({
        jsonrpc: '2.0',
        id: m.id,
        ...(await rpc(m.method, m.params ?? [])),
      });
      const reply = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  c.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  c.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  chains.push(c);
  return c;
}

const RELAYER = `0x${'4'.repeat(40)}`;
const PAYEE = `0x${'2'.repeat(40)}`;
const requirements = (o: Record<string, unknown> = {}) => ({
  scheme: 'exact',
  network: NETWORK,
  asset: USDC,
  amount: '1000',
  payTo: PAYEE,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
  ...o,
});
/** A fake buyer, a signed payment for the given terms, and the body the demo seller would send. */
async function payment(o: { value?: string; to?: string; validBefore?: string; signer?: Hex; key?: Hex } = {}) {
  const key = o.key ?? generatePrivateKey();
  const buyer = privateKeyToAccount(key);
  const signingKey = o.signer ? privateKeyToAccount(o.signer) : buyer;
  const now = Math.floor(Date.now() / 1000);
  // A fake nonce: keccak-256 of fresh key bytes, made at run time.
  const nonce = keccak256(generatePrivateKey());
  const authorization = {
    from: buyer.address,
    to: (o.to ?? PAYEE) as Hex,
    value: o.value ?? '1000',
    validAfter: '0',
    validBefore: o.validBefore ?? String(now + 300),
    nonce,
  };
  const signature = await signingKey.signTypedData({
    domain: DOMAIN,
    types: TYPES,
    primaryType: 'TransferWithAuthorization',
    message: {
      ...authorization,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
    },
  });
  const accepted = requirements();
  const paymentPayload = { x402Version: 2, accepted, payload: { authorization, signature } };
  return {
    buyer: buyer.address,
    nonce,
    signature,
    body: { x402Version: 2, paymentPayload, paymentRequirements: requirements() },
  };
}

/**
 * 65 bytes with the form of a signature, built from random bytes with no key: r on the curve, a low s that is
 * not zero, and 27 or 28. About half of all draws give an r on the curve, so 128 draws are plenty.
 */
async function signatureWithoutKey(): Promise<Hex> {
  for (let i = 0; i < 128; i++) {
    const b = randomBytes(65);
    b[0] = (b[0] as number) & 0x7f;
    b[32] = ((b[32] as number) & 0x3f) | 1;
    b[64] = 27 + ((b[64] as number) & 1);
    const signature = toHex(new Uint8Array(b));
    try {
      // Recovery works only when r is on the curve; the digest here does not matter.
      await recoverAddress({ hash: word(1), signature });
      return signature;
    } catch {
      // Not on the curve: draw again.
    }
  }
  throw new Error('no-point-found');
}

/** One valid payment, and variants of it that each change exactly one thing. */
async function basePayment() {
  const buyer = privateKeyToAccount(generatePrivateKey());
  const auth = {
    from: buyer.address,
    to: PAYEE as Hex,
    value: '1000',
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 300),
    // A fake nonce: keccak-256 of fresh key bytes, made at run time.
    nonce: keccak256(generatePrivateKey()),
  };
  type Auth = typeof auth;
  const signWith = (a: Auth, by: { signTypedData: typeof buyer.signTypedData } = buyer) =>
    by.signTypedData({
      domain: DOMAIN,
      types: TYPES,
      primaryType: 'TransferWithAuthorization',
      message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
    });
  const bodyOf = (a: Auth, signature: Hex) => ({
    x402Version: 2,
    paymentPayload: { x402Version: 2, accepted: requirements(), payload: { authorization: a, signature } },
    paymentRequirements: requirements(),
  });
  const signature = await signWith(auth);
  return {
    buyer: buyer.address,
    nonce: auth.nonce,
    body: bodyOf(auth, signature),
    /** The same authorization with one field changed, signed again by the buyer, so the signature stays valid. */
    resigned: async (o: Partial<Auth>) => {
      const a = { ...auth, ...o };
      return bodyOf(a, await signWith(a));
    },
    /** The same authorization with a well-formed signature that was built without any key. */
    noSigner: async () => bodyOf(auth, await signatureWithoutKey()),
    /** The same authorization signed by another key. */
    otherSigner: async () => bodyOf(auth, await signWith(auth, privateKeyToAccount(generatePrivateKey()))),
  };
}
type Base = Awaited<ReturnType<typeof basePayment>>;

/**
 * One bad case: the unchanged payment verifies first (the control), then the one change is made and
 * both verify and settle are refused with the same reason, and the chain is never sent anything.
 */
async function badCase(change: (b: Base, chain: Chain) => Promise<unknown> | unknown): Promise<unknown> {
  const { chain, f } = await setup();
  if (!f.ok) throw new Error(f.code);
  const b = await basePayment();
  chain.balances.set(b.buyer.toLowerCase(), 5000n);
  const control = await post(f.origin, '/verify', b.body);
  expect(control.json).toEqual({ isValid: true, payer: b.buyer });
  const body = await change(b, chain);
  const v = await post(f.origin, '/verify', body);
  const s = await post(f.origin, '/settle', body);
  expect([v.status, v.json.isValid]).toEqual([200, false]);
  expect([s.status, s.json.success, s.json.transaction]).toEqual([200, false, '']);
  expect(s.json.errorReason).toBe(v.json.invalidReason);
  expect(chain.sends).toBe(0);
  return v.json.invalidReason;
}

/** One POST as the demo seller makes it. */
async function post(origin: string, path: string, body: unknown) {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}
/** A raw request, for a Host header fetch would not let us set. */
function raw(origin: string, o: { method?: string; path?: string; host?: string; body?: string; type?: string }) {
  const u = new URL(origin);
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: Number(u.port),
        method: o.method ?? 'POST',
        path: o.path ?? '/verify',
        headers: {
          host: o.host ?? u.host,
          'content-type': o.type ?? 'application/json',
          'content-length': Buffer.byteLength(o.body ?? '{}'),
        },
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => parts.push(d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(o.body ?? '{}');
  });
}
const portRefuses = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(false);
    });
    s.once('error', () => resolve(true));
  });

async function setup(chainId = 84532) {
  const chain = await startFakeChain(RELAYER, chainId);
  const f = await startLocalFacilitator({ host: '127.0.0.1', chainOrigin: chain.origin, relayer: RELAYER });
  if (f.ok) closers.push(f.close);
  return { chain, f };
}

describe('local facilitator: starting', () => {
  it('refuses a chain whose id is not 84532, and bad options, before listening', async () => {
    const { f } = await setup(1);
    expect(f).toEqual({ ok: false, code: 'chain-not-base-sepolia' });
    const chain = await startFakeChain(RELAYER);
    expect(await startLocalFacilitator({ host: 'localhost', chainOrigin: chain.origin, relayer: RELAYER })).toEqual({
      ok: false,
      code: 'host-not-loopback-literal',
    });
    for (const chainOrigin of ['http://localhost:1', 'https://127.0.0.1:1', 'http://127.0.0.1', 'http://10.0.0.1:1']) {
      expect(await startLocalFacilitator({ host: '127.0.0.1', chainOrigin, relayer: RELAYER })).toEqual({
        ok: false,
        code: 'chain-origin-invalid',
      });
    }
    expect(await startLocalFacilitator({ host: '127.0.0.1', chainOrigin: chain.origin, relayer: '0x12' })).toEqual({
      ok: false,
      code: 'relayer-invalid',
    });
  });
});

describe('local facilitator: verify and settle', () => {
  it('a valid payment verifies and settles; the reply has the transaction, network and payer, and the balances move', async () => {
    const { chain, f } = await setup();
    if (!f.ok) throw new Error(f.code);
    const p = await payment();
    chain.balances.set(p.buyer.toLowerCase(), 5000n);
    const v = await post(f.origin, '/verify', p.body);
    expect([v.status, v.json]).toEqual([200, { isValid: true, payer: p.buyer }]);
    const s = await post(f.origin, '/settle', p.body);
    expect(s.status).toBe(200);
    expect(s.json.success).toBe(true);
    expect(/^0x[0-9a-f]{64}$/.test(String(s.json.transaction))).toBe(true);
    expect([s.json.network, s.json.payer]).toEqual([NETWORK, p.buyer]);
    expect(Object.keys(s.json).sort()).toEqual(['network', 'payer', 'success', 'transaction']);
    expect(chain.sends).toBe(1);
    expect(chain.balances.get(p.buyer.toLowerCase())).toBe(4000n);
    expect(chain.balances.get(PAYEE.toLowerCase())).toBe(1000n);
    // The same payment again is refused: its nonce is used, and nothing more is sent.
    const again = await post(f.origin, '/settle', p.body);
    expect(again.json.success).toBe(false);
    expect(chain.sends).toBe(1);
  });

  it('a request that is not version 2 with a payload and requirements is request-invalid; another network is not valid', async () => {
    const { chain, f } = await setup();
    if (!f.ok) throw new Error(f.code);
    for (const body of [{}, { x402Version: 1 }, { x402Version: 2, paymentPayload: {}, paymentRequirements: 'x' }]) {
      expect((await post(f.origin, '/verify', body)).status).toBe(400);
    }
    const p = await payment();
    chain.balances.set(p.buyer.toLowerCase(), 5000n);
    const other = { ...p.body, paymentRequirements: requirements({ network: 'eip155:8453' }) };
    expect((await post(f.origin, '/verify', other)).json).toEqual({
      isValid: false,
      invalidReason: 'network-or-scheme-not-allowed',
    });
    expect((await post(f.origin, '/settle', other)).json.success).toBe(false);
    expect(chain.sends).toBe(0);
  });
});

describe('local facilitator: each bad payment, one change from a valid one', () => {
  it('a signature by another key', async () => {
    expect(await badCase((b) => b.otherSigner())).toBe('invalid_exact_evm_signature');
  });
  it('a well-formed signature built without a key: refused for who signed, not for its form', async () => {
    expect(await badCase((b) => b.noSigner())).toBe('invalid_exact_evm_signature');
  });
  it('an amount other than the price', async () => {
    expect(await badCase((b) => b.resigned({ value: '999' }))).toBe(
      'invalid_exact_evm_payload_authorization_value_mismatch',
    );
  });
  it('a payee other than the seller', async () => {
    expect(await badCase((b) => b.resigned({ to: `0x${'5'.repeat(40)}` as Hex }))).toBe(
      'invalid_exact_evm_recipient_mismatch',
    );
  });
  it('a validBefore already past', async () => {
    const past = String(Math.floor(Date.now() / 1000) - 10);
    expect(await badCase((b) => b.resigned({ validBefore: past }))).toBe(
      'invalid_exact_evm_payload_authorization_valid_before',
    );
  });
  it('a nonce already used on the token', async () => {
    expect(
      await badCase((b, chain) => {
        chain.used.add(`${b.buyer.toLowerCase()}/${b.nonce}`);
        return b.body;
      }),
    ).toBe('invalid_exact_evm_nonce_already_used');
  });
  it('a balance below the price', async () => {
    expect(
      await badCase((b, chain) => {
        chain.balances.set(b.buyer.toLowerCase(), 999n);
        return b.body;
      }),
    ).toBe('invalid_exact_evm_insufficient_balance');
  });
});

describe('local facilitator: the server', () => {
  it('refuses a wrong method, a wrong path, a wrong Host, another content type and an oversized body', async () => {
    const { f } = await setup();
    if (!f.ok) throw new Error(f.code);
    const port = Number(new URL(f.origin).port);
    expect((await raw(f.origin, { method: 'GET' })).status).toBe(405);
    expect((await raw(f.origin, { method: 'OPTIONS' })).status).toBe(405);
    expect((await raw(f.origin, { path: '/other' })).status).toBe(404);
    expect((await raw(f.origin, { path: '/verify?x=1' })).status).toBe(404);
    expect((await raw(f.origin, { host: `localhost:${port}` })).status).toBe(421);
    expect((await raw(f.origin, { host: `127.0.0.1:${port + 1}` })).status).toBe(421);
    expect((await raw(f.origin, { type: 'text/plain' })).status).toBe(415);
    const big = await raw(f.origin, { body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }) });
    expect(big.status).toBe(413);
    const ok = await raw(f.origin, { path: '/supported', body: '' });
    expect(ok.status).toBe(200);
    expect(ok.text.includes('access-control')).toBe(false);
  });

  it('no reply holds the signature or the nonce', async () => {
    const { chain, f } = await setup();
    if (!f.ok) throw new Error(f.code);
    const good = await payment();
    chain.balances.set(good.buyer.toLowerCase(), 5000n);
    const bad = await payment({ value: '999' });
    const texts: string[] = [];
    for (const p of [good, bad]) {
      texts.push((await post(f.origin, '/verify', p.body)).text, (await post(f.origin, '/settle', p.body)).text);
    }
    texts.push(inspect(f));
    const all = texts.join('\n');
    for (const p of [good, bad]) {
      expect(all.includes(p.signature.slice(2))).toBe(false);
      expect(all.includes(p.nonce.slice(2))).toBe(false);
    }
  });

  it('close leaves the port refusing connections', async () => {
    const { f } = await setup();
    if (!f.ok) throw new Error(f.code);
    const port = Number(new URL(f.origin).port);
    expect(await portRefuses(port)).toBe(false);
    await f.close();
    await f.close();
    expect(await portRefuses(port)).toBe(true);
  });
});
