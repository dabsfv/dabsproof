// The preflight of an outside run: one unpaid GET to each listed route, one at a time, through the gate.
// Each must answer 402, and every payment option it offers must be what the authorisation says. The first
// that does not stops the run for good, before any payment. None of this is a finding about the site.
//
// A 2xx reply is never judged by its content: it could be a free route or a login page, so it stops the run.
//
// The terms are remembered in memory, for this run only, so that the payment step can see a change before it
// pays. Only the public fields that this tool reads are kept. Anything else the site sends is dropped, as it
// could hold something private. No text from the site is in any result: terms are given back only once they
// are known to match the authorisation. This file has no wallet, signing, file or environment.
import { createHash } from 'node:crypto';
import type { SiteAuthorisation } from './site-authorisation.js';
import { type GateRefusal, getFromSite, type SiteTarget, stopForChangedTerms, stopSite } from './site-gate.js';
import { checkSpending, type PlanChoice, planRequests, type SitePlan } from './site-plan.js';
import { parseRequiredHeader, type Resource, type Terms } from './terms.js';

// The signer has its own copies of these three. A test keeps them the same.
export const TOKEN_NAME = 'USDC';
export const TOKEN_VERSION = '2';
export const MAX_PAYMENT_SECONDS = 300;

export const PREFLIGHT_SENTENCES = Object.freeze({
  'preflight-open': 'A route answered without asking for payment. It may be free, or it may be a login page.',
  'preflight-not-402': 'A route did not ask for payment.',
  'preflight-terms-unreadable': "A route's payment terms could not be read. This tool needs x402 version 2.",
  'preflight-network': 'A route accepts payment on another network, so the run stopped.',
  'preflight-asset': 'A route asks for something other than test USDC.',
  'preflight-pay-to': 'A route asks for payment to an address that is not in the authorisation.',
  'preflight-price': "A route's price is zero or above the authorised limit.",
  'preflight-kind': 'A route uses a kind of payment this tool does not support.',
  'preflight-resource': "A route's payment terms name a different address.",
  'preflight-repeated': 'The preflight has already been run, so the run stopped.',
});
export type PreflightCode = keyof typeof PREFLIGHT_SENTENCES;

type Route = SiteAuthorisation['routes'][number];
interface Offer {
  readonly terms: readonly Terms[];
  /** The same for two replies only if every remembered field is the same. */
  readonly fingerprint: string;
}

/** True if the terms name no address, or this route's. A proxy may make a site call itself http. */
function namesThisRoute(resource: Resource | null, host: string, path: string): boolean {
  if (resource?.url === undefined) return true;
  try {
    const url = new URL(resource.url);
    return /^https?:$/.test(url.protocol) && url.host === host && url.pathname === path;
  } catch {
    return false;
  }
}

/** What a 402 offers, or the first rule that any of its options breaks. */
function readOffer(header: string | undefined, route: Route, authorisation: SiteAuthorisation): Offer | PreflightCode {
  const parsed = parseRequiredHeader(header);
  if (!parsed.ok) return 'preflight-terms-unreadable';
  const terms = parsed.required.entries.map((e) => e.terms);
  const all = (rule: (t: Terms) => boolean): boolean => terms.every(rule);
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const cap = BigInt(authorisation.limits.perSignature);

  if (!all((t) => t.network === authorisation.network)) return 'preflight-network';
  if (!all((t) => same(t.asset, authorisation.asset))) return 'preflight-asset';
  if (!all((t) => t.extra?.name === TOKEN_NAME && t.extra.version === TOKEN_VERSION)) return 'preflight-asset';
  if (!all((t) => same(t.payTo, route.payTo))) return 'preflight-pay-to';
  if (!all((t) => /^[1-9][0-9]{0,77}$/.test(t.amount) && BigInt(t.amount) <= cap)) return 'preflight-price';
  if (!all((t) => t.scheme === 'exact' && (t.extra?.assetTransferMethod ?? 'eip3009') === 'eip3009')) {
    return 'preflight-kind';
  }
  if (!all((t) => t.maxTimeoutSeconds > 0 && t.maxTimeoutSeconds <= MAX_PAYMENT_SECONDS)) return 'preflight-kind';
  if (!namesThisRoute(parsed.required.resource, authorisation.host, route.path)) return 'preflight-resource';
  // The parser builds each option field by field, in a fixed order, and leaves out every other field.
  return { terms, fingerprint: JSON.stringify(terms) };
}

