// Unit tests for the test-only switch DEMO_SETTLED_COPIES=serve (lib/mode.js and lib/settled-copies.js) for
// the burst of the replay check (X402-01). No server is started and nothing is sent: the routes' own GET
// functions are called in this process with the global fetch replaced by a stand-in facilitator that, like a
// real one, settles a payment once and refuses it after that. There is no chain. The fix kit's start-up and
// manager are replaced by fakes, so no key and no other setting is read. The payments are made at run time
// from random bytes with no key behind them; they are not payments. These tests say nothing about real
// facilitators, buyers or settlement.
import { randomBytes } from 'node:crypto';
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
import { register } from '../instrumentation.js';
import { configuredFacilitator, PUBLIC_FACILITATOR, PUBLIC_GATE_KEY } from '../lib/facilitator.js';
import {
  refusedSwitches,
  SERVE_COPIES,
  SETTLED_COPIES_CONFLICT,
  SIGNATURE_FORM_CONFLICT,
  serveSettledCopies,
  settledCopiesConflict,
} from '../lib/mode.js';
import { REPEAT_PAYMENT_KEY } from '../lib/repeat-payment.js';
import { copiesSalt, MAX_KEPT_PAYMENTS, receiptOnce, SETTLED_COPIES_KEY } from '../lib/settled-copies.js';
import { UNPAID_REPLAY_KEY } from '../lib/unpaid-replay.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const ORIGIN = 'http://127.0.0.1:4319';
const LOCAL = 'http://127.0.0.1:18402';
const ON = { DEMO_SETTLED_COPIES: 'serve' };
const NEAR_MISSES = ['Serve', 'SERVE', ' serve', 'serve ', '', '1', 'true', 'on', 'off', 'copies'];
const COPIES = 10;

/** Every other test-only switch, the word that turns it on, and the code it is refused with, if it is. */
const OTHERS = [
  ['DEMO_MODE', 'weakened', null],
  ['DEMO_PAYTO', 'shared', null],
  ['DEMO_PAYMENT_CHECK', 'strict', null],
  ['DEMO_QUERY_BINDING', 'ignore', null],
  ['DEMO_LEGACY_HEADER', 'ignore', null],
  ['DEMO_DUPLICATE_HEADER', 'first', null],
  ['DEMO_FACILITATOR_ERROR', 'paid', SETTLED_COPIES_CONFLICT],
  ['DEMO_SETTLE_ORDER', 'after', SETTLED_COPIES_CONFLICT],
  ['DEMO_UNPAID_AFTER_PAID', 'serve', SETTLED_COPIES_CONFLICT],
  ['DEMO_REPEAT_PAYMENT', 'serve', SETTLED_COPIES_CONFLICT],
  ['DEMO_VERIFY_READ', 'status', SETTLED_COPIES_CONFLICT],
  ['DEMO_TERMS_SOURCE', 'payment', SETTLED_COPIES_CONFLICT],
  ['DEMO_HEADER_MIX', 'split', SETTLED_COPIES_CONFLICT],
  ['DEMO_HEADER_MIX', 'both', SETTLED_COPIES_CONFLICT],
  ['DEMO_SIGNATURE_CHECK', 'form', SIGNATURE_FORM_CONFLICT],
].map(([name, word, code]) => ({ name, word, code, env: { [name]: word } }));
const ALLOWED = OTHERS.filter((o) => o.code === null);
const REFUSED = OTHERS.filter((o) => o.code !== null);

const resetState = () => {
  for (const key of [PUBLIC_GATE_KEY, UNPAID_REPLAY_KEY, REPEAT_PAYMENT_KEY, SETTLED_COPIES_KEY]) {
    delete globalThis[key];
  }
};
const clearSwitches = () => {
  for (const name of [
    ...OTHERS.map((o) => o.name),
    'DEMO_SETTLED_COPIES',
    'DEMO_PUBLIC_FACILITATOR',
    'DEMO_FACILITATOR_URL',
    'DEMO_SKIP_REGISTER',
    'DEMO_MAPPING',
  ]) {
    vi.stubEnv(name, undefined);
  }
};
const setEnv = (extra) => {
  clearSwitches();
  vi.stubEnv('DEMO_ORIGIN', ORIGIN);
  vi.stubEnv('DEMO_FACILITATOR_URL', LOCAL);
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
};

