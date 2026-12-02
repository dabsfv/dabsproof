// The test-only shared pay-to switch. No server is started and nothing is sent. The environment is
// passed in, so process.env is never changed here.
import { describe, expect, it } from 'vitest';
import { demoMode, SHARED, sharedPayTo } from '../lib/mode.js';

describe('sharedPayTo', () => {
  it.each([
    { name: 'the exact word', env: { DEMO_PAYTO: 'shared' }, shared: true },
    { name: 'a capital letter', env: { DEMO_PAYTO: 'Shared' }, shared: false },
    { name: 'a leading space', env: { DEMO_PAYTO: ' shared' }, shared: false },
    { name: 'a trailing space', env: { DEMO_PAYTO: 'shared ' }, shared: false },
    { name: 'empty', env: { DEMO_PAYTO: '' }, shared: false },
    { name: 'unset', env: {}, shared: false },
    { name: 'one', env: { DEMO_PAYTO: '1' }, shared: false },
    { name: 'true', env: { DEMO_PAYTO: 'true' }, shared: false },
    { name: 'default', env: { DEMO_PAYTO: 'default' }, shared: false },
  ])('$name gives $shared', ({ env, shared }) => {
    expect(sharedPayTo(env)).toBe(shared);
  });

  it('names the one value', () => {
    expect(SHARED).toBe('shared');
  });

  it('is independent of the weakened mode in both directions', () => {
    expect([sharedPayTo({ DEMO_MODE: 'weakened' }), demoMode({ DEMO_PAYTO: 'shared' })]).toEqual([false, 'default']);
    expect([sharedPayTo({ DEMO_PAYTO: 'shared', DEMO_MODE: 'weakened' }), demoMode({ DEMO_MODE: 'weakened' })]).toEqual(
      [true, 'weakened'],
    );
  });
});
