// Reads a seller's authorisation file for testing their own staging site. Pure: it takes the file's
// contents and the time now, and gives back the checked authorisation or one refusal: a fixed code, the
// name of the field from our own list (or null) and a fixed sentence. A refusal never repeats anything
// from the file. No file, network, clock or environment, and only the gate and its checks use it. It checks
// no signature and no ownership proof: other files do, and nothing may be sent on this alone.
//
// Everything is strict: no unknown field, no repeated field, one fixed layout (JSON indented by two spaces,
// with a newline at the end), and a value over a maximum is refused, never reduced. There is no field for
// a password, token, cookie or header, so a login-protected site cannot be used. The names of the tester
// and the signer are checked but left out of the result, so that they cannot reach a report.
//
// maxRuns is a reminder, not a limit: a count of runs kept on one computer can be deleted.
import { brand } from '@dabsproof/brand';
import { BASE_SEPOLIA } from '@dabsproof/registry';

export const MAX_FILE_BYTES = 16 * 1024;
export const MAX_DAYS = 7;
export const MAX_ROUTES = 5;
export const MAX_PATH_CHARS = 128;
export const MAX_TEXT_CHARS = 120;
/** Base units of test USDC (6 decimals): 0.01 for one signature and 0.1 for one run. */
export const MAX_SITE_PER_SIGNATURE = 10_000n;
export const MAX_SITE_PER_RUN = 100_000n;
export const MAX_SITE_REQUESTS = 100;
/** A reminder for the person running the tool, not a limit. */
export const MAX_RUNS_REMINDER = 10;
export const DEFAULT_RUNS_REMINDER = 3;
/** The only checks that may run on an outside site. */
export const SITE_CHECKS = ['X402-01', 'X402-03', 'X402-04'] as const;
export type SiteCheck = (typeof SITE_CHECKS)[number];

// DRAFT. This wording is not approved for anyone but the owner's own staging site, until a solicitor's
// wording replaces it. Any change to it, however small, means a new STATEMENT_VERSION.
export const STATEMENT_VERSION = 1;
export const STATEMENT_STATUS = 'draft';
export const STATEMENT_SENTENCES: readonly string[] = Object.freeze([
  'The site at the host named in this file is a staging site, used only for testing.',
  'It does not serve real customers, hold real customer data or take real money.',
  'I own this site, or I am allowed to authorise testing of it for the organisation named in this file.',
  'I authorise the tester named in this file to send requests to the listed addresses only, between the start and end times, within the limits in this file.',
  'This includes sending the same test payment more than once, and sending a payment made for one listed address to another.',
  'It includes up to ten copies at the same moment only if this file says bursts are allowed.',
  'I have any permission needed from the companies that host this site or carry its traffic.',
  'If this file allows bursts, the operator of the facilitator this site uses allows the extra calls they cause.',
  'All payments are test USDC on Base Sepolia, which is not real money.',
  'I understand that testing may slow the site down, and may leave log entries and test records on it.',
  'I can withdraw this permission at any time by telling the tester, who will then stop.',
  'The results cover only what was tried, and do not show that the site has no problems.',
]);
/** The statement as the file must hold it: one sentence to a line. */
export const STATEMENT = STATEMENT_SENTENCES.join('\n');

