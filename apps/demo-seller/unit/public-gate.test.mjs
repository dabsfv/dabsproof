// Unit tests for the limits on calls to the public facilitator address (lib/facilitator.js) and how
// lib/paid.js uses them. No server is started and nothing is sent: every call goes to a fake fetch, and
// the wait limit runs on fake timers. The shared state is cleared before each test. The fake payment is
// made at run time from random bytes; it is not a payment.
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PUBLIC_DEADLINES,
  PUBLIC_FACILITATOR,
  PUBLIC_GATE_KEY,
  PUBLIC_MAX_SETTLE,
  PUBLIC_MAX_VERIFY,
  PUBLIC_MAX_WAITING,
  PUBLIC_REFUSALS,
  PUBLIC_WAIT_LIMIT_MS,
  publicGateSnapshot,
  publicSlot,
} from '../lib/facilitator.js';
import { decidePaid } from '../lib/paid.js';

const LOCAL = 'http://127.0.0.1:18402';
const requirement = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: `0x${'1'.repeat(40)}`,
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: {},
};
const headerOf = () =>
  Buffer.from(JSON.stringify({ x402Version: 2, payload: { signature: randomBytes(48).toString('base64') } })).toString(
    'base64',
  );
const json = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const flush = () => new Promise((r) => setImmediate(r));

/** A fake fetch whose verify answers "not valid" after a short pause, recording how many calls overlap. */
function overlapFetch() {
  const seen = { calls: 0, active: 0, most: 0 };
  const fn = async () => {
    seen.calls += 1;
    seen.active += 1;
    seen.most = Math.max(seen.most, seen.active);
    await new Promise((r) => setTimeout(r, 5));
    seen.active -= 1;
    return json({ isValid: false });
  };
  return { fn, seen };
}
const pay = (base, fetch, extra = {}) =>
  decidePaid({ headerValue: headerOf(), requirement, facilitatorOrigin: base, fetch, ...extra });

beforeEach(() => {
  delete globalThis[PUBLIC_GATE_KEY];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete globalThis[PUBLIC_GATE_KEY];
});

describe('one call in flight to the public address', () => {
  it('ten requests at once reach the public address one at a time, and all ten are sent', async () => {
    const f = overlapFetch();
    const results = await Promise.all(Array.from({ length: 10 }, () => pay(PUBLIC_FACILITATOR, f.fn)));
    expect(results.every((r) => r.reason === 'verify-not-valid')).toBe(true);
    expect([f.seen.calls, f.seen.most]).toEqual([10, 1]);
    expect(publicGateSnapshot()).toEqual({
      inFlight: false,
      verifyWaiting: 0,
      settleWaiting: 0,
      counts: { verify: 10, settle: 0 },
    });
  });

  it('with one call in flight and ten verifies waiting, the next verify is refused as busy and sends nothing', async () => {
    const held = await publicSlot('verify');
    expect(held.ok).toBe(true);
    const waiting = Array.from({ length: PUBLIC_MAX_WAITING }, () => publicSlot('verify'));
    expect(await publicSlot('verify')).toEqual({ ok: false, code: 'facilitator-busy' });
    const f = overlapFetch();
    expect(await pay(PUBLIC_FACILITATOR, f.fn)).toEqual({ paid: false, reason: 'facilitator-busy' });
    expect(f.seen.calls).toBe(0);
    expect(publicGateSnapshot().verifyWaiting).toBe(PUBLIC_MAX_WAITING);
    held.release();
    for (const w of waiting) (await w).release?.();
  });
});

describe('the order: settle calls first, each kind first in, first out', () => {
  it('a settle jumps ahead of waiting verifies, and the verifies keep their order', async () => {
    const held = await publicSlot('verify');
    const order = [];
    const track = (name, p) => p.then((slot) => order.push({ name, slot }));
    const all = [
      track('verify-a', publicSlot('verify')),
      track('verify-b', publicSlot('verify')),
      track('settle-s', publicSlot('settle')),
      track('verify-c', publicSlot('verify')),
      track('settle-t', publicSlot('settle')),
    ];
    held.release();
    for (let i = 0; i < 5; i++) {
      await flush();
      order[order.length - 1]?.slot.release();
    }
    await Promise.all(all);
    expect(order.map((o) => o.name)).toEqual(['settle-s', 'settle-t', 'verify-a', 'verify-b', 'verify-c']);
  });

  it('settle waiters do not count towards the ten, and an eleventh verify waiter is still refused', async () => {
    const held = await publicSlot('verify');
    const verifies = Array.from({ length: PUBLIC_MAX_WAITING }, () => publicSlot('verify'));
    const settles = Array.from({ length: 3 }, () => publicSlot('settle'));
    expect(publicGateSnapshot()).toMatchObject({ verifyWaiting: PUBLIC_MAX_WAITING, settleWaiting: 3 });
    expect(await publicSlot('verify')).toEqual({ ok: false, code: 'facilitator-busy' });
    held.release();
    for (const p of [...settles, ...verifies]) (await p).release();
  });
});

describe('the wait limit for verify calls (fake timers)', () => {
  it('a waiting verify is refused as busy at 30000 ms, sends nothing and is not counted', async () => {
    vi.useFakeTimers();
    const held = await publicSlot('verify');
    let outcome = null;
    publicSlot('verify').then((r) => {
      outcome = r;
    });
    await vi.advanceTimersByTimeAsync(PUBLIC_WAIT_LIMIT_MS - 1);
    expect(outcome).toBe(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ ok: false, code: 'facilitator-busy' });
    held.release();
    expect(publicGateSnapshot()).toEqual({
      inFlight: false,
      verifyWaiting: 0,
      settleWaiting: 0,
      counts: { verify: 1, settle: 0 },
    });
  });

  it('a waiting settle does not time out: it is let through after 60000 ms', async () => {
    vi.useFakeTimers();
    const held = await publicSlot('verify');
    let outcome = null;
    publicSlot('settle').then((r) => {
      outcome = r;
    });
    await vi.advanceTimersByTimeAsync(2 * PUBLIC_WAIT_LIMIT_MS);
    expect(outcome).toBe(null);
    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome?.ok).toBe(true);
    outcome.release();
  });
});

