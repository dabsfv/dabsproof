// Unit tests for the test-only switch DEMO_SIGNATURE_CHECK=form (lib/mode.js, lib/signature-form.js and
// decideOnForm in lib/paid.js) for the bad-payment check (X402-09). No server is started and nothing is
// sent: lib/paid.js gets its own fake fetch, and the routes' own GET functions are called in this process
// with the global fetch replaced by a fake that keeps each call. setTimeout is faked there so that no later
// settle runs. The fix kit's start-up and manager are replaced by fakes, so no key and no other setting is
// read. The signatures are made at run time from random bytes with no key (formSignature); they are not
// payments. These tests say nothing about real facilitators, buyers or settlement.
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registered = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@dabsproof/fixkit/next', () => ({
  getPayToManager: () => ({ payToFor: () => PAY_TO, validation: { manifest: MAPPING } }),
  registerPayTo: () => {
    registered.calls += 1;
  },
}));

import { GET as betaGet } from '../app/api/beta/route.js';
import { GET as paidGet } from '../app/api/paid/route.js';
import { GET as queryGet } from '../app/api/query/route.js';
import { formSignature, isCurveX } from '../e2e/helpers.mjs';
import { register } from '../instrumentation.js';
import { configuredFacilitator, PUBLIC_FACILITATOR, PUBLIC_GATE_KEY } from '../lib/facilitator.js';
import {
  demoMode,
  FORM_ONLY,
  facilitatorErrorIsPaid,
  firstOfJoinedHeader,
  headerMix,
  ignoreLegacyHeader,
  ignoreQueryBinding,
  SIGNATURE_FORM_CONFLICT,
  serveRepeatPayment,
  serveSettledCopies,
  serveUnpaidAfterPaid,
  settleAfterServing,
  sharedPayTo,
  signatureFormConflict,
  signatureFormOnly,
  strictPaymentCheck,
  termsFromPayment,
  verifyReadsStatusOnly,
} from '../lib/mode.js';
import { decideOnForm, PAID_ON_FORM } from '../lib/paid.js';
import { REPEAT_PAYMENT_KEY } from '../lib/repeat-payment.js';
import { SETTLED_COPIES_KEY } from '../lib/settled-copies.js';
import { CURVE_ORDER, hasSignatureForm } from '../lib/signature-form.js';
import { UNPAID_REPLAY_KEY } from '../lib/unpaid-replay.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const ORIGIN = 'http://127.0.0.1:4319';
const LOCAL = 'http://127.0.0.1:18402';
const ON = { DEMO_SIGNATURE_CHECK: 'form' };
const NEAR_MISSES = ['Form', 'FORM', ' form', 'form ', '', '1', 'true', 'on', 'off', 'status'];

/** Every other test-only switch, the words that turn it on, and whether this one is refused with it. */
const OTHERS = [
  ['DEMO_MODE', 'weakened', false],
  ['DEMO_PAYTO', 'shared', false],
  ['DEMO_PAYMENT_CHECK', 'strict', false],
  ['DEMO_FACILITATOR_ERROR', 'paid', false],
  ['DEMO_QUERY_BINDING', 'ignore', false],
  ['DEMO_LEGACY_HEADER', 'ignore', false],
  ['DEMO_DUPLICATE_HEADER', 'first', false],
  ['DEMO_SETTLE_ORDER', 'after', true],
  ['DEMO_UNPAID_AFTER_PAID', 'serve', true],
  ['DEMO_REPEAT_PAYMENT', 'serve', true],
  ['DEMO_VERIFY_READ', 'status', true],
  ['DEMO_TERMS_SOURCE', 'payment', true],
  ['DEMO_HEADER_MIX', 'split', true],
  ['DEMO_HEADER_MIX', 'both', true],
  ['DEMO_SETTLED_COPIES', 'serve', true],
].map(([name, word, refused]) => ({ name, word, refused, env: { [name]: word } }));
const ALLOWED = OTHERS.filter((o) => !o.refused);
const REFUSED = OTHERS.filter((o) => o.refused);

