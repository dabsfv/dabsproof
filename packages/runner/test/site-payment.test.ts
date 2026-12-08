// The sealed holder for a payment header. The values here are made-up text as base64: nothing is signed or sent.
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { MAX_HEADER_CHARS, PAYMENT_HEADER_NAME } from '../src/payment-header.js';
import { dropPayment, openPayment, type SitePayment, sealPayment } from '../src/site-payment.js';
import { HOST } from './site-files.js';

const PATH = '/api/paid';
const VALUE = btoa('{"made-up":"payment"}');
const seal = (copies = 1, value = VALUE): SitePayment => {
  const payment = sealPayment(value, HOST, PATH, copies);
  if (payment === null) throw new Error('not sealed');
  return payment;
};

describe('sealing', () => {
  it('opens for its own host and path, with the one fixed header and nothing else', () => {
    const header = openPayment(seal(), HOST, PATH);
    expect(header).toEqual({ [PAYMENT_HEADER_NAME]: VALUE });
    expect(Object.isFrozen(header)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['a carriage return', `${VALUE}\r`],
    ['a line feed', `${VALUE}\n`],
    ['both, then another header', `${VALUE}\r\nCookie: a`],
    ['a line feed at the start', `\n${VALUE}`],
    ['line feeds that keep the length a multiple of 4', `${VALUE}\n\n\n\n`],
    ['a line feed in the middle', `AAA\nAAAA`.padEnd(12, 'A')],
    ['a null character', 'AAA\0'],
    ['a space', 'AAA '],
    ['a comma, as between two values', 'AAA,'],
    ['a colon', 'AA:A'],
    ['URL-safe base64', 'AA-_'],
    ['a letter outside ASCII', 'AAAé'],
    ['a line separator', 'AAA '],
    ['missing padding', 'AAAAA'],
    ['too much padding', 'A==='],
    ['padding in the middle', 'AA==AAAA'],
    ['base64 in a second spelling', 'AB=='],
    ['an empty value', ''],
    ['one block over the longest', 'A'.repeat(MAX_HEADER_CHARS + 4)],
    ['a number', 1234],
    ['a list', [VALUE]],
    ['an object posing as text', { length: 4, toString: () => 'AAAA' }],
    ['null', null],
    ['nothing', undefined],
  ])('refuses %s', (_name, value) => {
    expect(sealPayment(value as string, HOST, PATH, 1)).toBeNull();
  });

  it('takes the longest header the payment step can build, with one, two or no padding characters', () => {
    for (const value of ['A'.repeat(MAX_HEADER_CHARS), 'AA==', 'AAA=', 'AAAA', '+/+/']) {
      expect(openPayment(seal(1, value), HOST, PATH)).toEqual({ [PAYMENT_HEADER_NAME]: value });
    }
  });

  it.each<[string, unknown, unknown, unknown]>([
    ['an empty host', '', PATH, 1],
    ['a host with a port', `${HOST}:443`, PATH, 1],
    ['a host with a line feed', `${HOST}\n`, PATH, 1],
    ['a host in capitals', HOST.toUpperCase(), PATH, 1],
    ['a whole URL as the host', `https://${HOST}`, PATH, 1],
    ['no host', undefined, PATH, 1],
    ['an empty path', HOST, '', 1],
    ['a path with no slash', HOST, 'api/paid', 1],
    ['a path with a query', HOST, `${PATH}?x=1`, 1],
    ['a path with a line feed', HOST, `${PATH}\n`, 1],
    ['a path with a percent sign', HOST, '/%2ewell-known/a', 1],
    ['the proof folder', HOST, '/.well-known/proof.txt', 1],
    ['the proof folder in capitals', HOST, '/.WELL-KNOWN/proof.txt', 1],
    ['the proof folder after two slashes', HOST, '//.well-known/proof.txt', 1],
    ['the proof folder alone', HOST, '/.well-known', 1],
    ['the proof folder after going up a folder', HOST, '/a/../.well-known/x', 1],
    ['the proof folder after a dot segment', HOST, '/./.well-known/x', 1],
    ['a dot segment at the start', HOST, '/./api/paid', 1],
    ['a dot segment in the middle', HOST, '/api/./paid', 1],
    ['a dot segment at the end', HOST, '/api/paid/.', 1],
    ['two dots at the start', HOST, '/../api/paid', 1],
    ['two dots in the middle', HOST, '/api/../paid', 1],
    ['two dots at the end', HOST, '/api/paid/..', 1],
    ['only a dot', HOST, '/.', 1],
    ['only two dots', HOST, '/..', 1],
    ['no path', HOST, undefined, 1],
    ['no copies', HOST, PATH, 0],
    ['11 copies', HOST, PATH, 11],
    ['a negative number of copies', HOST, PATH, -1],
    ['half a copy', HOST, PATH, 1.5],
    ['endless copies', HOST, PATH, Number.POSITIVE_INFINITY],
    ['copies that are not a number', HOST, PATH, Number.NaN],
    ['copies as text', HOST, PATH, '1'],
    ['copies left out', HOST, PATH, undefined],
  ])('refuses %s', (_name, host, path, copies) => {
    expect(sealPayment(VALUE, host as string, path as string, copies as number)).toBeNull();
  });
});

describe('paths with dots in their names', () => {
  it.each(['/api/v1.0', '/file.json', '/a.b/c..d', '/.hidden', '/..a', '/a..', '/...', '/api/paid.'])(
    '%s still works',
    (path) => {
      const payment = sealPayment(VALUE, HOST, path, 1);
      expect(openPayment(payment, HOST, path)).toEqual({ [PAYMENT_HEADER_NAME]: VALUE });
    },
  );
});

describe('opening', () => {
  it.each([1, 2, 10])('%i copies open that many times, and never once more', (copies) => {
    const payment = seal(copies);
    const opened = Array.from({ length: copies + 2 }, () => openPayment(payment, HOST, PATH) !== null);
    expect(opened.filter((o) => o).length).toBe(copies);
    expect(opened.slice(copies)).toEqual([false, false]);
  });

  it.each<[string, string, string]>([
    ['another host', 'other.example.com', PATH],
    ['a host under it', `a.${HOST}`, PATH],
    ['its host in capitals', HOST.toUpperCase(), PATH],
    ['another path', HOST, '/api/beta'],
    ['its path with a slash', HOST, `${PATH}/`],
    ['its path with a query', HOST, `${PATH}?x=1`],
    ['host and path the wrong way round', PATH, HOST],
  ])('%s gets nothing, and empties it for good', (_name, host, path) => {
    const payment = seal(10);
    expect(openPayment(payment, host, path)).toBeNull();
    expect(openPayment(payment, HOST, PATH)).toBeNull();
  });

  it('a copied, cloned, inherited, wrapped or hand-made holder gets nothing, and the real one still works', () => {
    const real = seal();
    const fakes: unknown[] = [{ ...real }, structuredClone(real), Object.create(real), new Proxy(real, {})];
    fakes.push(Object.freeze({ kind: 'site-payment' }), { kind: 'site-payment', value: VALUE }, VALUE, null, undefined);
    for (const fake of fakes) expect(openPayment(fake, HOST, PATH)).toBeNull();
    expect(openPayment(real, HOST, PATH)).not.toBeNull();
  });

  it('once dropped it gets nothing, whatever copies were left', () => {
    const payment = seal(10);
    expect(openPayment(payment, HOST, PATH)).not.toBeNull();
    dropPayment(payment);
    expect(openPayment(payment, HOST, PATH)).toBeNull();
  });

  it('two holders of the same value are counted apart', () => {
    const [one, two] = [seal(), seal()];
    openPayment(one, HOST, PATH);
    expect([openPayment(one, HOST, PATH), openPayment(two, HOST, PATH) !== null]).toEqual([null, true]);
  });
});

describe('what can be seen', () => {
  it('the holder shows nothing of the value, the host or the path, and cannot be changed', () => {
    const payment = seal(10);
    expect(Reflect.ownKeys(payment)).toEqual(['kind']);
    const shown = [JSON.stringify(payment), String(payment), inspect(payment, { showHidden: true, depth: 9 })].join();
    for (const text of [VALUE, HOST, PATH]) expect(shown.includes(text)).toBe(false);
    expect(() => Object.assign(payment, { left: 99 })).toThrow(TypeError);
  });

  it('the source imports nothing, and has no network, file, clock, output or error text', () => {
    const source = readFileSync(new URL('../src/site-payment.ts', import.meta.url), 'utf8');
    expect(/^\s*(?:import|export .* from)\b/m.test(source)).toBe(false);
    expect(
      /\bimport\s*\(|\brequire\s*\(|\bfetch\b|['"`]node:|process\.|console|Date|Math\.random|throw|Buffer/.test(source),
    ).toBe(false);
  });
});
