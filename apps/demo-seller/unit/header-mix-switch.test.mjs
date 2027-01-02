// Unit tests for the test-only switch DEMO_HEADER_MIX (lib/mode.js, lib/header-mix.js) for the payment
// header check (X402-05). No server is started and nothing is sent: the routes' own GET functions are
// called in this process with the global fetch replaced by a fake that approves and settles everything and
// keeps, for each call, only its path and the mark the test put in the fake payment. setTimeout is faked so
// that no later settle runs. The fix kit's manager is replaced by one that gives a made-up address and the
// app's own mapping, so no key and no other setting is read. The fake payments are made at run time from
// random bytes; they are not payments. These tests say nothing about real facilitators, buyers or
// settlement.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@dabsproof/fixkit/next', () => ({
  getPayToManager: () => ({ payToFor: () => PAY_TO, validation: { manifest: MAPPING } }),
}));

import { GET as betaGet } from '../app/api/beta/route.js';
import { GET as paidGet } from '../app/api/paid/route.js';
import { GET as queryGet } from '../app/api/query/route.js';
import { configuredFacilitator, PUBLIC_FACILITATOR, PUBLIC_GATE_KEY } from '../lib/facilitator.js';
import { decideMixed, twoPayments } from '../lib/header-mix.js';
import {
  demoMode,
  facilitatorErrorIsPaid,
  firstOfJoinedHeader,
  headerMix,
  ignoreLegacyHeader,
  ignoreQueryBinding,
  MIX_BOTH,
  MIX_SPLIT,
  serveRepeatPayment,
  serveUnpaidAfterPaid,
  settleAfterServing,
  sharedPayTo,
  signatureFormOnly,
  strictPaymentCheck,
  termsFromPayment,
  verifyReadsStatusOnly,
} from '../lib/mode.js';
import { REPEAT_PAYMENT_KEY } from '../lib/repeat-payment.js';
import { UNPAID_REPLAY_KEY } from '../lib/unpaid-replay.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const ORIGIN = 'http://127.0.0.1:4319';
const LOCAL = 'http://127.0.0.1:18402';

/** The twelve earlier test-only switches and the one word that turns each on. */
const EARLIER = [
  ['DEMO_MODE', 'weakened'],
  ['DEMO_PAYTO', 'shared'],
  ['DEMO_PAYMENT_CHECK', 'strict'],
  ['DEMO_FACILITATOR_ERROR', 'paid'],
  ['DEMO_SETTLE_ORDER', 'after'],
  ['DEMO_UNPAID_AFTER_PAID', 'serve'],
  ['DEMO_QUERY_BINDING', 'ignore'],
  ['DEMO_REPEAT_PAYMENT', 'serve'],
  ['DEMO_VERIFY_READ', 'status'],
  ['DEMO_TERMS_SOURCE', 'payment'],
  ['DEMO_LEGACY_HEADER', 'ignore'],
  ['DEMO_DUPLICATE_HEADER', 'first'],
];
const NEAR_MISSES = ['Split', 'SPLIT', 'Both', 'BOTH', ' split', 'both ', '1', '', 'true', 'on', 'ignore', 'first'];

const resetState = () => {
  delete globalThis[PUBLIC_GATE_KEY];
  delete globalThis[UNPAID_REPLAY_KEY];
  delete globalThis[REPEAT_PAYMENT_KEY];
};
const clearSwitches = () => {
  for (const [name] of EARLIER) vi.stubEnv(name, undefined);
  vi.stubEnv('DEMO_HEADER_MIX', undefined);
  vi.stubEnv('DEMO_SIGNATURE_CHECK', undefined);
  vi.stubEnv('DEMO_SETTLED_COPIES', undefined);
  vi.stubEnv('DEMO_PUBLIC_FACILITATOR', undefined);
  vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
  resetState();
});

