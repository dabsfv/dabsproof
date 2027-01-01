// Looks at everything an AI app passes in, before anything else does, for the usual shapes of a key, a recovery phrase
// or a signed payment. The answer is a fixed code only: never a value, a part of one, or where it was. A shape is only
// a shape, so a file name that looks like a key is refused too, and a key written in another way gets through.
//
// Known to get through:
// - hex with a character missing, with an invisible character in it, or split into single characters or by anything not
//   in GAP below;
// - base64 without its padding that holds + or /, or that is split over lines;
// - base58 and base64url of other lengths, such as the 51 characters of an exported wallet key, and some signed tokens;
// - a phrase with full stops, slashes, wide gaps or nothing between its words, with accents or in another script, or
//   with a field for each word;
// - a key cut into two halves, in two named fields;
// - a payment passed as nested fields with its signature cut short;
// - anything after the first 1,000 pieces or 100,000 characters, though such a request is refused for its form.
import { findLogPayments } from '@dabsproof/core';

export type ArgumentProblem = 'secret-shape' | 'bad-form';

/** The tools take a few paths or a check ID, so anything past these is not a real request. */
const MAX_TEXT = 100_000;
const MAX_PIECES = 1_000;
const MAX_DEPTH = 5;

const KEY_SHAPES: readonly RegExp[] = [
  // A private key in hex is 64 characters. A signature is longer, and is caught here too.
  /[0-9a-f]{64}/i,
  // An extended private key, whole or cut short.
  /[xyztuv]prv[1-9A-HJ-NP-Za-km-z]{40}/i,
  /BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY/i,
  // 32 bytes or more in base64, with its padding. It is tried only where a run starts, so a long text stays quick.
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{42,}={1,2}/,
  // 32 bytes in base58, then in base64url. A real one has both capital and small letters, so a name that is all in
  // small letters is not taken for one.
  /(?<![A-Za-z0-9])(?=[A-Z0-9]*[a-z])(?=[a-z0-9]*[A-Z])[1-9A-HJ-NP-Za-km-z]{43,44}(?![A-Za-z0-9])/,
  /(?<![\w-])(?=[A-Z0-9_-]*[a-z])(?=[a-z0-9_-]*[A-Z])[\w-]{43,44}(?![\w-])/,
  // Any other unbroken run this long, such as a longer base58 key.
  /[A-Za-z0-9]{80}/,
];

/** What may stand between the pieces of a split key: spaces, colons, and what separates the entries of a list. */
const GAP = /[\s:,"'[\]]+/.source;
/** Pieces of hex one after another, of two characters or more, or of any length after 0x. */
const PIECE = '(?:0x[0-9a-f]+|[0-9a-f]{2,})';
const HEX_PIECES = new RegExp(`(?<![0-9a-z])${PIECE}(?:${GAP}${PIECE})+(?![0-9a-z])`, 'gi');
const GAPS = new RegExp(GAP);
const ADDRESS = /^0x[0-9a-f]{40}$/i;

/** 32 or more byte values one after another, from -128 to 255. */
const BYTE = '-?(?:25[0-5]|2[0-4]\\d|1\\d\\d|\\d{1,2})';
const BYTE_LIST = new RegExp(`(?<![0-9a-z.])${BYTE}(?:${GAP}${BYTE}){31}(?!\\d)`, 'i');

// Twelve or more words of 3 to 8 letters in a row, with spaces, commas, quotes, hyphens or a list number such as
// "1." between them. A slash or any other full stop ends a run, so ordinary paths and lists of file names do not match.
const PHRASE_SHAPE = /(?<![a-z])[a-z]{3,8}(?:(?:[^a-z/\\.]|(?<=[^a-z0-9]\d{1,2})\.){1,6}[a-z]{3,8}){11}(?![a-z])/i;

/** How many digits a piece stands for. After 0x a leading zero may have been left off, so an odd count is made even. */
const digitsIn = (piece: string): number => (/^0x/i.test(piece) ? 2 * Math.ceil((piece.length - 2) / 2) : piece.length);

/**
 * True if pieces of hex in a row add up to a key. An address is not counted as a piece of one, so a list of them is not
 * a key, unless the whole run is exactly as long as a key.
 */
function holdsSplitHex(text: string): boolean {
  return (text.match(HEX_PIECES) ?? []).some((run) => {
    let whole = 0;
    let sinceAddress = 0;
    for (const piece of run.split(GAPS)) {
      whole += digitsIn(piece);
      sinceAddress = ADDRESS.test(piece) ? 0 : sinceAddress + digitsIn(piece);
      if (sinceAddress >= 64) return true;
    }
    return whole === 64;
  });
}

/** True if core's log reader sees a signed payment, part of one, or cannot tell. It also looks inside base64. */
function holdsPayment(text: string): boolean {
  const found = findLogPayments(text, () => {});
  return found.incomplete || [found.payments, found.loneSignatures, found.cutShort].some((l) => l.length > 0);
}

const holdsSecret = (text: string): boolean =>
  KEY_SHAPES.some((shape) => shape.test(text)) ||
  holdsSplitHex(text) ||
  BYTE_LIST.test(text) ||
  PHRASE_SHAPE.test(text) ||
  holdsPayment(text);

/**
 * Every text in the arguments, names of fields included, and whether they are in a form that a tool could take. Numbers
 * are not, but they are kept as text, because a list of them can be a key. It goes on past anything in the wrong form.
 */
function textsIn(value: unknown): { texts: string[]; goodForm: boolean } {
  const texts: string[] = [];
  let goodForm = true;
  let pieces = 0;
  let room = MAX_TEXT;
  const keep = (text: string): void => {
    if (text.length > room) goodForm = false;
    texts.push(text.slice(0, room));
    room = Math.max(0, room - text.length);
  };
  const walk = (v: unknown, depth: number): void => {
    if (++pieces > MAX_PIECES || depth > MAX_DEPTH) goodForm = false;
    if (pieces > MAX_PIECES) return;
    if (typeof v === 'string') {
      keep(v);
      return;
    }
    if (typeof v !== 'object' || v === null) {
      goodForm = false;
      if (typeof v === 'number' || typeof v === 'bigint') keep(String(v));
      return;
    }
    const list = Array.isArray(v);
    for (const name of list ? v.keys() : Object.keys(v)) {
      if (pieces > MAX_PIECES) return;
      if (!list) walk(name, depth + 1);
      walk((v as Record<string | number, unknown>)[name], depth + 1);
    }
  };
  try {
    walk(value, 0);
  } catch {
    // The message of anything thrown could quote an argument, so it is dropped. What was kept is still looked at.
    goodForm = false;
  }
  return { texts, goodForm };
}

/** Why these arguments are refused, or null if they may be used. A key is named first, whatever else is wrong. */
export function screenArguments(value: unknown): ArgumentProblem | null {
  const { texts, goodForm } = textsIn(value);
  try {
    // Each text alone, then all together, because a key or a phrase can arrive as a list.
    if ([...texts, texts.join('\n')].some(holdsSecret)) return 'secret-shape';
  } catch {
    return 'bad-form';
  }
  return goodForm ? null : 'bad-form';
}
