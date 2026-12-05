// Where the demo seller's paid routes send verify and settle. Pure: no environment of its own (the caller
// passes it in), no network, no logging. Two test-only settings, both off by default:
//
//   DEMO_FACILITATOR_URL     a facilitator on the literal http://127.0.0.1:<port>, as lib/origin.js checks
//                            it. This path is unchanged.
//   DEMO_PUBLIC_FACILITATOR  exactly PUBLIC_FACILITATOR below, compared with ===. Any other value, empty
//                            included, is refused: no www., no trailing slash, no http, no port, no
//                            credentials, query or fragment, no difference in case or white space.
//
// The public address is a constant here and is never read from the environment: the setting can only
// say "use this one", never name another. Both settings at once are refused (facilitator-ambiguous), and
// so is the public one together with either weakening switch for the facilitator (DEMO_SETTLE_ORDER=after
// or DEMO_FACILITATOR_ERROR=paid): public-facilitator-weakened. DEMO_ORIGIN is checked by the routes
// before this, as before. A refusal carries a code only, never the value given.
import { facilitatorErrorIsPaid, settleAfterServing } from './mode.js';
import { configuredOrigin } from './origin.js';

/** The one public facilitator the test-only switch may select. */
export const PUBLIC_FACILITATOR = 'https://x402.org/facilitator';

/**
 * Returns { ok: true, base, kind: 'local' | 'public' } or { ok: false, code }, where code is
 * facilitator-not-given, facilitator-ambiguous or public-facilitator-weakened. base is the text the
 * paths /verify and /settle are added to.
 */
export function configuredFacilitator(env) {
  const local = env?.DEMO_FACILITATOR_URL;
  const pub = env?.DEMO_PUBLIC_FACILITATOR;
  if (pub === undefined) {
    const origin = configuredOrigin(local);
    return origin.ok ? { ok: true, base: origin.origin, kind: 'local' } : { ok: false, code: 'facilitator-not-given' };
  }
  if (local !== undefined) return { ok: false, code: 'facilitator-ambiguous' };
  if (pub !== PUBLIC_FACILITATOR) return { ok: false, code: 'facilitator-not-given' };
  if (settleAfterServing(env) || facilitatorErrorIsPaid(env)) return { ok: false, code: 'public-facilitator-weakened' };
  return { ok: true, base: PUBLIC_FACILITATOR, kind: 'public' };
}

/**
 * The same check for a base the caller already has (lib/paid.js takes it as text): the public constant
 * goes through the public setting, anything else through the loopback one. No weakening switch is part
 * of this check; the routes have already refused those combinations.
 */
export function facilitatorFromBase(value) {
  return configuredFacilitator(
    value === PUBLIC_FACILITATOR ? { DEMO_PUBLIC_FACILITATOR: value } : { DEMO_FACILITATOR_URL: value },
  );
}
