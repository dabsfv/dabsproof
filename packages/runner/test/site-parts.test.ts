// The real parts. The DNS tests use real resolvers, pointed only at a UDP socket on 127.0.0.1 that stays
// silent until a test tells it to answer. No real DNS server is ever asked. This computer's own addresses are
// checked by yes or no only, so none can be in a failure message.
import { createSocket, type RemoteInfo } from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import type { networkInterfaces } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SiteAuthorisation } from '../src/site-authorisation.js';
import { newStepOn, RESOLVER_OPTIONS, realParts } from '../src/site-parts.js';
import { checkSiteProof } from '../src/site-proof.js';
import { checkAddresses, lookUpSite } from '../src/site-target.js';

const fake = vi.hoisted(() => ({ interfaces: null as null | (() => unknown) }));
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>();
  return {
    ...os,
    networkInterfaces: () =>
      (fake.interfaces === null ? os.networkInterfaces() : fake.interfaces()) as ReturnType<typeof networkInterfaces>,
  };
});

const HOST = 'staging.example.com';
const ADDRESS = '8.8.8.8';
/** Only the parts that the lookup and the proof read. */
const AUTHORISATION = {
  host: HOST,
  publicKey: Buffer.alloc(32, 7).toString('base64'),
  proof: { method: 'dns', url: null },
} as unknown as SiteAuthorisation;

let closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers) close();
  closers = [];
  fake.interfaces = null;
  vi.useRealTimers();
});

interface Query {
  readonly name: string;
  readonly type: number;
  /** Answers an A query with ADDRESS, and any other with no records. */
  readonly answer: () => void;
}
/** A UDP socket on 127.0.0.1 that keeps every query and says nothing by itself. */
async function silentDns() {
  const queries: Query[] = [];
  const socket = createSocket('udp4');
  socket.on('message', (message: Buffer, from: RemoteInfo) => {
    const labels: string[] = [];
    let at = 12;
    for (let n = message[at] ?? 0; n > 0; n = message[at] ?? 0) {
      labels.push(message.toString('latin1', at + 1, at + 1 + n));
      at += n + 1;
    }
    const question = message.subarray(12, at + 5);
    const type = message.readUInt16BE(at + 1);
    const found = type === 1;
    // The query's ID, "answer", one question, then one record or none.
    const start = Buffer.from([message[0] ?? 0, message[1] ?? 0, 0x81, 0x80, 0, 1, 0, found ? 1 : 0, 0, 0, 0, 0]);
    const record = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...ADDRESS.split('.').map(Number)]);
    const reply = Buffer.concat([start, question, ...(found ? [record] : [])]);
    queries.push({ name: labels.join('.'), type, answer: () => socket.send(reply, from.port, from.address) });
  });
  await new Promise<void>((done) => socket.bind(0, '127.0.0.1', done));
  closers.push(() => socket.close());
  const server = `127.0.0.1:${socket.address().port}`;
  /** A step like a real one, whose resolver knows this socket and no other server. */
  const step = () => {
    const resolver = new Resolver(RESOLVER_OPTIONS);
    resolver.setServers([server]);
    expect(resolver.getServers()).toEqual([server]);
    const made = newStepOn(resolver);
    closers.push(made.cancel);
    return made;
  };
  return { queries, step };
}
const codeOf = (e: unknown) => (e as { code?: unknown }).code;