/** Every refusal and its one sentence. FIELD stands for a field name from our own list. */
export const SITE_SENTENCES = Object.freeze({
  'authorisation-missing': 'No authorisation file was given, so nothing was sent.',
  'authorisation-too-large': 'The authorisation file is larger than 16 KiB.',
  'authorisation-not-readable': 'The authorisation file is not plain JSON text.',
  'authorisation-layout': 'The authorisation file is not in the expected layout, or has a field twice.',
  'field-missing': 'The authorisation file has no FIELD.',
  'field-unknown': 'The authorisation file has a field this tool does not know.',
  'field-wrong-type': 'FIELD is the wrong kind of value.',
  'version-not-supported': 'This tool does not support this version of the authorisation file.',
  'id-invalid': 'The ID must be 8 to 40 lower-case letters, digits and hyphens.',
  'text-invalid': 'FIELD must be 1 to 120 ordinary characters.',
  'key-invalid': "The signer's public key is not in the expected form.",
  'statement-not-exact': 'The staging statement is not the expected wording.',
  'time-invalid': 'FIELD is not a valid UTC time.',
  'expiry-before-start': 'The authorisation ends before it starts.',
  'authorisation-too-long': 'The authorisation lasts more than 7 days.',
  'authorisation-not-started': 'The authorisation has not started yet.',
  'authorisation-expired': 'The authorisation has expired. Ask the seller for a new one.',
  'host-not-allowed': 'The host must be one public host name, with no port or IP address.',
  'route-count-invalid': 'The authorisation must list 1 to 5 routes.',
  'route-repeated': 'The same route is listed twice.',
  'url-not-allowed': 'A route must be an exact https address, with no query, login or port.',
  'url-host-mismatch': 'A route is on a different host from the one named.',
  'pay-to-not-allowed': 'A pay-to address is not valid.',
  'network-not-allowed': 'Only Base Sepolia, a test network, is allowed.',
  'asset-not-allowed': 'Only test USDC on Base Sepolia is allowed.',
  'check-not-allowed': 'Only X402-01, X402-03 and X402-04 can be run on an outside site.',
  'check-needs-two-routes': 'X402-03 needs two listed routes.',
  'proof-not-allowed': 'The ownership proof must be the known file on this host, or a DNS record.',
  'burst-needs-facilitator-permission': "Bursts need the seller to confirm the facilitator's operator allows them.",
  'limit-invalid': 'FIELD must be a whole number above zero, and the run cap cannot be below the signature cap.',
  'limit-too-high': "FIELD is above this tool's limit. A seller can lower it, not raise it.",
  // Given by the gate, the site address check and the proof check when requests are made. This reader never
  // gives these.
  'url-not-listed': 'That address is not in the authorisation, so nothing was sent to it.',
  'login-required': 'The site asked for a login. Login-protected sites are not supported.',
  'run-request-limit': 'The run has reached its request limit, so nothing more was sent.',
});
export type SiteCode = keyof typeof SITE_SENTENCES;
export const LATER_CODES: readonly SiteCode[] = Object.freeze([
  'url-not-listed',
  'login-required',
  'run-request-limit',
]);

export interface SiteRefusal {
  readonly ok: false;
  readonly code: SiteCode;
  readonly field: string | null;
  readonly sentence: string;
}

export interface SiteAuthorisation {
  readonly id: string;
  /** Whole seconds. The authorisation holds from starts up to, but not at, expires. */
  readonly starts: number;
  readonly expires: number;
  readonly host: string;
  readonly routes: readonly Readonly<{ url: string; path: string; payTo: string }>[];
  readonly network: string;
  readonly asset: string;
  readonly checks: readonly SiteCheck[];
  readonly proof: Readonly<{ method: 'file'; url: string } | { method: 'dns'; url: null }>;
  readonly burstAllowed: boolean;
  readonly facilitatorPermission: boolean;
  readonly limits: Readonly<{ perSignature: string; perRun: string; requests: number }>;
  /** A reminder, not a limit. */
  readonly maxRuns: number;
  readonly publicKey: string;
  readonly statementVersion: number;
  readonly statementStatus: typeof STATEMENT_STATUS;
}

/** Test USDC on Base Sepolia. Written out, so that no curve library is loaded; a test compares it with evm's. */
export const TOKEN = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

const REQUIRED = [
  'version',
  'id',
  'starts',
  'expires',
  'host',
  'routes',
  'network',
  'asset',
  'checks',
  'proof',
  'tester',
  'signer',
  'statementVersion',
  'statement',
];
const OPTIONAL = ['burstAllowed', 'facilitatorPermission', 'limits', 'maxRuns'];

const ID = /^[a-z0-9-]{8,40}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** Lower-case labels and at least one dot. The last label starts with a letter, so no IP address fits. */
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const MAX_HOST_CHARS = 253;
/** Last labels that are local, internal or reserved, so never a public site. */
const NOT_PUBLIC = [
  'arpa',
  'corp',
  'example',
  'home',
  'internal',
  'intranet',
  'invalid',
  'lan',
  'local',
  'localhost',
  'onion',
  'private',
  'test',
];
const PATH = /^(?:\/[A-Za-z0-9._~-]*)+$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WHOLE = /^[1-9][0-9]{0,77}$/;
/** No control, format, unassigned or line-breaking character. */
const ORDINARY = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;
/** 32 bytes as standard base64, in its one canonical spelling. */
const PUBLIC_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

