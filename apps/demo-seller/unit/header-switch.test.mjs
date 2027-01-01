// Unit tests for the shared reading of the payment header (lib/read-payment-header.js) and its two
// test-only switches for the payment header check (X402-05): DEMO_LEGACY_HEADER=ignore and
// DEMO_DUPLICATE_HEADER=first. No server is started and nothing is sent: the routes' own GET functions are
// called in this process with the global fetch replaced by a fake that records each call and approves
// everything, and setTimeout is faked so that no later settle runs. The fix kit's manager is replaced by
// one that gives a made-up address and the app's own mapping, so no key and no other setting is read. The
// fake payments are made at run time from random bytes; they are not payments. These tests say nothing
// about real facilitators, buyers or settlement.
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
import {
  demoMode,
  FIRST_OF_JOINED,
  facilitatorErrorIsPaid,
  firstOfJoinedHeader,
  IGNORE_LEGACY,
  ignoreLegacyHeader,
  ignoreQueryBinding,
  serveRepeatPayment,
  serveUnpaidAfterPaid,
  settleAfterServing,
  sharedPayTo,
  signatureFormOnly,
  strictPaymentCheck,
  termsFromPayment,
  verifyReadsStatusOnly,
} from '../lib/mode.js';
import { LEGACY_HEADER, PAYMENT_HEADER, readPaymentHeader } from '../lib/read-payment-header.js';
import { REPEAT_PAYMENT_KEY } from '../lib/repeat-payment.js';
import { UNPAID_REPLAY_KEY } from '../lib/unpaid-replay.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const ORIGIN = 'http://127.0.0.1:4319';
const LOCAL = 'http://127.0.0.1:18402';

/** Every test-only switch and the one word that turns it on: the ten earlier ones, then the two new ones. */
const SWITCHES = [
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
const EARLIER = SWITCHES.slice(0, 10);

const clearSwitches = () => {
  for (const [name] of SWITCHES) vi.stubEnv(name, undefined);
  vi.stubEnv('DEMO_SIGNATURE_CHECK', undefined);
  vi.stubEnv('DEMO_PUBLIC_FACILITATOR', undefined);
  vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
  delete globalThis[PUBLIC_GATE_KEY];
  delete globalThis[UNPAID_REPLAY_KEY];
  delete globalThis[REPEAT_PAYMENT_KEY];
});

describe.each([
  { fn: ignoreLegacyHeader, variable: 'DEMO_LEGACY_HEADER', word: 'ignore', constant: IGNORE_LEGACY, other: 'first' },
  {
    fn: firstOfJoinedHeader,
    variable: 'DEMO_DUPLICATE_HEADER',
    word: 'first',
    constant: FIRST_OF_JOINED,
    other: 'ignore',
  },
])('$variable', ({ fn, variable, word, constant, other }) => {
  it.each([
    { name: 'the exact word', value: word, on: true },
    { name: 'a capital letter', value: `${word[0].toUpperCase()}${word.slice(1)}`, on: false },
    { name: 'all capitals', value: word.toUpperCase(), on: false },
    { name: 'a leading space', value: ` ${word}`, on: false },
    { name: 'a trailing space', value: `${word} `, on: false },
    { name: 'empty', value: '', on: false },
    { name: 'unset', value: undefined, on: false },
    { name: 'one', value: '1', on: false },
    { name: 'true', value: 'true', on: false },
    { name: 'on', value: 'on', on: false },
    { name: 'off', value: 'off', on: false },
    { name: 'the other switch word', value: other, on: false },
  ])('$name gives $on', ({ value, on }) => {
    expect(fn(value === undefined ? {} : { [variable]: value })).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(constant).toBe(word);
    const others = Object.fromEntries(SWITCHES.filter(([name]) => name !== variable).map(([name]) => [name, word]));
    expect(fn(others)).toBe(false);
    const only = { [variable]: word };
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
      fn === ignoreLegacyHeader ? firstOfJoinedHeader(only) : ignoreLegacyHeader(only),
      signatureFormOnly(only),
    ]).toEqual(['default', false, false, false, false, false, false, false, false, false, false, false]);
  });
});