describe('DEMO_HEADER_MIX', () => {
  it.each([
    { value: 'split', want: 'split' },
    { value: 'both', want: 'both' },
    ...NEAR_MISSES.map((value) => ({ value, want: null })),
    { value: undefined, want: null },
  ])('$value gives $want', ({ value, want }) => {
    expect(headerMix(value === undefined ? {} : { DEMO_HEADER_MIX: value })).toBe(want);
  });

  it('names the two values, and reads only its own variable', () => {
    expect([MIX_SPLIT, MIX_BOTH]).toEqual(['split', 'both']);
    expect(headerMix(Object.fromEntries(EARLIER))).toBe(null);
    for (const value of ['split', 'both']) {
      const only = { DEMO_HEADER_MIX: value };
      expect([
        demoMode(only),
        sharedPayTo(only),
        strictPaymentCheck(only),
        facilitatorErrorIsPaid(only),
        settleAfterServing(only),
        serveUnpaidAfterPaid(only),
        ignoreQueryBinding(only),
        serveRepeatPayment(only),
        verifyReadsStatusOnly(only),
        termsFromPayment(only),
        ignoreLegacyHeader(only),
        firstOfJoinedHeader(only),
        signatureFormOnly(only),
      ]).toEqual(['default', false, false, false, false, false, false, false, false, false, false, false, false]);
    }
  });

  it('every on and off of the twelve earlier switches, with DEMO_HEADER_MIX unset or a near miss: off, so /api/paid never takes the new path', () => {
    let checked = 0;
    for (let bits = 0; bits < 2 ** EARLIER.length; bits++) {
      const env = Object.fromEntries(EARLIER.filter((_, i) => bits & (1 << i)));
      for (const mix of [undefined, ...NEAR_MISSES]) {
        expect(headerMix(mix === undefined ? env : { ...env, DEMO_HEADER_MIX: mix })).toBe(null);
        checked += 1;
      }
    }
    expect(checked).toBe(4096 * (NEAR_MISSES.length + 1));
  });

  it('is not part of configuredFacilitator: the public address stays allowed there, and /api/paid refuses it itself', () => {
    for (const value of ['split', 'both']) {
      expect(configuredFacilitator({ DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR, DEMO_HEADER_MIX: value })).toEqual({
        ok: true,
        base: PUBLIC_FACILITATOR,
        kind: 'public',
      });
    }
  });
});

describe('twoPayments', () => {
  const headersOf = (entries) => new Headers(entries);
  it.each([
    { name: 'no header', entries: [], want: null },
    { name: 'x-payment alone', entries: [['x-payment', 'B']], want: null },
    { name: 'an empty x-payment alone', entries: [['x-payment', '']], want: null },
    { name: 'payment-signature alone', entries: [['payment-signature', 'A']], want: null },
    { name: 'an empty payment-signature alone', entries: [['payment-signature', '']], want: null },
    { name: 'a comma with no space', entries: [['payment-signature', 'a,b']], want: null },
    {
      name: 'payment-signature twice',
      entries: [
        ['payment-signature', 'A'],
        ['payment-signature', 'B'],
      ],
      want: { first: 'A', second: 'B' },
    },
    {
      name: 'both names',
      entries: [
        ['payment-signature', 'A'],
        ['x-payment', 'B'],
      ],
      want: { first: 'A', second: 'B' },
    },
    {
      name: 'payment-signature twice and x-payment (three payments)',
      entries: [
        ['payment-signature', 'A'],
        ['payment-signature', 'B'],
        ['x-payment', 'C'],
      ],
      want: null,
    },
    {
      name: 'payment-signature three times',
      entries: [
        ['payment-signature', 'A'],
        ['payment-signature', 'B'],
        ['payment-signature', 'C'],
      ],
      want: null,
    },
    {
      name: 'x-payment twice with payment-signature',
      entries: [
        ['payment-signature', 'A'],
        ['x-payment', 'B'],
        ['x-payment', 'C'],
      ],
      want: null,
    },
    {
      name: 'both names, x-payment empty',
      entries: [
        ['payment-signature', 'A'],
        ['x-payment', ''],
      ],
      want: null,
    },
    {
      name: 'an empty first line',
      entries: [
        ['payment-signature', ''],
        ['payment-signature', 'B'],
      ],
      want: null,
    },
  ])('$name', ({ entries, want }) => {
    expect(twoPayments(headersOf(entries))).toEqual(want);
  });

  it('never throws', () => {
    const throwing = {
      get() {
        throw new Error('stand-in');
      },
    };
    for (const headers of [null, undefined, {}, 7, throwing]) expect(twoPayments(headers)).toBe(null);
  });
});

// ---- the routes, called in this process ----

