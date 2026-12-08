// Where an outside run may go: the rules for a URL, the rules for an IP address, and the one lookup of the
// host. It connects to nothing and sends nothing. The resolver, the timer, this computer's own addresses
// and Node's settings are all passed in, so there is no DNS, network, clock or environment here, and no test
// needs any. What the lookup gives back is plain data: the address to use later. It is not a target that any
// sender accepts, and nothing in the runner uses this file yet.
//
// The host is looked up once for a run, for IPv4 and IPv6 together, within 5 seconds and with no second try.
// One bad address refuses the whole host. Only an IPv4 address is ever chosen. So a failed or slow IPv6
// lookup does not stop the run, but a failed, slow or empty IPv4 one does. An IPv6 answer that does arrive
// is checked like any other.
//
// A refusal is a fixed code and sentence, and never shows an address or a host.
//
// The ranges were compared on 8 December 2026 with IANA's IPv4 and IPv6 special-purpose address registries
// (www.iana.org/assignments/iana-ipv4-special-registry and iana-ipv6-special-registry). Every block in both
// is refused here. Some ranges below are not in those two registries: multicast, fec0::/10, ::/96 as a
// whole, ::ffff:0:0:0/96, the ISATAP forms, and 2000::/3 as the only IPv6 space allowed. The cloud metadata
// addresses are not in them either, and were not checked with the cloud providers. All but 168.63.129.16 are
// inside a range that is refused anyway.
import { SITE_SENTENCES, type SiteAuthorisation } from './site-authorisation.js';

export const LOOKUP_TIMEOUT_MS = 5000;
export const MAX_ADDRESSES = 16;
/**
 * Settings that can weaken the certificate check, change which certificates are trusted, or send traffic
 * elsewhere. NODE_OPTIONS is here because it can do any of these through flags, and NODE_DEBUG because it can
 * print what is sent. Any of them refuses the run, and so does any flag given to Node when it was started.
 */
export const REFUSED_SETTINGS = [
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_ENV_PROXY',
  'NODE_OPTIONS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'OPENSSL_CONF',
  'NODE_USE_SYSTEM_CA',
  'NODE_DEBUG',
] as const;

export const TARGET_SENTENCES = Object.freeze({
  'target-not-https': 'Only https addresses are allowed.',
  'target-port': 'Only the standard https port is allowed.',
  'target-host-mismatch': 'That host is not the one in the authorisation.',
  'url-not-listed': SITE_SENTENCES['url-not-listed'],
  'node-setting': 'A Node setting or startup flag that this tool does not allow is on. Turn it off and try again.',
  'own-addresses-unknown': "This computer's own addresses could not be read, so nothing was sent.",
  'lookup-timeout': 'Looking up the host took too long, so nothing was sent.',
  'lookup-failed': 'The host could not be looked up, so nothing was sent.',
  'lookup-empty': 'The host has no address, so nothing was sent.',
  'address-ipv6-only': 'The host has no IPv4 address. This tool does not support that yet.',
  'address-too-many': 'The host has more than 16 addresses, so nothing was sent.',
  'address-invalid': 'The lookup gave something that is not an address.',
  'address-metadata': "The host leads to a cloud provider's internal service, so nothing was sent.",
  'address-loopback': 'The host leads to this computer, so nothing was sent.',
  'address-own-network': "The host leads to this computer's own network, so nothing was sent.",
  'address-private': 'The host leads to a private network, so nothing was sent.',
  'address-link-local': 'The host leads to a local network link, so nothing was sent.',
  'address-carrier': "The host leads to an internet provider's internal network, so nothing was sent.",
  'address-multicast': 'The host leads to a group address, not one site, so nothing was sent.',
  'address-ipv4-inside-ipv6': 'The host leads to an IPv4 address hidden in an IPv6 one, so nothing was sent.',
  'address-reserved': 'The host leads to a reserved address, so nothing was sent.',
});
export type SiteTargetCode = keyof typeof TARGET_SENTENCES;
export interface SiteTargetRefusal {
  readonly ok: false;
  readonly code: SiteTargetCode;
  readonly sentence: string;
}
const no = (code: SiteTargetCode): SiteTargetRefusal =>
  Object.freeze({ ok: false, code, sentence: TARGET_SENTENCES[code] });