describe('each step has its own resolver and signal', () => {
  it('two lookups open: cancelling one leaves the other to finish', async () => {
    const { queries, step } = await silentDns();
    const first = step();
    const second = step();
    const one = first.resolve4(HOST).catch(codeOf);
    const two = second.resolve4(HOST);
    await vi.waitFor(() => expect(queries.length).toBe(2));
    first.cancel();
    expect(await one).toBe('ECANCELLED');
    expect([first.signal.aborted, second.signal.aborted]).toEqual([true, false]);
    for (const query of queries) query.answer();
    expect(await two).toEqual([ADDRESS]);
    // Each asked once.
    expect(queries.map((q) => q.name)).toEqual([HOST, HOST]);
  });
  it('a proof check that times out cancels its own lookups, not an address lookup going on beside it', async () => {
    const { queries, step } = await silentDns();
    const forProof = step();
    const forLookup = step();
    let timeUp = (): void => {};
    const proof = checkSiteProof(new Uint8Array(1), AUTHORISATION, {
      ...forProof,
      get: () => Promise.reject(new Error('not used')),
      startTimer: (_ms, done) => {
        timeUp = done;
        return () => {};
      },
    });
    const lookup = lookUpSite(AUTHORISATION, {
      ...forLookup,
      startTimer: realParts.startTimer,
      ownAddresses: ['127.0.0.1'],
      settings: {},
      startupFlags: [],
    });
    await vi.waitFor(() => expect(queries.length).toBe(4));
    timeUp();
    expect(await proof).toMatchObject({ ok: false, code: 'proof-timeout' });
    expect([forProof.signal.aborted, forLookup.signal.aborted]).toEqual([true, false]);
    for (const query of queries) query.answer();
    expect(await lookup).toMatchObject({ ok: true, address: { address: ADDRESS } });
    // A and AAAA for the lookup; CNAME and TXT for the proof.
    expect(queries.map((q) => q.type).sort((a, b) => a - b)).toEqual([1, 5, 16, 28]);
  });
  it('a real step is new each time, and can be cancelled when nothing is open', () => {
    const [one, two] = [realParts.newStep(), realParts.newStep()];
    one.cancel();
    one.cancel();
    expect([one.signal.aborted, two.signal.aborted]).toEqual([true, false]);
  });
});

describe('the clock and the timer', () => {
  it('the time is whole seconds', () => {
    vi.useFakeTimers({ now: 1_765_000_000_999 });
    expect(realParts.now()).toBe(1_765_000_000);
  });
  it('the timer calls back once at its time, and not at all once stopped', () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    realParts.startTimer(5000, () => calls.push('kept'));
    const stop = realParts.startTimer(5000, () => calls.push('stopped'));
    vi.advanceTimersByTime(4999);
    expect(calls).toEqual([]);
    stop();
    vi.advanceTimersByTime(60_000);
    expect(calls).toEqual(['kept']);
  });
});

describe('own addresses and Node’s settings', () => {
  const ownCode = () => {
    const r = checkAddresses([], realParts.ownAddresses());
    return r.ok ? 'ok' : r.code;
  };
  it('this computer’s real addresses can be read, and include loopback', () => {
    expect([ownCode(), realParts.ownAddresses()?.includes('127.0.0.1')]).toEqual(['ok', true]);
  });
  it('lists every address of every interface, read again each time', () => {
    fake.interfaces = () => ({
      lo0: [{ address: '127.0.0.1' }, { address: '::1' }],
      en0: [{ address: '192.168.1.20' }],
    });
    expect(realParts.ownAddresses()).toEqual(['127.0.0.1', '::1', '192.168.1.20']);
    fake.interfaces = () => ({ lo0: [{ address: '127.0.0.1' }], gone: undefined });
    expect(realParts.ownAddresses()).toEqual(['127.0.0.1']);
  });
  it('an empty or unreadable list is refused', () => {
    const boom = () => {
      throw new Error('zqmarker');
    };
    for (const interfaces of [boom, () => ({}), () => ({ lo0: [] }), () => null, () => ({ lo0: [{ address: 'x' }] })]) {
      fake.interfaces = interfaces;
      expect(ownCode()).toBe('own-addresses-unknown');
    }
  });
  it('the settings and the startup flags are this process’s own', () => {
    expect([realParts.settings() === process.env, realParts.startupFlags() === process.execArgv]).toEqual([true, true]);
  });
});
