// The one file that opens a connection to an outside site. It sends one GET, once, to an address that has
// already been checked. Only the gate may use it.
//
// Node gets the site's real host name, so it sets the Host header, the TLS server name and the certificate
// name check itself. Its lookup is replaced by one that only ever answers with the checked address. The
// request is held back until the encrypted connection is up, and goes only if the certificate was accepted
// and the connected address is the checked one.
//
// Redirects are never followed, nothing is tried twice, and every request has a connection of its own. Only
// Node's built-in certificate list is trusted, and a certificate failure is never overridden. Replies are
// never unpacked. The caller cannot add a header. The most it can do is hand over a sealed payment, which opens
// only for its own host and path, and adds its one fixed header. Without a usable permit from the run's
// counter, nothing is opened. A failure is a fixed code, and never shows the host, the address, the payment or
// Node's own message.
//
// A request without a payment may take 30 seconds in all, with at most 10 idle. One that carries a payment may
// take 60 seconds in all, as the site may settle it before it answers, and no other limit here cuts it off sooner.
import { Agent, request } from 'node:https';
import { rootCertificates, type TLSSocket } from 'node:tls';
import { type SendPermit, usePermit } from './run-budget.js';
import { openPayment, type SitePayment } from './site-payment.js';

export const MAX_PAGE_BYTES = 1_048_576;
export const MAX_PROOF_REPLY_BYTES = 256;
const MAX_HEADER_BYTES = 16 * 1024;

export interface SiteAsk {
  readonly host: string;
  /** The checked IPv4 address. */
  readonly address: string;
  /** The exact path, which is also its route in the run's counter. */
  readonly path: string;
  readonly purpose: 'page' | 'proof';
  readonly userAgent: string;
  readonly permit: SendPermit;
  /** Stops this request only. */
  readonly signal: AbortSignal;
  /** Left out: an unpaid request. Anything else must be a sealed payment for this host and path. */
  readonly payment?: SitePayment;
}

/** What tests may change. A real request always uses LIVE. */
export interface SendVia {
  readonly port: number;
  readonly ca: readonly string[];
  /** The longest a request without a payment may take in all. */
  readonly totalMs: number;
  /** The longest a request that carries a payment may take in all. Left out: totalMs. */
  readonly paidTotalMs?: number;
  /**
   * The longest wait while connecting, or between two parts of a body. Not for the first byte of a reply, and not
   * for a request that carries a payment.
   */
  readonly idleMs: number;
}
const LIVE: SendVia = Object.freeze({
  port: 443,
  ca: rootCertificates,
  totalMs: 30_000,
  paidTotalMs: 60_000,
  idleMs: 10_000,
});

export type SiteSendCode =
  | 'no-permit'
  /** The payment given is not a sealed one for this request, so nothing was opened. */
  | 'no-payment'
  | 'site-cancelled'
  /** It connected, but the certificate or the encryption failed, so no request was sent. */
  | 'site-certificate'
  | 'site-connection'
  | 'site-timeout'
  | 'site-reply-too-large';

export type SiteSendResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      /** As sent, never unpacked. Empty when the body was not read: see readsBody. */
      readonly body: Uint8Array;
    }
  | { readonly ok: false; readonly code: SiteSendCode };

/** Replies that end a run: any redirect, a login, "slow down" and any server error. */
export const isStopStatus = (status: number): boolean =>
  (status >= 300 && status < 400) || status === 401 || status === 407 || status === 429 || status >= 500;

/** The body of a reply that ends the run is never read, and for the proof only a 200 counts. */
const readsBody = (status: number, purpose: SiteAsk['purpose']): boolean =>
  purpose === 'proof' ? status === 200 : !isStopStatus(status);

/** Sends one GET. Never throws. */
export const sendSiteGet = (ask: SiteAsk): Promise<SiteSendResult> => sendSiteGetVia(ask, LIVE);