const clearSwitches = () => {
  for (const { name } of OTHERS) vi.stubEnv(name, undefined);
  for (const name of [
    'DEMO_SIGNATURE_CHECK',
    'DEMO_PUBLIC_FACILITATOR',
    'DEMO_FACILITATOR_URL',
    'DEMO_SKIP_REGISTER',
    'DEMO_MAPPING',
  ]) {
    vi.stubEnv(name, undefined);
  }
};
const resetState = () => {
  for (const key of [PUBLIC_GATE_KEY, UNPAID_REPLAY_KEY, REPEAT_PAYMENT_KEY, SETTLED_COPIES_KEY])
    delete globalThis[key];
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
  resetState();
});

describe('DEMO_SIGNATURE_CHECK', () => {
  it.each([
    { value: 'form', on: true },
    { value: undefined, on: false },
    ...NEAR_MISSES.map((value) => ({ value, on: false })),
  ])('"$value" gives $on', ({ value, on }) => {
    expect(signatureFormOnly(value === undefined ? {} : { DEMO_SIGNATURE_CHECK: value })).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(FORM_ONLY).toBe('form');
    expect(signatureFormOnly(Object.assign({}, ...OTHERS.map((o) => ({ [o.name]: 'form' }))))).toBe(false);
    expect([
      demoMode(ON),
      sharedPayTo(ON),
      strictPaymentCheck(ON),
      facilitatorErrorIsPaid(ON),
      settleAfterServing(ON),
      serveUnpaidAfterPaid(ON),
      ignoreQueryBinding(ON),
      serveRepeatPayment(ON),
      verifyReadsStatusOnly(ON),
      termsFromPayment(ON),
      ignoreLegacyHeader(ON),
      firstOfJoinedHeader(ON),
      serveSettledCopies(ON),
      headerMix(ON),
    ]).toEqual(['default', ...Array(12).fill(false), null]);
  });
});

describe('the combinations', () => {
  it.each(OTHERS)('with $name=$word: refused $refused', ({ env, refused }) => {
    expect(signatureFormConflict({ ...ON, ...env })).toBe(refused);
    // Without this switch, or with a near miss of it, no combination is refused.
    expect(signatureFormConflict(env)).toBe(false);
    for (const value of NEAR_MISSES) expect(signatureFormConflict({ ...env, DEMO_SIGNATURE_CHECK: value })).toBe(false);
  });

  it('alone, with every allowed switch at once, and with near misses of the refused words: not refused', () => {
    expect(signatureFormConflict(ON)).toBe(false);
    expect(signatureFormConflict(Object.assign({}, ON, ...ALLOWED.map((o) => o.env)))).toBe(false);
    for (const { name, word } of REFUSED) {
      for (const miss of [word.toUpperCase(), ` ${word}`, '', '1']) {
        expect(signatureFormConflict({ ...ON, [name]: miss }), `${name} ${miss}`).toBe(false);
      }
    }
  });

  it('every test-only switch lib/mode.js reads is in the list', () => {
    const source = readFileSync(new URL('../lib/mode.js', import.meta.url), 'utf8');
    const read = new Set([...source.matchAll(/env\?\.(DEMO_[A-Z_]+)/g)].map((m) => m[1]));
    expect([...read].sort()).toEqual([...new Set(OTHERS.map((o) => o.name)), 'DEMO_SIGNATURE_CHECK'].sort());
  });
});