/** One route's facts. Null where they are not known. */
export interface RouteFacts {
  readonly path: string;
  /** When the reply came, or the refusal. */
  readonly at: string;
  /** as-authorised, or the code that stopped the run here. */
  readonly code: string;
  readonly status: number | null;
  readonly bodySha256: string | null;
  readonly bodyLength: number | null;
  /** Only when every option matched the authorisation. */
  readonly terms: readonly Terms[] | null;
}
export type PreflightResult =
  | { readonly ok: true; readonly plan: SitePlan; readonly routes: readonly RouteFacts[] }
  | {
      readonly ok: false;
      readonly code: string;
      readonly sentence: string;
      /** The routes that were asked, up to and including the one that stopped the run. */
      readonly routes: readonly RouteFacts[];
    };

interface Remembered {
  readonly authorisation: SiteAuthorisation;
  /** Each route's fingerprint, by URL. */
  readonly offers: ReadonlyMap<string, string>;
  /** Each route's lowest price, in base units, in the authorisation's order: the one the payment step signs. */
  readonly lowest: readonly bigint[];
}
const started = new WeakSet<object>();
const remembered = new WeakMap<object, Remembered>();

/** An open site, as openSite gives it. */
export interface OpenedSite {
  readonly target: SiteTarget;
  readonly authorisation: SiteAuthorisation;
}

/** The plan check, one GET to each route, then the spending. Any refusal stops the run. Never throws. */
export async function preflightSite(site: OpenedSite, choice: PlanChoice): Promise<PreflightResult> {
  const { target, authorisation } = site;
  const routes: RouteFacts[] = [];
  const refuse = ({ code, sentence }: { code: string; sentence: string }): PreflightResult => {
    stopSite(target);
    return Object.freeze({ ok: false, code, sentence, routes: Object.freeze(routes) });
  };
  const own = (code: PreflightCode) => ({ code, sentence: PREFLIGHT_SENTENCES[code] });

  // A second preflight could replace the remembered terms with changed ones.
  if (started.has(target)) return refuse(own('preflight-repeated'));
  started.add(target);
  const planned = planRequests(authorisation, choice);
  if (!planned.ok) return refuse(planned);

  const offers = new Map<string, string>();
  const prices: bigint[] = [];
  const lowest: bigint[] = [];
  for (const route of authorisation.routes) {
    const { path } = route;
    const reply = await getFromSite(target, route.url);
    const at = new Date().toISOString();
    if (!reply.ok) {
      const unknown = { status: null, bodySha256: null, bodyLength: null, terms: null };
      routes.push(Object.freeze({ path, at, code: reply.code, ...unknown }));
      return refuse(reply);
    }
    const { status, headers, body } = reply;
    const offer =
      status === 402
        ? readOffer(headers['payment-required'], route, authorisation)
        : status >= 200 && status < 300
          ? 'preflight-open'
          : 'preflight-not-402';
    const facts = {
      path,
      at,
      status,
      bodySha256: createHash('sha256').update(body).digest('hex'),
      bodyLength: body.byteLength,
    };
    if (typeof offer === 'string') {
      routes.push(Object.freeze({ ...facts, code: offer, terms: null }));
      return refuse(own(offer));
    }
    routes.push(Object.freeze({ ...facts, code: 'as-authorised', terms: offer.terms }));
    offers.set(route.url, offer.fingerprint);
    let dearest = 0n;
    for (const { amount } of offer.terms) if (BigInt(amount) > dearest) dearest = BigInt(amount);
    prices.push(dearest);
    lowest.push(offer.terms.reduce((low, t) => (BigInt(t.amount) < low ? BigInt(t.amount) : low), dearest));
  }

  const spending = checkSpending(authorisation, planned.plan, prices);
  if (!spending.ok) return refuse(spending);
  remembered.set(target, { authorisation, offers, lowest: Object.freeze(lowest) });
  return Object.freeze({ ok: true, plan: planned.plan, routes: Object.freeze(routes) });
}

/**
 * For the payment step: whether a fresh unpaid reply from this route still offers exactly what the preflight
 * saw. Any difference, a lower price included, stops the run. So does a target with no finished preflight.
 */
export function checkTermsAgain(
  target: SiteTarget,
  url: string,
  reply: { readonly status: number; readonly headers: Readonly<Record<string, string>> },
): { readonly ok: true } | GateRefusal {
  const before = remembered.get(target);
  const route = before?.authorisation.routes.find((r) => r.url === url);
  if (before !== undefined && route !== undefined && reply.status === 402) {
    const offer = readOffer(reply.headers['payment-required'], route, before.authorisation);
    if (typeof offer !== 'string' && offer.fingerprint === before.offers.get(url)) return Object.freeze({ ok: true });
  }
  return stopForChangedTerms(target);
}

/**
 * Each listed route's lowest price, in base units, in the authorisation's order, as the finished preflight saw
 * it; null if there was none. It sends nothing. Only the outside X402-03 run module asks.
 */
export const lowestPricesOf = (target: SiteTarget): readonly bigint[] | null => remembered.get(target)?.lowest ?? null;