describe('readPaymentHeader', () => {
  const headersOf = (entries) => new Headers(entries);
  const P = 'eyJ4NDAyVmVyc2lvbiI6Mn0=';

  it('reads the two header names it is about, and no other', () => {
    expect([PAYMENT_HEADER, LEGACY_HEADER]).toEqual(['payment-signature', 'x-payment']);
  });

  it.each([
    { name: 'no header', entries: [], result: { refused: false, value: null } },
    { name: 'x-payment alone', entries: [['x-payment', P]], result: { refused: false, value: null } },
    { name: 'an empty x-payment alone', entries: [['x-payment', '']], result: { refused: false, value: null } },
    { name: 'payment-signature alone', entries: [['payment-signature', P]], result: { refused: false, value: P } },
    {
      name: 'an empty payment-signature alone',
      entries: [['payment-signature', '']],
      result: { refused: false, value: '' },
    },
    {
      name: 'both names',
      entries: [
        ['payment-signature', P],
        ['x-payment', P],
      ],
      result: { refused: true },
    },
    {
      name: 'both names, x-payment empty',
      entries: [
        ['payment-signature', P],
        ['x-payment', ''],
      ],
      result: { refused: true },
    },
    {
      name: 'payment-signature twice: the joined value is passed on as it is',
      entries: [
        ['payment-signature', P],
        ['payment-signature', 'other'],
      ],
      result: { refused: false, value: `${P}, other` },
    },
  ])('by default, $name', ({ entries, result }) => {
    expect(readPaymentHeader(headersOf(entries), {})).toEqual(result);
  });

  it('DEMO_LEGACY_HEADER=ignore: both names go on with payment-signature; a joined value is still passed on as it is', () => {
    const env = { DEMO_LEGACY_HEADER: 'ignore' };
    expect(
      readPaymentHeader(
        headersOf([
          ['payment-signature', P],
          ['x-payment', 'x'],
        ]),
        env,
      ),
    ).toEqual({
      refused: false,
      value: P,
    });
    expect(
      readPaymentHeader(
        headersOf([
          ['payment-signature', P],
          ['payment-signature', 'b'],
        ]),
        env,
      ),
    ).toEqual({
      refused: false,
      value: `${P}, b`,
    });
  });

  it('DEMO_DUPLICATE_HEADER=first: the part before the first comma of a joined value; both names still refused', () => {
    const env = { DEMO_DUPLICATE_HEADER: 'first' };
    expect(
      readPaymentHeader(
        headersOf([
          ['payment-signature', P],
          ['payment-signature', 'b'],
        ]),
        env,
      ),
    ).toEqual({
      refused: false,
      value: P,
    });
    expect(
      readPaymentHeader(
        headersOf([
          ['payment-signature', 'a'],
          ['payment-signature', P],
        ]),
        env,
      ),
    ).toEqual({
      refused: false,
      value: 'a',
    });
    // A comma with no space after it is not a joined value: passed on as it is.
    expect(readPaymentHeader(headersOf([['payment-signature', 'a,b']]), env)).toEqual({ refused: false, value: 'a,b' });
    expect(readPaymentHeader(headersOf([['payment-signature', P]]), env)).toEqual({ refused: false, value: P });
    expect(
      readPaymentHeader(
        headersOf([
          ['payment-signature', P],
          ['x-payment', P],
        ]),
        env,
      ),
    ).toEqual({ refused: true });
  });

  it('every on and off of all twelve switches: only a request with both names, or a joined value with the first switch, differs from reading payment-signature', () => {
    const cases = [
      [],
      [['x-payment', P]],
      [['x-payment', '']],
      [['payment-signature', P]],
      [['payment-signature', '']],
      [['payment-signature', 'a,b']],
      [
        ['payment-signature', P],
        ['payment-signature', 'b'],
      ],
      [
        ['payment-signature', P],
        ['x-payment', P],
      ],
      [
        ['payment-signature', P],
        ['payment-signature', 'b'],
        ['x-payment', P],
      ],
    ].map(headersOf);
    let checked = 0;
    for (let bits = 0; bits < 2 ** SWITCHES.length; bits++) {
      const env = Object.fromEntries(SWITCHES.filter((_, i) => bits & (1 << i)));
      const legacyIgnored = env.DEMO_LEGACY_HEADER === 'ignore';
      const firstTaken = env.DEMO_DUPLICATE_HEADER === 'first';
      for (const headers of cases) {
        const before = headers.get('payment-signature');
        const both = before !== null && headers.get('x-payment') !== null;
        let expected = { refused: false, value: before };
        if (both && !legacyIgnored) expected = { refused: true };
        else if (firstTaken && before?.includes(', ')) expected = { refused: false, value: before.split(',')[0] };
        expect(readPaymentHeader(headers, env)).toEqual(expected);
        checked += 1;
      }
    }
    expect(checked).toBe(4096 * 9);
  });

  it('reads the switches from process.env on every call, not once', () => {
    const both = headersOf([
      ['payment-signature', P],
      ['x-payment', P],
    ]);
    const twice = headersOf([
      ['payment-signature', P],
      ['payment-signature', 'b'],
    ]);
    clearSwitches();
    expect(readPaymentHeader(both)).toEqual({ refused: true });
    expect(readPaymentHeader(twice)).toEqual({ refused: false, value: `${P}, b` });
    vi.stubEnv('DEMO_LEGACY_HEADER', 'ignore');
    vi.stubEnv('DEMO_DUPLICATE_HEADER', 'first');
    expect(readPaymentHeader(both)).toEqual({ refused: false, value: P });
    expect(readPaymentHeader(twice)).toEqual({ refused: false, value: P });
    vi.stubEnv('DEMO_LEGACY_HEADER', undefined);
    vi.stubEnv('DEMO_DUPLICATE_HEADER', undefined);
    expect(readPaymentHeader(both)).toEqual({ refused: true });
    expect(readPaymentHeader(twice)).toEqual({ refused: false, value: `${P}, b` });
  });

  it('never throws: anything that is not a usable set of headers is refused', () => {
    const throwing = {
      get() {
        throw new Error('stand-in');
      },
    };
    for (const headers of [null, undefined, {}, 7, throwing]) {
      expect(readPaymentHeader(headers, {})).toEqual({ refused: true });
    }
  });

  it('a result holds no header text other than the value it passes on', () => {
    const legacyValue = randomBytes(24).toString('base64');
    const refused = readPaymentHeader(
      headersOf([
        ['payment-signature', P],
        ['x-payment', legacyValue],
      ]),
      {},
    );
    expect(JSON.stringify(refused)).toBe('{"refused":true}');
    const passed = readPaymentHeader(
      headersOf([
        ['payment-signature', P],
        ['x-payment', legacyValue],
      ]),
      {
        DEMO_LEGACY_HEADER: 'ignore',
      },
    );
    expect(Object.keys(passed)).toEqual(['refused', 'value']);
    expect(JSON.stringify(passed).includes(legacyValue)).toBe(false);
  });
});