describe('register() at start-up', () => {
  const start = (env) => {
    clearSwitches();
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    registered.calls = 0;
    return register();
  };

  // process.exit is replaced in every test here by one that throws, so that nothing runs after it, as with the
  // real one; the end-to-end test shows that the real server does stop.
  let exit;
  let printed;
  beforeEach(() => {
    exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('stand-in-exit');
    });
    printed = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(REFUSED)(
    'with $name=$word: prints the fixed code only and exits with 1, before the mapping is read',
    async ({ env }) => {
      for (const skip of [{}, { DEMO_SKIP_REGISTER: '1' }]) {
        exit.mockClear();
        printed.mockClear();
        await expect(start({ ...ON, ...env, ...skip })).rejects.toThrow('stand-in-exit');
        expect(exit.mock.calls).toEqual([[1]]);
        expect(printed.mock.calls).toEqual([['signature-check-combination']]);
        expect(registered.calls).toBe(0);
      }
      expect(SIGNATURE_FORM_CONFLICT).toBe('signature-check-combination');
    },
  );

  it.each([{ name: 'alone', env: {} }, ...ALLOWED])('with $name: goes on as before', async ({ env }) => {
    await start({ ...ON, ...env });
    expect(registered.calls).toBe(1);
    expect(exit).not.toHaveBeenCalled();
  });

  it('with the switch off: every other switch goes on as before, and DEMO_SKIP_REGISTER=1 still skips', async () => {
    for (const { env } of [{ env: {} }, ...OTHERS]) {
      await start(env);
      expect(registered.calls).toBe(1);
      await start({ ...env, DEMO_SKIP_REGISTER: '1' });
      expect(registered.calls).toBe(0);
    }
    expect(exit).not.toHaveBeenCalled();
    expect(printed).not.toHaveBeenCalled();
  });
});

describe('hasSignatureForm', () => {
  const hex32 = (n) => n.toString(16).padStart(64, '0');
  const bytesOf = (n) => Buffer.from(hex32(n), 'hex');
  const last = (v) => v.toString(16).padStart(2, '0');
  const sig = (r, s, v) => `0x${hex32(r)}${hex32(s)}${last(v)}`;
  /** The first x-coordinate of a curve point at or after n. */
  const curveXFrom = (n) => {
    let x = n;
    while (!isCurveX(bytesOf(x))) x += 1n;
    return x;
  };
  const offCurveFrom = (n) => {
    let x = n;
    while (isCurveX(bytesOf(x))) x += 1n;
    return x;
  };
  const R = curveXFrom(1n);
  const S = 1n;

  it('the order is the curve order: the key one below it is accepted, and the order itself is not', () => {
    const set = (n) => () => createECDH('secp256k1').setPrivateKey(bytesOf(n));
    expect(set(CURVE_ORDER - 1n)).not.toThrow();
    expect(set(CURVE_ORDER)).toThrow();
  });

  it('bytes made to the form pass, with 27 and 28, in either letter case', () => {
    for (let i = 0; i < 200; i++) {
      const signature = formSignature(i % 2 === 0 ? 27 : 28);
      expect(hasSignatureForm(signature)).toBe(true);
      expect(hasSignatureForm(`0x${signature.slice(2).toUpperCase()}`)).toBe(true);
    }
  });

  it("r: agrees with evm's own curve code for random values, and both answers come up", () => {
    const seen = { true: 0, false: 0 };
    for (let i = 0; i < 300; i++) {
      const r = randomBytes(32);
      r[0] &= 0x7f;
      const want = isCurveX(r);
      expect(hasSignatureForm(`0x${r.toString('hex')}${hex32(S)}1b`)).toBe(want);
      seen[want] += 1;
    }
    expect(seen.true > 0 && seen.false > 0).toBe(true);
  });

  it.each([
    { name: 'r on the curve', r: R, s: S, v: 27, ok: true },
    { name: 'r zero', r: 0n, s: S, v: 27, ok: false },
    { name: 'r off the curve', r: offCurveFrom(1n), s: S, v: 27, ok: false },
    { name: 'r on the curve, but not below the order', r: curveXFrom(CURVE_ORDER), s: S, v: 27, ok: false },
    { name: 'r the largest 32 bytes', r: 2n ** 256n - 1n, s: S, v: 27, ok: false },
    { name: 's zero', r: R, s: 0n, v: 27, ok: false },
    { name: 's half the order', r: R, s: CURVE_ORDER / 2n, v: 27, ok: true },
    { name: 's one over half the order', r: R, s: CURVE_ORDER / 2n + 1n, v: 27, ok: false },
    { name: 's the order less one', r: R, s: CURVE_ORDER - 1n, v: 27, ok: false },
    { name: 'last byte 28', r: R, s: S, v: 28, ok: true },
    ...[0, 1, 26, 29, 255].map((v) => ({ name: `last byte ${v}`, r: R, s: S, v, ok: false })),
  ])('$name: $ok', ({ r, s, v, ok }) => {
    expect(hasSignatureForm(sig(r, s, v))).toBe(ok);
  });

  it('another length, no 0x, other letters, or another type: false, and it never throws', () => {
    const good = sig(R, S, 27);
    expect(hasSignatureForm(good)).toBe(true);
    for (const bad of [
      good.slice(2),
      `0X${good.slice(2)}`,
      good.slice(0, -2),
      `${good}00`,
      `${good}\n`,
      ` ${good}`,
      `${good.slice(0, -2)}zz`,
      '',
      '0x',
      undefined,
      null,
      27,
      {},
      [good],
      new String(good),
    ]) {
      expect(hasSignatureForm(bad)).toBe(false);
    }
  });
});

