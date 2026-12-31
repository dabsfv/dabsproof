// The preflight, through the real gate. The clock, the resolver and the sender are fakes, except in the last
// part, which uses the real sender against an HTTPS server on 127.0.0.1. A guard refuses any connection to
// anywhere else, and every test ends by checking what was asked for.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_WINDOW_SECONDS } from '../src/authorise.js';
import { usePermit } from '../src/run-budget.js';
import { type GateParts, getFromSite, openSiteWith, type SiteTarget } from '../src/site-gate.js';
import type { PlanChoice } from '../src/site-plan.js';
import {
  checkTermsAgain,
  lowestPricesOf,
  MAX_PAYMENT_SECONDS,
  PREFLIGHT_SENTENCES,
  preflightSite,
  TOKEN_NAME,
  TOKEN_VERSION,
} from '../src/site-preflight.js';
import { type SiteSendResult, sendSiteGetVia } from '../src/site-send.js';
import { TRANSFER_DOMAIN } from '../src/typed-data.js';
import { loopbackOnly, startLocalHttps, throwawayCertificate } from './local-https.js';
import { BETA, HOST, NOW, PAID, PROOF_PATH, signedFiles } from './site-files.js';

let asked: string[];
beforeEach(() => {
  asked = loopbackOnly();
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(asked.filter((a) => a !== '127.0.0.1')).toEqual([]);
});

const PAY_TO = `0x${'1'.repeat(40)}`;
const OPTION = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: { name: 'USDC', version: '2' },
};
type Json = Readonly<Record<string, unknown>>;
const base64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const header = (accepts: readonly unknown[], more: Json = {}) => base64({ x402Version: 2, accepts, ...more });
const page = (status: number, required?: string, body = ''): SiteSendResult => ({
  ok: true,
  status,
  headers: required === undefined ? {} : { 'payment-required': required },
  body: new TextEncoder().encode(body),
});
const offer = (...options: Json[]) => page(402, header(options.length === 0 ? [OPTION] : options));

const NONE: PlanChoice = { checks: [], burst: false };
/** An open site whose two routes answer as given, and the paths asked after the proof. */
async function open(first: SiteSendResult = offer(), second: SiteSendResult = offer(), change: Json = {}) {
  const files = signedFiles('file', change);
  const paths: string[] = [];
  const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
  const parts: GateParts = {
    now: () => NOW,
    startTimer: () => () => {},
    newStep: () => ({
      resolve4: async () => ['8.8.8.8'],
      resolve6: none,
      resolveTxt: none,
      resolveCname: none,
      signal: new AbortController().signal,
      cancel: () => {},
    }),
    ownAddresses: () => ['127.0.0.1'],
    settings: () => ({}),
    startupFlags: () => [],
    send: async (ask) => {
      if (!usePermit(ask.permit, ask.path)) return { ok: false, code: 'no-permit' };
      if (ask.purpose === 'proof') return page(200, undefined, files.line);
      paths.push(ask.path);
      return ask.path === '/api/paid' ? first : second;
    },
  };
  const r = await openSiteWith(files.file, files.signature, parts);
  if (!r.ok) throw new Error(r.code);
  return { site: r, target: r.target, paths };
}
const codeOf = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);

