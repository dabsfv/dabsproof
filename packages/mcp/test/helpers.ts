// Throwaway shapes, built at run time. No test file holds one, none is kept, and none is a real key or payment.
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const hex = (bytes: number): string => randomBytes(bytes).toString('hex');
const pick = (from: string, n: number): string =>
  Array.from(randomBytes(n), (b) => from[b % from.length] ?? '').join('');

export const makeWords = (n: number): string[] => Array.from({ length: n }, () => pick(LETTERS, 5));

export function makeKeys(): Record<string, string> {
  const edge = (word: string) => ['-----', word, ' PRIVATE', ' KEY-----'].join('');
  return {
    hex: hex(32),
    'hex with 0x': `0x${hex(32)}`,
    'extended key': `${['x', 'prv'].join('')}${pick(BASE58, 107)}`,
    'extended key, cut short': `${['x', 'prv'].join('')}${pick(BASE58, 50)}`,
    pem: `${edge('BEGIN')}\n${randomBytes(24).toString('hex')}\n${edge('END')}`,
    base64: randomBytes(32).toString('base64'),
    base58: pick(BASE58, 88),
    'base58, 43 characters': pick(BASE58, 43),
    'base58, 44 characters': pick(BASE58, 44),
    'base64url, 43 characters': randomBytes(32).toString('base64url'),
    'base64url, 44 characters': randomBytes(33).toString('base64url'),
  };
}

/** Each of these is caught by one rule only, so that its test fails if that rule is taken out or made narrower. */
export function makeKeysForOneRule(): Record<string, string> {
  const keys: Record<string, string> = {
    // Joined to another word, so that it is not also a piece of split hex.
    'hex in capitals': `KEY${hex(32).toUpperCase()}`,
    // With the hyphen it is 48 characters of base64url, so only the base58 part has the length of a key.
    'base58 after a name': `key-${pick(BASE58, 44)}`,
    'first line of a pem with a type word': ['-----BEGIN EC', ' PRIVATE', ' KEY-----'].join(''),
  };
  for (const letter of 'xyztuvXYZTUV') keys[`extended key, ${letter}`] = `${letter}${'prv'}${pick(BASE58, 50)}`;
  return keys;
}

/** One 32-byte key in hex, cut into pieces in the ways a key is often written. */
export function makeSplitKeys(): Record<string, string[]> {
  const whole = hex(32);
  const every = (n: number) => whole.match(new RegExp(`.{${n}}`, 'g')) ?? [];
  return {
    halves: every(32),
    'groups of 8': every(8),
    'groups of 4, in capitals': every(4).map((p) => p.toUpperCase()),
    bytes: every(2),
    'bytes with 0x': every(2).map((p) => `0x${p}`),
    // Every other byte is a low one, written as one character.
    'bytes with 0x and no leading zeros': Array.from(
      randomBytes(32),
      (b, i) => `0x${(i % 2 ? b % 16 : b).toString(16)}`,
    ),
    'an address and the rest': [`0x${whole.slice(0, 40)}`, whole.slice(40)],
    'an address and the rest, each with 0x': [`0x${whole.slice(0, 40)}`, `0x${whole.slice(40)}`],
  };
}

/** Lists of byte values. The low ones have too few digits to be taken for split hex. */
export const makeByteLists = (): Record<string, number[]> => ({
  '64 bytes': [...randomBytes(64)],
  '32 bytes': [...randomBytes(32)],
  '32 low bytes': Array.from(randomBytes(32), (b) => b % 10),
  '32 signed bytes': Array.from(randomBytes(32), (b) => (b % 10) - 9),
});

export function makePhrases(): Record<string, string> {
  return {
    '12 words': makeWords(12).join(' '),
    '24 words': makeWords(24).join(' '),
    'with commas': makeWords(12).join(', '),
    'with hyphens': makeWords(12).join('-'),
    numbered: makeWords(12)
      .map((w, i) => `${i + 1}. ${w}`)
      .join('\n'),
    'in capitals': makeWords(12).join(' ').toUpperCase(),
  };
}

export function makePayments(): Record<string, string> {
  // Short pieces, so that only the payment's own shape is there to be seen.
  const cut = `{"payload":{"signature":"0x${hex(20)}`;
  const whole = JSON.stringify({
    x402Version: 2,
    payload: {
      signature: `0x${hex(65)}`,
      authorization: {
        from: `0x${hex(20)}`,
        to: `0x${hex(20)}`,
        value: '1000',
        validAfter: '0',
        validBefore: '1',
        nonce: `0x${hex(32)}`,
      },
    },
  });
  return {
    json: whole,
    'base64 header': Buffer.from(whole).toString('base64'),
    'base64 header without padding': Buffer.from(whole).toString('base64url'),
    'cut short': cut,
    'cut short, in base64': Buffer.from(cut).toString('base64url'),
  };
}

/**
 * Payments written with every character percent-encoded, so that only core's log reader sees them. Each name is the one
 * answer that the reader gives for it.
 */
export function makeHiddenPayments(): Record<'payments' | 'loneSignatures' | 'cutShort' | 'incomplete', string> {
  const hide = (text: string) => Array.from(Buffer.from(text), (b) => `%${b.toString(16).padStart(2, '0')}`).join('');
  // One more layer of base64 than the reader opens, with nothing in the middle.
  let layers = '{"note":"there is nothing in here but a few plain words"}';
  for (let i = 0; i < 4; i++) layers = `{"more":"${Buffer.from(layers).toString('base64url')}"}`;
  const all = makePayments();
  return {
    payments: hide(all.json ?? ''),
    loneSignatures: hide(`0x${hex(65)}`),
    cutShort: hide(all['cut short'] ?? ''),
    incomplete: hide(layers),
  };
}

/** Everything a value shows when it is printed or sent. */
export const printed = (value: unknown): string =>
  `${JSON.stringify(value)}\n${inspect(value, { depth: null, showHidden: true })}`;

/** True if the text shows any 8 characters in a row of the value, in any letter case. */
export function shows(text: string, value: string): boolean {
  const all = text.toLowerCase();
  const part = value.toLowerCase();
  for (let i = 0; i + 8 <= part.length; i++) if (all.includes(part.slice(i, i + 8))) return true;
  return false;
}
