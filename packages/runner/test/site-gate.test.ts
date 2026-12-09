// The gate. The clock, the timer, the resolver, the settings and the sender are fakes that log every call,
// except in the last part, which uses the real sender against an HTTPS server on 127.0.0.1. A guard refuses
// any connection to anywhere else, and every test ends by checking what was asked for.
import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { brand } from '@dabsproof/brand';
import { lintWording } from '@dabsproof/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePermit } from '../src/run-budget.js';
import {
  authorisationOf,
  checkListed,
  GATE_SENTENCES,
  type GateParts,
  getFromSite,
  openSiteWith,
  recheckSite,
  requestsSent,
  roomFor,
  type SiteTarget,
  sendPayment,
  stopForChangedTerms,
  timeOf,
} from '../src/site-gate.js';
import { type SitePayment, sealPayment } from '../src/site-payment.js';
import { type SiteAsk, type SiteSendResult, sendSiteGetVia } from '../src/site-send.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { BETA, BURST, EXPIRES, HOST, NOW, PAID, PROOF_PATH, STARTS, signedFiles } from './site-files.js';

const urls = vi.hoisted(() => ({ checked: [] as unknown[], refuse: null as unknown }));
vi.mock('../src/site-target.js', async (original) => {
  const real = await original<typeof import('../src/site-target.js')>();
  const checkSiteUrl: typeof real.checkSiteUrl = (url, authorisation) => {
    urls.checked.push(url);
    return real.checkSiteUrl(url === urls.refuse ? `${url}?x=1` : url, authorisation);
  };
  return { ...real, checkSiteUrl };
});