describe('a good preflight', () => {
  it('asks each route once, in order, and gives the known terms and the body’s hash and length', async () => {
    const { site, paths } = await open(page(402, header([OPTION]), 'pay'), offer());
    const r = await preflightSite(site, NONE);
    expect([r.ok, paths]).toEqual([true, ['/api/paid', '/api/beta']]);
    expect(r.routes[0]).toEqual({
      path: '/api/paid',
      code: 'as-authorised',
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
      status: 402,
      bodySha256: createHash('sha256').update('pay').digest('hex'),
      bodyLength: 3,
      terms: [OPTION],
    });
  });
  it('several good options, other letter case, and the route’s own address in the terms are all fine', async () => {
    const upper = { ...OPTION, asset: `0x${OPTION.asset.slice(2).toUpperCase()}`, amount: '1', maxTimeoutSeconds: 300 };
    const eip3009 = { ...OPTION, extra: { ...OPTION.extra, assetTransferMethod: 'eip3009' } };
    for (const url of [PAID, PAID.replace('https', 'http')]) {
      const first = page(402, header([OPTION, upper, eip3009], { resource: { url } }));
      const { site } = await open(first);
      expect(codeOf(await preflightSite(site, NONE))).toBe('ok');
    }
  });
  it.each<[string, Json]>([
    ['missing', {}],
    ['empty', { description: '', mimeType: '' }],
  ])('terms whose description and mimeType are %s are as authorised', async (_name, texts) => {
    const { site } = await open(page(402, header([OPTION], { resource: { url: PAID, ...texts } })));
    const r = await preflightSite(site, NONE);
    expect([codeOf(r), r.routes[0]?.code, r.routes[0]?.terms]).toEqual(['ok', 'as-authorised', [OPTION]]);
  });
  it('the token’s name and version and the time limit are the signer’s own', () => {
    expect([TOKEN_NAME, TOKEN_VERSION, MAX_PAYMENT_SECONDS]).toEqual([
      TRANSFER_DOMAIN.name,
      TRANSFER_DOMAIN.version,
      MAX_WINDOW_SECONDS,
    ]);
  });
});

/** Each is one option that breaks one rule. */
const BAD_OPTIONS: [string, string, Json][] = [
  ['preflight-network', 'mainnet', { ...OPTION, network: 'eip155:8453' }],
  ['preflight-network', 'another test network', { ...OPTION, network: 'eip155:11155111' }],
  ['preflight-asset', 'another token', { ...OPTION, asset: `0x${'2'.repeat(40)}` }],
  ['preflight-asset', 'another token name', { ...OPTION, extra: { name: 'USD Coin', version: '2' } }],
  ['preflight-asset', 'another token version', { ...OPTION, extra: { name: 'USDC', version: '1' } }],
  ['preflight-asset', 'no token name', { ...OPTION, extra: {} }],
  ['preflight-pay-to', 'another pay-to address', { ...OPTION, payTo: `0x${'3'.repeat(40)}` }],
  ['preflight-price', 'a price of zero', { ...OPTION, amount: '0' }],
  ['preflight-price', 'a price one over the cap', { ...OPTION, amount: '10001' }],
  ['preflight-price', 'a price that is not a whole number', { ...OPTION, amount: '0.01' }],
  ['preflight-kind', 'another scheme', { ...OPTION, scheme: 'upto' }],
  [
    'preflight-kind',
    'another transfer method',
    { ...OPTION, extra: { ...OPTION.extra, assetTransferMethod: 'permit2' } },
  ],
  ['preflight-kind', 'a payment valid for 301 seconds', { ...OPTION, maxTimeoutSeconds: 301 }],
  ['preflight-kind', 'a payment valid for no time', { ...OPTION, maxTimeoutSeconds: 0 }],
];
const BAD_REPLIES: [string, string, SiteSendResult][] = [
  ['preflight-open', 'a login page sent as 200', page(200, undefined, '<form>Password <input type="password"></form>')],
  ['preflight-open', 'a 200 that also has good terms', page(200, header([OPTION]))],
  ['preflight-open', 'a 204', page(204)],
  ['preflight-not-402', 'a 403', page(403)],
  ['preflight-not-402', 'a 404', page(404)],
  ['preflight-terms-unreadable', 'a 402 with no terms', page(402)],
  ['preflight-terms-unreadable', 'terms that are not base64', page(402, 'zqmarker')],
  ['preflight-terms-unreadable', 'x402 version 1', page(402, base64({ x402Version: 1, accepts: [OPTION] }))],
  ['preflight-terms-unreadable', 'no option at all', page(402, header([]))],
  [
    'preflight-terms-unreadable',
    'terms with an empty address',
    page(402, header([OPTION], { resource: { url: '', description: '', mimeType: '' } })),
  ],
  [
    'preflight-resource',
    'terms naming another host',
    page(402, header([OPTION], { resource: { url: 'https://other.example.com/api/paid' } })),
  ],
  [
    'preflight-resource',
    'terms naming another port',
    page(402, header([OPTION], { resource: { url: `https://${HOST}:8443/api/paid` } })),
  ],
  ['preflight-resource', 'terms naming another path', page(402, header([OPTION], { resource: { url: BETA } }))],
  [
    'preflight-resource',
    'terms naming no real address',
    page(402, header([OPTION], { resource: { url: '/api/paid' } })),
  ],
  ['site-redirect', 'a redirect', page(302)],
  ['login-required', 'a 401', page(401)],
  ['site-busy', 'a 429', page(429)],
  ['site-error', 'a 500', page(500)],
  ['site-certificate', 'a bad certificate', { ok: false, code: 'site-certificate' }],
  ['site-timeout', 'a timeout', { ok: false, code: 'site-timeout' }],
];

