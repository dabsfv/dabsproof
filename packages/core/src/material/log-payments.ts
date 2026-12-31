// Finds signed payments in the text of a log. It touches no file and prints nothing. It returns line
// numbers only; each matched value goes to the caller's onSecret, so that every output can be checked for it.
//
// A signed payment is an object holding a signature of 0x and 130 or more hex characters, next to every field
// of one of two authorisations. The field names are those of the installed x402 EVM package's types for the
// exact scheme (ExactEIP3009Payload and ExactPermit2Payload):
//   authorization         from, to, value, validAfter, validBefore, nonce
//   permit2Authorization  from, permitted, spender, nonce, deadline, witness
// The object may be JSON, or as Node's console.log prints it (single quotes, bare keys, several lines). It may
// also sit inside base64, a JSON string or percent-encoded text, or a few layers of these.
//
// Anything else that has the shape of a signature, or looks like part of a payment, is reported as unclear.
// Log text is untrusted: the work is capped, and a text that needs more is reported as incomplete.
import { stripVTControlCharacters } from 'node:util';
import { LIMITS } from '../evidence/limits.js';

export interface LogFindings {
  /** Lines that hold a signed payment. */
  payments: number[];
  /** Lines with a signature-shaped value that belongs to no payment found in this text. */
  loneSignatures: number[];
  /** Lines with something that looks like a payment that was cut short or broken up. */
  cutShort: number[];
  /** True when the work cap was reached, so part of the text was not looked at. */
  incomplete: boolean;
}

type Node =
  | { kind: 'object'; fields: Map<string, Node> }
  | { kind: 'list'; items: Node[] }
  | { kind: 'text'; value: string; at: number }
  | { kind: 'other' };

/** How deep encodings may be nested: escaped or percent-encoded text, then base64 inside base64. */
const MAX_LAYERS = 4;
const MAX_BASE64_DEPTH = 3;
/** The longest object read as one, and how far before a payment's field names one may start. */
const MAX_OBJECT = 65_536;
const LOOK_BACK = 2_048;
const MAX_NESTING = 40;

const SIGNATURE = /^0x[0-9a-fA-F]{130,}$/i;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/i;
const NONCE_32 = /^0x[0-9a-fA-F]{64}$/i;
const DIGITS = /^\d{1,78}n?$/;