class Refused extends Error {
  constructor(
    readonly code: SiteCode,
    readonly field: string | null = null,
  ) {
    super(code);
  }
}

/** The fixed sentence for a code, with a field name from our own list put in where it has one. */
export const siteSentence = (code: SiteCode, field: string | null = null): string =>
  SITE_SENTENCES[code].replace('FIELD', field ?? 'A field');

/** A key as JSON reads it, so that an escaped spelling counts as the same key. */
function keyOf(literal: string): string {
  try {
    return String(JSON.parse(literal));
  } catch {
    return literal;
  }
}

/**
 * True if any object in the JSON text, at any level, has the same key twice. JSON.parse keeps the last copy
 * and says nothing, so this reads the raw text and runs before it.
 */
export function hasRepeatedKey(text: string): boolean {
  const open: (Set<string> | null)[] = [];
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}[\]]/gs)) {
    const token = m[0];
    if (token === '{') open.push(new Set());
    else if (token === '[') open.push(null);
    else if (token === '}' || token === ']') open.pop();
    else if (m[1] !== undefined) {
      const keys = open.at(-1);
      const key = keyOf(token.slice(0, token.length - m[1].length));
      if (keys?.has(key)) return true;
      keys?.add(key);
    }
  }
  return false;
}

/** The contents as text: valid UTF-8 with no byte-order mark, within the size limit. */
function textOf(contents: unknown): string {
  if (contents === undefined || contents === null) throw new Refused('authorisation-missing');
  if (typeof contents !== 'string' && !(contents instanceof Uint8Array))
    throw new Refused('authorisation-not-readable');
  const bytes = typeof contents === 'string' ? new TextEncoder().encode(contents) : contents;
  if (bytes.length === 0) throw new Refused('authorisation-missing');
  if (bytes.length > MAX_FILE_BYTES) throw new Refused('authorisation-too-large');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Refused('authorisation-not-readable');
  }
  // Text with half a surrogate pair does not survive being encoded.
  if (typeof contents === 'string' && text !== contents) throw new Refused('authorisation-not-readable');
  return text;
}

function parsed(text: string): unknown {
  if (hasRepeatedKey(text)) throw new Refused('authorisation-layout');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Refused('authorisation-not-readable');
  }
  if (`${JSON.stringify(value, null, 2)}\n` !== text) throw new Refused('authorisation-layout');
  return value;
}

type Fields = Readonly<Record<string, unknown>>;

function object(value: unknown, name: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused('field-wrong-type', name);
  return value as Fields;
}

/** Every required key is there, and no key is outside the two lists. */
function onlyThese(
  fields: Fields,
  prefix: string,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  if (Object.keys(fields).some((k) => !required.includes(k) && !optional.includes(k))) {
    throw new Refused('field-unknown');
  }
  for (const k of required) if (!Object.hasOwn(fields, k)) throw new Refused('field-missing', `${prefix}${k}`);
}

function string(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Refused('field-wrong-type', name);
  return value;
}

function number(value: unknown, name: string): number {
  if (typeof value !== 'number') throw new Refused('field-wrong-type', name);
  return value;
}

function list(value: unknown, name: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Refused('field-wrong-type', name);
  return value;
}

/** An optional true or false; left out means false. */
function flag(fields: Fields, name: string): boolean {
  if (!Object.hasOwn(fields, name)) return false;
  const value = fields[name];
  if (typeof value !== 'boolean') throw new Refused('field-wrong-type', name);
  return value;
}

/** 1 to 120 ordinary characters, with no space at either end. Checked only: the text is not kept. */
function checkText(value: unknown, name: string): void {
  const text = string(value, name);
  if (text !== text.trim() || !ORDINARY.test(text) || [...text].length > MAX_TEXT_CHARS) {
    throw new Refused('text-invalid', name);
  }
}

/** Whole seconds, from exactly YYYY-MM-DDTHH:MM:SSZ and a date that exists. */
function time(value: unknown, name: string): number {
  const text = string(value, name);
  const ms = TIME.test(text) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString() !== text.replace('Z', '.000Z')) {
    throw new Refused('time-invalid', name);
  }
  return ms / 1000;
}

const isPublicHost = (host: string): boolean =>
  host.length <= MAX_HOST_CHARS &&
  HOST.test(host) &&
  !host.split('.').some((label) => label.startsWith('xn--')) &&
  !NOT_PUBLIC.includes(host.slice(host.lastIndexOf('.') + 1));