describe('a route that is not as authorised', () => {
  it.each([...BAD_REPLIES, ...BAD_OPTIONS.map(([code, name, option]) => [code, name, offer(option)] as const)])(
    '%s: %s on the first route, so the second is never asked and the run is stopped',
    async (code, _name, reply) => {
      const { site, target, paths } = await open(reply);
      const r = await preflightSite(site, NONE);
      expect([codeOf(r), paths]).toEqual([code, ['/api/paid']]);
      expect(r.routes.map((f) => [f.path, f.code, f.terms])).toEqual([['/api/paid', code, null]]);
      expect([codeOf(await getFromSite(target, BETA)), paths.length]).toEqual(['site-stopped', 1]);
      // Nothing the site sent is in the result.
      expect(JSON.stringify(r)).not.toMatch(/zqmarker|password"|other\.example|permit2|8453"|USD Coin/);
    },
  );
  it.each(BAD_OPTIONS)('%s: %s beside a good option is refused, whichever comes first', async (code, _name, bad) => {
    for (const reply of [offer(OPTION, bad), offer(bad, OPTION)]) {
      const { site } = await open(reply);
      expect(codeOf(await preflightSite(site, NONE))).toBe(code);
    }
  });
  it('a bad second route is refused too, after a good first one', async () => {
    const { site, paths } = await open(offer(), page(200));
    const r = await preflightSite(site, NONE);
    expect([codeOf(r), paths.length]).toEqual(['preflight-open', 2]);
    expect(r.routes.map((f) => f.code)).toEqual(['as-authorised', 'preflight-open']);
  });
  it('every code has been given by a test, and has its own sentence', () => {
    const given = new Set([...BAD_REPLIES, ...BAD_OPTIONS].map(([code]) => code));
    const own = Object.keys(PREFLIGHT_SENTENCES).filter((code) => code !== 'preflight-repeated');
    expect(own.filter((code) => !given.has(code))).toEqual([]);
    expect(new Set(Object.values(PREFLIGHT_SENTENCES)).size).toBe(own.length + 1);
  });
});

