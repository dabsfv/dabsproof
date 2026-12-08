// The whole-run request counter, on its own. Nothing is sent: the sender here is a fake that only counts
// its calls, and it obeys the rule a real one must, which is no request without a usable permit.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RunBudget, type RunLimits, type SendPermit, usePermit } from '../src/run-budget.js';
import { MAX_SITE_REQUESTS } from '../src/site-authorisation.js';

const PAID = '/api/paid';
const BETA = '/api/beta';
const PROOF = '/.well-known/proof.txt';
const ROUTES = [PAID, BETA, PROOF];
/** The most an authorisation can allow. */
const MOST: RunLimits = { requests: 100, burstAllowed: true };

/** A fake sender: log holds the route of each request that would have left. */
function fakeSender() {
  const log: string[] = [];
  const request = async (permit: unknown, route: string) => {
    if (!usePermit(permit, route)) return 'no-permit';
    log.push(route);
    return 'sent';
  };
  return { log, request };
}

/** One counter and one fake sender; go(route, n) tries n requests at the same moment and gives their results. */
function setUp(routes: readonly string[] = ROUTES, limits: RunLimits = MOST) {
  const budget = new RunBudget(routes, limits);
  const { log, request } = fakeSender();
  const go = async (route: string, n = 1) => {
    const all = Array.from({ length: n }, () => budget.send(route, (permit) => request(permit, route)));
    return (await Promise.all(all)).map((r) => (r.ok ? r.value : r.code));
  };
  const oneByOne = async (route: string, n: number) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(...(await go(route)));
    return out;
  };
  return { budget, log, request, go, oneByOne };
}
const times = (n: number, text: string) => Array.from({ length: n }, () => text);

describe('20 requests per route for the whole run', () => {
  it('allows 20 and refuses the 21st before it is sent', async () => {
    const { budget, log, oneByOne } = setUp();
    expect(await oneByOne(PAID, 20)).toEqual(times(20, 'sent'));
    expect(await oneByOne(PAID, 3)).toEqual(times(3, 'route-request-limit'));
    expect([log.length, budget.sent(PAID)]).toEqual([20, 20]);
  });

  it('one count is shared by the proof, the preflight, a burst and every check', async () => {
    const { budget, log, go, oneByOne } = setUp();
    const proof = () => go(PROOF);
    const preflight = () => go(PAID);
    const burstCheck = () => go(PAID, 10);
    const otherCheck = (n: number) => oneByOne(PAID, n);
    expect(await proof()).toEqual(['sent']);
    expect(await preflight()).toEqual(['sent']);
    expect(await burstCheck()).toEqual(times(10, 'sent'));
    expect(await otherCheck(6)).toEqual(times(6, 'sent'));
    // 17 of 20 are used, so a second burst gets 3 through and the rest are refused.
    expect(await burstCheck()).toEqual([...times(3, 'sent'), ...times(7, 'route-request-limit')]);
    expect(await preflight()).toEqual(['route-request-limit']);
    expect([budget.sent(PAID), budget.sent(PROOF), budget.sent(), log.length]).toEqual([20, 1, 21, 21]);
  });

  it('proof requests have the same limit, and each route has its own count', async () => {
    const { budget, oneByOne } = setUp();
    expect((await oneByOne(PROOF, 21)).at(-1)).toBe('route-request-limit');
    expect(await oneByOne(BETA, 1)).toEqual(['sent']);
    expect([budget.sent(PROOF), budget.sent(BETA), budget.sent(PAID)]).toEqual([20, 1, 0]);
  });

  it('a request that fails still counts, and frees its place in flight', async () => {
    const { budget, go } = setUp();
    const fail = () =>
      budget.send(PAID, async () => {
        throw new Error('made-up failure');
      });
    for (let i = 0; i < 20; i++) await expect(fail()).rejects.toThrow('made-up failure');
    expect([await go(PAID), budget.sent(PAID)]).toEqual([['route-request-limit'], 20]);
  });
});

