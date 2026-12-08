// The whole-run spending counter, on its own. Nothing is signed, paid or sent: it only adds up numbers.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_SITE_PER_RUN, MAX_SITE_PER_SIGNATURE } from '../src/site-authorisation.js';
import { SpendBudget, type SpendLimits, type SpendResult } from '../src/spend-budget.js';

/** The most an authorisation can allow: 0.01 test USDC for one signature and 0.1 for one run. */
const MOST: SpendLimits = { perSignature: '10000', perRun: '100000' };
const codeOf = (r: SpendResult) => (r.ok ? 'reserved' : r.code);
const newBudget = (change: Partial<SpendLimits> = {}) => new SpendBudget({ ...MOST, ...change });

describe('the limits', () => {
  it('the hard limits are 0.01 for one signature and 0.1 for one run, and both can be used in full', () => {
    // The authorisation reader's own maximums. The next test shows that one unit more is refused here too.
    expect([String(MAX_SITE_PER_SIGNATURE), String(MAX_SITE_PER_RUN)]).toEqual([MOST.perSignature, MOST.perRun]);
    const budget = newBudget();
    for (let i = 0; i < 10; i++) expect(codeOf(budget.reserve('10000'))).toBe('reserved');
    expect([codeOf(budget.reserve('1')), budget.reserved()]).toEqual(['spend-run-limit', '100000']);
  });

  it('a limit above a hard limit is refused, never reduced, whoever gives it', () => {
    const bad: Partial<SpendLimits>[] = [
      { perSignature: '10001' },
      { perRun: '100001' },
      { perSignature: '100000', perRun: '1000000' },
      { perSignature: '9'.repeat(78), perRun: '9'.repeat(78) },
    ];
    for (const change of bad) {
      expect(() => newBudget(change), JSON.stringify(change)).toThrow(/^spend-budget-limits-invalid$/);
    }
  });

  it('both limits must be given and make sense, or there is no counter', () => {
    const bad: unknown[] = [undefined, null, {}, { perSignature: '1' }, { perRun: '1' }];
    // A run limit below the signature limit.
    bad.push({ perSignature: '1000', perRun: '999' });
    for (const value of [
      '',
      '0',
      '-1',
      '1.5',
      '1e3',
      '0x10',
      '01',
      ' 1',
      '1 ',
      '1\n',
      '1'.repeat(79),
      1000,
      1000n,
      null,
    ]) {
      bad.push({ ...MOST, perSignature: value }, { ...MOST, perRun: value });
    }
    for (const limits of bad) {
      expect(() => new SpendBudget(limits as SpendLimits)).toThrow(/^spend-budget-limits-invalid$/);
    }
  });

  it('lower limits from the authorisation are the ones used', () => {
    const budget = newBudget({ perSignature: '1000', perRun: '1500' });
    expect(codeOf(budget.reserve('1001'))).toBe('spend-signature-limit');
    expect(codeOf(budget.reserve('1000'))).toBe('reserved');
    expect(codeOf(budget.reserve('501'))).toBe('spend-run-limit');
    expect(codeOf(budget.reserve('500'))).toBe('reserved');
    expect([codeOf(budget.reserve('1')), budget.reserved()]).toEqual(['spend-run-limit', '1500']);
  });

  it('limits that change after they are checked are not read again', () => {
    const reads = { perSignature: 0, perRun: 0 };
    const budget = new SpendBudget({
      get perSignature() {
        reads.perSignature += 1;
        return reads.perSignature === 1 ? '10' : '1000000';
      },
      get perRun() {
        reads.perRun += 1;
        return reads.perRun === 1 ? '10' : '1000000';
      },
    });
    expect([codeOf(budget.reserve('11')), codeOf(budget.reserve('10')), codeOf(budget.reserve('1'))]).toEqual([
      'spend-signature-limit',
      'reserved',
      'spend-run-limit',
    ]);
    expect(reads).toEqual({ perSignature: 1, perRun: 1 });
  });
});

