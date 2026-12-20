// The one slot for the test-only switch DEMO_REPEAT_PAYMENT=serve. No server is started and nothing is
// sent. The digests here are made at run time from random bytes; they come from no payment. The slot
// lives on globalThis under its symbol, so each test starts from no slot and removes it at the end.
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPEAT_PAYMENT_KEY, remember, repeatSalt, takeRepeat } from '../lib/repeat-payment.js';

const HEX64 = /^[0-9a-f]{64}$/;
const digest = () => randomBytes(32).toString('hex');

beforeEach(() => {
  delete globalThis[REPEAT_PAYMENT_KEY];
});
afterEach(() => {
  delete globalThis[REPEAT_PAYMENT_KEY];
});

describe('the repeat-payment slot', () => {
  it('is off by default: with nothing remembered, takeRepeat gives false, and again false', () => {
    const d = digest();
    expect(takeRepeat(d)).toBe(false);
    expect(takeRepeat(d)).toBe(false);
  });

  it('remembered once, the same digest gives true once, then false: one payment unlocks one repeat', () => {
    const d = digest();
    remember(d);
    expect(takeRepeat(d)).toBe(true);
    expect(takeRepeat(d)).toBe(false);
  });

  it('a different digest gives false and leaves the slot as it was', () => {
    const d = digest();
    remember(d);
    expect(takeRepeat(digest())).toBe(false);
    expect(takeRepeat(d)).toBe(true);
    expect(takeRepeat(d)).toBe(false);
  });

  it('anything that is not a digest is neither stored nor taken, and does not clear the slot', () => {
    const d = digest();
    remember(d);
    const notDigests = [undefined, null, '', 7, {}, d.toUpperCase(), `${d} `, d.slice(1), `0x${d}`, [d]];
    for (const v of notDigests) {
      remember(v);
      expect(takeRepeat(v)).toBe(false);
    }
    expect(takeRepeat(d)).toBe(true);
  });

  it('holds at most one digest: remembering another replaces the first', () => {
    const first = digest();
    const second = digest();
    remember(first);
    remember(second);
    expect(takeRepeat(first)).toBe(false);
    expect(takeRepeat(second)).toBe(true);
    expect(takeRepeat(second)).toBe(false);
  });

  it('the salt is made once per process, as 64 hex characters, and stays the same', () => {
    const salt = repeatSalt();
    expect(salt).toMatch(HEX64);
    remember(digest());
    takeRepeat(digest());
    expect(repeatSalt()).toBe(salt);
  });

  it('lives on globalThis under the one symbol from the global registry, holding only the salt and one digest', () => {
    expect(REPEAT_PAYMENT_KEY).toBe(Symbol.for('demo-seller.repeat-payment'));
    const salt = repeatSalt();
    expect(globalThis[REPEAT_PAYMENT_KEY]).toEqual({ salt, digest: null });
    const d = digest();
    remember(d);
    expect(Object.keys(globalThis[REPEAT_PAYMENT_KEY])).toEqual(['salt', 'digest']);
    expect(globalThis[REPEAT_PAYMENT_KEY]).toEqual({ salt, digest: d });
    takeRepeat(d);
    expect(globalThis[REPEAT_PAYMENT_KEY]).toEqual({ salt, digest: null });
  });

  it('anything else found under the key is replaced by a new slot with a new salt and no digest', () => {
    const d = digest();
    for (const value of [true, 'text', [], { salt: 'short', digest: null }, { salt: digest(), digest: 7 }]) {
      globalThis[REPEAT_PAYMENT_KEY] = value;
      expect(takeRepeat(d)).toBe(false);
      expect(globalThis[REPEAT_PAYMENT_KEY]).toEqual({ salt: expect.stringMatching(HEX64), digest: null });
    }
    globalThis[REPEAT_PAYMENT_KEY] = { salt: digest(), digest: d, extra: 1 };
    expect(takeRepeat(d)).toBe(false);
  });
});
