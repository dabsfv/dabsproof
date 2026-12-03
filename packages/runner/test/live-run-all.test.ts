// The run-all function, with fake entries: nothing is sent. Each fake start takes slots from the budget
// it is given (as the real checks do through the payment step) and gives back one or more pairs of a run
// and the convert for it; each fake convert turns a run into one result or one reject.
import type { LiveCheckResult } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import type { LiveReportPart } from '../src/live-report.js';
import { type LiveRunContext, type LiveRunEntry, type LiveRunPair, runLiveChecks } from '../src/live-run-all.js';

const ROUTE = '/api/paid';
/** A result as a converter would give it; only the fields these tests read. */
const resultFor = (checkId: string, tag: string) => ({ checkId, subCheckId: tag }) as unknown as LiveCheckResult;
/** A convert that gives the run's result, or a reject when the run says so. */
const convert = (run: unknown): LiveReportPart => {
  const r = run as { checkId: string; tag: string; bad?: boolean };
  return r.bad ? { results: [], rejects: [r.tag] } : { results: [resultFor(r.checkId, r.tag)], rejects: [] };
};
/** A second convert, told apart from the first by what it adds to the tag. */
const otherConvert = (run: unknown): LiveReportPart => {
  const r = run as { checkId: string; tag: string };
  return { results: [resultFor(r.checkId, `${r.tag}/other`)], rejects: [] };
};
/** An entry whose start takes `slots` slots one at a time, then gives back one pair for a run tagged `tag`. */
const entry = (
  checkId: string,
  tag: string,
  slots = 1,
  extra: (ctx: LiveRunContext) => Promise<void> | void = () => {},
): LiveRunEntry => ({
  checkId,
  declaredLabel: 'local-facilitator',
  start: async (ctx) => {
    for (let i = 0; i < slots; i++) {
      const s = ctx.budget.begin(ROUTE);
      if (s.ok) s.release();
    }
    await extra(ctx);
    return { run: { checkId, tag }, convert };
  },
});
const WIDE = () => ({ ok: true as const, limits: { requestsPerRoute: 100, burst: 50 } });
const tags = (out: { results: readonly LiveCheckResult[] }) => out.results.map((r) => r.subCheckId);