const ROUTES = [
  { name: '/api/paid', path: '/api/paid', get: paidGet },
  { name: '/api/beta', path: '/api/beta', get: betaGet },
  { name: '/api/query', path: '/api/query?item=1', get: queryGet },
];
const [PAID, BETA, QUERY] = ROUTES;

let calls = [];
/**
 * A fake fetch that approves and settles everything (or refuses the verify of the marks in noVerify) and
 * keeps each call's path, the mark of the payment it carried, and how many payments its body held.
 */
const fakeFacilitator = ({ noVerify = [] } = {}) => {
  vi.stubGlobal('fetch', async (url, init) => {
    const path = String(url).split('/').pop();
    const text = String(init.body);
    const mark = JSON.parse(text).paymentPayload?.payload?.mark ?? null;
    calls.push({ path, mark, payments: text.split('"mark":').length - 1 });
    const body =
      path === 'verify'
        ? { isValid: !noVerify.includes(mark) }
        : { success: true, transaction: 'stand-in-test', network: 'eip155:84532' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
};
const marks = () => calls.map((c) => `${c.path}:${c.mark}`);

/** A fake payment, made at run time from random bytes, naming the route's own terms and resource. */
function paymentFor(required, mark) {
  const terms = required.accepts[0];
  const authorization = {
    from: `0x${randomBytes(20).toString('hex')}`,
    to: terms.payTo,
    value: terms.amount,
    validAfter: '0',
    validBefore: String(Math.floor(Date.now() / 1000) + 600),
    nonce: `0x${randomBytes(32).toString('hex')}`,
  };
  const payload = { signature: `0x${randomBytes(65).toString('hex')}`, authorization, mark };
  const body = { x402Version: 2, resource: required.resource, accepted: terms, payload };
  return Buffer.from(JSON.stringify(body)).toString('base64');
}

async function ask(route, entries = []) {
  const res = await route.get(new Request(`${ORIGIN}${route.path}`, { headers: entries }));
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
}

const setEnv = (extra) => {
  clearSwitches();
  vi.stubEnv('DEMO_ORIGIN', ORIGIN);
  vi.stubEnv('DEMO_FACILITATOR_URL', LOCAL);
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
};

/** The two ways a request carries two payments, a and b. */
const twoShapes = (required) => [
  {
    name: 'both header names',
    entries: [
      ['payment-signature', paymentFor(required, 'a')],
      ['x-payment', paymentFor(required, 'b')],
    ],
  },
  {
    name: 'payment-signature twice',
    entries: [
      ['payment-signature', paymentFor(required, 'a')],
      ['payment-signature', paymentFor(required, 'b')],
    ],
  },
];

/** The nine header shapes of the earlier proof, with payments made for these terms. */
const nineShapes = (required) => {
  const p = (mark) => paymentFor(required, mark);
  return [
    [],
    [['x-payment', p('a')]],
    [['x-payment', '']],
    [['payment-signature', p('a')]],
    [['payment-signature', '']],
    [['payment-signature', 'a,b']],
    [
      ['payment-signature', p('a')],
      ['payment-signature', p('b')],
    ],
    [
      ['payment-signature', p('a')],
      ['x-payment', p('b')],
    ],
    [
      ['payment-signature', p('a')],
      ['payment-signature', p('b')],
      ['x-payment', p('c')],
    ],
  ];
};

beforeEach(() => {
  calls = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

describe('/api/paid with DEMO_HEADER_MIX on', () => {
  it.each(['both header names', 'payment-signature twice'])(
    'split, %s: verify a, settle b, one delivery with no receipt; each call carries one payment',
    async (shape) => {
      setEnv({ DEMO_HEADER_MIX: 'split' });
      fakeFacilitator();
      const unpaid = await ask(PAID);
      const { entries } = twoShapes(JSON.parse(unpaid.text)).find((s) => s.name === shape);
      const r = await ask(PAID, entries);
      expect([r.status, JSON.parse(r.text), r.headers['payment-response']]).toEqual([
        200,
        { content: 'demo-paid-content' },
        undefined,
      ]);
      expect(r.headers['cache-control']).toBe('private, no-store');
      expect(marks()).toEqual(['verify:a', 'settle:b']);
      expect(calls.every((c) => c.payments === 1)).toBe(true);
    },
  );

  it.each(['both header names', 'payment-signature twice'])(
    'both, %s: verify a and b, settle a and b, one delivery with no receipt; each call carries one payment',
    async (shape) => {
      setEnv({ DEMO_HEADER_MIX: 'both' });
      fakeFacilitator();
      const unpaid = await ask(PAID);
      const { entries } = twoShapes(JSON.parse(unpaid.text)).find((s) => s.name === shape);
      const r = await ask(PAID, entries);
      expect([r.status, JSON.parse(r.text), r.headers['payment-response']]).toEqual([
        200,
        { content: 'demo-paid-content' },
        undefined,
      ]);
      expect(marks()).toEqual(['verify:a', 'verify:b', 'settle:a', 'settle:b']);
      expect(calls.every((c) => c.payments === 1)).toBe(true);
    },
  );

  it('split: a first payment that does not verify gets the usual 402, and nothing is settled', async () => {
    setEnv({ DEMO_HEADER_MIX: 'split' });
    fakeFacilitator({ noVerify: ['a'] });
    const unpaid = await ask(PAID);
    const [shape] = twoShapes(JSON.parse(unpaid.text));
    expect(await ask(PAID, shape.entries)).toEqual(unpaid);
    expect(marks()).toEqual(['verify:a']);
  });

  it('both: a second payment that does not verify gets the usual 402, and nothing is settled', async () => {
    setEnv({ DEMO_HEADER_MIX: 'both' });
    fakeFacilitator({ noVerify: ['b'] });
    const unpaid = await ask(PAID);
    const [shape] = twoShapes(JSON.parse(unpaid.text));
    expect(await ask(PAID, shape.entries)).toEqual(unpaid);
    expect(marks()).toEqual(['verify:a', 'verify:b']);
  });

  it.each(['split', 'both'])(
    '%s: one payment, no payment, and three payments go the usual way (paid, 402, 402 with no call)',
    async (mix) => {
      setEnv({ DEMO_HEADER_MIX: mix });
      fakeFacilitator();
      const unpaid = await ask(PAID);
      const required = JSON.parse(unpaid.text);
      expect(await ask(PAID)).toEqual(unpaid);
      expect(
        await ask(PAID, [
          ['payment-signature', paymentFor(required, 'a')],
          ['payment-signature', paymentFor(required, 'b')],
          ['x-payment', paymentFor(required, 'c')],
        ]),
      ).toEqual(unpaid);
      expect(calls).toEqual([]);
      const one = await ask(PAID, [['payment-signature', paymentFor(required, 'a')]]);
      expect([one.status, typeof one.headers['payment-response']]).toEqual([200, 'string']);
      expect(marks()).toEqual(['verify:a', 'settle:a']);
    },
  );

  it.each(['split', 'both'])(
    '%s with the public setting: 503 with the fixed code and no call, for one payment and for two',
    async (mix) => {
      setEnv({ DEMO_HEADER_MIX: mix });
      fakeFacilitator();
      const required = JSON.parse((await ask(PAID)).text);
      vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
      vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
      for (const entries of [
        [['payment-signature', paymentFor(required, 'a')]],
        ...twoShapes(required).map((s) => s.entries),
      ]) {
        const r = await ask(PAID, entries);
        expect([r.status, r.text, 'payment-required' in r.headers]).toEqual([
          503,
          '{"refused":"public-facilitator-weakened"}',
          false,
        ]);
      }
      expect(calls).toEqual([]);
    },
  );

  it('the switch is read per request: on, off, on', async () => {
    fakeFacilitator();
    setEnv({ DEMO_HEADER_MIX: 'split' });
    const unpaid = await ask(PAID);
    const required = JSON.parse(unpaid.text);
    expect((await ask(PAID, twoShapes(required)[0].entries)).status).toBe(200);
    vi.stubEnv('DEMO_HEADER_MIX', undefined);
    expect(await ask(PAID, twoShapes(required)[0].entries)).toEqual(unpaid);
    vi.stubEnv('DEMO_HEADER_MIX', 'both');
    expect((await ask(PAID, twoShapes(required)[1].entries)).status).toBe(200);
    expect(marks()).toEqual(['verify:a', 'settle:b', 'verify:a', 'verify:b', 'settle:a', 'settle:b']);
  });

  it('with the other switches on, two payments take only this path; the cache header still follows DEMO_MODE', async () => {
    setEnv({
      DEMO_HEADER_MIX: 'split',
      DEMO_MODE: 'weakened',
      DEMO_LEGACY_HEADER: 'ignore',
      DEMO_DUPLICATE_HEADER: 'first',
      DEMO_SETTLE_ORDER: 'after',
      DEMO_VERIFY_READ: 'status',
      DEMO_UNPAID_AFTER_PAID: 'serve',
    });
    fakeFacilitator();
    const unpaid = await ask(PAID);
    const required = JSON.parse(unpaid.text);
    const r = await ask(PAID, twoShapes(required)[1].entries);
    expect([r.status, r.headers['payment-response'], r.headers['cache-control']]).toEqual([200, undefined, undefined]);
    expect(marks()).toEqual(['verify:a', 'settle:b']);
    // Nothing was armed: the next request with no payment gets the 402.
    expect(await ask(PAID)).toEqual(unpaid);
  });

  it('the reply holds nothing from either payment', async () => {
    setEnv({ DEMO_HEADER_MIX: 'both' });
    fakeFacilitator();
    const required = JSON.parse((await ask(PAID)).text);
    const [shape] = twoShapes(required);
    const r = await ask(PAID, shape.entries);
    const all = JSON.stringify(r);
    for (const [, value] of shape.entries) expect(all.includes(value)).toBe(false);
  });
});

describe('decideMixed', () => {
  it('any other mix, or bad input, is not paid and sends nothing', async () => {
    fakeFacilitator();
    const base = { requirement: {}, facilitatorOrigin: LOCAL, fetch: globalThis.fetch };
    expect(await decideMixed({ ...base, mix: 'Split', two: { first: 'a', second: 'b' } })).toEqual({ paid: false });
    expect(await decideMixed({ ...base, mix: 'split', two: null })).toEqual({ paid: false });
    expect(await decideMixed(undefined)).toEqual({ paid: false });
    expect(calls).toEqual([]);
  });
});

// ---- off, and the other routes: as before ----

/** Each shape's reply and calls under env, with the shared state reset first. */
async function runShapes(route, env, shapes) {
  const out = [];
  for (const entries of shapes) {
    resetState();
    setEnv(env);
    calls = [];
    const r = await ask(route, entries);
    out.push({ ...r, calls: marks() });
  }
  return out;
}

describe('with DEMO_HEADER_MIX off, or on another route, nothing changes', () => {
  const MODES = [{}, ...EARLIER.map(([name, word]) => ({ [name]: word }))];

  it('/api/paid: each near miss gives the same replies and calls as unset, in every single earlier mode, for the nine shapes', async () => {
    fakeFacilitator();
    setEnv({});
    const shapes = nineShapes(JSON.parse((await ask(PAID)).text));
    for (const mode of MODES) {
      // DEMO_PAYTO changes /api/paid's terms only through the mapping, which this test fixes.
      const want = await runShapes(PAID, mode, shapes);
      for (const miss of ['Split', 'Both', '1', '']) {
        expect(
          await runShapes(PAID, { ...mode, DEMO_HEADER_MIX: miss }, shapes),
          `${JSON.stringify(mode)} ${miss}`,
        ).toEqual(want);
      }
    }
  });

  it.each([BETA, QUERY])(
    '$name: split and both give the same replies and calls as unset, in every single earlier mode, for the nine shapes',
    async (route) => {
      fakeFacilitator();
      setEnv({});
      const shapes = nineShapes(JSON.parse((await ask(route)).text));
      for (const mode of MODES) {
        const want = await runShapes(route, mode, shapes);
        for (const mix of ['split', 'both']) {
          expect(
            await runShapes(route, { ...mode, DEMO_HEADER_MIX: mix }, shapes),
            `${JSON.stringify(mode)} ${mix}`,
          ).toEqual(want);
        }
      }
    },
  );

  it.each([BETA, QUERY])('$name: with the public setting, split and both change nothing', async (route) => {
    fakeFacilitator();
    setEnv({});
    const shapes = nineShapes(JSON.parse((await ask(route)).text));
    const pub = { DEMO_FACILITATOR_URL: undefined, DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR };
    const want = await runShapes(route, pub, shapes);
    for (const mix of ['split', 'both']) {
      expect(await runShapes(route, { ...pub, DEMO_HEADER_MIX: mix }, shapes)).toEqual(want);
    }
  });
});
