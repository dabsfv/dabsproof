// The real openSite and the real sender, to show which certificates they trust. Node's https.request is
// replaced by a recorder that connects to nothing, and the real clock and resolver by fakes, so there is no
// network and no DNS here.
import { EventEmitter } from 'node:events';
import type { RequestOptions } from 'node:https';
import { rootCertificates } from 'node:tls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunBudget } from '../src/run-budget.js';
import { getFromSite, openSite } from '../src/site-gate.js';
import { type SiteAsk, sendSiteGet } from '../src/site-send.js';
import { throwawayCertificate } from './local-https.js';
import { HOST, NOW, PAID, PROOF_PATH, signedFiles } from './site-files.js';

const fake = vi.hoisted(() => ({ requests: [] as unknown[], line: '' }));
vi.mock('node:https', async (original) => ({
  ...(await original<typeof import('node:https')>()),
  request: (options: unknown) => {
    fake.requests.push(options);
    const request = Object.assign(new EventEmitter(), { destroy: () => {}, end: () => {} });
    queueMicrotask(() => request.emit('error', new Error('recorded only')));
    return request;
  },
}));
vi.mock('../src/site-parts.js', () => {
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  return {
    realParts: {
      now: () => NOW,
      startTimer: () => () => {},
      newStep: () => ({
        resolve4: async () => ['8.8.8.8'],
        resolve6: none,
        resolveTxt: async () => [[fake.line]],
        resolveCname: none,
        signal: new AbortController().signal,
        cancel: () => {},
      }),
      ownAddresses: () => ['127.0.0.1'],
      settings: () => ({}),
      startupFlags: () => [],
    },
  };
});

const SLIPPED_IN = { ca: [throwawayCertificate(HOST).cert], port: 8443, rejectUnauthorized: false, send: () => {} };
beforeEach(() => {
  fake.requests = [];
});
/** What each recorded request would have used. Yes or no for the list, which is long. */
const used = () =>
  (fake.requests as RequestOptions[]).map((o) => ({
    path: o.path,
    port: o.port,
    builtInList: JSON.stringify(o.ca) === JSON.stringify(rootCertificates),
    rejectUnauthorized: o.rejectUnauthorized,
    otherTrust: ['cert', 'key', 'pfx', 'crl', 'secureContext', 'checkServerIdentity'].filter((name) => name in o),
  }));
const trusted = (path: string) => ({
  path,
  port: 443,
  builtInList: true,
  rejectUnauthorized: true,
  otherTrust: [],
});

describe('a real request trusts only Node’s built-in certificate list', () => {
  it('the built-in list is there, and cannot be changed', () => {
    expect([rootCertificates.length > 50, Object.isFrozen(rootCertificates)]).toEqual([true, true]);
  });
  it.each([
    ['as it should be called', []],
    ['with other trust slipped in', [SLIPPED_IN]],
  ])('through openSite, for a page and for the proof: %s', async (_name, extra) => {
    const open = openSite as (...args: unknown[]) => ReturnType<typeof openSite>;
    const get = getFromSite as (...args: unknown[]) => ReturnType<typeof getFromSite>;
    const dns = signedFiles('dns');
    fake.line = dns.line;
    const r = await open(dns.file, dns.signature, ...extra);
    if (!r.ok) throw new Error(r.code);
    expect(await get(r.target, PAID, ...extra)).toMatchObject({ ok: false, code: 'site-connection' });
    const file = signedFiles('file');
    expect(await open(file.file, file.signature, ...extra)).toMatchObject({ ok: false, code: 'proof-connection' });
    expect(used()).toEqual([trusted('/api/paid'), trusted(PROOF_PATH)]);
  });
  it('through the sender itself, with other trust slipped into the request and beside it', async () => {
    const send = sendSiteGet as (...args: unknown[]) => ReturnType<typeof sendSiteGet>;
    await new RunBudget(['/api/paid'], { requests: 1, burstAllowed: false }).send('/api/paid', (permit) => {
      const ask: SiteAsk = {
        host: HOST,
        address: '8.8.8.8',
        path: '/api/paid',
        purpose: 'page',
        userAgent: 'made-up-check/1',
        permit,
        signal: new AbortController().signal,
      };
      return send({ ...ask, ...SLIPPED_IN }, SLIPPED_IN);
    });
    expect(used()).toEqual([trusted('/api/paid')]);
  });
});
