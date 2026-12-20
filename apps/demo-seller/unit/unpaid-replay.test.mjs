// The one-time flag for the test-only switch DEMO_UNPAID_AFTER_PAID=serve. No server is started and
// nothing is sent. The flag lives on globalThis under its symbol, so each test starts from no flag and
// removes it at the end.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { arm, takeArmed, UNPAID_REPLAY_KEY } from '../lib/unpaid-replay.js';

beforeEach(() => {
  delete globalThis[UNPAID_REPLAY_KEY];
});
afterEach(() => {
  delete globalThis[UNPAID_REPLAY_KEY];
});

describe('the unpaid-after-paid flag', () => {
  it('is off by default: with nothing armed, takeArmed gives false, and again false', () => {
    expect(takeArmed()).toBe(false);
    expect(takeArmed()).toBe(false);
  });

  it('armed once, it gives true once, then false: one paid reply unlocks one free reply', () => {
    arm();
    expect(takeArmed()).toBe(true);
    expect(takeArmed()).toBe(false);
  });

  it('arming twice before a take still gives one true only', () => {
    arm();
    arm();
    expect(takeArmed()).toBe(true);
    expect(takeArmed()).toBe(false);
  });

  it('can be armed again after it was taken', () => {
    arm();
    expect(takeArmed()).toBe(true);
    arm();
    expect(takeArmed()).toBe(true);
    expect(takeArmed()).toBe(false);
  });

  it('lives on globalThis under the one symbol from the global registry, as true or false only', () => {
    expect(UNPAID_REPLAY_KEY).toBe(Symbol.for('demo-seller.unpaid-after-paid'));
    arm();
    expect(globalThis[UNPAID_REPLAY_KEY]).toBe(true);
    takeArmed();
    expect(globalThis[UNPAID_REPLAY_KEY]).toBe(false);
  });

  it('a value that is not exactly true does not count as armed', () => {
    for (const value of [1, 'true', {}, [true]]) {
      globalThis[UNPAID_REPLAY_KEY] = value;
      expect(takeArmed()).toBe(false);
    }
  });
});