const requirement = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: `0x${'1'.repeat(40)}`,
  amount: '1000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: {},
};
const headerOf = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
/** A fake payment for these terms, with no key behind it. change edits the payload before it is encoded. */
function payloadFor(terms, { signature = formSignature(), mark, change = () => {} } = {}) {
  const authorization = {
    from: `0x${randomBytes(20).toString('hex')}`,
    to: terms.payTo,
    value: terms.amount,
    validAfter: '0',
    validBefore: '4102444800',
    nonce: `0x${randomBytes(32).toString('hex')}`,
  };
  const payload = { x402Version: 2, accepted: { ...terms }, payload: { signature, authorization, mark } };
  change(payload);
  return payload;
}
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SETTLED = { success: true, transaction: 'stand-in-test', network: 'eip155:84532' };

describe('lib/paid.js decideOnForm', () => {
  const recorded = (reply) => {
    const calls = [];
    const fn = async (url, init) => {
      calls.push({ url, body: init.body });
      return reply(init);
    };
    return { fn, calls };
  };
  const decide = (payload, fetch, extra = {}) =>
    decideOnForm({ headerValue: headerOf(payload), requirement, facilitatorOrigin: LOCAL, fetch, ...extra });

  it("asks settle once, never verify, with the route's own terms and not the payment's", async () => {
    // The parts of the accepted entry that the comparison does not read differ from the route's.
    const payload = payloadFor(requirement, {
      change: (p) => {
        p.accepted.amount = '1';
        p.accepted.payTo = `0x${'9'.repeat(40)}`;
      },
    });
    const f = recorded(() => json(SETTLED));
    const { success: _, ...settled } = SETTLED;
    expect(await decide(payload, f.fn)).toEqual({ paid: true, reason: 'paid', settled });
    expect(f.calls).toEqual([
      {
        url: `${LOCAL}/settle`,
        body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: requirement }),
      },
    ]);
  });

  it.each([
    { name: 'success false', reply: () => json({ success: false }) },
    { name: 'success true with no transaction', reply: () => json({ success: true }) },
    { name: 'success as text', reply: () => json({ ...SETTLED, success: 'true' }) },
    { name: 'not JSON', reply: () => new Response('not json') },
    { name: 'a 500', reply: () => json({}, 500) },
    {
      name: 'a thrown error',
      reply: () => {
        throw new Error('stand-in');
      },
    },
    {
      name: 'no answer in time',
      extra: { settleTimeoutMs: 1 },
      reply: ({ signal }) =>
        new Promise((_, reject) => {
          if (signal.aborted) reject(new Error('stand-in'));
          signal.addEventListener('abort', () => reject(new Error('stand-in')));
        }),
    },
  ])('settle answers $name: paid on form, with nothing for a receipt', async ({ reply, extra }) => {
    const f = recorded(reply);
    expect(await decide(payloadFor(requirement), f.fn, extra)).toEqual({ paid: true, reason: PAID_ON_FORM });
    expect(f.calls.length).toBe(1);
  });

  const set = (path, value) => (p) => {
    const at = path.slice(0, -1).reduce((o, k) => o[k], p);
    at[path.at(-1)] = value;
  };
  it.each([
    { name: 'another amount', change: set(['payload', 'authorization', 'value'], '999'), reason: 'terms-mismatch' },
    { name: 'another payee', change: set(['payload', 'authorization', 'to'], LOCAL), reason: 'terms-mismatch' },
    { name: 'another network', change: set(['accepted', 'network'], 'eip155:1'), reason: 'terms-mismatch' },
    { name: 'another asset', change: set(['accepted', 'asset'], PAY_TO), reason: 'terms-mismatch' },
    { name: 'no accepted entry', change: set(['accepted'], undefined), reason: 'terms-mismatch' },
    { name: 'no payload', change: set(['payload'], undefined), reason: 'terms-mismatch' },
    { name: 'no signature', change: set(['payload', 'signature'], undefined), reason: 'signature-form' },
    { name: 'a last byte of 5', change: set(['payload', 'signature'], formSignature(5)), reason: 'signature-form' },
  ])('$name: unpaid, and nothing is sent', async ({ change, reason }) => {
    const f = recorded(() => json(SETTLED));
    expect(await decide(payloadFor(requirement, { change }), f.fn)).toEqual({ paid: false, reason });
    expect(f.calls).toEqual([]);
  });

  it('a header that cannot be read, no fetch, and any address but the local kind: unpaid, and nothing is sent', async () => {
    const f = recorded(() => json(SETTLED));
    const payload = payloadFor(requirement);
    expect(await decide(payload, f.fn, { headerValue: 'not base64!' })).toEqual({
      paid: false,
      reason: 'header-not-base64-json',
    });
    expect((await decide(payload, undefined)).reason).toBe('facilitator-missing');
    for (const facilitatorOrigin of ['http://localhost:18402', 'http://192.0.2.1:18402', 'https://127.0.0.1:1', '']) {
      expect((await decide(payload, f.fn, { facilitatorOrigin })).reason).toBe('facilitator-missing');
    }
    expect(await decide(payload, f.fn, { facilitatorOrigin: PUBLIC_FACILITATOR })).toEqual({
      paid: false,
      reason: 'public-facilitator-weakened',
    });
    expect(f.calls).toEqual([]);
  });
});