describe('runLiveChecks', () => {
  it('runs the entries in the given order and combines their results and rejects in that order', async () => {
    const order: string[] = [];
    const log = (tag: string) => () => {
      order.push(tag);
    };
    const bad: LiveRunEntry = {
      ...entry('X402-04', 'd'),
      start: async () => ({ run: { checkId: 'X402-04', tag: 'd', bad: true }, convert }),
    };
    const out = await runLiveChecks([
      entry('X402-01', 'a', 1, log('a')),
      entry('X402-02', 'b', 1, log('b')),
      bad,
      entry('X402-03', 'c', 1, log('c')),
    ]);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(tags(out)).toEqual(['a', 'b', 'c']);
    expect(out.rejects).toEqual(['d']);
  });

  it('never runs two entries at once', async () => {
    let active = 0;
    let most = 0;
    const slow = (checkId: string) =>
      entry(checkId, checkId, 0, async () => {
        active += 1;
        most = Math.max(most, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
      });
    await runLiveChecks([slow('X402-01'), slow('X402-02'), slow('X402-03'), slow('X402-04')]);
    expect(most).toBe(1);
  });

  it('gives every entry its own new budget', async () => {
    const seen: RequestBudget[] = [];
    const keep = (checkId: string) => entry(checkId, checkId, 0, (ctx) => void seen.push(ctx.budget));
    await runLiveChecks([keep('X402-01'), keep('X402-02'), keep('X402-01')]);
    expect(seen.length).toBe(3);
    expect(new Set(seen).size).toBe(3);
    for (const b of seen) expect(b instanceof RequestBudget).toBe(true);
  });

  it('holds every budget to 20 requests per route and 10 at a time, whatever the limits say', async () => {
    let held = 0;
    const hold = entry('X402-01', 'h', 0, (ctx) => {
      for (let i = 0; i < 12; i++) if (ctx.budget.begin('/held').ok) held += 1;
    });
    const out = await runLiveChecks([entry('X402-01', 'many', 25), hold], { limitsFor: WIDE });
    expect(out.requests.perCheck).toEqual([
      { checkId: 'X402-01', counted: 20 },
      { checkId: 'X402-01', counted: 10 },
    ]);
    expect(held).toBe(10);
    expect(tags(out)).toEqual(['many', 'h']);
  });

  it("uses the registry's budget by default (X402-02: 4 per route), and refuses a check with no budget", async () => {
    let called = false;
    const unknown: LiveRunEntry = {
      ...entry('X402-99', 'x'),
      start: async () => {
        called = true;
        return { run: {}, convert };
      },
    };
    const out = await runLiveChecks([entry('X402-02', 'b', 6), unknown]);
    expect(out.requests.perCheck).toEqual([{ checkId: 'X402-02', counted: 4 }]);
    expect(called).toBe(false);
    expect(out.rejects).toEqual([{ checkId: 'X402-99', stage: 'no-budget' }]);
  });

  it('a start that throws or rejects gives one reject with no error text, and the later entries still run', async () => {
    const throws: LiveRunEntry = {
      ...entry('X402-02', 't'),
      start: () => {
        throw new Error('zq-secret-text');
      },
    };
    const rejectsP: LiveRunEntry = {
      ...entry('X402-04', 'r'),
      start: () => Promise.reject(new Error('zq-other-text')),
    };
    const out = await runLiveChecks([throws, rejectsP, entry('X402-06', 'after', 2)], { limitsFor: WIDE });
    expect(out.rejects).toEqual([
      { checkId: 'X402-02', stage: 'start' },
      { checkId: 'X402-04', stage: 'start' },
    ]);
    expect(tags(out)).toEqual(['after']);
    expect(JSON.stringify(out).includes('zq-')).toBe(false);
  });

  it('a convert that throws gives one reject with no error text, and the other entries keep their results', async () => {
    const breaks: LiveRunEntry = {
      ...entry('X402-03', 'x'),
      start: async () => ({
        run: { checkId: 'X402-03', tag: 'x' },
        convert: () => {
          throw new Error('zq-convert');
        },
      }),
    };
    const out = await runLiveChecks([entry('X402-01', 'a'), breaks, entry('X402-02', 'b')], { limitsFor: WIDE });
    expect(tags(out)).toEqual(['a', 'b']);
    expect(out.rejects).toEqual([{ checkId: 'X402-03', stage: 'convert' }]);
    expect(JSON.stringify(out).includes('zq-')).toBe(false);
  });

  it('two pairs with two different converters: each run is converted by its own (X402-03 has two kinds of run)', async () => {
    const seen: [string, unknown][] = [];
    const watch =
      (name: string, c: typeof convert): LiveRunPair['convert'] =>
      (run, declared) => {
        seen.push([name, declared]);
        return c(run);
      };
    const two: LiveRunEntry = {
      ...entry('X402-03', 'q'),
      start: async () => [
        { run: { checkId: 'X402-03', tag: 'query' }, convert: watch('first', convert) },
        { run: { checkId: 'X402-03', tag: 'cross' }, convert: watch('second', otherConvert) },
      ],
    };
    const out = await runLiveChecks([two], { limitsFor: WIDE });
    expect(tags(out)).toEqual(['query', 'cross/other']);
    // Each convert is called once, with the entry's declared label.
    expect(seen).toEqual([
      ['first', 'local-facilitator'],
      ['second', 'local-facilitator'],
    ]);
  });

  it('a single pair, not in an array, is converted', async () => {
    const out = await runLiveChecks([entry('X402-02', 'single')], { limitsFor: WIDE });
    expect([tags(out), out.rejects]).toEqual([['single'], []]);
  });

  it.each([
    {
      name: 'its convert throws',
      pair: {
        run: { checkId: 'X402-01', tag: 'x' },
        convert: () => {
          throw new Error('zq');
        },
      },
    },
    { name: 'it has no convert', pair: { run: { checkId: 'X402-01', tag: 'x' } } },
    { name: 'its convert is not a function', pair: { run: { checkId: 'X402-01', tag: 'x' }, convert: 'convert' } },
    { name: 'it is not a pair at all (null)', pair: null },
  ])('one bad pair ($name) gives one reject and does not stop the other pair', async ({ pair }) => {
    const mixed: LiveRunEntry = {
      ...entry('X402-01', 'm'),
      start: async () => [pair as unknown as LiveRunPair, { run: { checkId: 'X402-01', tag: 'good' }, convert }],
    };
    const out = await runLiveChecks([mixed, entry('X402-02', 'next')], { limitsFor: WIDE });
    expect(tags(out)).toEqual(['good', 'next']);
    expect(out.rejects).toEqual([{ checkId: 'X402-01', stage: 'convert' }]);
  });

  it.each([
    { name: 'a run with no convert beside it', value: { checkId: 'X402-01', tag: 'x' } },
    { name: 'nothing', value: undefined },
    { name: 'a string', value: 'x' },
  ])('a start that gives back $name, not a pair, gives one reject', async ({ value }) => {
    const notPair: LiveRunEntry = {
      ...entry('X402-01', 'x'),
      start: async () => value as unknown as LiveRunPair,
    };
    const out = await runLiveChecks([notPair], { limitsFor: WIDE });
    expect(out.results).toEqual([]);
    expect(out.rejects).toEqual([{ checkId: 'X402-01', stage: 'convert' }]);
  });

  it('counted is the sum of each check, and equals what the budgets recorded', async () => {
    const recorded: number[] = [];
    const rec = (checkId: string, slots: number) =>
      entry(checkId, checkId, slots, (ctx) => void recorded.push(ctx.budget.sent()));
    const out = await runLiveChecks([rec('X402-01', 14), rec('X402-02', 4), rec('X402-04', 3)]);
    expect(recorded).toEqual([14, 4, 3]);
    expect(out.requests.perCheck.map((p) => p.counted)).toEqual([14, 4, 3]);
    expect(out.requests.counted).toBe(21);
  });

  it('a budget kept from one entry and used by a later one is caught, and still counted where it belongs', async () => {
    let kept: RequestBudget | null = null;
    const first = entry('X402-01', 'first', 1, (ctx) => {
      kept = ctx.budget;
    });
    const second = entry('X402-02', 'second', 0, () => {
      kept?.begin(ROUTE);
    });
    const out = await runLiveChecks([first, second], { limitsFor: WIDE });
    expect(out.rejects).toEqual([{ checkId: 'X402-02', stage: 'budget-reused' }]);
    expect(out.requests.perCheck).toEqual([
      { checkId: 'X402-01', counted: 2 },
      { checkId: 'X402-02', counted: 0 },
    ]);
    expect(out.requests.counted).toBe(2);
  });

  it('an empty list gives no results, no rejects and nothing counted', async () => {
    const out = await runLiveChecks([]);
    expect(out).toEqual({ results: [], rejects: [], requests: { perCheck: [], counted: 0 } });
  });

  const throwing = new Proxy([entry('X402-01', 'a')], {
    get() {
      throw new Error('trap');
    },
  });
  it.each([
    { name: 'null', v: null, rejects: 1 },
    { name: 'a string', v: 'x', rejects: 1 },
    { name: 'an object', v: {}, rejects: 1 },
    { name: 'an array that throws when read', v: throwing, rejects: 1 },
    { name: 'an array of entries that are not entries', v: [null, 'x', { checkId: 'X402-01' }], rejects: 3 },
  ])('$name: never throws, and gives only rejects', async ({ v, rejects }) => {
    const out = await runLiveChecks(v);
    expect(out.results).toEqual([]);
    expect(out.rejects.length).toBe(rejects);
    expect(out.requests.counted).toBe(0);
  });

  it('freezes what it returns, and changes no entry', async () => {
    const entries = [entry('X402-01', 'a', 2), entry('X402-02', 'b', 1)].map((e) => Object.freeze(e));
    const before = entries.map((e) => ({ ...e }));
    const out = await runLiveChecks(entries, { limitsFor: WIDE });
    expect(entries.map((e) => ({ ...e }))).toEqual(before);
    expect(Object.isFrozen(out) && Object.isFrozen(out.results) && Object.isFrozen(out.rejects)).toBe(true);
    expect(Object.isFrozen(out.requests) && Object.isFrozen(out.requests.perCheck)).toBe(true);
    for (const p of out.requests.perCheck) expect(Object.isFrozen(p)).toBe(true);
  });
});