/** For tests only: the same, with another port, trusted certificate and times. */
export function sendSiteGetVia(ask: SiteAsk, via: SendVia): Promise<SiteSendResult> {
  const { host, address, path, purpose, userAgent, permit, signal, payment } = ask;
  const { port, ca, totalMs, paidTotalMs = totalMs, idleMs } = via;
  const carriesPayment = payment !== undefined;
  if (signal.aborted) return Promise.resolve({ ok: false, code: 'site-cancelled' });
  if (!usePermit(permit, path)) return Promise.resolve({ ok: false, code: 'no-permit' });
  const paid = payment === undefined ? {} : purpose === 'page' ? openPayment(payment, host, path) : null;
  if (paid === null) return Promise.resolve({ ok: false, code: 'no-payment' });

  return new Promise((resolve) => {
    const agent = new Agent({ keepAlive: false, maxCachedSessions: 0, autoSelectFamily: false });
    let stopRequest = (): void => {};
    let idle: NodeJS.Timeout | undefined;
    /** Only the first call counts. It always closes the connection. */
    const finish = (result: SiteSendResult): void => {
      clearTimeout(total);
      clearTimeout(idle);
      signal.removeEventListener('abort', cancel);
      resolve(result);
      stopRequest();
      agent.destroy();
    };
    const fail = (code: SiteSendCode): void => finish({ ok: false, code });
    const cancel = (): void => fail('site-cancelled');
    const restartIdle = (): void => {
      // A request that carries a payment has its total only.
      if (carriesPayment) return;
      clearTimeout(idle);
      idle = setTimeout(() => fail('site-timeout'), idleMs);
    };
    const total = setTimeout(() => fail('site-timeout'), carriesPayment ? paidTotalMs : totalMs);
    signal.addEventListener('abort', cancel, { once: true });
    restartIdle();

    try {
      const req = request({
        method: 'GET',
        host,
        servername: host,
        port,
        defaultPort: port,
        path,
        agent,
        family: 4,
        lookup: (_name, options, done) =>
          queueMicrotask(() => (options.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4))),
        ca: [...ca],
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        maxHeaderSize: MAX_HEADER_BYTES,
        headers: {
          'User-Agent': userAgent,
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          // On a page request this could hide the caching problem that X402-04 looks for.
          ...(purpose === 'proof' ? { 'Cache-Control': 'no-cache' } : {}),
          ...paid,
        },
      });
      stopRequest = () => void req.destroy();
      let connected = false;
      let encrypted = false;
      req.on('error', () => fail(connected && !encrypted ? 'site-certificate' : 'site-connection'));
      req.on('close', () => fail('site-connection'));
      req.on('socket', (socket) => {
        socket.once('connect', () => {
          connected = true;
        });
        socket.once('secureConnect', () => {
          encrypted = true;
          const { authorized, remoteAddress, remotePort } = socket as TLSSocket;
          if (!authorized || remoteAddress !== address || remotePort !== port) return fail('site-connection');
          clearTimeout(idle);
          // Nothing of the request has left until here.
          req.end();
        });
      });
      req.on('response', (res) => {
        res.on('error', () => fail('site-connection'));
        const status = res.statusCode ?? 0;
        // Text values only. Node gives one header as a list, the one that asks a browser to remember
        // something, and it is left out.
        const texts = Object.entries(res.headers).filter((h): h is [string, string] => typeof h[1] === 'string');
        const headers = Object.freeze(Object.fromEntries(texts));
        if (!readsBody(status, purpose)) return finish({ ok: true, status, headers, body: new Uint8Array(0) });
        const max = purpose === 'proof' ? MAX_PROOF_REPLY_BYTES : MAX_PAGE_BYTES;
        const parts: Uint8Array[] = [];
        let size = 0;
        restartIdle();
        res.on('data', (part: Uint8Array) => {
          restartIdle();
          size += part.byteLength;
          if (size > max) return fail('site-reply-too-large');
          parts.push(part);
        });
        res.on('end', () => finish({ ok: true, status, headers, body: Uint8Array.from(Buffer.concat(parts)) }));
      });
    } catch {
      fail('site-connection');
    }
  });
}