describe('the plan check, before and after', () => {
  it('a plan that does not fit is refused with no route asked', async () => {
    const all = { checks: ['X402-01', 'X402-03', 'X402-04'] };
    const cases: [string, PlanChoice, Json][] = [
      ['plan-check', { checks: ['X402-04'], burst: false }, {}],
      ['plan-burst', { checks: ['X402-01'], burst: true }, {}],
      [
        'plan-route',
        { checks: ['X402-01', 'X402-03', 'X402-04'], burst: true },
        { ...all, burstAllowed: true, facilitatorPermission: true },
      ],
      ['plan-total', { checks: ['X402-04'], burst: false }, { ...all, limits: { requests: 6 } }],
    ];
    for (const [code, choice, change] of cases) {
      const { site, target, paths } = await open(offer(), offer(), change);
      expect([codeOf(await preflightSite(site, choice)), paths]).toEqual([code, []]);
      expect(codeOf(await getFromSite(target, PAID))).toBe('site-stopped');
    }
  });
  it('spending uses each route’s dearest option, and stops the run when it does not fit', async () => {
    const choice = { checks: ['X402-01'], burst: false };
    const tryWith = async (perRun: string) => {
      const dear = offer({ ...OPTION, amount: '5' }, { ...OPTION, amount: '20' });
      const { site, target } = await open(dear, offer({ ...OPTION, amount: '1' }), {
        limits: { perSignature: '20', perRun },
      });
      return [codeOf(await preflightSite(site, choice)), codeOf(await getFromSite(target, PAID))];
    };
    expect([await tryWith('40'), await tryWith('39')]).toEqual([
      ['ok', 'ok'],
      ['plan-spend', 'site-stopped'],
    ]);
  });
  it('a second preflight is refused, so the remembered terms cannot be replaced', async () => {
    const { site, paths } = await open();
    expect(codeOf(await preflightSite(site, NONE))).toBe('ok');
    expect([codeOf(await preflightSite(site, NONE)), paths.length]).toEqual(['preflight-repeated', 2]);
  });
});

describe('changed terms', () => {
  // Two options, so that their order and number can change too.
  const OTHER = { ...OPTION, amount: '9000' };
  const again = async (required: string | undefined, status = 402, url = PAID, first = offer(OPTION, OTHER)) => {
    const { site, target } = await open(first);
    expect(codeOf(await preflightSite(site, NONE))).toBe('ok');
    const headers: Record<string, string> = required === undefined ? {} : { 'payment-required': required };
    return [codeOf(checkTermsAgain(target, url, { status, headers })), codeOf(await getFromSite(target, PAID))];
  };
  const SAME = ['ok', 'ok'];
  const STOPPED = ['terms-changed', 'site-stopped'];

  it('the same terms are fine, and so is a change in a field this tool does not read', async () => {
    expect(await again(header([OPTION, OTHER]))).toEqual(SAME);
    const noisy = { ...OPTION, zqmarker: 'new', extra: { ...OPTION.extra, zqmarker: 'new' } };
    expect(await again(header([noisy, OTHER], { zqmarker: 'new', error: 'new' }))).toEqual(SAME);
  });
  it.each<[string, Json]>([
    ['scheme', { scheme: 'upto' }],
    ['network', { network: 'eip155:8453' }],
    ['asset', { asset: `0x${'2'.repeat(40)}` }],
    ['price, higher', { amount: '10001' }],
    ['price, lower', { amount: '9999' }],
    ['pay-to address', { payTo: `0x${'3'.repeat(40)}` }],
    ['time limit', { maxTimeoutSeconds: 61 }],
    ['token name', { extra: { name: 'USD Coin', version: '2' } }],
    ['token version', { extra: { name: 'USDC', version: '1' } }],
    ['transfer method', { extra: { ...OPTION.extra, assetTransferMethod: 'eip3009' } }],
  ])('a changed %s stops the run', async (_name, change) => {
    expect(await again(header([{ ...OPTION, ...change }, OTHER]))).toEqual(STOPPED);
  });
  it('an option added, removed or moved, no terms, another status or another address stops the run', async () => {
    for (const options of [[OPTION], [OPTION, OTHER, OTHER], [OTHER, OPTION]]) {
      expect(await again(header(options))).toEqual(STOPPED);
    }
    expect(await again(undefined)).toEqual(STOPPED);
    expect(await again(header([OPTION, OTHER]), 200)).toEqual(STOPPED);
    expect(await again(header([OPTION, OTHER], { resource: { url: BETA } }))).toEqual(STOPPED);
    expect(await again(header([OPTION, OTHER]), 402, `${PAID}?x=1`)).toEqual(STOPPED);
  });
  it.each<[string, Json]>([
    ['missing', {}],
    ['empty', { description: '', mimeType: '' }],
  ])(
    'with a description and mimeType that are %s, the same reply is fine and a changed price stops the run',
    async (_name, texts) => {
      const terms = (first: Json) => header([first, OTHER], { resource: { url: PAID, ...texts } });
      const before = page(402, terms(OPTION));
      expect(await again(terms(OPTION), 402, PAID, before)).toEqual(SAME);
      expect(await again(terms({ ...OPTION, amount: '9999' }), 402, PAID, before)).toEqual(STOPPED);
    },
  );
  it('a target with no finished preflight stops too', async () => {
    const { target } = await open();
    const reply = { status: 402, headers: { 'payment-required': header([OPTION]) } };
    expect(codeOf(checkTermsAgain(target, PAID, reply))).toBe('terms-changed');
    expect(codeOf(await getFromSite(target, PAID))).toBe('site-stopped');
  });
});

