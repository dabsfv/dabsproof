// Unit tests for the outage marker: the two paying routes' own GET functions, called in this process. No
// server is started and nothing is sent: the global fetch is a fake before either facilitator setting is
// set and stays one until both are gone. The fix kit's manager is replaced by one that gives a made-up
// address and the app's own mapping, so no key and no other setting is read. The fake payment is made at
// run time from random bytes; it is not a payment. These tests say nothing about the real public facilitator.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@dabsproof/fixkit/next', () => ({
  getPayToManager: () => ({ payToFor: () => PAY_TO, validation: { manifest: MAPPING } }),
}));

import { GET as betaGet } from '../app/api/beta/route.js';
import { GET as paidGet } from '../app/api/paid/route.js';
import {
  MARKED_REASONS,
  OUTAGE_MARKER,
  PUBLIC_FACILITATOR,
  PUBLIC_GATE_KEY,
  PUBLIC_MAX_VERIFY,
  PUBLIC_MAX_WAITING,
  PUBLIC_REFUSALS,
  publicSlot,
} from '../lib/facilitator.js';
import { decidePaid } from '../lib/paid.js';
import { paymentRequired } from '../lib/x402.js';

const MAPPING = JSON.parse(readFileSync(new URL('../payto-map.json', import.meta.url), 'utf8'));
const PAY_TO = `0x${'2'.repeat(40)}`;
const ORIGIN = 'http://127.0.0.1:4319';
const LOCAL = 'http://127.0.0.1:18402';
const ROUTES = [
  { path: '/api/paid', get: paidGet },
  { path: '/api/beta', get: betaGet },
];
/** Text put in every fake facilitator reply, which must never reach the seller's reply. */
const REPLY_TEXT = 'text-from-the-facilitator';