/** The path of an exact https URL on this host. The raw text is checked; new URL would tidy it first. */
function pathOf(url: string, host: string): string {
  const m = /^https:\/\/([^/?#]*)(.*)$/s.exec(url);
  const authority = m?.[1] ?? '';
  const path = m?.[2] ?? '';
  if (!isPublicHost(authority)) throw new Refused('url-not-allowed');
  if (authority !== host) throw new Refused('url-host-mismatch');
  const segments = path.split('/');
  if (
    path.length > MAX_PATH_CHARS ||
    !PATH.test(path) ||
    path.includes('//') ||
    path.includes('..') ||
    segments.includes('.') ||
    segments[1]?.toLowerCase() === '.well-known'
  ) {
    throw new Refused('url-not-allowed');
  }
  return path;
}

/** Two spellings many servers treat as one route: a different letter case, or a slash at the end. */
const sameRouteKey = (path: string): string => path.toLowerCase().replace(/\/$/, '');

function routesOf(value: unknown, host: string): SiteAuthorisation['routes'] {
  const items = list(value, 'routes');
  if (items.length < 1 || items.length > MAX_ROUTES) throw new Refused('route-count-invalid');
  const seen = new Set<string>();
  return items.map((item) => {
    const fields = object(item, 'routes[]');
    onlyThese(fields, 'routes[].', ['url', 'payTo']);
    const url = string(fields.url, 'routes[].url');
    const payTo = string(fields.payTo, 'routes[].payTo');
    const path = pathOf(url, host);
    if (seen.has(sameRouteKey(path))) throw new Refused('route-repeated');
    seen.add(sameRouteKey(path));
    if (!ADDRESS.test(payTo) || /^0x0{40}$/.test(payTo) || payTo.toLowerCase() === TOKEN.toLowerCase()) {
      throw new Refused('pay-to-not-allowed');
    }
    return { url, path, payTo };
  });
}

function checksOf(value: unknown, routes: number): readonly SiteCheck[] {
  const items = list(value, 'checks').map((item) => string(item, 'checks'));
  const allowed = items.filter((item): item is SiteCheck => (SITE_CHECKS as readonly string[]).includes(item));
  if (items.length === 0 || allowed.length !== items.length || new Set(items).size !== items.length) {
    throw new Refused('check-not-allowed');
  }
  if (allowed.includes('X402-03') && routes < 2) throw new Refused('check-needs-two-routes');
  return allowed;
}

function proofOf(value: unknown, host: string): SiteAuthorisation['proof'] {
  const fields = object(value, 'proof');
  onlyThese(fields, 'proof.', ['method'], ['url']);
  const method = string(fields.method, 'proof.method');
  const url = Object.hasOwn(fields, 'url') ? string(fields.url, 'proof.url') : null;
  if (method === 'dns' && url === null) return { method, url };
  if (method !== 'file') throw new Refused('proof-not-allowed');
  if (url === null) throw new Refused('field-missing', 'proof.url');
  if (url !== `https://${host}/.well-known/${brand.wellKnownFile}`) throw new Refused('proof-not-allowed');
  return { method, url };
}

/** An amount in whole units, as text; left out means the maximum. */
function amount(fields: Fields, key: string, max: bigint): bigint {
  if (!Object.hasOwn(fields, key)) return max;
  const name = `limits.${key}`;
  const text = string(fields[key], name);
  if (!WHOLE.test(text)) throw new Refused('limit-invalid', name);
  if (BigInt(text) > max) throw new Refused('limit-too-high', name);
  return BigInt(text);
}

/** A whole number from 1 to max; left out means fallback. */
function whole(fields: Fields, key: string, name: string, max: number, fallback: number): number {
  if (!Object.hasOwn(fields, key)) return fallback;
  const n = number(fields[key], name);
  if (!Number.isInteger(n) || n < 1) throw new Refused('limit-invalid', name);
  if (n > max) throw new Refused('limit-too-high', name);
  return n;
}

function limitsOf(top: Fields): SiteAuthorisation['limits'] {
  const fields = Object.hasOwn(top, 'limits') ? object(top.limits, 'limits') : {};
  onlyThese(fields, 'limits.', [], ['perSignature', 'perRun', 'requests']);
  const perSignature = amount(fields, 'perSignature', MAX_SITE_PER_SIGNATURE);
  const perRun = amount(fields, 'perRun', MAX_SITE_PER_RUN);
  if (perRun < perSignature) throw new Refused('limit-invalid', 'limits.perRun');
  const requests = whole(fields, 'requests', 'limits.requests', MAX_SITE_REQUESTS, MAX_SITE_REQUESTS);
  return { perSignature: String(perSignature), perRun: String(perRun), requests };
}

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null) {
    for (const child of Object.values(v)) deepFreeze(child);
    Object.freeze(v);
  }
  return v;
}