describe('the lowest prices', () => {
  it('a finished preflight remembers each route’s lowest option, in order, and sends nothing more', async () => {
    const { site, target, paths } = await open(offer(OPTION, { ...OPTION, amount: '9000' }), offer());
    expect(lowestPricesOf(target)).toBeNull();
    expect(codeOf(await preflightSite(site, NONE))).toBe('ok');
    const lowest = lowestPricesOf(target);
    expect([lowest, Object.isFrozen(lowest), paths.length]).toEqual([[9000n, 10000n], true, 2]);
    expect([lowestPricesOf(target), paths.length]).toEqual([[9000n, 10000n], 2]);
  });
  it('there are none before a preflight, after one that failed or was refused, or for a hand-made target', async () => {
    const failed = await open(offer(), page(200));
    expect(codeOf(await preflightSite(failed.site, NONE))).toBe('preflight-open');
    const refused = await open();
    expect(codeOf(await preflightSite(refused.site, { checks: ['X402-02'], burst: false }))).toBe('plan-check');
    const untouched = await open();
    for (const target of [failed.target, refused.target, untouched.target, {} as SiteTarget]) {
      expect(lowestPricesOf(target)).toBeNull();
    }
  });
});

describe('with the real sender, on 127.0.0.1', () => {
  it.each([
    ['ok', 2, (required: string) => ({ status: 402, headers: { 'PAYMENT-REQUIRED': required }, body: 'pay' })],
    ['preflight-open', 1, () => ({ status: 200, headers: { 'Content-Type': 'text/html' }, body: '<h1>Log in</h1>' })],
  ])('%s, after %i page requests', async (code, pages, answer) => {
    const files = signedFiles('file');
    const certificate = throwawayCertificate(HOST);
    const server = await startLocalHttps(certificate, (req, res) => {
      if (req.url === PROOF_PATH) return void res.end(files.line);
      const { status, headers, body } = answer(header([OPTION]));
      res.writeHead(status, headers as unknown as Record<string, string>).end(body);
    });
    try {
      const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
      const r = await openSiteWith(files.file, files.signature, {
        now: () => NOW,
        startTimer: () => () => {},
        newStep: () => ({
          resolve4: async () => ['8.8.8.8'],
          resolve6: none,
          resolveTxt: none,
          resolveCname: none,
          signal: new AbortController().signal,
          cancel: () => {},
        }),
        ownAddresses: () => ['127.0.0.1'],
        settings: () => ({}),
        startupFlags: () => [],
        send: (ask) =>
          sendSiteGetVia(
            { ...ask, address: '127.0.0.1' },
            { port: server.port, ca: [certificate.cert], totalMs: 5000, idleMs: 2000 },
          ),
      });
      if (!r.ok) throw new Error(r.code);
      expect(codeOf(await preflightSite(r, NONE))).toBe(code);
      expect(server.seen.map((s) => s.url)).toEqual([PROOF_PATH, '/api/paid', '/api/beta'].slice(0, pages + 1));
    } finally {
      await server.close();
    }
  });
});