describe('a refusal sends nothing and takes no slot', () => {
  it('an 11th request at the same moment is refused, and its slot can still be used later', async () => {
    const { budget, log, go, oneByOne } = setUp();
    expect(await go(PAID, 11)).toEqual([...times(10, 'sent'), 'burst-limit']);
    expect([log.length, budget.sent(PAID)]).toEqual([10, 10]);
    expect(await oneByOne(PAID, 11)).toEqual([...times(10, 'sent'), 'route-request-limit']);
  });

  it('the 10 in flight are for the whole run: a second route gets no 10 of its own', async () => {
    const { budget, log, go } = setUp();
    const results = await Promise.all([go(PAID, 6), go(BETA, 6), go(PROOF)]);
    expect(results).toEqual([times(6, 'sent'), [...times(4, 'sent'), ...times(2, 'burst-limit')], ['burst-limit']]);
    expect([log.length, budget.sent(PAID), budget.sent(BETA), budget.sent(PROOF)]).toEqual([10, 6, 4, 0]);
  });

  it('one place is freed as each request ends, whether it worked or failed', async () => {
    const { budget, go } = setUp();
    const ends: { done: () => void; fail: (e: Error) => void }[] = [];
    const held = Array.from({ length: 10 }, (_, i) =>
      budget
        .send(i < 5 ? PAID : BETA, () => new Promise<void>((done, fail) => ends.push({ done, fail })))
        .catch(() => 'failed'),
    );
    expect(await go(PROOF)).toEqual(['burst-limit']);
    ends[0]?.done();
    await held[0];
    expect(await go(PROOF, 2)).toEqual(['sent', 'burst-limit']);
    ends[9]?.fail(new Error('made-up failure'));
    expect(await held[9]).toBe('failed');
    expect(await go(PROOF, 3)).toEqual(['sent', 'sent', 'burst-limit']);
    for (const end of ends) end.done();
    await Promise.all(held);
    expect(await go(PROOF, 11)).toEqual([...times(10, 'sent'), 'burst-limit']);
  });

  it('a refused request never calls the request function', async () => {
    const { budget, oneByOne } = setUp();
    await oneByOne(PAID, 20);
    let called = 0;
    const request = async () => {
      called += 1;
    };
    expect(await budget.send(PAID, request)).toEqual({ ok: false, code: 'route-request-limit' });
    expect(await budget.send('/api/other', request)).toEqual({ ok: false, code: 'route-not-listed' });
    expect([called, budget.sent()]).toEqual([0, 20]);
  });

  it.each(['/api/paid?x=1', '/api/paid/', '/API/paid', '/api//paid', '/api/%70aid', 'api/paid', ''])(
    'another spelling of a route, "%s", is refused and starts no new count',
    async (route) => {
      const { budget, log, go } = setUp();
      expect(await go(route)).toEqual(['route-not-listed']);
      expect([log, budget.sent()]).toEqual([[], 0]);
    },
  );

  it('the route list is fixed at the start, and a bad list is refused with a fixed message', async () => {
    const list = [PAID];
    const { go } = setUp(list);
    list.push(BETA);
    expect(await go(BETA)).toEqual(['route-not-listed']);
    for (const bad of [undefined, null, PAID, [], ['api/paid'], ['/a?x=1'], ['/a#b'], ['/a b'], ['/a\\b'], [PAID, 1]]) {
      expect(() => new RunBudget(bad as string[], MOST)).toThrow(/^run-budget-routes-invalid$/);
    }
  });
});