function read(contents: unknown, now: unknown): SiteAuthorisation {
  const top = object(parsed(textOf(contents)), 'authorisation');
  // The version comes first, so that a later version's new fields are not called unknown.
  if (!Object.hasOwn(top, 'version')) throw new Refused('field-missing', 'version');
  if (number(top.version, 'version') !== 1) throw new Refused('version-not-supported');
  onlyThese(top, '', REQUIRED, OPTIONAL);

  const id = string(top.id, 'id');
  if (!ID.test(id)) throw new Refused('id-invalid');

  const starts = time(top.starts, 'starts');
  const expires = time(top.expires, 'expires');
  if (expires <= starts) throw new Refused('expiry-before-start');
  if (expires - starts > MAX_DAYS * 86_400) throw new Refused('authorisation-too-long');
  // A time that is not a number is never "after the start", so it is refused here.
  if (typeof now !== 'number' || !(now >= starts)) throw new Refused('authorisation-not-started');
  if (now >= expires) throw new Refused('authorisation-expired');

  const host = string(top.host, 'host');
  if (!isPublicHost(host)) throw new Refused('host-not-allowed');
  if (string(top.network, 'network') !== BASE_SEPOLIA) throw new Refused('network-not-allowed');
  if (string(top.asset, 'asset') !== TOKEN) throw new Refused('asset-not-allowed');
  const routes = routesOf(top.routes, host);
  const checks = checksOf(top.checks, routes.length);
  const proof = proofOf(top.proof, host);

  const burstAllowed = flag(top, 'burstAllowed');
  const facilitatorPermission = flag(top, 'facilitatorPermission');
  if (burstAllowed && !facilitatorPermission) throw new Refused('burst-needs-facilitator-permission');
  const limits = limitsOf(top);
  const maxRuns = whole(top, 'maxRuns', 'maxRuns', MAX_RUNS_REMINDER, DEFAULT_RUNS_REMINDER);

  checkText(top.tester, 'tester');
  const signer = object(top.signer, 'signer');
  onlyThese(signer, 'signer.', ['name', 'role', 'organisation', 'publicKey']);
  for (const k of ['name', 'role', 'organisation']) checkText(signer[k], `signer.${k}`);
  const publicKey = string(signer.publicKey, 'signer.publicKey');
  if (!PUBLIC_KEY.test(publicKey)) throw new Refused('key-invalid');

  const statementVersion = number(top.statementVersion, 'statementVersion');
  if (statementVersion !== STATEMENT_VERSION || string(top.statement, 'statement') !== STATEMENT) {
    throw new Refused('statement-not-exact');
  }
  return {
    id,
    starts,
    expires,
    host,
    routes,
    network: BASE_SEPOLIA,
    asset: TOKEN,
    checks,
    proof,
    burstAllowed,
    facilitatorPermission,
    limits,
    maxRuns,
    publicKey,
    statementVersion,
    statementStatus: STATEMENT_STATUS,
  };
}

/**
 * contents: the file's bytes, or its text. now: the time in whole seconds, passed in. A time in milliseconds
 * fails closed: it is far past any expiry, so the file is refused as expired. Returns the checked
 * authorisation, frozen, or the first refusal. Never throws.
 */
export function readSiteAuthorisation(
  contents: unknown,
  now: unknown,
): { readonly ok: true; readonly authorisation: SiteAuthorisation } | SiteRefusal {
  try {
    return deepFreeze({ ok: true as const, authorisation: read(contents, now) });
  } catch (e) {
    const code = e instanceof Refused ? e.code : 'authorisation-not-readable';
    const field = e instanceof Refused ? e.field : null;
    return Object.freeze({ ok: false as const, code, field, sentence: siteSentence(code, field) });
  }
}
