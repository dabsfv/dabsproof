// The local facilitator for tests only, built on the x402 EVM scheme package (@x402/evm 2.31.0,
// matching @x402/core 2.31.0) and viem 2.58.0, both pinned exactly. Private: never published, and
// never used by the CLI or the hosted product. It is started only from tests, talks only to a local
// chain the caller names on the literal 127.0.0.1, and says nothing about how any real facilitator
// behaves.
//
// It listens on 127.0.0.1 only, on a port the system picks, and answers POST /verify, /settle and
// /supported only; every other method or path is refused, as is a Host header other than its own,
// a content type other than JSON, and a body over MAX_BODY_BYTES. No CORS header is sent and no
// body is logged. Verify and settle go through @x402/evm's ExactEvmScheme. Its signer is the relayer
// ADDRESS only, used as a JSON-RPC account: the chain must impersonate it, so there is no key here.
// Settle always verifies first, in the same call, and sends nothing unless that passed. Replies hold
// only the fields the demo seller reads (isValid, payer; success, transaction, network, payer) and a
// fixed reason code: never the signature, the nonce or any error text. The chain must answer
// eth_chainId with 84532 (Base Sepolia) before the server starts.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { toFacilitatorEvmSigner } from '@x402/evm';
import { ExactEvmScheme } from '@x402/evm/exact/facilitator';
import { createWalletClient, type Hex, hashTypedData, http, isAddressEqual, publicActions, recoverAddress } from 'viem';
import { baseSepolia } from 'viem/chains';

export const FACILITATOR_HOST = '127.0.0.1';
/** The largest request body read; the demo seller's whole request is far smaller. */
export const MAX_BODY_BYTES = 64 * 1024;
const NETWORK = 'eip155:84532';
const CHAIN_ID = 84532;
const SCHEME = 'http:';
/** The chain's origin: plain http to the literal 127.0.0.1 and a port. */
const CHAIN_ORIGIN = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CHAIN_TIMEOUT_MS = 5000;

export type FacilitatorCode =
  | 'host-not-loopback-literal'
  | 'chain-origin-invalid'
  | 'relayer-invalid'
  | 'chain-unreachable'
  | 'chain-not-base-sepolia'
  | 'listen-failed';

export interface LocalFacilitatorOptions {
  host: unknown;
  /** The local chain's origin: plain http, the literal 127.0.0.1 and a port. It must impersonate the relayer. */
  chainOrigin: unknown;
  /** The address that sends settlements; it has no key here. */
  relayer: unknown;
}

export interface LocalFacilitator {
  /** Its own origin: plain http, the literal 127.0.0.1 and the port it listens on. */
  origin: string;
  close: () => Promise<void>;
}

type Reply = [number, Record<string, unknown>];
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const matches = (v: unknown, pattern: RegExp): v is string => typeof v === 'string' && pattern.exec(v) !== null;
/** A reason code from the scheme kept only if it is a short code of letters, digits and _ or -. */
const codeOf = (v: unknown): string =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.exec(v) !== null ? v : 'unspecified';

function send(res: ServerResponse, [status, body]: Reply): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

/** The body, or null if it is over MAX_BODY_BYTES (reading stops there and nothing is kept). */
function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        parts.length = 0;
        resolve(null);
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => {
      if (!done) resolve(Buffer.concat(parts));
    });
    req.on('error', () => {
      if (!done) resolve(null);
      done = true;
    });
  });
}