const ADDRESS = '8.8.8.8';
let asked: string[];
beforeEach(() => {
  asked = loopbackOnly();
  urls.checked = [];
  urls.refuse = null;
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

const reply = (status: number, body = ''): SiteSendResult => ({
  ok: true,
  status,
  headers: {},
  body: new TextEncoder().encode(body),
});
const none = () => Promise.reject(Object.assign(new Error('zqmarker'), { code: 'ENODATA' }));

/** Signed files, and parts that work. Each test changes what it needs to in state. */
function setUp(method: 'file' | 'dns' = 'file', change: Readonly<Record<string, unknown>> = {}) {
  const files = signedFiles(method, change);
  const log: string[] = [];
  const asks: SiteAsk[] = [];
  const state = {
    now: NOW,
    own: ['127.0.0.1'] as unknown,
    settings: {} as unknown,
    flags: [] as unknown,
    addresses: async (): Promise<unknown> => [ADDRESS],
    txt: async (): Promise<unknown> => [[files.line]],
    proof: async (): Promise<SiteSendResult> => reply(200, `${files.line}\n`),
    page: async (): Promise<SiteSendResult> => reply(402),
    timeUp: () => {},
  };
  const logged = <T>(name: string, value: T): T => {
    log.push(name);
    return value;
  };
  const parts: GateParts = {
    now: () => logged('time', state.now),
    startTimer: (_ms, done) => {
      state.timeUp = done;
      return () => {};
    },
    newStep: () => {
      const controller = new AbortController();
      return {
        resolve4: (host) => logged(`A ${host}`, state.addresses()),
        resolve6: (host) => logged(`AAAA ${host}`, none()),
        resolveTxt: (name) => logged(`TXT ${name}`, state.txt()),
        resolveCname: (name) => logged(`CNAME ${name}`, none()),
        signal: controller.signal,
        cancel: () => controller.abort(),
      };
    },
    ownAddresses: () => logged('own', state.own) as readonly string[],
    settings: () => logged('settings', state.settings),
    startupFlags: () => logged('flags', state.flags),
    send: async (ask) => {
      if (!usePermit(ask.permit, ask.path)) return { ok: false, code: 'no-permit' };
      asks.push(ask);
      log.push(`GET ${ask.path}`);
      return ask.purpose === 'proof' ? state.proof() : state.page();
    },
  };
  const open = () => openSiteWith(files.file, files.signature, parts);
  const opened = async () => {
    const r = await open();
    if (!r.ok) throw new Error(r.code);
    return r.target;
  };
  return { files, log, asks, state, parts, open, opened };
}
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
const stepAndCode = (r: { ok: boolean; step?: string; code?: string }) => (r.ok ? 'ok' : `${r.step} ${r.code}`);

const SETTINGS = ['time', 'own', 'settings', 'flags'];
const LOOKUP = [...SETTINGS, `A ${HOST}`, `AAAA ${HOST}`];
const PROOF = [...LOOKUP, `GET ${PROOF_PATH}`];

describe('the order of the checks', () => {
  it('a good run does every check in order, and gives an empty frozen target', async () => {
    const { log, open } = setUp();
    const r = await open();
    expect([r.ok, log]).toEqual([true, [...PROOF, 'time']]);
    expect(urls.checked).toEqual([PAID, BETA, `https://${HOST}${PROOF_PATH}`]);
    const target = r.ok ? r.target : {};
    expect([Reflect.ownKeys(target), Object.isFrozen(target), Object.isFrozen(r)]).toEqual([[], true, true]);
  });
  it('with a DNS proof, nothing is sent to the site', async () => {
    const { log, open } = setUp('dns');
    expect((await open()).ok).toBe(true);
    const name = `${brand.dnsLabel}.${HOST}`;
    expect(log).toEqual([...LOOKUP, `CNAME ${name}`, `TXT ${name}`, 'time']);
    expect(urls.checked).toEqual([PAID, BETA]);
  });

  type SetUp = ReturnType<typeof setUp>;
  it.each<[string, (s: SetUp) => void, string, string[]]>([
    ['an expired authorisation', (s) => (s.state.now = EXPIRES), 'authorisation authorisation-expired', ['time']],
    ['no authorisation bytes', (s) => (s.files.file = null as never), 'authorisation authorisation-missing', ['time']],
    [
      'a bad signature',
      (s) => (s.files.signature = signedFiles('file').signature),
      'signature signature-mismatch',
      ['time'],
    ],
    ['no signature bytes', (s) => (s.files.signature = null as never), 'signature signature-missing', ['time']],
    ['a route URL refused', () => (urls.refuse = BETA), 'target url-not-listed', ['time']],
    ['the proof URL refused', () => (urls.refuse = `https://${HOST}${PROOF_PATH}`), 'target url-not-listed', ['time']],
    ['a refused setting', (s) => (s.state.settings = { NODE_DEBUG: 'http' }), 'target node-setting', SETTINGS],
    ['a startup flag', (s) => (s.state.flags = ['--made-up']), 'target node-setting', SETTINGS],
    ['no own addresses', (s) => (s.state.own = []), 'target own-addresses-unknown', SETTINGS],
    [
      'a failed lookup',
      (s) => (s.state.addresses = () => Promise.reject(new Error('zqmarker'))),
      'target lookup-failed',
      LOOKUP,
    ],
    [
      'a private address',
      (s) => (s.state.addresses = async () => [ADDRESS, '10.0.0.1']),
      'target address-private',
      LOOKUP,
    ],
    ['no proof', (s) => (s.state.proof = async () => reply(404)), 'proof proof-not-found', PROOF],
    [
      'another file’s proof',
      (s) => (s.state.proof = async () => reply(200, signedFiles('file').line)),
      'proof proof-mismatch',
      PROOF,
    ],
  ])('%s stops it there, and nothing later runs', async (_name, change, expected, calls) => {
    const s = setUp();
    change(s);
    const r = await s.open();
    expect([stepAndCode(r), s.log]).toEqual([expected, calls]);
    expect(JSON.stringify(r)).not.toMatch(/zqmarker|example\.com|8\.8\.8\.8|[0-9a-f]{16}/);
  });
  it('an authorisation that ends while the proof is being fetched gives no target', async () => {
    const { state, log, files, open } = setUp();
    state.proof = async () => {
      state.now = EXPIRES;
      return reply(200, files.line);
    };
    expect([stepAndCode(await open()), log]).toEqual(['authorisation authorisation-expired', [...PROOF, 'time']]);
  });
  it('works on its own copy of both files', async () => {
    const { files, open } = setUp();
    const pending = open();
    files.file.fill(0);
    files.signature.fill(0);
    expect((await pending).ok).toBe(true);
  });
  it('a part that throws gives a code, not an error', async () => {
    const { parts, files } = setUp();
    const boom = () => {
      throw new Error('zqmarker');
    };
    for (const name of ['now', 'newStep', 'startTimer', 'ownAddresses', 'settings'] as const) {
      const r = await openSiteWith(files.file, files.signature, { ...parts, [name]: boom });
      expect(stepAndCode(r)).toBe('target gate-failed');
    }
    const sendFails = await openSiteWith(files.file, files.signature, { ...parts, send: boom });
    expect(stepAndCode(sendFails)).toBe('proof proof-connection');
  });
  it('each way a proof fetch can fail has its step 6 code', async () => {
    const { state, open } = setUp();
    const codes: unknown[] = [];
    for (const code of ['site-reply-too-large', 'site-certificate', 'site-timeout', 'site-connection'] as const) {
      state.proof = async () => ({ ok: false, code });
      codes.push(codeOf(await open()));
    }
    expect(codes).toEqual(['proof-too-large', 'proof-connection', 'proof-connection', 'proof-connection']);
  });
});

describe('a target cannot be forged', () => {
  it('hand-made, cast, spread, JSON-copied, cloned, Object.create and Proxy targets are all refused', async () => {
    const { log, opened } = setUp();
    const target = await opened();
    const before = log.length;
    const forged: unknown[] = [
      {},
      Object.freeze({}),
      { host: HOST, address: ADDRESS },
      { ...target },
      Object.assign({}, target),
      JSON.parse(JSON.stringify(target)),
      structuredClone(target),
      Object.create(target),
      new Proxy(target, {}),
      null,
      undefined,
      PAID,
    ];
    for (const fake of forged as SiteTarget[]) {
      expect(codeOf(await getFromSite(fake, PAID))).toBe('target-not-open');
      expect(codeOf(await recheckSite(fake))).toBe('target-not-open');
      expect(codeOf(stopForChangedTerms(fake))).toBe('target-not-open');
    }
    // Nothing was sent, and nothing was counted: the real target still has all 20 of its requests.
    expect(log.length).toBe(before);
    for (let i = 0; i < 20; i++) expect((await getFromSite(target, PAID)).ok).toBe(true);
    expect(codeOf(await getFromSite(target, PAID))).toBe('run-request-limit');
  });
  it('a hand-made target, or a ca for either real function, fails the typecheck', () => {
    // Never called: the typecheck fails if one of these lines stops being an error.
    const never = async () => {
      const { openSite } = await import('../src/site-gate.js');
      const { sendSiteGet } = await import('../src/site-send.js');
      const ask = {} as SiteAsk;
      const bytes = new Uint8Array(0);
      // @ts-expect-error a plain object is not a target
      await getFromSite({}, PAID);
      // @ts-expect-error openSite takes the two files only
      await openSite(bytes, bytes, { ca: [] });
      // @ts-expect-error a request has no ca
      await sendSiteGet({ ...ask, ca: [] });
      // @ts-expect-error the real sender takes the request only
      await sendSiteGet(ask, { ca: [] });
    };
    expect(typeof never).toBe('function');
  });
});

describe('authorisationOf', () => {
  it('gives the very authorisation the gate checked, frozen, and sends nothing', async () => {
    const { log, open } = setUp();
    const r = await open();
    if (!r.ok) throw new Error(r.code);
    const before = log.filter((entry) => entry !== 'time');
    const given = authorisationOf(r.target);
    expect([given === r.authorisation, Object.isFrozen(given)]).toEqual([true, true]);
    expect(log.filter((entry) => entry !== 'time')).toEqual(before);
  });
  it('gives nothing for a target that is not real, or once the run has stopped or the authorisation has ended', async () => {
    const { state, opened } = setUp();
    const target = await opened();
    for (const fake of [{}, { ...target }, null] as SiteTarget[]) {
      expect(authorisationOf(fake)).toMatchObject({ ok: false, code: 'target-not-open' });
    }
    state.now = EXPIRES;
    expect(authorisationOf(target)).toMatchObject({ ok: false, code: 'authorisation-expired' });
    state.now = NOW;
    expect(authorisationOf(target)).toMatchObject({ ok: false, code: 'site-stopped' });
  });
});

describe('checkListed', () => {
  it('lets a listed check through, sends nothing, and leaves the run open', async () => {
    const { log, opened } = setUp('file', { checks: ['X402-01', 'X402-04'] });
    const target = await opened();
    const before = log.filter((entry) => entry !== 'time');
    expect([codeOf(checkListed(target, 'X402-01')), codeOf(checkListed(target, 'X402-04'))]).toEqual(['ok', 'ok']);
    expect([log.filter((entry) => entry !== 'time'), requestsSent(target)]).toEqual([before, 1]);
    expect(codeOf(await getFromSite(target, PAID))).toBe('ok');
  });
  it.each([
    ['a check that cannot run on an outside site', 'X402-02'],
    ['the wrong letter case', 'x402-04'],
    ['an outside check this file does not list', 'X402-03'],
    ['nothing', ''],
    ['something that is not text', 4 as unknown as string],
  ])('%s stops the run, and nothing is sent', async (_name, check) => {
    const { log, opened } = setUp('file', { checks: ['X402-01', 'X402-04'] });
    const target = await opened();
    const before = log.filter((entry) => entry !== 'time');
    expect(checkListed(target, check)).toEqual({
      ok: false,
      step: 'request',
      code: 'check-not-listed',
      sentence: GATE_SENTENCES['check-not-listed'],
    });
    expect([log.filter((entry) => entry !== 'time'), requestsSent(target)]).toEqual([before, 1]);
    expect([codeOf(await getFromSite(target, PAID)), codeOf(checkListed(target, 'X402-01'))]).toEqual([
      'site-stopped',
      'site-stopped',
    ]);
  });
  it('a target that is not real is refused, and an ended authorisation stops the run', async () => {
    const { state, opened } = setUp();
    const target = await opened();
    for (const fake of [{}, { ...target }, null] as SiteTarget[]) {
      expect(codeOf(checkListed(fake, 'X402-01'))).toBe('target-not-open');
    }
    state.now = EXPIRES;
    expect(codeOf(checkListed(target, 'X402-01'))).toBe('authorisation-expired');
    state.now = NOW;
    expect(codeOf(checkListed(target, 'X402-01'))).toBe('site-stopped');
  });
});

describe('timeOf and roomFor', () => {
  it('send nothing and count nothing, however often they are asked', async () => {
    const { asks, log, opened } = setUp('file', BURST);
    const target = await opened();
    const before = [asks.length, requestsSent(target), log.filter((entry) => entry !== 'time')];
    for (let i = 0; i < 100; i++) {
      expect(timeOf(target)).toEqual({ ok: true, now: NOW, expires: EXPIRES });
      expect(roomFor(target, PAID, 10, 20)).toBe(true);
      expect(roomFor(target, PAID, 10, 21)).toBe(false);
    }
    expect([asks.length, requestsSent(target), log.filter((entry) => entry !== 'time')]).toEqual(before);
    expect(Object.isFrozen(timeOf(target))).toBe(true);
    // The route still has all 20 of its requests.
    for (let i = 0; i < 20; i++) expect((await getFromSite(target, PAID)).ok).toBe(true);
  });
  it('a target that is not real has no time and no room', async () => {
    const target = await setUp().opened();
    for (const fake of [{}, { ...target }, Object.create(target), new Proxy(target, {}), null, PAID] as SiteTarget[]) {
      expect([codeOf(timeOf(fake)), roomFor(fake, PAID, 1, 1)]).toEqual(['target-not-open', false]);
    }
  });
  it('a run that has stopped, or whose authorisation has ended, has no time and no room', async () => {
    const stopped = await setUp().opened();
    stopForChangedTerms(stopped);
    expect([codeOf(timeOf(stopped)), roomFor(stopped, PAID, 1, 1)]).toEqual(['site-stopped', false]);
    for (const now of [EXPIRES, EXPIRES + 1, STARTS - 1, Number.NaN]) {
      for (const ask of ['time', 'room']) {
        const { state, opened } = setUp();
        const target = await opened();
        state.now = now;
        if (ask === 'time') expect(codeOf(timeOf(target))).toBe('authorisation-expired');
        else expect(roomFor(target, PAID, 1, 1)).toBe(false);
        // It stays stopped if the clock goes back.
        state.now = NOW;
        expect([codeOf(timeOf(target)), roomFor(target, PAID, 1, 1)]).toEqual(['site-stopped', false]);
      }
    }
  });
  it('the last second counts, and a clock that passes the end between two looks gives no time', async () => {
    const last = setUp();
    const target = await last.opened();
    last.state.now = EXPIRES - 1;
    expect(timeOf(target)).toEqual({ ok: true, now: EXPIRES - 1, expires: EXPIRES });

    const { parts, files } = setUp();
    const looks: number[] = [];
    const opened = await openSiteWith(files.file, files.signature, { ...parts, now: () => looks.shift() ?? NOW });
    if (!opened.ok) throw new Error(opened.code);
    looks.push(EXPIRES - 1, EXPIRES);
    expect(codeOf(timeOf(opened.target))).toBe('authorisation-expired');
    expect(codeOf(await getFromSite(opened.target, PAID))).toBe('site-stopped');
  });
  it('there is room for listed routes only, never the proof, and the proof’s own request counts towards the total', async () => {
    const target = await setUp('file', { limits: { requests: 3 } }).opened();
    expect([roomFor(target, PAID, 1, 2), roomFor(target, PAID, 1, 3)]).toEqual([true, false]);
    for (const url of [
      `https://${HOST}${PROOF_PATH}`,
      `${PAID}?x=1`,
      `${PAID}/`,
      '/api/paid',
      'https://other.example.com/',
    ]) {
      expect(roomFor(target, url, 1, 1), url).toBe(false);
    }
  });
  it('there is no room for two at once without burst permission, or while a request is open', async () => {
    const { state, opened } = setUp();
    const target = await opened();
    expect([roomFor(target, PAID, 1, 2), roomFor(target, PAID, 2, 2)]).toEqual([true, false]);
    let finish = (_reply: SiteSendResult) => {};
    state.page = () => new Promise((done) => (finish = done));
    const open = getFromSite(target, BETA);
    expect(roomFor(target, PAID, 1, 1)).toBe(false);
    finish(reply(402));
    await open;
    expect(roomFor(target, PAID, 1, 1)).toBe(true);
  });
});

describe('requests', () => {
  it('go to the checked address, with the brand’s own agent, to listed routes only', async () => {
    const { asks, opened } = setUp();
    const target = await opened();
    expect(await getFromSite(target, PAID)).toMatchObject({ ok: true, status: 402 });
    for (const url of [`https://${HOST}${PROOF_PATH}`, `${PAID}?x=1`, '/api/paid', 'https://other.example.com/', '']) {
      expect(codeOf(await getFromSite(target, url))).toBe('url-not-listed');
    }
    expect((await getFromSite(target, BETA)).ok).toBe(true);
    const same = { host: HOST, address: ADDRESS, userAgent: `${brand.slug}-check/1` };
    expect(asks).toMatchObject([
      { ...same, purpose: 'proof', path: PROOF_PATH },
      { ...same, purpose: 'page', path: '/api/paid' },
      { ...same, purpose: 'page', path: '/api/beta' },
    ]);
  });
  it('a full count refuses one route without stopping the run', async () => {
    const { opened } = setUp();
    const target = await opened();
    for (let i = 0; i < 20; i++) await getFromSite(target, PAID);
    expect(codeOf(await getFromSite(target, PAID))).toBe('run-request-limit');
    expect((await getFromSite(target, BETA)).ok).toBe(true);
  });
  it('the authorisation’s total covers the proof and every route, and one request over it is refused', async () => {
    const { asks, opened } = setUp('file', { limits: { requests: 3 } });
    const target = await opened();
    expect([(await getFromSite(target, PAID)).ok, (await getFromSite(target, BETA)).ok]).toEqual([true, true]);
    expect(codeOf(await getFromSite(target, BETA))).toBe('run-request-limit');
    // A proof that can no longer be counted stops the run.
    expect(codeOf(await recheckSite(target))).toBe('run-request-limit');
    expect([codeOf(await getFromSite(target, PAID)), asks.length]).toEqual(['site-stopped', 3]);
  });
  it('two requests at once need burst permission in the authorisation', async () => {
    const both = async (change: Readonly<Record<string, unknown>>) => {
      const { opened } = setUp('file', change);
      const target = await opened();
      return (await Promise.all([getFromSite(target, PAID), getFromSite(target, BETA)])).map(codeOf);
    };
    expect([await both({}), await both(BURST)]).toEqual([
      ['ok', 'run-request-limit'],
      ['ok', 'ok'],
    ]);
  });
  it.each([200, 204, 400, 402, 403, 404, 409])('a %i is an ordinary reply', async (status) => {
    const { state, opened } = setUp();
    state.page = async () => reply(status);
    const target = await opened();
    expect(await getFromSite(target, PAID)).toMatchObject({ ok: true, status });
    expect((await getFromSite(target, PAID)).ok).toBe(true);
  });
});

describe('sendPayment', () => {
  // Made-up text as base64: nothing here is signed.
  const seal = (copies = 1, path = '/api/paid'): SitePayment => {
    const payment = sealPayment(btoa('{"made-up":"payment"}'), HOST, path, copies);
    if (payment === null) throw new Error('not sealed');
    return payment;
  };

  it('hands the sealed payment to the sender for a counted request to that route, at the checked address', async () => {
    const { asks, opened } = setUp();
    const target = await opened();
    const payment = seal();
    expect(await sendPayment(target, PAID, payment)).toMatchObject({ ok: true, status: 402 });
    const ask = asks[1];
    expect([ask?.payment === payment, ask?.path, ask?.address, ask?.purpose]).toEqual([
      true,
      '/api/paid',
      ADDRESS,
      'page',
    ]);
    expect(requestsSent(target, '/api/paid')).toBe(1);
  });
  it('getFromSite and the proof never carry one, even if a caller passes one', async () => {
    const { asks, opened } = setUp();
    const target = await opened();
    await (getFromSite as (...args: unknown[]) => Promise<unknown>)(target, PAID, seal());
    await (recheckSite as (...args: unknown[]) => Promise<unknown>)(target, seal());
    expect(asks.map((ask) => [ask.purpose, 'payment' in ask])).toEqual([
      ['proof', false],
      ['page', false],
      ['proof', false],
    ]);
  });
  it.each<[string, string, string, () => unknown]>([
    ['an address that is not listed', 'url-not-listed', `${PAID}?x=1`, () => seal()],
    ['the proof address', 'url-not-listed', `https://${HOST}${PROOF_PATH}`, () => seal()],
    ['no payment at all', 'no-payment', PAID, () => undefined],
  ])('%s: nothing is sent, and the run stops', async (_name, code, url, make) => {
    const { asks, opened } = setUp();
    const target = await opened();
    expect(codeOf(await sendPayment(target, url, make() as SitePayment))).toBe(code);
    expect([codeOf(await getFromSite(target, PAID)), asks.length]).toEqual(['site-stopped', 1]);
  });
  it('a full request count stops the run', async () => {
    const { asks, opened } = setUp('file', { limits: { requests: 1 } });
    const target = await opened();
    expect(codeOf(await sendPayment(target, PAID, seal()))).toBe('run-request-limit');
    expect([codeOf(await getFromSite(target, PAID)), asks.length]).toEqual(['site-stopped', 1]);
  });
  it('two at once without burst permission: one goes, and the run stops', async () => {
    const { asks, opened } = setUp();
    const target = await opened();
    const payment = seal(2);
    const both = await Promise.all([sendPayment(target, PAID, payment), sendPayment(target, PAID, payment)]);
    expect(both.map(codeOf)).toEqual(['ok', 'run-request-limit']);
    expect([codeOf(await getFromSite(target, PAID)), asks.length]).toEqual(['site-stopped', 2]);
  });
  it('ten at once all start before any reply, so one that stops the run does not cut off the others', async () => {
    const { asks, state, opened } = setUp('file', BURST);
    const target = await opened();
    const payment = seal(10);
    let n = 0;
    state.page = async () => reply(++n === 1 ? 429 : 402);
    const all = Array.from({ length: 10 }, () => sendPayment(target, PAID, payment));
    expect(asks.length).toBe(11);
    expect((await Promise.all(all)).map(codeOf)).toEqual(['site-busy', ...Array.from({ length: 9 }, () => 'ok')]);
    expect(codeOf(await sendPayment(target, PAID, seal()))).toBe('site-stopped');
    expect(asks.length).toBe(11);
  });
  it('a target that is not real, a stopped run and an ended authorisation send nothing', async () => {
    const { asks, state, opened } = setUp();
    const target = await opened();
    for (const fake of [{}, { ...target }, null] as SiteTarget[]) {
      expect(codeOf(await sendPayment(fake, PAID, seal()))).toBe('target-not-open');
    }
    state.now = EXPIRES;
    expect(codeOf(await sendPayment(target, PAID, seal()))).toBe('authorisation-expired');
    state.now = NOW;
    expect([codeOf(await sendPayment(target, PAID, seal())), asks.length]).toEqual(['site-stopped', 1]);
  });
  it.each([301, 401, 429, 500])('a %i stops the run', async (status) => {
    const { state, opened } = setUp();
    const target = await opened();
    state.page = async () => reply(status);
    expect((await sendPayment(target, PAID, seal())).ok).toBe(false);
    expect(codeOf(await getFromSite(target, PAID))).toBe('site-stopped');
  });
});

describe('stop rules', () => {
  const failed = (code: Exclude<SiteSendResult, { ok: true }>['code']): SiteSendResult => ({ ok: false, code });
  it.each<[string, SiteSendResult]>([
    ['site-busy', reply(429)],
    ['site-error', reply(500)],
    ['site-error', reply(502)],
    ['site-error', reply(503)],
    ['site-error', reply(599)],
    ['site-redirect', reply(301)],
    ['site-redirect', reply(302)],
    ['site-redirect', reply(304)],
    ['site-redirect', reply(308)],
    ['login-required', reply(401)],
    ['login-required', reply(407)],
    ['site-certificate', failed('site-certificate')],
    ['site-connection', failed('site-connection')],
    ['site-timeout', failed('site-timeout')],
    ['site-reply-too-large', failed('site-reply-too-large')],
  ])('%s stops the run for good: %j', async (code, result) => {
    const { state, asks, opened } = setUp();
    const target = await opened();
    state.page = async () => result;
    expect(stepAndCode(await getFromSite(target, PAID))).toBe(`request ${code}`);
    state.page = async () => reply(402);
    for (const url of [PAID, BETA]) expect(codeOf(await getFromSite(target, url))).toBe('site-stopped');
    expect([codeOf(await recheckSite(target)), codeOf(stopForChangedTerms(target))]).toEqual([
      'site-stopped',
      'site-stopped',
    ]);
    // The first proof and the one request: nothing after the stop.
    expect(asks.length).toBe(2);
  });
  it('a request in flight when the run stops still finishes, and nothing new starts', async () => {
    const { state, asks, opened } = setUp('file', BURST);
    const target = await opened();
    let finish: (r: SiteSendResult) => void = () => {};
    state.page = () => new Promise((done) => (finish = done));
    const first = getFromSite(target, PAID);
    state.page = async () => reply(429);
    expect(codeOf(await getFromSite(target, BETA))).toBe('site-busy');
    expect(codeOf(await getFromSite(target, PAID))).toBe('site-stopped');
    finish(reply(200, 'hello'));
    expect(await first).toMatchObject({ ok: true, status: 200 });
    expect(asks.length).toBe(3);
  });
  it('changed payment terms, and the end of the authorisation, stop it too', async () => {
    const changed = setUp();
    const one = await changed.opened();
    expect(codeOf(stopForChangedTerms(one))).toBe('terms-changed');
    expect(codeOf(await getFromSite(one, PAID))).toBe('site-stopped');
    for (const now of [EXPIRES, STARTS - 1, Number.NaN]) {
      const { state, asks, opened } = setUp();
      const target = await opened();
      state.now = now;
      expect(codeOf(await getFromSite(target, PAID))).toBe('authorisation-expired');
      state.now = NOW;
      expect([codeOf(await getFromSite(target, PAID)), asks.length]).toEqual(['site-stopped', 1]);
    }
  });
});

describe('recheckSite', () => {
  it('checks the time and fetches the proof again, at the same address, with no new lookup', async () => {
    const { log, asks, state, opened } = setUp();
    const target = await opened();
    state.addresses = async () => ['1.1.1.1'];
    const before = log.length;
    expect(await recheckSite(target)).toEqual({ ok: true });
    expect(log.slice(before)).toEqual(['time', `GET ${PROOF_PATH}`, 'time']);
    expect(asks.map((a) => a.address)).toEqual([ADDRESS, ADDRESS]);
  });
  it('a file proof removed mid-run stops the run', async () => {
    const { state, asks, opened } = setUp();
    const target = await opened();
    expect([(await getFromSite(target, PAID)).ok, (await recheckSite(target)).ok]).toEqual([true, true]);
    state.proof = async () => reply(404);
    expect(stepAndCode(await recheckSite(target))).toBe('proof proof-not-found');
    const sent = asks.length;
    expect([codeOf(await getFromSite(target, PAID)), codeOf(await recheckSite(target))]).toEqual([
      'site-stopped',
      'site-stopped',
    ]);
    expect(asks.length).toBe(sent);
  });
  it('a DNS proof removed mid-run stops the run', async () => {
    const { state, opened } = setUp('dns');
    const target = await opened();
    expect((await recheckSite(target)).ok).toBe(true);
    state.txt = async () => [];
    expect(codeOf(await recheckSite(target))).toBe('proof-not-found');
    expect(codeOf(await getFromSite(target, PAID))).toBe('site-stopped');
  });
  it('says no if the authorisation has ended, or if the run stops while the proof is being fetched', async () => {
    const ended = setUp();
    const one = await ended.opened();
    ended.state.now = EXPIRES;
    expect([codeOf(await recheckSite(one)), ended.asks.length]).toEqual(['authorisation-expired', 1]);
    const { files, state, opened } = setUp('file', BURST);
    const target = await opened();
    let finish: (r: SiteSendResult) => void = () => {};
    state.proof = () => new Promise((done) => (finish = done));
    const pending = recheckSite(target);
    state.page = async () => reply(500);
    expect(codeOf(await getFromSite(target, PAID))).toBe('site-error');
    finish(reply(200, files.line));
    expect(codeOf(await pending)).toBe('site-stopped');
  });
});

describe('with the real sender, on 127.0.0.1', () => {
  const certificate = throwawayCertificate(HOST);
  /** The checked address's traffic goes to the local server; every address asked for is kept. */
  async function local(handler: Parameters<typeof startLocalHttps>[1]) {
    const s = setUp('file', BURST);
    const server = await startLocalHttps(certificate, handler);
    const addresses: string[] = [];
    const parts: GateParts = {
      ...s.parts,
      send: (ask) => {
        addresses.push(ask.address);
        const via = { port: server.port, ca: [certificate.cert], totalMs: 5000, idleMs: 2000 };
        return sendSiteGetVia({ ...ask, address: '127.0.0.1' }, via);
      },
    };
    return { ...s, server, addresses, open: () => openSiteWith(s.files.file, s.files.signature, parts) };
  }

  it('end to end: the proof, a page, the proof again, then a proof that has gone', async () => {
    let line = '';
    const s = await local((req, res) => {
      if (req.url !== PROOF_PATH) res.writeHead(402).end('pay');
      else if (line === '') res.writeHead(404).end();
      else res.end(line);
    });
    try {
      line = `${s.files.line}\n`;
      const r = await s.open();
      if (!r.ok) throw new Error(r.code);
      const page = await getFromSite(r.target, PAID);
      expect([page.ok && page.status, page.ok && Buffer.from(page.body).toString()]).toEqual([402, 'pay']);
      expect((await recheckSite(r.target)).ok).toBe(true);
      line = '';
      expect(codeOf(await recheckSite(r.target))).toBe('proof-not-found');
      expect(codeOf(await getFromSite(r.target, PAID))).toBe('site-stopped');
      expect(s.server.seen.map((x) => x.url)).toEqual([PROOF_PATH, '/api/paid', PROOF_PATH, PROOF_PATH]);
      for (const seen of s.server.seen) {
        expect(seen.serverName).toBe(HOST);
        expect(seen.headers).toEqual(expect.arrayContaining([`Host: ${HOST}`, `User-Agent: ${brand.slug}-check/1`]));
      }
      expect(s.addresses).toEqual([ADDRESS, ADDRESS, ADDRESS, ADDRESS]);
    } finally {
      await s.server.close();
    }
  });
  it('a payment sealed for another route is never sent, and the run stops', async () => {
    const s = await local((_req, res) => void res.end(s.files.line));
    try {
      const r = await s.open();
      if (!r.ok) throw new Error(r.code);
      const payment = sealPayment(btoa('made-up'), HOST, '/api/beta', 10);
      expect(codeOf(await sendPayment(r.target, PAID, payment as SitePayment))).toBe('no-payment');
      expect(codeOf(await sendPayment(r.target, BETA, payment as SitePayment))).toBe('site-stopped');
      expect(s.server.seen.map((x) => x.url)).toEqual([PROOF_PATH]);
    } finally {
      await s.server.close();
    }
  });
  it('two requests open: a proof check that times out is cancelled, and the page request still finishes', async () => {
    const held: { url: string | undefined; res: ServerResponse }[] = [];
    let hold = false;
    const s = await local((req, res) => {
      if (hold) held.push({ url: req.url, res });
      else res.end(s.files.line);
    });
    try {
      const r = await s.open();
      if (!r.ok) throw new Error(r.code);
      hold = true;
      const page = getFromSite(r.target, PAID);
      const recheck = recheckSite(r.target);
      await vi.waitFor(() => expect(held.length).toBe(2));
      const proofClosed = new Promise((done) => held.find((h) => h.url === PROOF_PATH)?.res.on('close', done));
      s.state.timeUp();
      expect(codeOf(await recheck)).toBe('proof-timeout');
      await proofClosed;
      held.find((h) => h.url === '/api/paid')?.res.end('hello');
      expect(await page).toMatchObject({ ok: true, status: 200 });
      expect(codeOf(await getFromSite(r.target, PAID))).toBe('site-stopped');
    } finally {
      await s.server.close();
    }
  });
});

describe('the sentences and the page', () => {
  it('every sentence passes the wording lint', () => {
    for (const text of Object.values(GATE_SENTENCES)) expect(lintWording(text), text).toEqual([]);
  });
  it('the page says when the first GET happens, and what a hosted version should do', () => {
    const page = readFileSync(new URL('../docs/site-authorisation.md', import.meta.url), 'utf8');
    expect(page).toContain(
      'With the file method, the first GET to the proof URL happens before ownership is proven: one request, to one fixed path, with fixed headers.',
    );
    expect(page).toContain('A hosted version should check a DNS proof first');
  });
});