beforeEach(resetState);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetState();
});

describe('DEMO_SETTLED_COPIES', () => {
  it.each([
    { value: 'serve', on: true },
    { value: undefined, on: false },
    ...NEAR_MISSES.map((value) => ({ value, on: false })),
  ])('"$value" gives $on', ({ value, on }) => {
    expect(serveSettledCopies(value === undefined ? {} : { DEMO_SETTLED_COPIES: value })).toBe(on);
  });

  it('names the one value, and reads only its own variable', () => {
    expect(SERVE_COPIES).toBe('serve');
    expect(serveSettledCopies(Object.fromEntries(OTHERS.map((o) => [o.name, 'serve'])))).toBe(false);
  });

  it('every test-only switch lib/mode.js reads is in the list here', () => {
    const source = readFileSync(new URL('../lib/mode.js', import.meta.url), 'utf8');
    const read = new Set([...source.matchAll(/env\?\.(DEMO_[A-Z_]+)/g)].map((m) => m[1]));
    expect([...read].sort()).toEqual([...new Set(OTHERS.map((o) => o.name)), 'DEMO_SETTLED_COPIES'].sort());
  });

  it('is refused with the public address; a near miss is not; the loopback path keeps working', () => {
    const pub = { DEMO_PUBLIC_FACILITATOR: PUBLIC_FACILITATOR };
    expect(configuredFacilitator({ ...pub, ...ON })).toEqual({ ok: false, code: 'public-facilitator-weakened' });
    for (const value of NEAR_MISSES) {
      expect(configuredFacilitator({ ...pub, DEMO_SETTLED_COPIES: value }).ok).toBe(true);
    }
    expect(configuredFacilitator({ DEMO_FACILITATOR_URL: LOCAL, ...ON })).toEqual({
      ok: true,
      base: LOCAL,
      kind: 'local',
    });
  });
});

