// What an outside run may spend, and every way round it that could be thought of. Targets come from the real
// gate with fake parts. A guard refuses any connection, and every test ends by checking that none was tried.
// The real authorise is used to make unsigned plans for a made-up payer. Nothing is signed, paid or sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorise } from '../src/authorise.js';
import { usePermit } from '../src/run-budget.js';
import { authorisationOf, getFromSite, openSiteWith, type SiteTarget, stopSite } from '../src/site-gate.js';
import {
  POLICY_SENTENCES,
  type PolicyCode,
  reservedSpend,
  reserveSpend,
  type SitePolicy,
  type SpendReservation,
  useReservation,
} from '../src/site-policy.js';
import { loopbackOnly } from './local-https.js';
import { BETA, EXPIRES, NOW, PAID, signedFiles } from './site-files.js';

const PAY_PAID = `0x${'1'.repeat(40)}`;
const PAY_BETA = `0x${'3'.repeat(40)}`;
const PAYER = `0x${'2'.repeat(40)}`;

let asked: string[];
beforeEach(() => {
  asked = loopbackOnly();
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(asked).toEqual([]);
});

/** One open run with two routes, each with its own pay-to address. Pages answer 402 without a network. */
async function newRun(limits: Readonly<Record<string, unknown>> = {}) {
  const routes = [
    { url: PAID, payTo: PAY_PAID },
    { url: BETA, payTo: PAY_BETA },
  ];
  const files = signedFiles('dns', { limits, routes });
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  const clock = { now: NOW };
  const opened = await openSiteWith(files.file, files.signature, {
    now: () => clock.now,
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: async () => ['8.8.8.8'],
      resolve6: none,
      resolveTxt: async () => [[files.line]],
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: () => ({}),
    startupFlags: () => [],
    send: async (ask) =>
      usePermit(ask.permit, ask.path)
        ? { ok: true, status: 402, headers: {}, body: new Uint8Array(0) }
        : { ok: false, code: 'no-permit' },
  });
  if (!opened.ok) throw new Error(opened.code);
  return { target: opened.target, clock };
}

const codeOf = (r: { readonly ok: boolean; readonly code?: string }) => (r.ok ? 'ok' : r.code);
/** What the gate says to the next request: ok if the run is still open. */
const next = async (target: SiteTarget) => codeOf(await getFromSite(target, PAID));
function reserve(target: SiteTarget, url = PAID, amount = '1000'): SpendReservation {
  const r = reserveSpend(target, url, amount);
  if (!r.ok) throw new Error(r.code);
  return r.reservation;
}
function policyFor(target: SiteTarget, url = PAID, amount = '1000'): SitePolicy {
  const r = useReservation(target, url, reserve(target, url, amount));
  if (!r.ok) throw new Error(r.code);
  return r.policy;
}