/** Starts the facilitator; refuses with a code before listening if any option or the chain is wrong. */
export async function startLocalFacilitator(
  options: LocalFacilitatorOptions,
): Promise<({ ok: true } & LocalFacilitator) | { ok: false; code: FacilitatorCode }> {
  if (options?.host !== FACILITATOR_HOST) return { ok: false, code: 'host-not-loopback-literal' };
  const { chainOrigin, relayer } = options;
  if (!matches(chainOrigin, CHAIN_ORIGIN) || Number(CHAIN_ORIGIN.exec(chainOrigin)?.[1]) > 65535) {
    return { ok: false, code: 'chain-origin-invalid' };
  }
  if (!matches(relayer, ADDRESS)) return { ok: false, code: 'relayer-invalid' };
  const account = relayer as Hex;

  const client = createWalletClient({
    account,
    chain: baseSepolia,
    transport: http(chainOrigin, { retryCount: 0, timeout: CHAIN_TIMEOUT_MS }),
    pollingInterval: 50,
  }).extend(publicActions);
  try {
    if ((await client.getChainId()) !== CHAIN_ID) return { ok: false, code: 'chain-not-base-sepolia' };
  } catch {
    return { ok: false, code: 'chain-unreachable' };
  }

  const signer = toFacilitatorEvmSigner(
    {
      address: account,
      readContract: (args) => client.readContract(args as Parameters<typeof client.readContract>[0]),
      // The signer type requires this function, but the installed @x402/evm 2.31.0 never calls it, so it
      // decides nothing here. That package checks the signature itself: by recovery for a payer with no code,
      // and by asking the payer's contract for one with code, which is therefore not refused for its code.
      verifyTypedData: async (args) => {
        try {
          const code = await client.getCode({ address: args.address });
          if (code !== undefined && code !== '0x') return false;
          const digest = hashTypedData(args as Parameters<typeof hashTypedData>[0]);
          return isAddressEqual(await recoverAddress({ hash: digest, signature: args.signature }), args.address);
        } catch {
          return false;
        }
      },
      writeContract: (args) =>
        client.writeContract({ ...args, account, chain: baseSepolia } as Parameters<typeof client.writeContract>[0]),
      sendTransaction: (args) => client.sendTransaction({ ...args, account, chain: baseSepolia }),
      waitForTransactionReceipt: (args) => client.waitForTransactionReceipt(args),
      getCode: (args) => client.getCode(args),
    },
    { confirmationTimeoutMs: CHAIN_TIMEOUT_MS },
  );
  const scheme = new ExactEvmScheme(signer);

  /** The verify reply: isValid, the payer when known, and a reason code when invalid. */
  const verify = async (payload: unknown, requirements: Record<string, unknown>) => {
    if (requirements.network !== NETWORK || requirements.scheme !== 'exact') {
      return { isValid: false, invalidReason: 'network-or-scheme-not-allowed' };
    }
    const v = await scheme.verify(payload as never, requirements as never);
    return {
      isValid: v.isValid === true,
      ...(v.isValid === true ? {} : { invalidReason: codeOf(v.invalidReason) }),
      ...(matches(v.payer, ADDRESS) ? { payer: v.payer } : {}),
    };
  };

  async function handle(path: string, body: Record<string, unknown>): Promise<Reply> {
    if (path === '/supported') return [200, { kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }] }];
    const { x402Version, paymentPayload, paymentRequirements } = body;
    if (x402Version !== 2 || !isPlain(paymentPayload) || !isPlain(paymentRequirements)) {
      return [400, { error: 'request-invalid' }];
    }
    const checked = await verify(paymentPayload, paymentRequirements);
    if (path === '/verify') return [200, checked];
    // Settle: nothing is sent unless the verify just above, in this same call, passed.
    if (!checked.isValid) {
      return [
        200,
        {
          success: false,
          errorReason: checked.invalidReason ?? 'unspecified',
          transaction: '',
          network: NETWORK,
          ...('payer' in checked ? { payer: checked.payer } : {}),
        },
      ];
    }
    const s = await scheme.settle(paymentPayload as never, paymentRequirements as never);
    const success = s.success === true;
    return [
      200,
      {
        success,
        transaction: success && matches(s.transaction, /^0x[0-9a-fA-F]{64}$/) ? s.transaction : '',
        network: NETWORK,
        ...(matches(s.payer, ADDRESS) ? { payer: s.payer } : {}),
        ...(success ? {} : { errorReason: codeOf(s.errorReason) }),
      },
    ];
  }

  let port = 0;
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== `${FACILITATOR_HOST}:${port}`) return send(res, [421, { error: 'host-not-allowed' }]);
      const path = req.url ?? '';
      if (path !== '/verify' && path !== '/settle' && path !== '/supported') {
        return send(res, [404, { error: 'path-not-allowed' }]);
      }
      if (req.method !== 'POST') return send(res, [405, { error: 'method-not-allowed' }]);
      if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        return send(res, [415, { error: 'content-type-not-allowed' }]);
      }
      const raw = await readBody(req);
      if (raw === null) {
        res.setHeader('connection', 'close');
        return send(res, [413, { error: 'body-too-large' }]);
      }
      let body: unknown;
      try {
        body = path === '/supported' && raw.length === 0 ? {} : JSON.parse(raw.toString('utf8'));
      } catch {
        return send(res, [400, { error: 'request-invalid' }]);
      }
      if (!isPlain(body)) return send(res, [400, { error: 'request-invalid' }]);
      return send(res, await handle(path, body));
    } catch {
      // No error text leaves the server.
      if (!res.headersSent) send(res, [500, { error: 'facilitator-error' }]);
    }
  });
  try {
    port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, FACILITATOR_HOST, () => resolve((server.address() as AddressInfo).port));
    });
  } catch {
    return { ok: false, code: 'listen-failed' };
  }
  let closing: Promise<void> | null = null;
  return {
    ok: true,
    origin: `${SCHEME}//${FACILITATOR_HOST}:${port}`,
    close: () => {
      closing ??= new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
      return closing;
    },
  };
}
