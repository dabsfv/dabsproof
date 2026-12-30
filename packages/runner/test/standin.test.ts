// Unit tests for the stand-in facilitator, a fake for tests only. Every request goes to a stand-in
// on 127.0.0.1 with a port the operating system picks; each one is stopped after its test. These
// tests say nothing about how any real facilitator, or the real client's reply schemas, behave.
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_STANDIN_BODY_BYTES, type StandIn, type StandInOptions, startStandIn } from '../src/index.js';

const running: StandIn[] = [];
afterEach(async () => {
  for (const s of running.splice(0)) await s.stop();
});

async function start(options: Omit<StandInOptions, 'host'>): Promise<StandIn> {
  const r = await startStandIn({ host: '127.0.0.1', ...options });
  if (!r.ok) throw new Error(r.code);
  running.push(r);
  return r;
}
const post = (s: StandIn, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${s.origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const request = {
  x402Version: 2,
  paymentPayload: {},
  paymentRequirements: { scheme: 'exact', network: 'eip155:84532' },
};
const HEX64 = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/;

describe('the stand-in facilitator (a fake for tests only)', () => {
  it('refuses any host but the literal 127.0.0.1', async () => {
    for (const host of ['localhost', '0.0.0.0', '::1', '127.0.0.2', 'example.test', '', 12345, undefined]) {
      expect(await startStandIn({ host, mode: 'always-valid' })).toEqual({
        ok: false,
        code: 'host-not-loopback-literal',
      });
    }
  });
  it('always-valid: verify, settle and supported reply 200 with the planned shapes', async () => {
    const s = await start({ mode: 'always-valid' });
    const v = await post(s, '/verify', request);
    expect(v.status).toBe(200);
    expect(await v.json()).toEqual({ isValid: true });
    const st = await post(s, '/settle', request);
    expect(st.status).toBe(200);
    const settled = (await st.json()) as { success?: unknown; network?: unknown; transaction?: unknown };
    expect(settled.success).toBe(true);
    expect(settled.network).toBe('eip155:84532');
    expect(typeof settled.transaction === 'string' && settled.transaction.startsWith('stand-in-')).toBe(true);
    const sup = await fetch(`${s.origin}/supported`);
    expect(sup.status).toBe(200);
    expect(await sup.json()).toEqual({
      kinds: [
        { x402Version: 2, scheme: 'exact', network: 'eip155:84532' },
        { x402Version: 2, scheme: 'upto', network: 'eip155:84532' },
      ],
      extensions: [],
      signers: {},
    });
    expect(s.seen().counts).toEqual({ verify: 1, settle: 1, supported: 1, other: 0, refused: 0 });
  });
  it('error: each path replies 500 with the code body', async () => {
    const s = await start({ mode: 'error' });
    for (const r of [
      await post(s, '/verify', request),
      await post(s, '/settle', request),
      await fetch(`${s.origin}/supported`),
    ]) {
      expect(r.status).toBe(500);
      expect(await r.json()).toEqual({ error: 'stand-in-error' });
    }
  });
  it('timeout: a short client deadline is cut off, and stop() ends a held request at once', async () => {
    const a = await start({ mode: 'timeout', holdMs: 1000 });
    const t1 = Date.now();
    const cut = await fetch(`${a.origin}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(200),
    }).then(
      () => 'answered',
      () => 'cut off',
    );
    // The client's own 200 ms deadline ends it, well before the stand-in's 1000 ms hold.
    expect(cut).toBe('cut off');
    expect(Date.now() - t1 < 900).toBe(true);
    const b = await start({ mode: 'timeout', holdMs: 2000 });
    const held = fetch(`${b.origin}/supported`).then(
      () => 'answered',
      () => 'closed',
    );
    for (let i = 0; i < 50 && b.seen().counts.supported === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(b.seen().counts.supported).toBe(1);
    const t0 = Date.now();
    await b.stop();
    expect(await held).toBe('closed');
    expect(Date.now() - t0 < 500).toBe(true);
  });
  it('a 21st request is refused and counted', async () => {
    const s = await start({ mode: 'always-valid' });
    for (let i = 0; i < 20; i++) expect((await fetch(`${s.origin}/supported`)).status).toBe(200);
    const r = await fetch(`${s.origin}/supported`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'stand-in-request-limit' });
    expect(s.seen().counts).toMatchObject({ supported: 20, refused: 1 });
  });
  it('a body over 1 MiB is refused with 413, counted, and its connection closed', async () => {
    const s = await start({ mode: 'always-valid' });
    const r = await fetch(`${s.origin}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(MAX_STANDIN_BODY_BYTES + 1),
    });
    expect(r.status).toBe(413);
    expect(r.headers.get('connection')).toBe('close');
    expect(await r.json()).toEqual({ error: 'stand-in-body-too-large' });
    expect(s.seen().counts).toMatchObject({ verify: 0, refused: 1 });
    expect(s.seen().requests.length).toBe(0);
  });
  it('an unknown path gives 404 and is counted as other', async () => {
    const s = await start({ mode: 'always-valid' });
    const r = await fetch(`${s.origin}/anything`);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'not-found' });
    expect(s.seen().counts).toMatchObject({ other: 1, verify: 0 });
  });
  it('the log keeps counts, key names and header names only', async () => {
    const s = await start({ mode: 'always-valid' });
    const signature = randomBytes(48).toString('base64');
    const headerValue = randomBytes(24).toString('base64');
    await post(
      s,
      '/verify',
      { ...request, paymentPayload: { x402Version: 2, payload: { signature } } },
      { 'x-test-auth': headerValue },
    );
    const log = s.seen();
    const text = JSON.stringify(log);
    expect(text.includes(signature)).toBe(false);
    expect(text.includes(headerValue)).toBe(false);
    expect(HEX64.test(text)).toBe(false);
    const [req] = log.requests;
    expect(req?.path).toBe('/verify');
    expect(req?.topKeys).toEqual(['x402Version', 'paymentPayload', 'paymentRequirements']);
    expect(req?.x402Version).toBe(2);
    expect(req?.scheme).toBe('exact');
    expect(req?.network).toBe('eip155:84532');
    expect(req?.headerNames.includes('x-test-auth')).toBe(true);
    expect((req?.bodyLength ?? 0) > 0).toBe(true);
  });
  it('mode and hold options are checked', async () => {
    const at = (o: Record<string, unknown>) =>
      startStandIn({ host: '127.0.0.1', mode: 'always-valid', ...o } as StandInOptions);
    expect(await at({ mode: 'approve-everything' })).toEqual({ ok: false, code: 'mode-unknown' });
    expect(await at({ mode: 'timeout', holdMs: 2001 })).toEqual({ ok: false, code: 'hold-too-long' });
    expect(await at({ mode: 'timeout', holdMs: -1 })).toEqual({ ok: false, code: 'hold-invalid' });
    expect(await at({ mode: 'timeout', holdMs: 1.5 })).toEqual({ ok: false, code: 'hold-invalid' });
  });
  it('setMode from always-valid to error changes later replies to 500, and the counts keep growing', async () => {
    const s = await start({ mode: 'always-valid' });
    expect((await post(s, '/verify', request)).status).toBe(200);
    expect(s.setMode('error')).toEqual({ ok: true });
    expect(s.setMode('error')).toEqual({ ok: true });
    const v = await post(s, '/verify', request);
    expect(v.status).toBe(500);
    expect(await v.json()).toEqual({ error: 'stand-in-error' });
    expect((await fetch(`${s.origin}/supported`)).status).toBe(500);
    expect(s.seen().counts).toMatchObject({ verify: 2, supported: 1 });
    expect(s.seen().requests.length).toBe(3);
  });
  it('setMode to timeout and back works; a request already held stays held until stop() releases it at once', async () => {
    const s = await start({ mode: 'always-valid', holdMs: 1000 });
    expect(s.setMode('timeout')).toEqual({ ok: true });
    const cut = await fetch(`${s.origin}/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(200),
    }).then(
      () => 'answered',
      () => 'cut off',
    );
    expect(cut).toBe('cut off');
    expect(s.setMode('always-valid')).toEqual({ ok: true });
    expect((await fetch(`${s.origin}/supported`)).status).toBe(200);
    expect(s.setMode('timeout')).toEqual({ ok: true });
    let settled = false;
    const held = post(s, '/settle', request).then(
      () => 'answered',
      () => 'closed',
    );
    held.then(() => {
      settled = true;
    });
    for (let i = 0; i < 50 && s.seen().counts.settle === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(s.seen().counts.settle).toBe(1);
    // Switching back does not answer the request already held.
    expect(s.setMode('always-valid')).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(settled).toBe(false);
    const t0 = Date.now();
    await s.stop();
    expect(await held).toBe('closed');
    expect(Date.now() - t0 < 500).toBe(true);
  });
  it('an unknown mode gives mode-unknown and the mode does not change', async () => {
    const s = await start({ mode: 'error' });
    for (const m of ['approve-everything', undefined, 7])
      expect(s.setMode(m)).toEqual({ ok: false, code: 'mode-unknown' });
    expect((await post(s, '/verify', request)).status).toBe(500);
  });
  it('setMode after stop gives stopped', async () => {
    const s = await start({ mode: 'always-valid' });
    await s.stop();
    expect(s.setMode('error')).toEqual({ ok: false, code: 'stopped' });
  });
});

// validBefore marks and per-settle transaction values. A payment here is a plain object made in the test;
// it is not signed and is not a payment.
const paymentWith = (authorization: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  ...request,
  paymentPayload: { x402Version: 2, payload: { authorization, ...extra } },
});
const marksOf = (s: StandIn) => s.seen().marks.map((m) => [m.path, m.validBefore]);

describe('the stand-in: validBefore marks and transaction values', () => {
  it('records the validBefore of each /verify and /settle call, distinct for distinct payments; the shapes are unchanged', async () => {
    const s = await start({ mode: 'always-valid' });
    await post(s, '/verify', paymentWith({ validBefore: '1000' }));
    await post(s, '/settle', paymentWith({ validBefore: '2000' }));
    await post(s, '/verify', paymentWith({ validBefore: '2000' }));
    await post(s, '/settle', paymentWith({ validBefore: '1000' }));
    await fetch(`${s.origin}/supported`);
    expect(marksOf(s)).toEqual([
      ['/verify', '1000'],
      ['/settle', '2000'],
      ['/verify', '2000'],
      ['/settle', '1000'],
    ]);
    expect(s.seen().counts).toEqual({ verify: 2, settle: 2, supported: 1, other: 0, refused: 0 });
    for (const r of s.seen().requests) {
      expect(Object.keys(r).sort()).toEqual(
        ['bodyLength', 'headerNames', 'json', 'method', 'network', 'path', 'scheme', 'topKeys', 'x402Version'].sort(),
      );
    }
  });

  it.each([
    { name: 'missing', body: paymentWith({}) },
    { name: 'a number, not a string', body: paymentWith({ validBefore: 1000 }) },
    { name: 'a decimal', body: paymentWith({ validBefore: '10.5' }) },
    { name: 'negative', body: paymentWith({ validBefore: '-1' }) },
    { name: 'hex', body: paymentWith({ validBefore: '0x10' }) },
    { name: 'empty', body: paymentWith({ validBefore: '' }) },
    { name: 'a leading space', body: paymentWith({ validBefore: ' 100' }) },
    { name: 'longer than 78 digits', body: paymentWith({ validBefore: '9'.repeat(79) }) },
    { name: 'an array', body: paymentWith({ validBefore: ['1000'] }) },
    { name: 'no authorization', body: { ...request, paymentPayload: { payload: {} } } },
    { name: 'no paymentPayload', body: { x402Version: 2 } },
    { name: 'a body that is not JSON', body: null },
  ])('validBefore $name: null', async ({ body }) => {
    const s = await start({ mode: 'always-valid' });
    if (body === null) {
      await fetch(`${s.origin}/verify`, { method: 'POST', body: 'not json {' });
    } else {
      await post(s, '/verify', body);
    }
    expect(marksOf(s)).toEqual([['/verify', null]]);
  });

  it('records validBefore in the error and timeout modes too, and only on /verify and /settle', async () => {
    const s = await start({ mode: 'error', holdMs: 50 });
    await post(s, '/settle', paymentWith({ validBefore: '3000' }));
    await post(s, '/other', paymentWith({ validBefore: '4000' }));
    s.setMode('timeout');
    await post(s, '/verify', paymentWith({ validBefore: '5000' })).catch(() => null);
    expect(marksOf(s)).toEqual([
      ['/settle', '3000'],
      ['/verify', '5000'],
    ]);
    expect(s.seen().counts).toMatchObject({ settle: 1, other: 1, verify: 1 });
  });

  it('gives each /settle reply its own transaction value, stand-in-<random>-<n>, with one random part per stand-in', async () => {
    const s = await start({ mode: 'always-valid' });
    const tx: string[] = [];
    for (let i = 0; i < 3; i++) {
      tx.push(((await (await post(s, '/settle', request)).json()) as { transaction: string }).transaction);
    }
    expect(tx.every((t) => /^stand-in-[0-9a-f]{8}-[1-3]$/.test(t))).toBe(true);
    expect(new Set(tx).size).toBe(3);
    expect(tx.map((t) => t.slice(-1))).toEqual(['1', '2', '3']);
    expect(new Set(tx.map((t) => t.slice(0, -2))).size).toBe(1);
    const other = await start({ mode: 'always-valid' });
    const first = ((await (await post(other, '/settle', request)).json()) as { transaction: string }).transaction;
    expect(first.endsWith('-1')).toBe(true);
    expect(first.slice(0, -2)).not.toBe(tx[0]?.slice(0, -2));
  });

  it('CANARY: nothing from the nonce, signature, payer or an extra header reaches the log, a reply or an error text', async () => {
    const tag = randomBytes(6).toString('hex');
    const canary = {
      nonce: `CANARY-nonce-${tag}`,
      signature: `CANARY-signature-${tag}`,
      payer: `CANARY-payer-${tag}`,
      header: `CANARY-header-${tag}`,
      validBefore: `CANARY-validBefore-${tag}`,
    };
    const good = paymentWith(
      { from: canary.payer, nonce: canary.nonce, validBefore: '6000' },
      { signature: canary.signature },
    );
    const bad = paymentWith(
      { from: canary.payer, nonce: canary.nonce, validBefore: canary.validBefore },
      { signature: canary.signature },
    );
    const headers = { 'x-extra': canary.header, 'payment-signature': canary.header };
    const s = await start({ mode: 'always-valid', holdMs: 50, maxRequests: 8 });
    const texts: string[] = [];
    const keep = async (r: Promise<Response>) => {
      try {
        const res = await r;
        texts.push(await res.text(), JSON.stringify([...res.headers]));
      } catch (e) {
        texts.push(String(e));
      }
    };
    for (const path of ['/verify', '/settle', '/other']) {
      await keep(post(s, path, good, headers));
      await keep(post(s, path, bad, headers));
    }
    texts.push(JSON.stringify(s.setMode('error')));
    await keep(post(s, '/verify', good, headers));
    texts.push(JSON.stringify(s.setMode('timeout')));
    await keep(post(s, '/settle', good, headers));
    texts.push(JSON.stringify(s.setMode('always-valid')));
    // Past the limit, and a body past the cap: both refused, with their error texts kept.
    await keep(post(s, '/verify', good, headers));
    await keep(
      fetch(`${s.origin}/verify`, {
        method: 'POST',
        headers,
        body: `${JSON.stringify(good)}${' '.repeat(MAX_STANDIN_BODY_BYTES)}`,
      }),
    );
    const log = s.seen();
    const all = [JSON.stringify(log), ...texts].join('\n');
    for (const value of Object.values(canary)) expect(all.includes(value)).toBe(false);
    expect(all.includes('CANARY')).toBe(false);
    expect(log.marks.filter((m) => m.validBefore !== null).map((m) => [m.path, m.validBefore])).toEqual([
      ['/verify', '6000'],
      ['/settle', '6000'],
      ['/verify', '6000'],
      ['/settle', '6000'],
    ]);
  });
});