describe('configuredFacilitator with the two switches', () => {
  const pub = { DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR };

  it.each([
    { DEMO_LEGACY_HEADER: 'ignore' },
    { DEMO_DUPLICATE_HEADER: 'first' },
    { DEMO_LEGACY_HEADER: 'ignore', DEMO_DUPLICATE_HEADER: 'first' },
  ])('%o with the public address: public-facilitator-weakened, the fixed code only', (extra) => {
    expect(configuredFacilitator({ ...pub, ...extra })).toEqual({ ok: false, code: 'public-facilitator-weakened' });
  });

  it('near misses of the two values do not count, so the public address stays allowed', () => {
    for (const extra of [
      { DEMO_LEGACY_HEADER: 'Ignore' },
      { DEMO_LEGACY_HEADER: '1' },
      { DEMO_LEGACY_HEADER: '' },
      { DEMO_DUPLICATE_HEADER: 'First' },
      { DEMO_DUPLICATE_HEADER: '1' },
      { DEMO_DUPLICATE_HEADER: '' },
    ]) {
      expect(configuredFacilitator({ ...pub, ...extra })).toEqual({
        ok: true,
        base: PUBLIC_FACILITATOR,
        kind: 'public',
      });
    }
  });

  it('the loopback path keeps working with both switches on', () => {
    const env = { DEMO_FACILITATOR_URL: LOCAL, DEMO_LEGACY_HEADER: 'ignore', DEMO_DUPLICATE_HEADER: 'first' };
    expect(configuredFacilitator(env)).toEqual({ ok: true, base: LOCAL, kind: 'local' });
  });
});

// ---- the three routes, called in this process ----

const ROUTES = [
  { name: '/api/paid', path: '/api/paid', get: paidGet, content: 'demo-paid-content' },
  { name: '/api/beta', path: '/api/beta', get: betaGet, content: 'demo-beta-content' },
  { name: '/api/query', path: '/api/query?item=1', get: queryGet, content: 'demo-query-content-' },
];