describe('configuredFacilitator with the switch', () => {
  const pub = { DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR };

  it('refused with the public address; a near miss is not; the loopback path keeps working', () => {
    expect(configuredFacilitator({ ...pub, ...ON })).toEqual({ ok: false, code: 'public-facilitator-weakened' });
    for (const value of NEAR_MISSES) {
      expect(configuredFacilitator({ ...pub, DEMO_SIGNATURE_CHECK: value })).toEqual({
        ok: true,
        base: PUBLIC_FACILITATOR,
        kind: 'public',
      });
    }
    expect(configuredFacilitator({ DEMO_FACILITATOR_URL: LOCAL, ...ON })).toEqual({
      ok: true,
      base: LOCAL,
      kind: 'local',
    });
  });
});

// ---- the routes, called in this process ----

const PAID = { name: '/api/paid', path: '/api/paid', get: paidGet };
const BETA = { name: '/api/beta', path: '/api/beta', get: betaGet };
const QUERY = { name: '/api/query', path: '/api/query?item=1', get: queryGet };

let calls = [];
/** A fake fetch that settles everything but a payment marked refuse, and verifies nothing so marked. */
const fakeFacilitator = () => {
  vi.stubGlobal('fetch', async (url, init) => {
    const path = String(url).split('/').pop();
    const mark = JSON.parse(init.body).paymentPayload?.payload?.mark ?? null;
    calls.push(`${path}:${mark}`);
    const ok = mark !== 'refuse';
    if (path === 'verify') return json({ isValid: ok });
    return json(ok ? SETTLED : { success: false });
  });
};
const setEnv = (extra) => {
  clearSwitches();
  vi.stubEnv('DEMO_ORIGIN', ORIGIN);
  vi.stubEnv('DEMO_FACILITATOR_URL', LOCAL);
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
};
async function ask(route, entries = []) {
  const res = await route.get(new Request(`${ORIGIN}${route.path}`, { headers: entries }));
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
}
/** A payment for a route's own 402, naming its resource as well. */
const paymentFor = (required, options) =>
  headerOf({ ...payloadFor(required.accepts[0], options), resource: required.resource });
