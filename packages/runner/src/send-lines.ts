// Sending one GET to 127.0.0.1 through node:http, so that a header given as a list reaches the server as
// separate lines, in order (fetch would join them into one). For the payment header check (X402-05) only:
// a request carrying two lines of the same payment header. Only http://127.0.0.1 with a port, the literal
// address, is accepted: https, any host name (localhost included), [::1], any other address and a user
// name or password are refused with a code before a slot is taken or anything is sent. The request takes one slot
// of the caller's budget under the route. Redirects are never followed. The body is read up to
// MAX_LINES_BODY_BYTES and kept only as its SHA-256 digest and length, as core keeps any body; past the
// cap none of it is kept. A timeout ends a request that never answers. Nothing is logged or printed, an
// error is a code only, and it never throws or rejects.
import { request as httpRequest } from 'node:http';
import { bodyDigest } from '@dabsproof/core';
import { checkTarget } from './target.js';

/** The largest body read, as the GET sender's cap. */
export const MAX_LINES_BODY_BYTES = 1_048_576;
/** Only so that a server that never answers cannot stall a run. */
export const LINES_TIMEOUT_MS = 30_000;
/** The one host accepted, written as the literal address. */
export const LINES_HOST = '127.0.0.1';

export type SendLinesCode =
  | 'target-not-allowed'
  | 'path-invalid'
  | 'header-invalid'
  | 'timeout-invalid'
  | 'budget-invalid'
  | 'route-request-limit'
  | 'burst-limit'
  | 'redirect-not-followed'
  | 'redirect-off-host'
  | 'body-too-large'
  | 'request-failed';

export type SendLinesResult =
  | { ok: true; status: number; headers: Record<string, string>; bodySha256: string; bodyLength: number }
  | { ok: false; code: SendLinesCode };

export interface SendLinesInput {
  /** http://127.0.0.1:<port>, exactly; nothing else. */
  origin: unknown;
  /** One leading /, no //, and no backslash, at sign, hash sign, white space or control character. */
  path: unknown;
  /** Lower-case names; each value a string, or a non-empty list of strings sent as separate lines in order. */
  headers: unknown;
  /** The caller's RequestBudget: one slot under route. */
  budget: unknown;
  route: unknown;
  /** Optional, at most LINES_TIMEOUT_MS. */
  timeoutMs?: unknown;
}

const PATH = /^\/[^\\@#\s]*$/;
const NAME = /^[a-z0-9-]{1,64}$/;
/** Printable ASCII and space only: no line break can be smuggled into a header line. */
const VALUE = /^[\x20-\x7e]*$/;
const refuse = (code: SendLinesCode): SendLinesResult => ({ ok: false, code });

/** The checked header list, or null: names lower-case, never host, values printable, lists not empty. */
function headersOf(v: unknown): Record<string, string | string[]> | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(v)) {
    if (!NAME.test(name) || name === 'host') return null;
    const items: unknown[] = Array.isArray(value) ? value : [value];
    if (items.length === 0 || !items.every((s): s is string => typeof s === 'string' && VALUE.test(s))) return null;
    out[name] = Array.isArray(value) ? [...(items as string[])] : (value as string);
  }
  return out;
}

/** Reply headers as single strings: a header that came more than once is joined with ", ", as fetch does. */
function replyHeaders(h: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(h)) {
    if (typeof value === 'string') out[name] = value;
    else if (Array.isArray(value)) out[name] = value.join(', ');
  }
  return out;
}

/** Sends one GET within the budget; never throws and never rejects. */
export async function sendLines(input: SendLinesInput): Promise<SendLinesResult> {
  try {
    const { origin, path, budget, route } = input;
    // The target: the shared loopback check, then 127.0.0.1 only.
    const checked = checkTarget(origin, { local: true });
    if (!checked.ok || checked.target.host !== LINES_HOST) return refuse('target-not-allowed');
    if (typeof path !== 'string' || !PATH.test(path) || path.includes('//')) return refuse('path-invalid');
    const headers = headersOf(input.headers);
    if (headers === null) return refuse('header-invalid');
    const timeout = input.timeoutMs ?? LINES_TIMEOUT_MS;
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > LINES_TIMEOUT_MS) {
      return refuse('timeout-invalid');
    }
    const b = budget as { begin?: unknown } | null;
    if (typeof b?.begin !== 'function' || typeof route !== 'string') return refuse('budget-invalid');
    const slot = (b.begin as (r: string) => { ok: true; release: () => void } | { ok: false; code: SendLinesCode })(
      route,
    );
    if (!slot.ok) return refuse(slot.code === 'burst-limit' ? 'burst-limit' : 'route-request-limit');
    try {
      return await new Promise<SendLinesResult>((resolve) => {
        const done = (r: SendLinesResult) => resolve(r);
        let req: ReturnType<typeof httpRequest>;
        try {
          req = httpRequest(
            {
              host: LINES_HOST,
              port: checked.target.port,
              path,
              method: 'GET',
              headers,
              agent: false,
              signal: AbortSignal.timeout(timeout),
            },
            (res) => {
              const status = res.statusCode ?? 0;
              const location = status >= 300 && status < 400 ? res.headers.location : undefined;
              if (typeof location === 'string') {
                res.destroy();
                let next: URL | null = null;
                try {
                  next = new URL(location, `${checked.target.origin}${path}`);
                } catch {
                  next = null;
                }
                const same = next !== null && next.origin === new URL(checked.target.origin).origin;
                return done(refuse(same ? 'redirect-not-followed' : 'redirect-off-host'));
              }
              const parts: Buffer[] = [];
              let total = 0;
              let over = false;
              res.on('data', (chunk: Buffer) => {
                if (over) return;
                total += chunk.length;
                if (total > MAX_LINES_BODY_BYTES) {
                  over = true;
                  parts.length = 0;
                  res.destroy();
                  done(refuse('body-too-large'));
                  return;
                }
                parts.push(chunk);
              });
              res.on('end', () => {
                if (over) return;
                if (status < 100 || status > 599) return done(refuse('request-failed'));
                const digest = bodyDigest(Buffer.concat(parts));
                done({
                  ok: true,
                  status,
                  headers: replyHeaders(res.headers),
                  bodySha256: digest.sha256,
                  bodyLength: digest.length,
                });
              });
              res.on('error', () => done(refuse('request-failed')));
            },
          );
        } catch {
          // node:http refused the request before sending it.
          return done(refuse('header-invalid'));
        }
        req.on('error', () => done(refuse('request-failed')));
        req.end();
      });
    } finally {
      slot.release();
    }
  } catch {
    return refuse('request-failed');
  }
}