const YES = Object.freeze({ ok: true } as const);

// ---- the URL ----

/** https, no port written, the authorised host, and a URL the authorisation lists. The raw text is compared. */
export function checkSiteUrl(
  url: unknown,
  authorisation: SiteAuthorisation,
): { readonly ok: true } | SiteTargetRefusal {
  const authority = typeof url === 'string' ? /^https:\/\/([^/?#]*)/.exec(url)?.[1] : undefined;
  if (authority === undefined) return no('target-not-https');
  if (/:[0-9]*$/.test(authority)) return no('target-port');
  if (authority !== authorisation.host) return no('target-host-mismatch');
  const listed = authorisation.routes.some((r) => r.url === url) || authorisation.proof.url === url;
  return listed ? YES : no('url-not-listed');
}

// ---- addresses, always compared as raw bytes ----

type Bytes = readonly number[];

/** Four plain decimal numbers: no leading zero, no hex, no short form. */
function ipv4Bytes(text: string): Bytes | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(?:0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255)) return null;
  return parts.map(Number);
}

/** Any standard spelling of an IPv6 address, with an IPv4 tail or without. A zone, as in %en0, is refused. */
function ipv6Bytes(text: string): Bytes | null {
  let hex = text;
  if (text.includes('.')) {
    const at = text.lastIndexOf(':') + 1;
    const tail = ipv4Bytes(text.slice(at));
    if (at === 0 || tail === null) return null;
    const [a = 0, b = 0, c = 0, d = 0] = tail;
    hex = `${text.slice(0, at)}${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`;
  }
  const halves = hex.split('::').map((half) => (half === '' ? [] : half.split(':')));
  const groups = halves.flat();
  if (halves.length > 2 || !groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  if (halves.length === 1 ? groups.length !== 8 : groups.length > 7) return null;
  const zeros = Array.from({ length: 8 - groups.length }, () => '0');
  const full = [...(halves[0] ?? []), ...zeros, ...(halves[1] ?? [])];
  return full.map((g) => Number.parseInt(g, 16)).flatMap((n) => [n >> 8, n & 255]);
}

const bytesOf = (text: unknown): Bytes | null =>
  typeof text !== 'string' ? null : text.includes(':') ? ipv6Bytes(text) : ipv4Bytes(text);

interface Range {
  readonly start: Bytes;
  readonly bits: number;
}
function rangeOf(text: string): Range {
  const [address = '', bits = ''] = text.split('/');
  const start = bytesOf(address);
  if (start === null) throw new Error('site-target-range-invalid');
  return { start, bits: Number(bits) };
}
/** True if the first bits of both are the same, and they are the same kind of address. */
const sameStart = (a: Bytes, b: Bytes, bits: number): boolean =>
  a.length === b.length &&
  a.every((byte, i) => {
    const left = Math.min(Math.max(bits - i * 8, 0), 8);
    return byte >> (8 - left) === (b[i] ?? 0) >> (8 - left);
  });
const inAny = (bytes: Bytes, ranges: readonly Range[]): boolean =>
  ranges.some((r) => sameStart(bytes, r.start, r.bits));

const METADATA = [
  '169.254.169.254/32',
  '169.254.170.2/32',
  '100.100.100.200/32',
  '192.0.0.192/32',
  '168.63.129.16/32',
  'fd00:ec2::254/128',
  'fd20:ce::254/128',
].map(rangeOf);
const LOOPBACK = ['127.0.0.0/8', '::1/128'].map(rangeOf);
const UNSPECIFIED = ['::/128'].map(rangeOf);

/** In order: the first that matches gives the code. */
const RULES: readonly { code: SiteTargetCode; ranges: readonly Range[] }[] = [
  { code: 'address-private', ranges: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7', 'fec0::/10'] },
  { code: 'address-link-local', ranges: ['169.254.0.0/16', 'fe80::/10'] },
  { code: 'address-carrier', ranges: ['100.64.0.0/10'] },
  { code: 'address-multicast', ranges: ['224.0.0.0/4', 'ff00::/8'] },
  {
    code: 'address-ipv4-inside-ipv6',
    ranges: [
      '::ffff:0:0/96',
      '::ffff:0:0:0/96',
      '::/96',
      '64:ff9b::/96',
      '64:ff9b:1::/48',
      '2002::/16',
      // Teredo, which is also inside 2001::/23 below.
      '2001::/32',
    ],
  },
  {
    code: 'address-reserved',
    ranges: [
      '0.0.0.0/8',
      '192.0.0.0/24',
      '192.0.2.0/24',
      '192.31.196.0/24',
      '192.52.193.0/24',
      '192.88.99.0/24',
      '192.175.48.0/24',
      '198.18.0.0/15',
      '198.51.100.0/24',
      '203.0.113.0/24',
      '240.0.0.0/4',
      '2001::/23',
      '2001:db8::/32',
      '2620:4f:8000::/48',
      '3fff::/20',
    ],
  },
].map((rule) => ({ code: rule.code as SiteTargetCode, ranges: rule.ranges.map(rangeOf) }));
/** The only IPv6 space that can pass; anything outside it is refused as reserved. */
const PUBLIC_IPV6 = [rangeOf('2000::/3')];

/** ISATAP: an IPv4 address in the last four bytes, after 0000:5efe or 0200:5efe. */
const isIsatap = (b: Bytes): boolean =>
  b.length === 16 && (b[8] === 0 || b[8] === 2) && b[9] === 0 && b[10] === 0x5e && b[11] === 0xfe;

/** The refusal for one address, or null if it is an ordinary public one. */
function problemWith(address: unknown, own: readonly Bytes[]): SiteTargetCode | null {
  const bytes = bytesOf(address);
  if (bytes === null) return 'address-invalid';
  if (inAny(bytes, METADATA)) return 'address-metadata';
  if (inAny(bytes, LOOPBACK)) return 'address-loopback';
  if (inAny(bytes, UNSPECIFIED)) return 'address-reserved';
  // The same address, or for a public-style IPv6 one, the same network of 64 bits.
  if (own.some((mine) => sameStart(bytes, mine, inAny(mine, PUBLIC_IPV6) ? 64 : 128))) return 'address-own-network';
  const rule = RULES.find((r) => inAny(bytes, r.ranges));
  if (rule !== undefined) return rule.code;
  if (isIsatap(bytes)) return 'address-ipv4-inside-ipv6';
  return bytes.length === 16 && !inAny(bytes, PUBLIC_IPV6) ? 'address-reserved' : null;
}

/** This computer's addresses as bytes, or null if there are none or one cannot be read. */
function ownBytes(own: unknown): readonly Bytes[] | null {
  if (!Array.isArray(own) || own.length === 0) return null;
  const all = own.map(bytesOf);
  return all.every((b) => b !== null) ? all : null;
}

/**
 * Checks every address in the list. One bad address refuses them all. ownAddresses: this computer's own, as
 * text; an empty or unreadable list is refused, because every computer has at least its loopback address.
 */
export function checkAddresses(
  addresses: readonly unknown[],
  ownAddresses: unknown,
): { readonly ok: true } | SiteTargetRefusal {
  const own = ownBytes(ownAddresses);
  if (own === null) return no('own-addresses-unknown');
  if (addresses.length > MAX_ADDRESSES) return no('address-too-many');
  for (const address of addresses) {
    const code = problemWith(address, own);
    if (code !== null) return no(code);
  }
  return YES;
}

// ---- the lookup ----

export interface LookupDeps {
  /** Each asks for one kind of address, once. A refusal with code ENODATA or ENOTFOUND means there are none. */
  readonly resolve4: (host: string) => Promise<unknown>;
  readonly resolve6: (host: string) => Promise<unknown>;
  /** Stops any lookup still going. */
  readonly cancel: () => void;
  /** Calls back once after this many milliseconds, unless the returned function is called first. */
  readonly startTimer: (ms: number, done: () => void) => () => void;
  readonly ownAddresses: unknown;
  /** Node's settings as a plain object of names and values. */
  readonly settings: unknown;
  /** The flags Node was started with, as a list. Anything but an empty list is refused. */
  readonly startupFlags: unknown;
}

/** The address a later step may connect to. Plain data: no sender accepts it as a target. */
export interface SiteAddress {
  readonly kind: 'looked-up-address';
  readonly host: string;
  readonly address: string;
  readonly family: 4;
  readonly port: 443;
}

type Answer = { state: 'waiting' } | { state: 'failed' } | { state: 'answered'; addresses: readonly unknown[] };

/** True if a refused setting has any value, an empty one included, or if the settings cannot be read. */
function settingIsOn(settings: unknown): boolean {
  if (typeof settings !== 'object' || settings === null) return true;
  return REFUSED_SETTINGS.some((name) => (settings as Record<string, unknown>)[name] !== undefined);
}

/** One lookup. An answer that is not a list becomes one address that is not valid. */
async function ask(resolve: (host: string) => Promise<unknown>, host: string): Promise<Answer> {
  try {
    const got = await resolve(host);
    return { state: 'answered', addresses: Array.isArray(got) ? [...got] : [got] };
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    return code === 'ENODATA' || code === 'ENOTFOUND' ? { state: 'answered', addresses: [] } : { state: 'failed' };
  }
}

/** Looks the authorised host up once, checks every address in the answers, and picks the first IPv4 one. */
export async function lookUpSite(
  authorisation: SiteAuthorisation,
  deps: LookupDeps,
): Promise<{ readonly ok: true; readonly address: SiteAddress } | SiteTargetRefusal> {
  const noFlags = Array.isArray(deps.startupFlags) && deps.startupFlags.length === 0;
  if (settingIsOn(deps.settings) || !noFlags) return no('node-setting');
  if (ownBytes(deps.ownAddresses) === null) return no('own-addresses-unknown');
  const { host } = authorisation;

  let four: Answer = { state: 'waiting' };
  let six: Answer = { state: 'waiting' };
  let stopTimer = (): void => {};
  const timeUp = new Promise<void>((done) => {
    stopTimer = deps.startTimer(LOOKUP_TIMEOUT_MS, done);
  });
  const asked4 = ask(deps.resolve4, host).then((a) => {
    four = a;
  });
  const asked6 = ask(deps.resolve6, host).then((a) => {
    six = a;
  });
  // Without an IPv4 answer there is no point in waiting for the IPv6 one.
  const enough = asked4.then(() => (four.state === 'failed' ? undefined : asked6));
  await Promise.race([enough, timeUp]);
  // Read once, here: an answer that arrives later changes nothing.
  const v4 = four as Answer;
  const v6 = six as Answer;
  stopTimer();
  if (v4.state === 'waiting' || v6.state === 'waiting') {
    try {
      deps.cancel();
    } catch {
      // Nothing more to do: a late answer is ignored.
    }
  }

  if (v4.state === 'waiting') return no('lookup-timeout');
  if (v4.state === 'failed') return no('lookup-failed');
  const v6Addresses = v6.state === 'answered' ? v6.addresses : [];
  const checked = checkAddresses([...v4.addresses, ...v6Addresses], deps.ownAddresses);
  if (!checked.ok) return checked;
  // An IPv6 address among the IPv4 answers is never chosen.
  const address = v4.addresses.find((a): a is string => typeof a === 'string' && !a.includes(':'));
  if (address === undefined) {
    return no(v4.addresses.length + v6Addresses.length > 0 ? 'address-ipv6-only' : 'lookup-empty');
  }
  return Object.freeze({
    ok: true,
    address: Object.freeze({ kind: 'looked-up-address', host, address, family: 4, port: 443 }),
  });
}
