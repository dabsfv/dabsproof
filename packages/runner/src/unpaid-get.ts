// One GET without payment, for the cache check: sent after a paid request, to the same loopback URL,
// with no payment header and no other header, through sendLocal on the caller's budget (one request).
// The reply goes straight to core's recordRequest; only fixed facts leave this file: whether it was
// sent, the status, the Cache-Control value (or that it came but was not kept), and the body's SHA-256
// digest and length. The digest is a hash of the body, never the body; the reply's bytes never leave
// this file. Duplicate Cache-Control headers arrive already joined with ", " by fetch's Headers, and
// core keeps a value only up to its length limit and only if it holds no registered secret.
// It never throws. Only the cache check's run module uses this file, and nothing calls that yet.
import { recordRequest } from '@dabsproof/core';
import { sendLocal } from './send.js';
import { checkTarget } from './target.js';

type Budget = Parameters<typeof sendLocal>[1];
type Context = Parameters<typeof recordRequest>[0];
type Kept = ReturnType<typeof recordRequest>;

export interface UnpaidGetInput {
  /** As in the payment step's input: { origin }, checked again here. */
  target: unknown;
  budget: unknown;
  route: unknown;
  path: unknown;
  /** The run's context, for core's secret register. */
  ctx: unknown;
}

/** The facts kept from one reply. */
export interface ReplyFacts {
  status: number | null;
  cacheControl: string | null;
  /** True when the Cache-Control header came but core did not keep its value. */
  cacheUnreadable: boolean;
  bodySha256: string | null;
  bodyLength: number | null;
}

export interface UnpaidGetResult extends ReplyFacts {
  sent: boolean;
}

/** sendLocal codes given before anything left the machine. */
const NOTHING_SENT = ['path-invalid', 'host-header-not-allowed', 'route-request-limit', 'burst-limit'];
const CACHE_CONTROL = 'cache-control';

const NO_FACTS: ReplyFacts = {
  status: null,
  cacheControl: null,
  cacheUnreadable: false,
  bodySha256: null,
  bodyLength: null,
};

/** The facts from a kept reply, or none for null. Reads only the status, Cache-Control and the digest. */
export function replyFacts(kept: Kept | null): ReplyFacts {
  if (kept === null) return { ...NO_FACTS };
  const cache = kept.responseHeaders.find((h) => h.name === CACHE_CONTROL);
  return {
    status: kept.status,
    cacheControl: cache?.value ?? null,
    cacheUnreadable: cache !== undefined && cache.value === undefined,
    bodySha256: kept.body?.sha256 ?? null,
    bodyLength: kept.body?.length ?? null,
  };
}

const notSent = (sent: boolean): UnpaidGetResult => Object.freeze({ sent, ...NO_FACTS });

/** Sends the one GET; never retries and never throws. */
export async function unpaidGet(input: UnpaidGetInput): Promise<UnpaidGetResult> {
  let sent = false;
  try {
    const { target, budget, route, path, ctx } = input;
    const checked = checkTarget((target as { origin?: unknown } | null)?.origin, { local: true });
    if (!checked.ok || typeof route !== 'string' || !route.startsWith('/') || typeof path !== 'string') {
      return notSent(false);
    }
    if (typeof (budget as { begin?: unknown } | null)?.begin !== 'function') return notSent(false);
    if (typeof (ctx as { holdsSecret?: unknown } | null)?.holdsSecret !== 'function') return notSent(false);
    // From here a request may leave the machine.
    sent = true;
    const reply = await sendLocal(checked.target, budget as Budget, route, path, {});
    if (!reply.ok) return notSent(!NOTHING_SENT.includes(reply.code));
    const kept = recordRequest(ctx as Context, {
      method: 'GET',
      url: `${checked.target.origin}${path}`,
      requestHeaders: {},
      status: reply.status,
      responseHeaders: reply.headers,
      body: reply.body,
    });
    return Object.freeze({ sent: true, ...replyFacts(kept) });
  } catch {
    // Not expected: every step above returns a value. What is known: whether a request may have left.
    return notSent(sent);
  }
}