let calls = [];
/** A fake fetch that approves and settles everything and records each call's path and payload mark. */
const approveAll = () => {
  vi.stubGlobal('fetch', async (url, init) => {
    const path = String(url).split('/').pop();
    calls.push({ path, mark: JSON.parse(init.body).paymentPayload?.payload?.mark ?? null });
    const body = path === 'verify' ? { isValid: true } : { success: true, transaction: 'stand-in-test' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
};

/** A fake payment, made at run time from random bytes, naming the route's own terms and resource. */
function paymentFor(required, mark = 'one') {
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

/** Calls the route's GET with these header entries and gives back its status, headers and body text. */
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

beforeEach(() => {
  calls = [];
});

describe('the three routes by default: only a request with both header names, or the header twice, is changed', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    setEnv({});
    approveAll();
  });

  it.each(ROUTES)('$name', async (route) => {
    const unpaid = await ask(route);
    expect(unpaid.status).toBe(402);
    const required = JSON.parse(unpaid.text);
    const payment = paymentFor(required);
    // As before: x-payment alone is never read, so it gets the very same 402.
    expect(await ask(route, [['x-payment', payment]])).toEqual(unpaid);
    // Changed: both names get the very same 402, and the facilitator is not asked.
    expect(
      await ask(route, [
        ['payment-signature', payment],
        ['x-payment', payment],
      ]),
    ).toEqual(unpaid);
    // As before: the header twice is joined, cannot be decoded, and gets the same 402 without a call.
    const other = paymentFor(required, 'two');
    expect(
      await ask(route, [
        ['payment-signature', payment],
        ['payment-signature', other],
      ]),
    ).toEqual(unpaid);
    expect(calls).toEqual([]);
    // As before: the payment alone is paid, so the refusals above were about the headers, not the payment.
    const paid = await ask(route, [['payment-signature', payment]]);
    expect(paid.status).toBe(200);
    expect(JSON.parse(paid.text).content.startsWith(route.content)).toBe(true);
    expect(typeof paid.headers['payment-response']).toBe('string');
    expect(calls).toEqual([
      { path: 'verify', mark: 'one' },
      { path: 'settle', mark: 'one' },
    ]);
  });
});

describe('the three routes with each switch: each changes only its own case', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    approveAll();
  });

  it.each(ROUTES)(
    '$name with DEMO_LEGACY_HEADER=ignore: both names are paid; the header twice is still refused',
    async (route) => {
      setEnv({ DEMO_LEGACY_HEADER: 'ignore' });
      const unpaid = await ask(route);
      const required = JSON.parse(unpaid.text);
      const twice = [
        ['payment-signature', paymentFor(required, 'one')],
        ['payment-signature', paymentFor(required, 'two')],
      ];
      expect(await ask(route, twice)).toEqual(unpaid);
      expect(calls).toEqual([]);
      const both = await ask(route, [
        ['payment-signature', paymentFor(required, 'one')],
        ['x-payment', 'anything'],
      ]);
      expect(both.status).toBe(200);
      expect(calls.map((c) => c.mark)).toEqual(['one', 'one']);
    },
  );

  it.each(ROUTES)(
    '$name with DEMO_DUPLICATE_HEADER=first: the first of the header twice is paid; both names are still refused',
    async (route) => {
      setEnv({ DEMO_DUPLICATE_HEADER: 'first' });
      const unpaid = await ask(route);
      const required = JSON.parse(unpaid.text);
      expect(
        await ask(route, [
          ['payment-signature', paymentFor(required)],
          ['x-payment', 'anything'],
        ]),
      ).toEqual(unpaid);
      // The first part is not a payment: the 402, and no call.
      expect(
        await ask(route, [
          ['payment-signature', 'not-a-payment'],
          ['payment-signature', paymentFor(required)],
        ]),
      ).toEqual(unpaid);
      expect(calls).toEqual([]);
      const twice = await ask(route, [
        ['payment-signature', paymentFor(required, 'one')],
        ['payment-signature', paymentFor(required, 'two')],
      ]);
      expect(twice.status).toBe(200);
      expect(calls.map((c) => c.mark)).toEqual(['one', 'one']);
    },
  );

  it.each(ROUTES)('$name with near misses of both words: exactly the default', async (route) => {
    for (const [legacy, duplicate] of [
      ['Ignore', 'First'],
      ['1', '1'],
      ['', ''],
    ]) {
      setEnv({ DEMO_LEGACY_HEADER: legacy, DEMO_DUPLICATE_HEADER: duplicate });
      const unpaid = await ask(route);
      const required = JSON.parse(unpaid.text);
      expect(
        await ask(route, [
          ['payment-signature', paymentFor(required)],
          ['x-payment', 'x'],
        ]),
      ).toEqual(unpaid);
      expect(
        await ask(route, [
          ['payment-signature', paymentFor(required)],
          ['payment-signature', paymentFor(required)],
        ]),
      ).toEqual(unpaid);
    }
    expect(calls).toEqual([]);
  });

  it.each(ROUTES)(
    '$name with the public setting and either switch: 503 with the fixed code, and no call',
    async (route) => {
      for (const extra of [{ DEMO_LEGACY_HEADER: 'ignore' }, { DEMO_DUPLICATE_HEADER: 'first' }]) {
        setEnv(extra);
        const required = JSON.parse((await ask(route)).text);
        vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
        vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
        const res = await ask(route, [['payment-signature', paymentFor(required)]]);
        expect([res.status, res.text, 'payment-required' in res.headers]).toEqual([
          503,
          '{"refused":"public-facilitator-weakened"}',
          false,
        ]);
      }
      expect(calls).toEqual([]);
    },
  );
});

