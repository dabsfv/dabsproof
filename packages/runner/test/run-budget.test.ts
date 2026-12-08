// The whole-run request counter, on its own. Nothing is sent: the sender here is a fake that only counts
// its calls, and it obeys the rule a real one must, which is no request without a usable permit.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RunBudget, type SendPermit, usePermit } from '../src/run-budget.js';

const PAID = '/api/paid';
const BETA = '/api/beta';
const PROOF = '/.well-known/proof.txt';
const ROUTES = [PAID, BETA, PROOF];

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
function setUp(routes: readonly string[] = ROUTES) {
  const budget = new RunBudget(routes);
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
      expect(() => new RunBudget(bad as string[])).toThrow(/^run-budget-routes-invalid$/);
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
