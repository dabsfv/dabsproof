// For tests only: a throwaway certificate made in memory, an HTTPS server on 127.0.0.1, and a guard that
// refuses any connection to anywhere else. No key or certificate is ever written to disk or printed.
import { generateKeyPairSync, sign } from 'node:crypto';
import dns from 'node:dns';
import { createServer, type Server, type ServerOptions } from 'node:https';
import { type AddressInfo, isIP, Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { vi } from 'vitest';

// ---- the certificate, as DER: each part is a tag, a length and its contents ----

function part(tag: number, ...contents: Uint8Array[]): Buffer {
  const body = Buffer.concat(contents);
  const n = body.length;
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const hex = (text: string) => Buffer.from(text, 'hex');
const sequence = (...contents: Uint8Array[]) => part(0x30, ...contents);
const time = (ms: number) => {
  const digits = new Date(ms).toISOString().replace(/\D/g, '').slice(2, 14);
  return part(0x17, Buffer.from(`${digits}Z`));
};
const ECDSA_SHA256 = sequence(part(0x06, hex('2a8648ce3d040302')));
const COMMON_NAME = part(0x06, hex('550403'));
const ALT_NAME = part(0x06, hex('551d11'));
const DAY = 86_400_000;

export interface Throwaway {
  readonly key: string;
  readonly cert: string;
}
/** A self-signed certificate for this host name, or IPv4 address, good from and to these days from now. */
export function throwawayCertificate(host: string, fromDays = -1, toDays = 1): Throwaway {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = sequence(part(0x31, sequence(COMMON_NAME, part(0x0c, Buffer.from('throwaway test')))));
  const altName =
    isIP(host) === 4 ? part(0x87, Buffer.from(host.split('.').map(Number))) : part(0x82, Buffer.from(host));
  const details = sequence(
    part(0xa0, part(0x02, hex('02'))),
    part(0x02, hex('01')),
    ECDSA_SHA256,
    name,
    sequence(time(Date.now() + fromDays * DAY), time(Date.now() + toDays * DAY)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    part(0xa3, sequence(sequence(ALT_NAME, part(0x04, sequence(altName))))),
  );
  const signature = part(0x03, hex('00'), sign('sha256', details, privateKey));
  const lines =
    sequence(details, ECDSA_SHA256, signature)
      .toString('base64')
      .match(/.{1,64}/g) ?? [];
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n'),
  };
}

// ---- the server ----

export interface Seen {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly serverName: unknown;
  readonly resumed: boolean;
  /** Each header as "Name: value", sorted. */
  readonly headers: readonly string[];
}
export interface LocalHttps {
  readonly port: number;
  readonly seen: Seen[];
  /** Connections opened so far, whether or not a request came. */
  readonly connections: () => number;
  readonly close: () => Promise<void>;
}
type Handler = NonNullable<Parameters<typeof createServer>[1]>;

export async function startLocalHttps(
  certificate: Throwaway,
  handler: Handler,
  options: ServerOptions = {},
): Promise<LocalHttps> {
  const seen: Seen[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  const server: Server = createServer({ ...options, ...certificate }, (req, res) => {
    const socket = req.socket as TLSSocket & { servername?: unknown };
    const raw = req.rawHeaders;
    seen.push({
      method: req.method,
      url: req.url,
      serverName: socket.servername,
      resumed: socket.isSessionReused(),
      headers: raw.flatMap((name, i) => (i % 2 === 0 ? [`${name}: ${raw[i + 1]}`] : [])).sort(),
    });
    res.on('error', () => {});
    handler(req, res);
  });
  server.on('tlsClientError', () => {});
  server.on('connection', (socket: Socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    connections: () => connections,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

// ---- the guard ----

/**
 * From here until vi.restoreAllMocks(), a connection to any address but 127.0.0.1 is refused before it is
 * made, and so is any system DNS lookup of a name. Gives the list of addresses asked for, and "dns" for a lookup.
 */
export function loopbackOnly(): string[] {
  const asked: string[] = [];
  const connect = Socket.prototype.connect;
  vi.spyOn(Socket.prototype, 'connect').mockImplementation(function (this: Socket, ...args: unknown[]) {
    const options = args.flat().find((a) => typeof a === 'object' && a !== null) as { host?: string } | undefined;
    const host = options?.host ?? 'unknown';
    if (isIP(host) !== 0) {
      asked.push(host);
      if (host !== '127.0.0.1') throw new Error('test-connection-not-loopback');
    }
    // Node gives this event after a lookup and before it connects.
    this.on('lookup', (_error, address) => {
      asked.push(address);
      if (address !== '127.0.0.1') this.destroy(new Error('test-connection-not-loopback'));
    });
    return Reflect.apply(connect, this, args);
  });
  // A server that listens on 127.0.0.1 passes that text through here too: it needs no DNS.
  const lookup = dns.lookup;
  vi.spyOn(dns, 'lookup').mockImplementation(((...args: unknown[]) => {
    if (args[0] === '127.0.0.1') return Reflect.apply(lookup, dns, args);
    asked.push('dns');
    throw new Error('test-dns-not-allowed');
  }) as unknown as typeof dns.lookup);
  return asked;
}