// ---- the three routes (/api/paid, /api/beta and /api/query) in every earlier mode: no header and one header exactly as before ----

/** What one paid request with an approved payment gives in this mode, as the earlier tests pin it. */
function paidOutcome(route, env) {
  const weakened = env.DEMO_MODE === 'weakened' && route.name !== '/api/query';
  const onPaid = route.name === '/api/paid';
  const settleAfter = onPaid && env.DEMO_SETTLE_ORDER === 'after';
  const statusOnly = onPaid && env.DEMO_VERIFY_READ === 'status';
  return {
    status: 200,
    receipt: !settleAfter && !statusOnly,
    cache: weakened ? undefined : 'private, no-store',
    calls: settleAfter ? ['verify'] : ['verify', 'settle'],
  };
}

const MODES = [
  { name: 'no switch', env: {} },
  ...EARLIER.map(([name, word]) => ({ name: `${name}=${word}`, env: { [name]: word } })),
];

describe.each(MODES)('$name', ({ env }) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    setEnv(env);
    approveAll();
  });

  it.each(ROUTES)(
    '$name: no header, x-payment alone and one payment header as before; both names get the same 402 and no call',
    async (route) => {
      const unpaid = await ask(route);
      expect(unpaid.status).toBe(402);
      expect(unpaid.headers['cache-control']).toBe(
        env.DEMO_MODE === 'weakened' && route.name !== '/api/query' ? undefined : 'no-store',
      );
      const required = JSON.parse(unpaid.text);
      expect(await ask(route, [['x-payment', paymentFor(required)]])).toEqual(unpaid);
      expect(
        await ask(route, [
          ['payment-signature', paymentFor(required)],
          ['x-payment', 'x'],
        ]),
      ).toEqual(unpaid);
      expect(calls).toEqual([]);
      const paid = await ask(route, [['payment-signature', paymentFor(required)]]);
      const want = paidOutcome(route, env);
      expect({
        status: paid.status,
        receipt: typeof paid.headers['payment-response'] === 'string',
        cache: paid.headers['cache-control'],
        calls: calls.map((c) => c.path),
      }).toEqual(want);
    },
  );
});

describe('/api/paid: a request with both names comes before the one free reply and the one repeat, and uses neither', () => {
  const route = ROUTES[0];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    approveAll();
  });

  it('DEMO_UNPAID_AFTER_PAID=serve: after a paid reply, both names get the 402 and the flag stays armed for the next request with no header', async () => {
    setEnv({ DEMO_UNPAID_AFTER_PAID: 'serve' });
    const unpaid = await ask(route);
    const required = JSON.parse(unpaid.text);
    expect((await ask(route, [['payment-signature', paymentFor(required)]])).status).toBe(200);
    const before = calls.length;
    expect(
      await ask(route, [
        ['payment-signature', paymentFor(required)],
        ['x-payment', 'x'],
      ]),
    ).toEqual(unpaid);
    expect(calls.length).toBe(before);
    const free = await ask(route);
    expect([free.status, JSON.parse(free.text), free.headers['payment-response']]).toEqual([
      200,
      { content: 'demo-paid-content' },
      undefined,
    ]);
    expect(await ask(route)).toEqual(unpaid);
    expect(calls.length).toBe(before);
  });

  it('DEMO_REPEAT_PAYMENT=serve: after a paid reply, the same payment with x-payment gets the 402 and the repeat is still there for the payment alone', async () => {
    setEnv({ DEMO_REPEAT_PAYMENT: 'serve' });
    const unpaid = await ask(route);
    const payment = paymentFor(JSON.parse(unpaid.text));
    expect((await ask(route, [['payment-signature', payment]])).status).toBe(200);
    const before = calls.length;
    expect(
      await ask(route, [
        ['payment-signature', payment],
        ['x-payment', payment],
      ]),
    ).toEqual(unpaid);
    const repeat = await ask(route, [['payment-signature', payment]]);
    expect([repeat.status, repeat.headers['payment-response']]).toEqual([200, undefined]);
    expect(calls.length).toBe(before);
  });
});
