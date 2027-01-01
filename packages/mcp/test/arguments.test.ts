// Shapes of keys, recovery phrases and payments are refused wherever they are in the arguments, and never repeated.
import { findLogPayments } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { screenArguments } from '../src/arguments.js';
import { ARGUMENT_TEXT } from '../src/wording.js';
import {
  makeByteLists,
  makeHiddenPayments,
  makeKeys,
  makeKeysForOneRule,
  makePayments,
  makePhrases,
  makeSplitKeys,
  makeWords,
  printed,
  shows,
} from './helpers.js';

/** The same value as an argument, inside longer text, nested, as an extra field and as a field's name. */
const placed = (value: string): unknown[] => [
  value,
  { files: ['src/server.ts', value] },
  { files: [`/tmp/shop/${value}.ts`] },
  { files: [`is this right? ${value} (it is mine)`] },
  { files: ['src/server.ts'], extra: { deeper: [value] } },
  { [value]: 'src/server.ts' },
];

/** Names the shape that got through or was shown, never the value. */
function expectRefused(shapes: Record<string, string>): void {
  for (const [name, value] of Object.entries(shapes)) {
    for (const [i, args] of placed(value).entries()) {
      const problem = screenArguments(args);
      expect(problem, `${name}, place ${i + 1}`).toBe('secret-shape');
      const answer = printed([problem, ARGUMENT_TEXT['secret-shape']]);
      expect(shows(answer, value), `${name} is shown, place ${i + 1}`).toBe(false);
    }
  }
}