const json = (body, status = 200) =>
  new Response(JSON.stringify({ ...body, error: REPLY_TEXT, errorReason: REPLY_TEXT, invalidReason: REPLY_TEXT }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const throws = () => {
  throw new Error(REPLY_TEXT);
};
const valid = () => json({ isValid: true });
const settled = () => json({ success: true, transaction: 'stand-in-test' });

let calls = [];
/** Replaces the global fetch with one that answers by path and records each URL; nothing leaves the process. */
const answerWith = (answers) => {
  vi.stubGlobal('fetch', async (url) => {
    calls.push(String(url));
    return answers[String(url).split('/').pop()]();
  });
};
/** Every deadline has already passed, so a call that throws counts as a timeout. */
const deadlinesPassed = () => vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
const usePublic = () => {
  vi.stubEnv('DEMO_FACILITATOR_URL', undefined);
  vi.stubEnv('DEMO_PUBLIC_FACILITATOR', PUBLIC_FACILITATOR);
};
const useLocal = () => {
  vi.stubEnv('DEMO_PUBLIC_FACILITATOR', undefined);
  vi.stubEnv('DEMO_FACILITATOR_URL', LOCAL);
};

const signature = randomBytes(48).toString('base64');
const PAYMENT = Buffer.from(JSON.stringify({ x402Version: 2, payload: { signature } })).toString('base64');
/** Calls the route's GET and gives back its status, headers and body text. */
async function ask({ path, get }, payment) {
  const headers = payment === undefined ? {} : { 'payment-signature': payment };
  const res = await get(new Request(`${ORIGIN}${path}`, { headers }));
  return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
}
const decoded = (reply) => atob(reply.headers['payment-required']);

/** The marked 402 is the plain one with the marker in error, in the body and the header alike, and no more. */
function expectMarked(reply, plain) {
  expect(reply.status).toBe(402);
  expect(decoded(reply) === reply.text).toBe(true);
  expect(JSON.parse(reply.text)).toEqual({ ...JSON.parse(plain.text), error: 'facilitator_unavailable' });
  expect({ ...reply.headers, 'payment-required': '' }).toEqual({ ...plain.headers, 'payment-required': '' });
  for (const t of [REPLY_TEXT, signature, PAYMENT]) expect(reply.text.includes(t)).toBe(false);
}

const FAILURES = [
  { reason: 'verify-failed', name: 'verify answers 500', answers: { verify: () => json({}, 500) } },
  { reason: 'verify-failed', name: 'verify throws', answers: { verify: throws } },
  { reason: 'settle-failed', name: 'settle answers 500', answers: { verify: valid, settle: () => json({}, 500) } },
  { reason: 'timeout', name: 'verify is too late', late: true, answers: { verify: throws } },
  { reason: 'timeout', name: 'settle is too late', late: true, answers: { verify: valid, settle: throws } },
  { reason: 'reply-bad-shape', name: 'verify is not JSON', answers: { verify: () => new Response(REPLY_TEXT) } },
  {
    reason: 'reply-bad-shape',
    name: 'settle names no transaction',
    answers: { verify: valid, settle: () => json({ success: true }) },
  },
  {
    reason: 'settle-not-success',
    name: 'settle answers success false',
    answers: { verify: valid, settle: () => json({ success: false }) },
  },
];
/** The reason lib/paid.js gives for the answers now set, so each case is the one it says it is. */
const reasonNow = async (facilitatorOrigin) =>
  (await decidePaid({ headerValue: PAYMENT, requirement: {}, facilitatorOrigin, fetch: globalThis.fetch })).reason;

beforeEach(() => {
  calls = [];
  answerWith({ verify: throws, settle: throws });
  delete globalThis[PUBLIC_GATE_KEY];
  for (const name of [
    'DEMO_MODE',
    'DEMO_PAYTO',
    'DEMO_PAYMENT_CHECK',
    'DEMO_FACILITATOR_ERROR',
    'DEMO_SETTLE_ORDER',
    'DEMO_UNPAID_AFTER_PAID',
    'DEMO_QUERY_BINDING',
    'DEMO_REPEAT_PAYMENT',
    'DEMO_VERIFY_READ',
    'DEMO_TERMS_SOURCE',
    'DEMO_SIGNATURE_CHECK',
    'DEMO_SETTLED_COPIES',
  ]) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv('DEMO_ORIGIN', ORIGIN);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete globalThis[PUBLIC_GATE_KEY];
});

describe('the marker and its reasons', () => {
  it('one fixed text and a frozen list of five reasons, none of them a refusal of the limits', () => {
    expect(OUTAGE_MARKER).toBe('facilitator_unavailable');
    expect(MARKED_REASONS).toEqual([
      'verify-failed',
      'settle-failed',
      'timeout',
      'reply-bad-shape',
      'settle-not-success',
    ]);
    expect(Object.isFrozen(MARKED_REASONS)).toBe(true);
    expect(PUBLIC_REFUSALS.filter((r) => MARKED_REASONS.includes(r))).toEqual([]);
    expect([...new Set(FAILURES.map((f) => f.reason))]).toEqual([...MARKED_REASONS]);
  });

  it('paymentRequired takes the constant or nothing: any other error is refused and not echoed', () => {
    const terms = { entry: MAPPING.routes.find((r) => r.route === '/api/paid'), payTo: PAY_TO, url: ORIGIN };
    const plain = paymentRequired(terms);
    expect(Object.keys(JSON.parse(plain.body))).toEqual(['x402Version', 'resource', 'accepts']);
    expect(paymentRequired({ ...terms, error: undefined })).toEqual(plain);
    const marked = paymentRequired({ ...terms, error: OUTAGE_MARKER });
    expect(JSON.parse(marked.body)).toEqual({ ...JSON.parse(plain.body), error: OUTAGE_MARKER });
    expect(atob(marked.headers['PAYMENT-REQUIRED'])).toBe(marked.body);
    const others = ['', null, false, true, 0, 'timeout', 'Facilitator_unavailable', `${OUTAGE_MARKER} `];
    for (const error of [...others, [OUTAGE_MARKER], { toString: () => OUTAGE_MARKER }, new String(OUTAGE_MARKER)]) {
      expect(paymentRequired({ ...terms, error })).toEqual({ ok: false, code: 'bad-error' });
    }
  });
});

describe('the public kind: each marked reason gives the 402 with the marker, on both routes', () => {
  it.each(MARKED_REASONS.map((reason) => ({ reason })))('$reason', async ({ reason }) => {
    usePublic();
    for (const f of FAILURES.filter((x) => x.reason === reason)) {
      answerWith(f.answers);
      if (f.late) deadlinesPassed();
      expect(await reasonNow(PUBLIC_FACILITATOR), f.name).toBe(reason);
      for (const route of ROUTES) expectMarked(await ask(route, PAYMENT), await ask(route));
    }
    expect(calls.length > 0 && calls.every((u) => u.startsWith(`${PUBLIC_FACILITATOR}/`))).toBe(true);
  });
});

describe('the public kind: everything else is as it was', () => {
  it('verify-not-valid gives the plain 402', async () => {
    usePublic();
    answerWith({ verify: () => json({ isValid: false }) });
    expect(await reasonNow(PUBLIC_FACILITATOR)).toBe('verify-not-valid');
    for (const route of ROUTES) expect(await ask(route, PAYMENT)).toEqual(await ask(route));
  });

  it('a payment the seller cannot read, or refuses itself in strict mode, gives the plain 402 and sends nothing', async () => {
    usePublic();
    const unreadable = ['', 'not base64!', btoa('not json'), btoa('[]'), 'A'.repeat(8 * 1024 + 4)];
    for (const route of ROUTES) {
      const plain = await ask(route);
      expect('error' in JSON.parse(plain.text)).toBe(false);
      for (const payment of unreadable) expect(await ask(route, payment)).toEqual(plain);
    }
    vi.stubEnv('DEMO_PAYMENT_CHECK', 'strict');
    expect(await ask(ROUTES[0], PAYMENT)).toEqual(await ask(ROUTES[0]));
    expect(calls).toEqual([]);
  });

  it('facilitator-busy stays a 503 with its code only', async () => {
    usePublic();
    const held = await publicSlot('verify');
    const waiting = Array.from({ length: PUBLIC_MAX_WAITING }, () => publicSlot('verify'));
    for (const route of ROUTES) {
      const r = await ask(route, PAYMENT);
      expect([r.status, r.text, 'payment-required' in r.headers]).toEqual([
        503,
        '{"refused":"facilitator-busy"}',
        false,
      ]);
    }
    expect(calls).toEqual([]);
    held.release();
    for (const w of waiting) (await w).release();
  });

  it('facilitator-cap-reached stays a 503 with its code only', async () => {
    usePublic();
    for (let i = 0; i < PUBLIC_MAX_VERIFY; i++) (await publicSlot('verify')).release();
    for (const route of ROUTES) {
      const r = await ask(route, PAYMENT);
      expect([r.status, r.text, 'payment-required' in r.headers]).toEqual([
        503,
        '{"refused":"facilitator-cap-reached"}',
        false,
      ]);
    }
    expect(calls).toEqual([]);
  });

  it('a paid reply has no marker', async () => {
    usePublic();
    answerWith({ verify: valid, settle: settled });
    for (const route of ROUTES) {
      const r = await ask(route, PAYMENT);
      expect([r.status, 'payment-required' in r.headers, r.text.includes(OUTAGE_MARKER)]).toEqual([200, false, false]);
    }
  });
});

describe('the loopback kind never has the marker', () => {
  it('every one of the same failures gives the plain 402, byte for byte, on both routes', async () => {
    useLocal();
    for (const f of FAILURES) {
      answerWith(f.answers);
      const late = f.late ? deadlinesPassed() : null;
      expect(await reasonNow(LOCAL), f.name).toBe(f.reason);
      for (const route of ROUTES) {
        const reply = await ask(route, PAYMENT);
        expect(reply, f.name).toEqual(await ask(route));
        expect([reply.status, reply.text.includes('error'), decoded(reply) === reply.text]).toEqual([402, false, true]);
      }
      late?.mockRestore();
    }
    expect(calls.length > 0 && calls.every((u) => u.startsWith(`${LOCAL}/`))).toBe(true);
  });
});