describe('the caps per seller process', () => {
  it('twenty verify calls, then facilitator-cap-reached with nothing sent', async () => {
    for (let i = 0; i < PUBLIC_MAX_VERIFY; i++) (await publicSlot('verify')).release();
    expect(await publicSlot('verify')).toEqual({ ok: false, code: 'facilitator-cap-reached' });
    const f = overlapFetch();
    expect(await pay(PUBLIC_FACILITATOR, f.fn)).toEqual({ paid: false, reason: 'facilitator-cap-reached' });
    expect(f.seen.calls).toBe(0);
    expect(publicGateSnapshot().counts).toEqual({ verify: PUBLIC_MAX_VERIFY, settle: 0 });
  });

  it('twenty settle calls, then facilitator-cap-reached at the settle step, after a verify that was sent', async () => {
    for (let i = 0; i < PUBLIC_MAX_SETTLE; i++) (await publicSlot('settle')).release();
    expect(await publicSlot('settle')).toEqual({ ok: false, code: 'facilitator-cap-reached' });
    const calls = [];
    const fetch = async (url) => {
      calls.push(url);
      return json({ isValid: true });
    };
    expect(await pay(PUBLIC_FACILITATOR, fetch)).toEqual({ paid: false, reason: 'facilitator-cap-reached' });
    expect(calls).toEqual([`${PUBLIC_FACILITATOR}/verify`]);
    expect(publicGateSnapshot().counts).toEqual({ verify: 1, settle: PUBLIC_MAX_SETTLE });
  });

  it('refused calls are not counted: busy, cap-reached and timed-out waiters leave the counts as they were', async () => {
    vi.useFakeTimers();
    const held = await publicSlot('verify');
    const waiting = Array.from({ length: PUBLIC_MAX_WAITING }, () => publicSlot('verify'));
    await publicSlot('verify');
    await vi.advanceTimersByTimeAsync(PUBLIC_WAIT_LIMIT_MS);
    expect((await Promise.all(waiting)).every((r) => r.code === 'facilitator-busy')).toBe(true);
    expect(publicGateSnapshot().counts.verify).toBe(1);
    held.release();
    for (let i = 1; i < PUBLIC_MAX_VERIFY; i++) (await publicSlot('verify')).release();
    for (let i = 0; i < 3; i++) await publicSlot('verify');
    expect(publicGateSnapshot().counts.verify).toBe(PUBLIC_MAX_VERIFY);
  });
});

describe('the state is shared across copies of the module', () => {
  it('two separate imports are different modules but share one gate: a slot taken in one holds the other', async () => {
    vi.resetModules();
    const first = await import('../lib/facilitator.js');
    vi.resetModules();
    const second = await import('../lib/facilitator.js');
    expect(first.publicSlot).not.toBe(second.publicSlot);
    expect(first.PUBLIC_GATE_KEY).toBe(second.PUBLIC_GATE_KEY);
    const held = await first.publicSlot('verify');
    let outcome = null;
    second.publicSlot('verify').then((r) => {
      outcome = r;
    });
    await flush();
    expect(outcome).toBe(null);
    expect(second.publicGateSnapshot()).toMatchObject({ inFlight: true, verifyWaiting: 1 });
    held.release();
    await flush();
    expect(outcome?.ok).toBe(true);
    outcome.release();
    expect(first.publicGateSnapshot().counts.verify).toBe(2);
  });
});

describe('deadlines, and the local kind untouched', () => {
  it('the public kind uses 3000 ms for verify and 8000 ms for settle, whatever the options say', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetch = async (url) =>
      json(url.endsWith('/verify') ? { isValid: true } : { success: true, transaction: 't' });
    await pay(PUBLIC_FACILITATOR, fetch, { timeoutMs: 100, settleTimeoutMs: 100 });
    expect(PUBLIC_DEADLINES).toEqual({ verifyMs: 3000, settleMs: 8000 });
    expect(timeout.mock.calls.map((c) => c[0])).toEqual([3000, 8000]);
  });

  it('the local kind keeps its old deadlines: 1000 and 8000 by default, and the options as before', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetch = async (url) =>
      json(url.endsWith('/verify') ? { isValid: true } : { success: true, transaction: 't' });
    await pay(LOCAL, fetch);
    await pay(LOCAL, fetch, { timeoutMs: 100, settleTimeoutMs: 500 });
    expect(timeout.mock.calls.map((c) => c[0])).toEqual([1000, 8000, 100, 500]);
  });

  it('the local kind has no queue and no caps: calls overlap, are never refused, and nothing is counted', async () => {
    const f = overlapFetch();
    const results = await Promise.all(Array.from({ length: 25 }, () => pay(LOCAL, f.fn)));
    expect(results.every((r) => r.reason === 'verify-not-valid')).toBe(true);
    expect(f.seen.calls).toBe(25);
    expect(f.seen.most > 1).toBe(true);
    expect(publicGateSnapshot()).toEqual({
      inFlight: false,
      verifyWaiting: 0,
      settleWaiting: 0,
      counts: { verify: 0, settle: 0 },
    });
    expect(PUBLIC_REFUSALS).toEqual(['facilitator-busy', 'facilitator-cap-reached']);
  });
});
