import { describe, expect, it } from 'vitest';
import { budgetFor, clampLimits, RequestBudget } from '../src/index.js';

describe('the request budget', () => {
  it("reads X402-01's budget from the registry", () => {
    expect(budgetFor('X402-01')).toEqual({ ok: true, limits: { requestsPerRoute: 20, burst: 10 } });
  });
  it('refuses unknown, retired and watch entries', () => {
    expect(budgetFor('X402-99')).toEqual({ ok: false, code: 'unknown-check' });
    expect(budgetFor('X402-08')).toEqual({ ok: false, code: 'no-budget' });
    expect(budgetFor('X402-03.upstream-binding')).toEqual({ ok: false, code: 'no-budget' });
  });
  it('clamps limits to 20 and 10', () => {
    expect(clampLimits({ requestsPerRoute: 100, burst: 50 })).toEqual({ requestsPerRoute: 20, burst: 10 });
    expect(clampLimits({ requestsPerRoute: -1, burst: 2.5 })).toEqual({ requestsPerRoute: 0, burst: 0 });
  });
  it('refuses a 21st request on one route', () => {
    const b = new RequestBudget({ requestsPerRoute: 20, burst: 10 });
    for (let i = 0; i < 20; i++) {
      const slot = b.begin('/a');
      expect(slot.ok).toBe(true);
      if (slot.ok) slot.release();
    }
    expect(b.begin('/a')).toEqual({ ok: false, code: 'route-request-limit' });
  });
  it('refuses an 11th request in flight, and allows it again after a release', () => {
    const b = new RequestBudget({ requestsPerRoute: 20, burst: 10 });
    const slots = Array.from({ length: 10 }, () => b.begin('/a'));
    expect(slots.every((s) => s.ok)).toBe(true);
    expect(b.begin('/a')).toEqual({ ok: false, code: 'burst-limit' });
    const first = slots[0];
    if (first?.ok) {
      first.release();
      first.release();
    }
    expect(b.begin('/a').ok).toBe(true);
    expect(b.begin('/a')).toEqual({ ok: false, code: 'burst-limit' });
  });
  it('counts each route separately', () => {
    const b = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
    expect(b.begin('/a').ok).toBe(true);
    expect(b.begin('/a')).toEqual({ ok: false, code: 'route-request-limit' });
    expect(b.begin('/b').ok).toBe(true);
  });
});

describe('sent(): the slots a budget has granted', () => {
  it('is 0 for a new budget, for a route and in total', () => {
    const b = new RequestBudget({ requestsPerRoute: 4, burst: 2 });
    expect([b.sent('/a'), b.sent()]).toEqual([0, 0]);
  });

  it('rises as slots are granted, per route and in total, and a released slot still counts', () => {
    const b = new RequestBudget({ requestsPerRoute: 4, burst: 2 });
    const one = b.begin('/a');
    expect([b.sent('/a'), b.sent()]).toEqual([1, 1]);
    if (one.ok) one.release();
    expect([b.sent('/a'), b.sent()]).toEqual([1, 1]);
    b.begin('/a');
    b.begin('/b');
    expect([b.sent('/a'), b.sent('/b'), b.sent()]).toEqual([2, 1, 3]);
  });

  it('gives 0 for a route never asked for', () => {
    const b = new RequestBudget({ requestsPerRoute: 4, burst: 2 });
    b.begin('/a');
    expect(b.sent('/never')).toBe(0);
  });

  it('does not count a refused slot, for the route limit or the burst limit', () => {
    const b = new RequestBudget({ requestsPerRoute: 2, burst: 1 });
    const first = b.begin('/a');
    expect(b.begin('/a')).toEqual({ ok: false, code: 'burst-limit' });
    expect(b.sent('/a')).toBe(1);
    if (first.ok) first.release();
    expect(b.begin('/a').ok).toBe(true);
    expect(b.begin('/a')).toEqual({ ok: false, code: 'route-request-limit' });
    expect([b.sent('/a'), b.sent()]).toEqual([2, 2]);
  });

  it('never changes the budget: reading it any number of times leaves every limit where it was', () => {
    const b = new RequestBudget({ requestsPerRoute: 2, burst: 2 });
    b.begin('/a');
    for (let i = 0; i < 5; i++) {
      b.sent('/a');
      b.sent();
      b.sent('/b');
    }
    expect([b.sent('/a'), b.sent('/b'), b.sent()]).toEqual([1, 0, 1]);
    expect(b.begin('/a').ok).toBe(true);
    expect(b.begin('/a')).toEqual({ ok: false, code: 'route-request-limit' });
    expect(b.begin('/b').ok).toBe(true);
  });

  it('is still a RequestBudget, so the payment step accepts it', () => {
    expect(new RequestBudget({ requestsPerRoute: 1, burst: 1 }) instanceof RequestBudget).toBe(true);
  });
});