describe('the authorisation’s own limits', () => {
  it('the total is for the whole run: the last one is sent, and one more is refused on every route', async () => {
    for (const requests of [1, 2, 3, 25]) {
      const { budget, log, go, oneByOne } = setUp(ROUTES, { ...MOST, requests });
      expect(await go(PROOF)).toEqual(['sent']);
      expect(await oneByOne(PAID, Math.min(requests - 1, 20))).toEqual(times(Math.min(requests - 1, 20), 'sent'));
      expect(await oneByOne(BETA, Math.max(requests - 21, 0))).toEqual(times(Math.max(requests - 21, 0), 'sent'));
      for (const route of ROUTES) expect(await go(route)).toEqual(['run-request-limit']);
      expect([log.length, budget.sent()]).toEqual([requests, requests]);
    }
  });

  it('100 are sent and the 101st is refused, with routes still below 20', async () => {
    const routes = ['/a', '/b', '/c', '/d', '/e', PROOF];
    const { budget, go, oneByOne } = setUp(routes);
    for (const route of routes.slice(0, 5)) await oneByOne(route, 19);
    expect(await oneByOne(PROOF, 6)).toEqual([...times(5, 'sent'), 'run-request-limit']);
    expect([await go('/a'), budget.sent('/a'), budget.sent()]).toEqual([['run-request-limit'], 19, 100]);
  });

  it('a burst that would pass the total is cut off at it, and a request that fails still counts', async () => {
    const { budget, log, go } = setUp(ROUTES, { ...MOST, requests: 5 });
    const fail = budget.send(PAID, async () => {
      throw new Error('made-up failure');
    });
    await expect(fail).rejects.toThrow('made-up failure');
    expect(await go(PAID, 10)).toEqual([...times(4, 'sent'), ...times(6, 'run-request-limit')]);
    expect([log.length, budget.sent()]).toEqual([4, 5]);
  });

  it('without burst permission there is one request at a time, over all routes', async () => {
    const { budget, log, go, oneByOne } = setUp(ROUTES, { ...MOST, burstAllowed: false });
    expect(await go(PAID, 2)).toEqual(['sent', 'burst-limit']);
    expect(await Promise.all([go(PAID), go(BETA), go(PROOF)])).toEqual([['sent'], ['burst-limit'], ['burst-limit']]);
    // A refusal counts nothing, and the next one goes once the first has ended.
    expect(await oneByOne(BETA, 3)).toEqual(times(3, 'sent'));
    expect([log.length, budget.sent()]).toEqual([5, 5]);
  });

  it('both limits must be given and make sense, or there is no budget', () => {
    const bad: unknown[] = [undefined, null, {}, { requests: 100 }, { burstAllowed: true }];
    for (const requests of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '100', null])
      bad.push({ ...MOST, requests });
    for (const burstAllowed of [undefined, null, 1, 'true']) bad.push({ ...MOST, burstAllowed });
    for (const limits of bad) {
      expect(() => new RunBudget(ROUTES, limits as RunLimits)).toThrow(/^run-budget-limits-invalid$/);
    }
  });

  it('a total above 100 is refused, never reduced, whoever gives it', () => {
    for (const requests of [101, 1000, Number.MAX_SAFE_INTEGER, 100.5, '1000', 101n]) {
      const limits = { ...MOST, requests } as RunLimits;
      expect(() => new RunBudget(ROUTES, limits), String(requests)).toThrow(/^run-budget-limits-invalid$/);
    }
    // The same maximum as the authorisation reader's: that many is allowed, and one more is not.
    expect(MAX_SITE_REQUESTS).toBe(100);
    expect(new RunBudget(ROUTES, { ...MOST, requests: MAX_SITE_REQUESTS }).sent()).toBe(0);
    expect(() => new RunBudget(ROUTES, { ...MOST, requests: MAX_SITE_REQUESTS + 1 })).toThrow();
  });

  it('a total that changes after it is checked is not read again', async () => {
    let reads = 0;
    const limits = {
      burstAllowed: true,
      get requests() {
        reads += 1;
        return reads === 1 ? 2 : 1000;
      },
    };
    const { oneByOne } = setUp(ROUTES, limits);
    expect([await oneByOne(PAID, 3), reads]).toEqual([['sent', 'sent', 'run-request-limit'], 1]);
  });
});