describe('the combinations', () => {
  it.each(OTHERS)('with $name=$word: $code', ({ env, code }) => {
    expect(refusedSwitches({ ...ON, ...env })).toBe(code);
    expect(settledCopiesConflict({ ...ON, ...env })).toBe(code === SETTLED_COPIES_CONFLICT);
    // Without this switch, or with a near miss of it, no pair is refused.
    for (const value of [undefined, ...NEAR_MISSES]) {
      expect(refusedSwitches({ ...env, ...(value === undefined ? {} : { DEMO_SETTLED_COPIES: value }) })).toBe(null);
    }
  });

  it('alone, and with every allowed switch at once: not refused', () => {
    expect(refusedSwitches(ON)).toBe(null);
    expect(refusedSwitches(Object.assign({}, ON, ...ALLOWED.map((o) => o.env)))).toBe(null);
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
  let exit;
  let printed;
  beforeEach(() => {
    // Replaced by one that throws, so that nothing runs after it, as with the real one.
    exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('stand-in-exit');
    });
    printed = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it.each(REFUSED)('with $name=$word: prints only $code and exits with 1', async ({ env, code }) => {
    await expect(start({ ...ON, ...env })).rejects.toThrow('stand-in-exit');
    expect(exit.mock.calls).toEqual([[1]]);
    expect(printed.mock.calls).toEqual([[code]]);
    expect(registered.calls).toBe(0);
  });

  it.each([{ name: 'alone', env: {} }, ...ALLOWED])('with $name: goes on as before', async ({ env }) => {
    await start({ ...ON, ...env });
    expect(registered.calls).toBe(1);
    expect(exit).not.toHaveBeenCalled();
    expect(printed).not.toHaveBeenCalled();
  });
});

describe('receiptOnce', () => {
  const digest = () => randomBytes(32).toString('hex');

  it('asks once for a digest, while the answer is awaited and after it', async () => {
    const fp = digest();
    const ask = vi.fn(async () => 'receipt-text');
    expect(await Promise.all([receiptOnce(fp, ask), receiptOnce(fp, ask)])).toEqual(['receipt-text', 'receipt-text']);
    expect(await receiptOnce(fp, ask)).toBe('receipt-text');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('copies that wait on a payment that does not settle all get null, and a later one asks again', async () => {
    const fp = digest();
    const ask = vi.fn(async () => null);
    expect(await Promise.all([receiptOnce(fp, ask), receiptOnce(fp, ask)])).toEqual([null, null]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(await receiptOnce(fp, async () => 'receipt-text')).toBe('receipt-text');
  });

  it('an error reaches every waiting copy and is not kept', async () => {
    const fp = digest();
    const ask = () => {
      throw new Error('stand-in');
    };
    const both = await Promise.allSettled([receiptOnce(fp, ask), receiptOnce(fp, ask)]);
    expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(await receiptOnce(fp, async () => 'receipt-text')).toBe('receipt-text');
  });

  it('a null digest is never shared, and two digests never share an answer', async () => {
    const ask = vi.fn(async () => 'receipt-text');
    await Promise.all([receiptOnce(null, ask), receiptOnce(null, ask)]);
    expect(ask).toHaveBeenCalledTimes(2);
    await Promise.all([receiptOnce(digest(), ask), receiptOnce(digest(), ask)]);
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it('keeps at most MAX_KEPT_PAYMENTS, and drops the one kept longest first', async () => {
    const ask = vi.fn(async () => 'receipt-text');
    const fps = Array.from({ length: MAX_KEPT_PAYMENTS + 1 }, digest);
    for (const fp of fps) await receiptOnce(fp, ask);
    expect(globalThis[SETTLED_COPIES_KEY].answers.size).toBe(MAX_KEPT_PAYMENTS);
    await receiptOnce(fps.at(-1), ask);
    expect(ask).toHaveBeenCalledTimes(fps.length);
    await receiptOnce(fps[0], ask);
    expect(ask).toHaveBeenCalledTimes(fps.length + 1);
  });

  it('the salt is made once per process, and the state lives under the one key only', () => {
    const salt = copiesSalt();
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(copiesSalt()).toBe(salt);
    expect(SETTLED_COPIES_KEY).toBe(Symbol.for('demo-seller.settled-copies'));
    expect(Object.keys(globalThis[SETTLED_COPIES_KEY])).toEqual(['salt', 'answers']);
    resetState();
    expect(copiesSalt()).not.toBe(salt);
  });
});

// ---- the routes, called in this process ----

const PAID = { name: '/api/paid', path: '/api/paid', get: paidGet };
const BETA = { name: '/api/beta', path: '/api/beta', get: betaGet };
const QUERY = { name: '/api/query', path: '/api/query?item=1', get: queryGet };
const CONTENT = '{"content":"demo-paid-content"}';

/**
 * The stand-in facilitator: it settles a payment once, by its nonce, naming a new transaction, and refuses it
 * after that. It answers neither call until hold is released, when a test holds it. broken: every settle
 * answers 500. calls holds the path of each call; transactions, the ones it named.
 */
const facilitator = { calls: [], used: new Set(), transactions: [], hold: null, broken: false };
const standIn = async (url, init) => {
  const path = String(url).split('/').pop();
  facilitator.calls.push(path);
  await facilitator.hold;
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const { payload } = JSON.parse(init.body).paymentPayload;
  const nonce = payload?.authorization?.nonce ?? randomBytes(32).toString('hex');
  const ok = payload?.mark !== 'refuse' && !facilitator.used.has(nonce);
  if (path === 'verify') return json({ isValid: ok });
  if (facilitator.broken) return json({}, 500);
  if (!ok) return json({ success: false, transaction: '' });
  facilitator.used.add(nonce);
  const transaction = `0x${randomBytes(32).toString('hex')}`;
  facilitator.transactions.push(transaction);
  return json({ success: true, transaction, network: 'eip155:84532' });
};
const settles = () => facilitator.calls.filter((c) => c === 'settle').length;

async function ask(route, header, name = 'payment-signature') {
  const headers = header === undefined ? {} : { [name]: header };
  const res = await route.get(new Request(`${ORIGIN}${route.path}`, { headers }));
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
}
const burst = (route, header) => Promise.all(Array.from({ length: COPIES }, () => ask(route, header)));
function paymentFor(unpaid, { mark, nonce = `0x${randomBytes(32).toString('hex')}`, value } = {}) {
  const required = JSON.parse(unpaid.text);
  const accepted = required.accepts[0];
  const authorization = {
    from: `0x${randomBytes(20).toString('hex')}`,
    to: accepted.payTo,
    value: value ?? accepted.amount,
    validAfter: '0',
    validBefore: '4102444800',
    nonce,
  };
  const signature = `0x${randomBytes(65).toString('hex')}`;
  const payload = { signature, authorization, mark };
  return Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload, resource: required.resource })).toString(
    'base64',
  );
}
const receiptOf = (r) => JSON.parse(atob(r.headers['payment-response']));

describe('the routes', () => {
  beforeEach(() => {
    Object.assign(facilitator, { calls: [], used: new Set(), transactions: [], hold: null, broken: false });
    vi.stubGlobal('fetch', standIn);
  });

  it('on: ten copies at once and a later one all get the content and the one receipt, and it settles once', async () => {
    setEnv(ON);
    const header = paymentFor(await ask(PAID));
    let release;
    facilitator.hold = new Promise((done) => {
      release = done;
    });
    const sent = burst(PAID, header);
    // Every copy is in before the facilitator answers anything, and only one call has been made.
    await new Promise((done) => setTimeout(done, 50));
    expect(facilitator.calls).toEqual(['verify']);
    release();
    const replies = [...(await sent), await ask(PAID, header)];
    for (const r of replies) expect(r).toEqual(replies[0]);
    expect([replies[0].status, replies[0].text]).toEqual([200, CONTENT]);
    expect(replies[0].headers['cache-control']).toBe('private, no-store');
    expect(facilitator.calls).toEqual(['verify', 'settle']);
    expect(facilitator.transactions.length).toBe(1);
    expect(receiptOf(replies[0])).toEqual({
      success: true,
      transaction: facilitator.transactions[0],
      network: 'eip155:84532',
    });
  });

  it.each([undefined, 'Serve', ''])('off (%s): ten copies at once give one delivery and nine 402s', async (value) => {
    setEnv({ DEMO_SETTLED_COPIES: value });
    const header = paymentFor(await ask(PAID));
    const replies = await burst(PAID, header);
    expect(replies.filter((r) => r.status === 200).length).toBe(1);
    expect(replies.filter((r) => r.status === 402 && !('payment-response' in r.headers)).length).toBe(9);
    expect(facilitator.transactions.length).toBe(1);
    expect(SETTLED_COPIES_KEY in globalThis).toBe(false);
  });

  it('on: another payment is settled by itself and gets its own receipt', async () => {
    setEnv(ON);
    const unpaid = await ask(PAID);
    const [a, b] = await Promise.all([ask(PAID, paymentFor(unpaid)), ask(PAID, paymentFor(unpaid))]);
    expect([a.status, b.status, settles()]).toEqual([200, 200, 2]);
    expect(receiptOf(a).transaction).not.toBe(receiptOf(b).transaction);
  });

  it('on: a payment the facilitator refuses, or a settle that fails, gives every copy the usual 402', async () => {
    setEnv(ON);
    const unpaid = await ask(PAID);
    for (const r of await burst(PAID, paymentFor(unpaid, { mark: 'refuse' }))) expect(r).toEqual(unpaid);
    expect(facilitator.calls).toEqual(['verify']);

    facilitator.broken = true;
    const header = paymentFor(unpaid);
    for (const r of await burst(PAID, header)) expect(r).toEqual(unpaid);
    expect(settles()).toBe(1);
    // Nothing settled, so nothing was kept: a later copy is asked about again.
    facilitator.broken = false;
    expect((await ask(PAID, header)).status).toBe(200);
    expect(settles()).toBe(2);
  });

  it('on: no payment, and an unreadable one, still get the 402 after a paid one', async () => {
    setEnv(ON);
    const unpaid = await ask(PAID);
    expect((await ask(PAID, paymentFor(unpaid))).status).toBe(200);
    expect(await ask(PAID)).toEqual(unpaid);
    expect(await ask(PAID, 'not base64!')).toEqual(unpaid);
    expect(settles()).toBe(1);
  });

  it('on: nothing from the payment is kept or sent back', async () => {
    setEnv(ON);
    const header = paymentFor(await ask(PAID));
    const reply = await ask(PAID, header);
    const { salt, answers } = globalThis[SETTLED_COPIES_KEY];
    const kept = JSON.stringify([salt, [...answers.keys()], await Promise.all(answers.values())]);
    const { signature, authorization } = JSON.parse(Buffer.from(header, 'base64').toString('utf8')).payload;
    for (const value of [header, signature, authorization.nonce, authorization.from]) {
      expect(kept.includes(value)).toBe(false);
      expect(JSON.stringify(reply).includes(value)).toBe(false);
    }
    expect([...answers.keys()].every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
  });

  it.each(ALLOWED)('on, with $name=$word: still one settle for ten copies', async ({ name, env }) => {
    setEnv({ ...ON, ...env });
    const header = paymentFor(await ask(PAID));
    for (const r of await burst(PAID, header)) {
      expect([r.status, r.text]).toEqual([200, CONTENT]);
      expect(receiptOf(r).transaction).toBe(facilitator.transactions[0]);
      expect(r.headers['cache-control']).toBe(name === 'DEMO_MODE' ? undefined : 'private, no-store');
    }
    expect(facilitator.calls).toEqual(['verify', 'settle']);
  });

  it('on, with DEMO_PAYMENT_CHECK=strict: a payment for less gets the 402 and the facilitator is not asked', async () => {
    setEnv({ ...ON, DEMO_PAYMENT_CHECK: 'strict' });
    const unpaid = await ask(PAID);
    expect(await ask(PAID, paymentFor(unpaid, { value: '1' }))).toEqual(unpaid);
    expect(facilitator.calls).toEqual([]);
  });

  it.each(REFUSED)('on, with $name=$word: 503 with the code only, paid or not, and no call', async ({ env, code }) => {
    setEnv({});
    const header = paymentFor(await ask(PAID));
    setEnv({ ...ON, ...env });
    for (const r of [await ask(PAID), await ask(PAID, header)]) {
      expect([r.status, JSON.parse(r.text), 'payment-required' in r.headers]).toEqual([503, { refused: code }, false]);
    }
    expect(facilitator.calls).toEqual([]);
  });

  it('on, with the public setting: 503 with the fixed code, and no call', async () => {
    setEnv(ON);
    const header = paymentFor(await ask(PAID));
    vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
    vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
    const r = await ask(PAID, header);
    expect([r.status, r.text]).toEqual([503, '{"refused":"public-facilitator-weakened"}']);
    expect(facilitator.calls).toEqual([]);
  });

  it.each([BETA, QUERY])('$name never reads it: with it on, a used payment is still refused', async (route) => {
    setEnv(ON);
    const header = paymentFor(await ask(route));
    expect((await ask(route, header)).status).toBe(200);
    expect((await ask(route, header)).status).toBe(402);
    expect(facilitator.transactions.length).toBe(1);
    expect(SETTLED_COPIES_KEY in globalThis).toBe(false);
  });
});