describe('reserving', () => {
  it('gives a frozen reservation that holds nothing, then the limits for one signature', async () => {
    const { target } = await newRun();
    const reservation = reserve(target);
    expect([reservation, Object.isFrozen(reservation)]).toEqual([{ kind: 'spend-reservation' }, true]);
    const used = useReservation(target, PAID, reservation);
    expect(used).toEqual({
      ok: true,
      policy: {
        payees: [PAY_PAID],
        perSignatureCap: '1000',
        perRunCap: '100000',
        spentSoFar: '0',
        excluded: [],
      },
    });
    const policy = used.ok ? used.policy : null;
    expect([policy, policy?.payees, policy?.excluded].every(Object.isFrozen)).toBe(true);
    expect(await next(target)).toBe('ok');
  });

  it('one total covers both routes, and each policy has its own route’s pay-to address', async () => {
    const { target } = await newRun();
    policyFor(target, PAID, '1000');
    expect(policyFor(target, BETA, '250')).toMatchObject({ payees: [PAY_BETA], spentSoFar: '1000' });
    expect(reservedSpend(target)).toBe('1250');
  });

  it('two runs have totals of their own', async () => {
    const [one, two] = [await newRun(), await newRun()];
    reserve(one.target);
    expect([reservedSpend(one.target), reservedSpend(two.target)]).toEqual(['1000', '0']);
  });

  it.each<[string, PolicyCode, string, unknown]>([
    ['one unit over the signature limit', 'spend-signature-limit', PAID, '1001'],
    ['a price of zero', 'spend-amount', PAID, '0'],
    ['a negative price', 'spend-amount', PAID, '-1'],
    ['a number', 'spend-amount', PAID, 1],
    ['an address that is not listed', 'spend-route', `${PAID}/more`, '1'],
    ['a listed address with a query', 'spend-route', `${PAID}?x=1`, '1'],
    ['a listed address with a slash', 'spend-route', `${PAID}/`, '1'],
  ])('%s is refused, counts nothing and stops the run', async (_name, code, url, amount) => {
    const { target } = await newRun({ perSignature: '1000', perRun: '1500' });
    const r = reserveSpend(target, url, amount as string);
    expect(r).toEqual({ ok: false, code, sentence: POLICY_SENTENCES[code] });
    expect([Object.isFrozen(r), reservedSpend(target), await next(target)]).toEqual([true, '0', 'site-stopped']);
  });

  it('a price over what is left of the run limit stops the run, and so ends every unused reservation', async () => {
    const { target } = await newRun({ perSignature: '1000', perRun: '1500' });
    const first = reserve(target);
    expect(codeOf(reserveSpend(target, BETA, '501'))).toBe('spend-run-limit');
    expect([reservedSpend(target), await next(target)]).toEqual(['1000', 'site-stopped']);
    expect(codeOf(useReservation(target, PAID, first))).toBe('site-stopped');
    expect(codeOf(reserveSpend(target, PAID, '1'))).toBe('site-stopped');
  });

  it('nothing is given back for a reservation that is never used, or when the site answers 402 after it', async () => {
    const { target } = await newRun({ perSignature: '1000', perRun: '2000' });
    reserve(target);
    policyFor(target);
    await getFromSite(target, PAID);
    expect(reservedSpend(target)).toBe('2000');
    expect(codeOf(reserveSpend(target, PAID, '1'))).toBe('spend-run-limit');
  });
});

describe('a wrong use of a reservation stops the run', () => {
  const WRONG = { ok: false, code: 'spend-reservation', sentence: POLICY_SENTENCES['spend-reservation'] };

  it('used twice', async () => {
    const { target } = await newRun();
    const reservation = reserve(target);
    expect(useReservation(target, PAID, reservation).ok).toBe(true);
    expect(await next(target)).toBe('ok');
    expect(useReservation(target, PAID, reservation)).toEqual(WRONG);
    expect(await next(target)).toBe('site-stopped');
  });

  it('used for another route, and then it is no good for its own', async () => {
    const { target } = await newRun();
    const reservation = reserve(target, PAID);
    expect(useReservation(target, BETA, reservation)).toEqual(WRONG);
    expect(await next(target)).toBe('site-stopped');
    expect(useReservation(target, PAID, reservation).ok).toBe(false);
  });

  it('used for another run: both runs stop', async () => {
    const [one, two] = [await newRun(), await newRun()];
    const reservation = reserve(one.target);
    expect(useReservation(two.target, PAID, reservation)).toEqual(WRONG);
    expect([await next(one.target), await next(two.target)]).toEqual(['site-stopped', 'site-stopped']);
  });

  it('used with a target that is not real: its own run stops', async () => {
    const { target } = await newRun();
    const reservation = reserve(target);
    expect(useReservation({ ...target }, PAID, reservation)).toEqual(WRONG);
    expect(await next(target)).toBe('site-stopped');
  });

  it.each<[string, (real: SpendReservation) => unknown]>([
    ['a spread copy', (real) => ({ ...real })],
    ['a JSON copy', (real) => JSON.parse(JSON.stringify(real))],
    ['a clone', (real) => structuredClone(real)],
    ['an object made from it', (real) => Object.create(real)],
    ['a proxy of it', (real) => new Proxy(real, {})],
    ['a hand-made one', () => Object.freeze({ kind: 'spend-reservation' })],
    ['a policy', () => ({ payees: [PAY_PAID], perSignatureCap: '1', perRunCap: '1', spentSoFar: '0', excluded: [] })],
    ['text', () => 'spend-reservation'],
    ['null', () => null],
    ['nothing', () => undefined],
  ])('%s', async (_name, make) => {
    const { target } = await newRun();
    const real = reserve(target);
    expect(useReservation(target, PAID, make(real))).toEqual(WRONG);
    expect(await next(target)).toBe('site-stopped');
    // The real one is no good either, now that the run has stopped.
    expect(codeOf(useReservation(target, PAID, real))).toBe('site-stopped');
  });
});