describe('the argument screening', () => {
  it('refuses anything shaped like a key, and does not repeat it', () => {
    expectRefused(makeKeys());
    expectRefused(makeKeysForOneRule());
  });

  it('refuses a key in hex that is split by spaces, colons, commas or list entries', () => {
    for (const [name, pieces] of Object.entries(makeSplitKeys())) {
      expectRefused({
        [`${name}, spaces`]: pieces.join(' '),
        [`${name}, colons`]: pieces.join(':'),
        [`${name}, commas`]: pieces.join(', '),
        [`${name}, lines`]: pieces.join('\n'),
        [`${name}, a list as text`]: JSON.stringify(pieces),
      });
      expect(screenArguments({ files: pieces }), `${name}, list`).toBe('secret-shape');
      expect(screenArguments({ files: ['src/server.ts', ...pieces, 'a.ts'] }), `${name}, in a list`).toBe(
        'secret-shape',
      );
    }
  });

  it('refuses a long list of byte values, as numbers or as text', () => {
    for (const [name, bytes] of Object.entries(makeByteLists())) {
      expectRefused({
        [`${name}, commas`]: bytes.join(','),
        [`${name}, spaces`]: bytes.join(' '),
        [`${name}, a list as text`]: JSON.stringify(bytes),
      });
      for (const list of [bytes, bytes.map(String)]) {
        for (const args of [list, { key: list }, { files: ['a.ts'], key: { type: 'Buffer', data: list } }]) {
          expect(screenArguments(args), name).toBe('secret-shape');
        }
      }
    }
  });

  it('says a key was seen even when the rest of the request is in the wrong form', () => {
    const throwing = (key: string) =>
      Object.defineProperty({ key }, 'x', {
        enumerable: true,
        get: () => {
          throw new Error('made up');
        },
      });
    for (const key of [makeKeys().hex ?? '', makePhrases()['12 words'] ?? '', makePayments().json ?? '']) {
      const wrong: unknown[] = [
        { files: [key], limit: 5 },
        { limit: 5, files: [key] },
        { previous: null, files: [key] },
        { deep: true, files: [key] },
        { count: 7n, files: [key] },
        [[[[[[[[key]]]]]]]],
        { files: [key, 'a '.repeat(60_000)] },
        { files: [key, ...Array.from({ length: 2_000 }, () => 'a.ts')] },
        throwing(key),
      ];
      for (const [i, args] of wrong.entries()) expect(screenArguments(args), `case ${i + 1}`).toBe('secret-shape');
    }
  });

  it('refuses anything shaped like a recovery phrase, and does not repeat it', () => {
    expectRefused(makePhrases());
    expect(screenArguments({ files: makeWords(12) })).toBe('secret-shape');
  });

  it('refuses anything shaped like a signed payment, whole or cut short, and does not repeat it', () => {
    expectRefused(makePayments());
  });

  it('refuses each answer core gives for a payment: whole, a signature alone, cut short, or not read to the end', () => {
    for (const [answer, text] of Object.entries(makeHiddenPayments())) {
      const found = findLogPayments(text, () => {});
      const given = Object.entries(found).filter(([, v]) => v === true || (Array.isArray(v) && v.length > 0));
      expect(given.map(([name]) => name)).toEqual([answer]);
      expectRefused({ [answer]: text });
    }
  });

  it('refuses arguments in a form no tool takes, without throwing or repeating them', () => {
    const marker = makeWords(2).join('');
    const loop: unknown[] = [];
    loop.push(loop);
    const throwing = Object.defineProperty({}, 'x', {
      enumerable: true,
      get: () => {
        throw new Error(marker);
      },
    });
    const many = Array.from({ length: 2_000 }, () => 'a.ts');
    const wrong = [null, undefined, 7, true, 7n, [1, 2, 3], { files: [1] }, loop, throwing, many, 'a '.repeat(60_000)];
    for (const [i, args] of wrong.entries()) expect(screenArguments(args), `case ${i + 1}`).toBe('bad-form');
  });

  it('takes lists and fields five deep, and no deeper', () => {
    expect(screenArguments([[[[['a.ts']]]]])).toBe(null);
    expect(screenArguments([[[[[['a.ts']]]]]])).toBe('bad-form');
    expect(screenArguments({ a: { b: { c: { d: { e: { f: 'a.ts' } } } } } })).toBe('bad-form');
  });

  it('answers quickly on long text written to slow it down', () => {
    const pieces = [
      'a/',
      'BEGIN ',
      'abc ',
      'abc/',
      'a1. ',
      'xprv',
      '{"signature":',
      'ab ',
      'ab    ',
      'aB-',
      '1 ',
      '1, x ',
    ];
    const slow = [...pieces, '0x', 'ab:cg:', `${'a'.repeat(63)} g `].map((t) => t.repeat(99_000 / t.length));
    slow.push(`a${' '.repeat(99_000)}`, `aB${'-'.repeat(99_000)}`);
    const start = performance.now();
    for (const text of slow) screenArguments(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('lets ordinary arguments through', () => {
    const address = `0x${'5aFe'.repeat(10)}`;
    const fine: unknown[] = [
      {},
      { check: 'X402-06' },
      { files: ['/Users/someone/projects/shop/src/app/api/paid/weather/route.ts'] },
      { files: ['alpha/beta/gamma/delta/epsilon/zeta/theta/iota/kappa/lambda/sigma/omega/index.ts'] },
      { files: Array.from({ length: 20 }, (_, i) => `page${i}.tsx`) },
      { files: ['index.tsx', 'route.tsx', 'proxy.tsx', 'pay.tsx', 'shop.tsx', 'cart.tsx', 'item.tsx'] },
      { manifest: 'routes.json', previous: ['old/routes-2026-11-02.json'] },
      {
        files: [
          '/Users/someone/Documents/Projects/2026/customer-weather-shop/packages/server/src/app/api/paid/[city]/forecast/hourly/route.ts',
          '/home/someone/work/shop_v2/apps/web/src/components/PaymentRequiredBanner/PaymentRequiredBanner.test.tsx',
        ],
      },
      // One file name of 43 characters, all in small letters.
      { files: [`src/${'a-'.repeat(21)}a.ts`] },
      { address },
      { files: [`deployments/${address}.json`, `deployments/${address.toLowerCase()}.json`] },
      { addresses: [address, address.toLowerCase(), address] },
      { files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'] },
      { files: Array.from({ length: 40 }, (_, i) => `src/app/${i}/page.tsx`) },
      { note: Array.from({ length: 31 }, (_, i) => i % 10).join(' ') },
      { note: 'routes 10 to 14, at 10:30:45 on 2026-11-02, cost 1000, 2000 and 250 units' },
    ];
    for (const [i, args] of fine.entries()) expect(screenArguments(args), `case ${i + 1}`).toBe(null);
  });
});