const CONTENT = '{"content":"demo-paid-content"}';

describe('the routes', () => {
  beforeEach(() => {
    calls = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeFacilitator();
  });

  it('/api/paid, on: served with no receipt when settle refused, with one when it settled, 402 when badly formed', async () => {
    setEnv(ON);
    const unpaid = await ask(PAID);
    expect(unpaid.status).toBe(402);
    const required = JSON.parse(unpaid.text);
    const pay = (options) => ask(PAID, [['payment-signature', paymentFor(required, options)]]);

    const refused = await pay({ mark: 'refuse' });
    expect([refused.status, refused.text, refused.headers['cache-control']]).toEqual([
      200,
      CONTENT,
      'private, no-store',
    ]);
    expect(refused.headers['payment-response']).toBeUndefined();
    const settled = await pay({ mark: 'ok' });
    expect([settled.status, settled.text]).toEqual([200, CONTENT]);
    expect(JSON.parse(atob(settled.headers['payment-response']))).toEqual(SETTLED);
    expect(calls).toEqual(['settle:refuse', 'settle:ok']);

    expect(await pay({ signature: formSignature(0) })).toEqual(unpaid);
    expect(calls.length).toBe(2);
  });

  it('the switch is read per request: on, off, on', async () => {
    setEnv(ON);
    const unpaid = await ask(PAID);
    const entries = [['payment-signature', paymentFor(JSON.parse(unpaid.text), { mark: 'refuse' })]];
    expect((await ask(PAID, entries)).status).toBe(200);
    vi.stubEnv('DEMO_SIGNATURE_CHECK', undefined);
    expect(await ask(PAID, entries)).toEqual(unpaid);
    vi.stubEnv('DEMO_SIGNATURE_CHECK', 'form');
    expect((await ask(PAID, entries)).status).toBe(200);
    expect(calls).toEqual(['settle:refuse', 'verify:refuse', 'settle:refuse']);
  });

  it('the reply holds nothing from the payment', async () => {
    setEnv(ON);
    const required = JSON.parse((await ask(PAID)).text);
    for (const mark of ['ok', 'refuse']) {
      const payload = payloadFor(required.accepts[0], { mark });
      const all = JSON.stringify(await ask(PAID, [['payment-signature', headerOf(payload)]]));
      const { signature, authorization } = payload.payload;
      for (const value of [headerOf(payload), signature, authorization.nonce, authorization.from]) {
        expect(all.includes(value)).toBe(false);
      }
    }
  });

  it.each(ALLOWED)('/api/paid with $name=$word: the same calls, and the reply as listed in lib/mode.js', async (o) => {
    setEnv({ ...ON, ...o.env });
    const unpaid = await ask(PAID);
    const payment = paymentFor(JSON.parse(unpaid.text), { mark: 'refuse' });
    const r = await ask(PAID, [['payment-signature', payment]]);
    expect([r.status, r.text, r.headers['payment-response']]).toEqual([200, CONTENT, undefined]);
    expect(r.headers['cache-control']).toBe(o.name === 'DEMO_MODE' ? undefined : 'private, no-store');
    expect(calls).toEqual(['settle:refuse']);
    // The other switch never turns a badly formed signature into a paid one.
    const bad = paymentFor(JSON.parse(unpaid.text), { mark: 'refuse', signature: formSignature(5) });
    expect(await ask(PAID, [['payment-signature', bad]])).toEqual(unpaid);
    expect(calls.length).toBe(1);
  });

  it('/api/paid with the two header switches: each picks the payment to read, and that one is judged on form', async () => {
    setEnv({ ...ON, DEMO_LEGACY_HEADER: 'ignore' });
    const required = JSON.parse((await ask(PAID)).text);
    const one = paymentFor(required, { mark: 'one' });
    const bad = paymentFor(required, { mark: 'bad', signature: formSignature(5) });
    const named = (a, b, second) => [
      ['payment-signature', a],
      [second, b],
    ];
    expect((await ask(PAID, named(one, bad, 'x-payment'))).status).toBe(200);
    expect((await ask(PAID, named(bad, one, 'x-payment'))).status).toBe(402);
    setEnv({ ...ON, DEMO_DUPLICATE_HEADER: 'first' });
    expect((await ask(PAID, named(one, bad, 'payment-signature'))).status).toBe(200);
    expect((await ask(PAID, named(bad, one, 'payment-signature'))).status).toBe(402);
    expect(calls).toEqual(['settle:one', 'settle:one']);
  });

  it.each(REFUSED)('/api/paid with $name=$word: 503 with the fixed code, paid or not, and no call', async ({ env }) => {
    setEnv({});
    const required = JSON.parse((await ask(PAID)).text);
    setEnv({ ...ON, ...env });
    const p = paymentFor(required);
    for (const entries of [
      [],
      [['payment-signature', p]],
      [
        ['payment-signature', p],
        ['x-payment', p],
      ],
    ]) {
      const r = await ask(PAID, entries);
      expect([r.status, r.text, 'payment-required' in r.headers]).toEqual([
        503,
        '{"refused":"signature-check-combination"}',
        false,
      ]);
    }
    expect(calls).toEqual([]);
  });

  it('/api/paid with the public setting: 503 with the fixed code, and no call', async () => {
    setEnv(ON);
    const required = JSON.parse((await ask(PAID)).text);
    vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
    vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
    const r = await ask(PAID, [['payment-signature', paymentFor(required)]]);
    expect([r.status, r.text, 'payment-required' in r.headers]).toEqual([
      503,
      '{"refused":"public-facilitator-weakened"}',
      false,
    ]);
    expect(calls).toEqual([]);
  });

  /** Each request's reply and calls under env, with the shared state reset before each. */
  const runAll = async (route, env, requests) => {
    const out = [];
    for (const entries of requests) {
      resetState();
      setEnv(env);
      calls = [];
      out.push({ ...(await ask(route, entries)), calls });
    }
    return out;
  };
  const requestsFor = (required) => {
    const p = (options) => paymentFor(required, options);
    return [
      [],
      [['payment-signature', p({ mark: 'ok' })]],
      [['payment-signature', p({ mark: 'refuse' })]],
      [['payment-signature', p({ mark: 'ok', signature: formSignature(5) })]],
      [
        ['payment-signature', p({ mark: 'ok' })],
        ['x-payment', p({ mark: 'b' })],
      ],
    ];
  };

  it('/api/paid, off: a near miss changes nothing, alone and with each other switch', async () => {
    setEnv({});
    const requests = requestsFor(JSON.parse((await ask(PAID)).text));
    for (const { env } of [{ env: {} }, ...OTHERS]) {
      const want = await runAll(PAID, env, requests);
      for (const value of ['Form', '', '1']) {
        expect(await runAll(PAID, { ...env, DEMO_SIGNATURE_CHECK: value }, requests), JSON.stringify(env)).toEqual(
          want,
        );
      }
    }
  });

  it.each([BETA, QUERY])(
    '$name never reads it: on changes nothing, alone and with each other switch',
    async (route) => {
      setEnv({});
      const requests = requestsFor(JSON.parse((await ask(route)).text));
      for (const { env } of [{ env: {} }, ...OTHERS]) {
        const want = await runAll(route, env, requests);
        expect(await runAll(route, { ...env, ...ON }, requests), JSON.stringify(env)).toEqual(want);
      }
    },
  );
});