describe('reserving', () => {
  it('gives the amount and the total before it, frozen', () => {
    const budget = newBudget();
    expect(budget.reserved()).toBe('0');
    const first = budget.reserve('1000');
    expect(first).toEqual({ ok: true, amount: '1000', before: '0' });
    expect(budget.reserve('250')).toEqual({ ok: true, amount: '250', before: '1000' });
    expect([budget.reserved(), Object.isFrozen(first), Object.isFrozen(budget.reserve('0'))]).toEqual([
      '1250',
      true,
      true,
    ]);
  });

  it('one unit over the signature limit is refused, even with room left in the run', () => {
    const budget = newBudget();
    expect([codeOf(budget.reserve('10001')), budget.reserved()]).toEqual(['spend-signature-limit', '0']);
  });

  it('an amount that is not plain digits above zero is refused and counts nothing', () => {
    const budget = newBudget();
    const likeText = { toString: () => '1' };
    const bad: unknown[] = [
      '',
      '0',
      '-1',
      '+1',
      '1.5',
      '1e3',
      '0x10',
      '01',
      ' 1',
      '1 ',
      '1\n',
      '1,000',
      '\uff11',
      'NaN',
    ];
    bad.push('1'.repeat(79), 1, 1n, Number.NaN, true, null, undefined, ['1'], likeText);
    for (const amount of bad) expect(budget.reserve(amount)).toEqual({ ok: false, code: 'spend-amount' });
    expect(codeOf(budget.reserve('9'.repeat(78)))).toBe('spend-signature-limit');
    expect(budget.reserved()).toBe('0');
  });

  it('many small amounts cannot pass the run limit', () => {
    const budget = newBudget({ perSignature: '7', perRun: '100' });
    const codes = Array.from({ length: 50 }, () => codeOf(budget.reserve('7')));
    expect([codes.filter((c) => c === 'reserved').length, budget.reserved()]).toEqual([14, '98']);
  });

  it('ten at the same moment cannot pass the run limit', async () => {
    const budget = newBudget({ perRun: '30000' });
    const all = await Promise.all(Array.from({ length: 10 }, async () => codeOf(budget.reserve('10000'))));
    expect([all.filter((c) => c === 'reserved').length, budget.reserved()]).toEqual([3, '30000']);
  });
});

describe('nothing is given back', () => {
  it('has only these two methods, and neither lowers the total', () => {
    expect(Object.getOwnPropertyNames(SpendBudget.prototype).sort()).toEqual(['constructor', 'reserve', 'reserved']);
    expect(Object.getOwnPropertyNames(SpendBudget).sort()).toEqual(['length', 'name', 'prototype']);
    const budget = newBudget({ perRun: '10000' });
    budget.reserve('10000');
    for (const amount of ['-10000', '0', '10001', '1', undefined]) budget.reserve(amount);
    expect([budget.reserved(), codeOf(budget.reserve('1'))]).toEqual(['10000', 'spend-run-limit']);
  });

  it('setting a field on the counter, or on a result, changes nothing', () => {
    const budget = newBudget({ perRun: '10000' });
    const first = budget.reserve('10000');
    Object.assign(budget, { perRun: '99999', perSignature: '99999', total: 0n, '#reserved': 0n });
    expect(() => Object.assign(first, { amount: '0' })).toThrow(TypeError);
    expect([budget.reserved(), codeOf(budget.reserve('1'))]).toEqual(['10000', 'spend-run-limit']);
    // Nothing of the total or the limits is on the object itself.
    expect(Object.keys(newBudget())).toEqual([]);
  });

  it('the source only ever adds to the total, imports nothing, and cannot send or sign', () => {
    const source = readFileSync(new URL('../src/spend-budget.ts', import.meta.url), 'utf8');
    expect(/^\s*(?:import|export .* from)\b/m.test(source)).toBe(false);
    expect(source.match(/#reserved\s*(?:[-+*/]?=|--|\+\+)[^\n]*/g)).toEqual([
      '#reserved = 0n;',
      '#reserved = before + price;',
    ]);
    expect(/\bimport\s*\(|\brequire\s*\(|\bfetch\b|['"`]node:|process\.|console|Date|Math\.random/.test(source)).toBe(
      false,
    );
  });
});