describe('only an open run from the gate', () => {
  it('a hand-made or copied target can reserve nothing, and has no authorisation', async () => {
    const { target } = await newRun();
    const forged: unknown[] = [
      {},
      { ...target },
      structuredClone(target),
      Object.create(target),
      null,
      undefined,
      PAID,
    ];
    for (const fake of [...forged, new Proxy(target, {})] as SiteTarget[]) {
      expect(codeOf(reserveSpend(fake, PAID, '1'))).toBe('target-not-open');
      expect(reservedSpend(fake)).toBe('0');
    }
    expect([reservedSpend(target), await next(target)]).toEqual(['0', 'ok']);
  });

  it('a reservation made before the run stopped cannot be used after it', async () => {
    const { target } = await newRun();
    const reservation = reserve(target);
    stopSite(target);
    expect(codeOf(useReservation(target, PAID, reservation))).toBe('site-stopped');
    expect(codeOf(reserveSpend(target, PAID, '1'))).toBe('site-stopped');
  });

  it('a reservation made before the authorisation ended cannot be used after it, even if the clock goes back', async () => {
    const { target, clock } = await newRun();
    const [first, second] = [reserve(target), reserve(target)];
    clock.now = EXPIRES;
    expect(codeOf(useReservation(target, PAID, first))).toBe('authorisation-expired');
    clock.now = NOW;
    expect(codeOf(useReservation(target, PAID, second))).toBe('site-stopped');
  });

  it('the limits cannot be changed through the authorisation the gate gives out', async () => {
    const { target } = await newRun({ perSignature: '1000', perRun: '1000' });
    const authorisation = authorisationOf(target);
    if ('ok' in authorisation) throw new Error(authorisation.code);
    expect(() => Object.assign(authorisation.limits, { perRun: '100000' })).toThrow(TypeError);
    expect(() => Object.assign(authorisation.routes[0] ?? {}, { payTo: PAYER })).toThrow(TypeError);
    expect(policyFor(target)).toMatchObject({ payees: [PAY_PAID], perRunCap: '1000' });
  });
});

describe('the real authorise, given the policy', () => {
  /** An unsigned plan's value, or why there is none. */
  const plan = (policy: unknown, change: Readonly<Record<string, unknown>> = {}) => {
    const r = authorise({
      requirements: {
        scheme: 'exact',
        network: 'eip155:84532',
        asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        amount: '1000',
        payTo: PAY_PAID,
        maxTimeoutSeconds: 60,
        extra: { name: 'USDC', version: '2' },
        ...change,
      },
      payer: PAYER,
      policy,
      clock: () => NOW,
      random: (n) => new Uint8Array(n).fill(1),
    });
    return r.ok ? r.plan.value : r.reason;
  };

  it('allows the reserved price, and refuses one unit more or another pay-to address', async () => {
    const { target } = await newRun();
    const policy = policyFor(target);
    expect(plan(policy)).toBe('1000');
    expect(plan(policy, { amount: '1001' })).toBe('amount-over-signature-cap');
    expect(plan(policy, { payTo: PAY_BETA })).toBe('payee-not-allowed');
  });

  it('counts what was reserved before, up to exactly the run limit', async () => {
    const { target } = await newRun({ perSignature: '1000', perRun: '2000' });
    reserve(target);
    const last = policyFor(target);
    expect([last.spentSoFar, plan(last)]).toEqual(['1000', '1000']);
    // If the two counts ever differed, authorise would still refuse.
    expect(plan({ ...last, spentSoFar: '1001' })).toBe('amount-over-run-cap');
  });
});