const FIELD_NAMES = /signature|uthorization/g;
const ANY_SIGNATURE = /0x[0-9a-f]{130,}/gi;
const SHORT_SIGNATURE = /signature["'`]?\s*[:=]\s*["'`]?(0x[0-9a-f]{16,129})(?![0-9a-f])/gi;
const AUTHORISATION_OPENS = /(?:permit2A|(?<![A-Za-z0-9_])a)uthorization["'`]?\s*:\s*\{/g;
const BASE64_RUN = /[A-Za-z0-9+/_-]{40,}/g;
/** Base64 of text that starts with { holds one of these at that place. */
const BASE64_OBJECT = /e[wy]/g;
const OBJECT_START = /^\{\s*["'A-Za-z}]/;
const PAYMENT_WORDS = /["'](?:x402Version|signature|authorization|permit2Authorization)["']/;

// What the reader matches at one place. They are made once, because a hostile text has millions of places.
const BARE_KEY = /[A-Za-z_$][\w$]{0,127}|\[[^\]\n]{1,80}\]/y;
const BARE_VALUE = /[^\s,{}[\]"'`]{1,1024}/y;
/** Node ends a long list with a line such as "... 5 more items". */
const MORE_ITEMS = /\.\.\. \d+ more items?/y;
/** What Node prints in place of a value: [Object], [Array], [Circular *1], [Function: name]. */
const PLACEHOLDER = /\[(?:Object|Array|Circular|Function|Getter|Symbol|class)[^\]\n]{0,80}\]/y;
/** A label before an object, as in [Foo] { ... }. */
const LABEL = /\[[A-Z][^\]\n]{0,80}\]/y;

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\n' || c === '\r' || c === '\t';

/** Reads one object, as JSON or as Node prints it, from a { in the text. */
class ObjectReader {
  at: number;
  private readonly end: number;
  constructor(
    private readonly text: string,
    start: number,
  ) {
    this.at = start;
    this.end = Math.min(text.length, start + MAX_OBJECT);
  }

  private skipSpace(): void {
    while (this.at < this.end && isSpace(this.text[this.at])) this.at++;
  }
  private take(c: string): boolean {
    this.skipSpace();
    if (this.at >= this.end || this.text[this.at] !== c) return false;
    this.at++;
    return true;
  }
  private match(re: RegExp): string | null {
    re.lastIndex = this.at;
    if (!re.test(this.text) || re.lastIndex > this.end) return null;
    const start = this.at;
    this.at = re.lastIndex;
    return this.text.slice(start, this.at);
  }
  /** Moves past the match and any space after it, if an object does, or does not, come next. */
  private matchBefore(re: RegExp, object: boolean): boolean {
    const start = this.at;
    if (this.match(re) !== null) {
      this.skipSpace();
      if ((this.at < this.end && this.text[this.at] === '{') === object) return true;
    }
    this.at = start;
    return false;
  }

  /** A quoted string on one line, or null. The place moves on either way, so failed reads count as work. */
  private quoted(): Node | null {
    const quote = this.text[this.at];
    const start = this.at + 1;
    for (this.at = start; this.at < this.end; this.at++) {
      const c = this.text[this.at];
      if (c === '\\') this.at++;
      else if (c === '\n') return null;
      else if (c === quote) {
        const value = this.text.slice(start, this.at).replace(/\\(.)/g, '$1');
        this.at++;
        return { kind: 'text', value, at: start };
      }
    }
    return null;
  }

  object(depth = 0): Node | null {
    if (depth > MAX_NESTING || !this.take('{')) return null;
    const fields = new Map<string, Node>();
    if (this.take('}')) return { kind: 'object', fields };
    for (;;) {
      this.skipSpace();
      const c = this.text[this.at];
      let key: string | null;
      if (c === '"' || c === "'" || c === '`') {
        const k = this.quoted();
        key = k?.kind === 'text' ? k.value : null;
      } else key = this.match(BARE_KEY);
      if (key === null || !this.take(':')) return null;
      const value = this.value(depth + 1);
      if (value === null) return null;
      fields.set(key, value);
      if (this.take('}')) return { kind: 'object', fields };
      if (!this.take(',')) return null;
      if (this.take('}')) return { kind: 'object', fields };
    }
  }

  private list(depth: number): Node | null {
    if (depth > MAX_NESTING || !this.take('[')) return null;
    const items: Node[] = [];
    if (this.take(']')) return { kind: 'list', items };
    for (;;) {
      this.skipSpace();
      if (this.text[this.at] !== '.' || this.match(MORE_ITEMS) === null) {
        const value = this.value(depth + 1);
        if (value === null) return null;
        items.push(value);
      }
      if (this.take(']')) return { kind: 'list', items };
      if (!this.take(',')) return null;
      if (this.take(']')) return { kind: 'list', items };
    }
  }

  private value(depth: number): Node | null {
    this.skipSpace();
    const c = this.text[this.at];
    if (c === '"' || c === "'" || c === '`') return this.quoted();
    if (c === '{') return this.object(depth);
    if (c === '[') {
      if (this.matchBefore(PLACEHOLDER, false)) return { kind: 'other' };
      if (this.matchBefore(LABEL, true)) return this.object(depth);
      return this.list(depth);
    }
    const start = this.at;
    const bare = this.match(BARE_VALUE);
    if (bare === null) return null;
    // A class name before an object, as in Headers { ... }.
    this.skipSpace();
    if (this.text[this.at] === '{') return this.object(depth);
    return { kind: 'text', value: bare, at: start };
  }
}

const textOf = (n: Node | undefined): string => (n?.kind === 'text' ? n.value : '');

/** The private values of a payment, if these fields are a signed payment; otherwise null. */
function signedPayment(fields: Map<string, Node>): { at: number; secrets: string[] } | null {
  const signature = fields.get('signature');
  if (signature?.kind !== 'text' || !SIGNATURE.test(signature.value)) return null;
  const found = (...secrets: string[]) => ({ at: signature.at, secrets: [signature.value, ...secrets] });
  const exact = fields.get('authorization');
  if (exact?.kind === 'object') {
    const f = (name: string) => textOf(exact.fields.get(name));
    if (
      ADDRESS.test(f('from')) &&
      ADDRESS.test(f('to')) &&
      NONCE_32.test(f('nonce')) &&
      ['value', 'validAfter', 'validBefore'].every((name) => DIGITS.test(f(name)))
    ) {
      return found(f('nonce'), f('from'), f('to'));
    }
  }
  const permit2 = fields.get('permit2Authorization');
  if (permit2?.kind === 'object') {
    const f = (name: string) => textOf(permit2.fields.get(name));
    // console.log prints permitted and witness as [Object] at its usual depth, so only their presence is needed.
    if (
      ADDRESS.test(f('from')) &&
      ADDRESS.test(f('spender')) &&
      ['nonce', 'deadline'].every((name) => DIGITS.test(f(name))) &&
      ['permitted', 'witness'].every((name) => permit2.fields.has(name))
    ) {
      return found(f('nonce'), f('from'), f('spender'));
    }
  }
  return null;
}

/** Turns percent-encoded characters into themselves; anything not plain text becomes a space. */
const fromPercent = (t: string): string =>
  t.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => {
    const n = Number.parseInt(hex, 16);
    return n > 31 && n < 127 ? String.fromCharCode(n) : ' ';
  });

/** Takes one layer of escapes out of text that was written inside a string. Line breaks stay where they were. */
const fromEscapes = (t: string): string =>
  t.replace(/\\(?:u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|([^\n]))/g, (_, u?: string, x?: string, one?: string) => {
    if (one !== undefined) return /[nrtbfv]/.test(one) ? ' ' : one;
    const n = Number.parseInt(u ?? x ?? '20', 16);
    return n === 27 || (n > 31 && n < 127) ? String.fromCharCode(n) : ' ';
  });

class Finder {
  readonly payments = new Set<number>();
  readonly cutShort = new Set<number>();
  /** Signature-shaped values, in lower case, with their lines. */
  readonly signatures = new Map<string, Set<number>>();
  /** The signatures of the payments found, in lower case. */
  readonly explained = new Set<string>();
  incomplete = false;
  /** How many payments and signature-shaped values have been seen, repeats included. */
  #seen = 0;
  #work: number;

  constructor(
    length: number,
    private readonly onSecret: (value: string) => void,
  ) {
    this.#work = 5_000_000 + 12 * length;
  }

  /** Counts work done. False, once and for all, when the cap is reached. */
  private spend(n: number): boolean {
    this.#work -= n;
    if (this.#work < 0) this.incomplete = true;
    return !this.incomplete;
  }

  /** Looks at the text, then at the same text with each layer of escaping removed. */
  scan(text: string, fixedLine: number | null, depth: number): void {
    let layer = stripVTControlCharacters(text);
    for (let i = 0; i <= MAX_LAYERS; i++) {
      if (!this.spend(layer.length)) return;
      this.scanLayer(layer, fixedLine, depth);
      const next = stripVTControlCharacters(fromEscapes(fromPercent(layer)));
      if (next === layer) return;
      layer = next;
    }
  }

  private scanLayer(text: string, fixedLine: number | null, depth: number): void {
    const lineAt = fixedLine === null ? lineFinder(text) : () => fixedLine;
    const read = this.objects(text, lineAt);
    for (const m of text.matchAll(ANY_SIGNATURE)) {
      const value = m[0].toLowerCase();
      this.#seen++;
      const lines = this.signatures.get(value) ?? new Set<number>();
      this.signatures.set(value, lines.add(lineAt(m.index)));
    }
    for (const m of text.matchAll(SHORT_SIGNATURE)) {
      this.cutShort.add(lineAt(m.index));
      this.onSecret(m[1] ?? '');
    }
    // An authorisation that is not part of any object read to its end was cut short or broken up.
    let i = 0;
    for (const m of text.matchAll(AUTHORISATION_OPENS)) {
      while (i < read.length && (read[i]?.end ?? 0) <= m.index) i++;
      if ((read[i]?.start ?? Number.POSITIVE_INFINITY) > m.index) this.cutShort.add(lineAt(m.index));
    }
    this.base64(text, lineAt, depth);
  }

  /** Reads every object that starts shortly before one of a payment's field names. Returns where each one was. */
  private objects(text: string, lineAt: (at: number) => number): { start: number; end: number }[] {
    const read: { start: number; end: number }[] = [];
    const names = text.matchAll(FIELD_NAMES);
    let name = names.next();
    let at = text.indexOf('{');
    while (at !== -1) {
      while (!name.done && name.value.index < at) name = names.next();
      if (name.done) break;
      if (name.value.index - at > LOOK_BACK) {
        at = text.indexOf('{', name.value.index - LOOK_BACK);
        continue;
      }
      const reader = new ObjectReader(text, at);
      const object = reader.object();
      if (!this.spend(reader.at - at)) break;
      if (object !== null) {
        read.push({ start: at, end: reader.at });
        this.walk(object, lineAt);
      }
      at = text.indexOf('{', object === null ? at + 1 : reader.at);
    }
    return read;
  }

  private walk(node: Node, lineAt: (at: number) => number): void {
    if (node.kind === 'list') for (const item of node.items) this.walk(item, lineAt);
    if (node.kind !== 'object') return;
    const payment = signedPayment(node.fields);
    if (payment !== null) {
      this.#seen++;
      this.payments.add(lineAt(payment.at));
      this.explained.add((payment.secrets[0] ?? '').toLowerCase());
      for (const s of payment.secrets) this.onSecret(s);
    }
    for (const field of node.fields.values()) this.walk(field, lineAt);
  }

  /** Decodes each long base64 run from every place where an object could start, and looks inside. */
  private base64(text: string, lineAt: (at: number) => number, depth: number): void {
    for (const m of text.matchAll(BASE64_RUN)) {
      const run = m[0];
      let from = 0;
      for (const start of run.matchAll(BASE64_OBJECT)) {
        if (start.index < from) continue;
        const head = Buffer.from(run.slice(start.index, start.index + 24), 'base64').toString('latin1');
        if (!OBJECT_START.test(head)) continue;
        const part = run.slice(start.index, start.index + LIMITS.maxDecodedHeader);
        if (!this.spend(part.length)) return;
        // One character per byte, so a place in the decoded text gives a place in the run.
        const decoded = Buffer.from(part, 'base64').toString('latin1');
        if (depth >= MAX_BASE64_DEPTH) {
          this.incomplete = true;
          return;
        }
        const line = lineAt(m.index);
        const before = this.#seen;
        this.scan(decoded, line, depth + 1);
        const reader = new ObjectReader(decoded, 0);
        const whole = reader.object() !== null;
        const cut = !whole && PAYMENT_WORDS.test(decoded) && !decoded.includes('"accepts"');
        if (cut) this.cutShort.add(line);
        if (cut || this.#seen > before) this.onSecret(part);
        if (whole) from = start.index + Math.floor((reader.at * 4) / 3);
      }
    }
  }
}

/** The line number, from 1, of a place in the text. */
function lineFinder(text: string): (at: number) => number {
  let starts: number[] | null = null;
  return (at) => {
    if (starts === null) {
      starts = [0];
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    }
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= at) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

const sorted = (lines: Iterable<number>): number[] => [...new Set(lines)].sort((a, b) => a - b);

export function findLogPayments(text: string, onSecret: (value: string) => void): LogFindings {
  const finder = new Finder(text.length, onSecret);
  finder.scan(text, null, 0);
  const { payments } = finder;
  const lone: number[] = [];
  for (const [value, lines] of finder.signatures) {
    if (finder.explained.has(value)) continue;
    onSecret(value);
    lone.push(...lines);
  }
  // A line already known to hold a payment is not also listed as unclear.
  const others = (lines: Iterable<number>) => sorted(lines).filter((n) => !payments.has(n));
  return {
    payments: sorted(payments),
    loneSignatures: others(lone),
    cutShort: others(finder.cutShort),
    incomplete: finder.incomplete,
  };
}