describe('room', () => {
  const ONE_AT_A_TIME: RunLimits = { ...MOST, burstAllowed: false };

  it('counts nothing and holds no place, however often it is asked', async () => {
    const { budget, log, go } = setUp();
    for (let i = 0; i < 200; i++) expect(budget.room(PAID, 10, 20)).toBe(true);
    expect([budget.sent(), budget.sent(PAID), log]).toEqual([0, 0, []]);
    expect([await go(PAID, 10), await go(PAID, 10)]).toEqual([times(10, 'sent'), times(10, 'sent')]);
  });

  it('keeps to 20 for a route, and to the total for the run', async () => {
    const { budget, oneByOne } = setUp(ROUTES, { ...MOST, requests: 25 });
    expect([budget.room(PAID, 1, 20), budget.room(PAID, 1, 21)]).toEqual([true, false]);
    await oneByOne(PAID, 15);
    expect([budget.room(PAID, 1, 5), budget.room(PAID, 1, 6)]).toEqual([true, false]);
    expect([budget.room(BETA, 1, 10), budget.room(BETA, 1, 11)]).toEqual([true, false]);
  });

  it('keeps to 10 at once, or to 1 without burst permission', () => {
    const [burst, single] = [setUp().budget, setUp(ROUTES, ONE_AT_A_TIME).budget];
    expect([burst.room(PAID, 10, 10), burst.room(PAID, 11, 11)]).toEqual([true, false]);
    expect([single.room(PAID, 1, 2), single.room(PAID, 2, 2)]).toEqual([true, false]);
  });

  it('is false while any request is in flight, to any route, and true again after it, even if it failed', async () => {
    const { budget } = setUp();
    for (const fails of [false, true]) {
      let finish = () => {};
      const open = budget.send(BETA, () => new Promise<void>((done, fail) => (finish = fails ? fail : done)));
      expect([budget.room(PAID, 1, 1), budget.room(BETA, 1, 1)]).toEqual([false, false]);
      finish();
      await open.catch(() => {});
      expect([budget.room(PAID, 1, 1), budget.room(BETA, 1, 1)]).toEqual([true, true]);
    }
  });

  it('is false for a route that is not listed, or numbers that make no sense', () => {
    const { budget } = setUp();
    for (const route of ['/other', `${PAID}/`, `${PAID}?x=1`, '', undefined]) {
      expect(budget.room(route as string, 1, 1)).toBe(false);
    }
    const bad: [unknown, unknown][] = [
      [0, 0],
      [0, 1],
      [2, 1],
      [-1, 1],
      [1, -1],
      [1.5, 2],
      [1, 1.5],
      ['1', 1],
      [1, '1'],
    ];
    bad.push([Number.NaN, 1], [1, Number.NaN], [1, Number.POSITIVE_INFINITY], [undefined, 1], [1, undefined], [1n, 1n]);
    for (const [atOnce, total] of bad) {
      expect(budget.room(PAID, atOnce as number, total as number), `${atOnce} ${total}`).toBe(false);
    }
  });
});

describe('no request without a count', () => {
  it('the sender refuses without a permit, with a made-up one, and with one for another route', async () => {
    const { budget, log, request } = setUp();
    for (const bad of [undefined, null, 'send-permit', {}, Object.freeze({ kind: 'send-permit' })]) {
      expect(await request(bad, PAID)).toBe('no-permit');
    }
    const r = await budget.send(PAID, (permit) => request(permit, BETA));
    expect(r).toEqual({ ok: true, value: 'no-permit' });
    expect(log).toEqual([]);
  });

  it('a permit, or a copy of it, gives one request only', async () => {
    const { budget, log, request } = setUp();
    const r = await budget.send(PAID, async (permit) => [
      await request({ ...permit }, PAID),
      await request(permit, PAID),
      await request(permit, PAID),
    ]);
    expect(r).toEqual({ ok: true, value: ['no-permit', 'sent', 'no-permit'] });
    expect([log.length, budget.sent()]).toEqual([1, 1]);
  });

  it('a permit kept for later is refused once its call has ended, even if that call failed', async () => {
    const { budget, log, request } = setUp();
    const kept: SendPermit[] = [];
    await budget.send(PAID, async (permit) => {
      kept.push(permit);
    });
    await expect(
      budget.send(PAID, async (permit) => {
        kept.push(permit);
        throw new Error('made-up failure');
      }),
    ).rejects.toThrow('made-up failure');
    for (const permit of kept) expect(await request(permit, PAID)).toBe('no-permit');
    expect([kept.length, log]).toEqual([2, []]);
  });

  it('the source counts before its one request call, imports only the counter, and has no way to send', () => {
    const source = readFileSync(new URL('../src/run-budget.ts', import.meta.url), 'utf8');
    expect(source.match(/^import .*$/gm)).toEqual(["import { HARD_LIMITS, RequestBudget } from './budget.js';"]);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|['"`]node:|process\.|console|Date\.|setTimeout/.test(source)).toBe(
      false,
    );
    expect(source.split('request(permit)').length).toBe(2);
    expect(source.indexOf('this.#counter.begin(route)')).toBeGreaterThan(0);
    expect(source.indexOf('this.#counter.begin(route)')).toBeLessThan(source.indexOf('request(permit)'));
  });

  it('only the outside gate and sender use it, so the loopback live script is unchanged', () => {
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'run-budget.ts');
    expect(files.length > 0).toBe(true);
    const using = files.filter((f) => /run-budget|RunBudget|usePermit/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(using).toEqual(['site-gate.ts', 'site-send.ts']);
  });
});
