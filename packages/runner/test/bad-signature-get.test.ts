// badSignatureGet against a fake seller on 127.0.0.1 (port 0, in this test only) that answers the request
// without payment and the one with the bad payment as each test chooses, and keeps what it received so the
// test can look at the payment. The payment names a made-up payer address, and its signature is built by the
// module from random bytes with the right form; no key is used and nothing is signed.
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { createLogger, createRunContext, FACILITATOR_UNAVAILABLE } from '@dabsproof/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { badSignatureGet, formedSignature, MAX_SIGNATURE_DRAWS, SIGNATURE_BYTES } from '../src/bad-signature-get.js';
import { RequestBudget } from '../src/budget.js';
import { hasForm, readPayment, signedBy } from './payment-signer.js';

const ROUTE = '/api/paid';
const T0 = 1_700_000_000;
/** A made-up payer, in mixed case, to see that it is sent as it was given. */
const PAYER = `0x${'aB'.repeat(20)}`;
const TERMS = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: `0x${'2'.repeat(40)}`,
  maxTimeoutSeconds: 300,
  extra: { name: 'USDC', version: '2' },
};
/** A policy that allows the terms above. */
const POLICY = {
  payees: [TERMS.payTo],
  perSignatureCap: '100000',
  perRunCap: '1000000',
  spentSoFar: '0',
  excluded: [],
};
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');
const decode = (header: string) => JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
const PAID_TEXT = '{"content":"demo-paid-content"}';

type Unpaid = 'terms' | 'ok' | 'no-terms';
type Bad = 'refuse' | 'serve' | 'reset' | 'fail' | 'outage';
interface Seller {
  port: number;
  log: [string, 'none' | 'payment'][];
  payments: string[];
  /** The headers of each request, in order. */
  headers: IncomingHttpHeaders[];
  close: () => Promise<void>;
}

async function startSeller(unpaid: Unpaid, bad: Bad): Promise<Seller> {
  const s: Seller = { port: 0, log: [], payments: [], headers: [], close: async () => {} };
  const required = (error?: string) => ({
    x402Version: 2,
    resource: { url: `http://127.0.0.1:${s.port}${ROUTE}` },
    accepts: [TERMS],
    ...(error ? { error } : {}),
  });
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    s.headers.push(req.headers);
    const header = req.headers['payment-signature'];
    if (typeof header !== 'string') {
      s.log.push([req.url ?? '/', 'none']);
      if (unpaid === 'ok') return res.writeHead(200, { 'content-type': 'application/json' }).end(PAID_TEXT);
      const head: Record<string, string> = { 'content-type': 'application/json' };
      if (unpaid === 'terms') head['PAYMENT-REQUIRED'] = b64(required());
      return res.writeHead(402, head).end(JSON.stringify(required()));
    }
    s.log.push([req.url ?? '/', 'payment']);
    s.payments.push(header);
    if (bad === 'reset') return req.socket.destroy();
    if (bad === 'fail') return res.writeHead(500).end('{}');
    if (bad === 'outage') {
      return res
        .writeHead(402, { 'PAYMENT-REQUIRED': b64(required(FACILITATOR_UNAVAILABLE)) })
        .end(JSON.stringify(required(FACILITATOR_UNAVAILABLE)));
    }
    if (bad === 'refuse') return res.writeHead(402, { 'PAYMENT-REQUIRED': b64(required()) }).end('{}');
    return res.writeHead(200, { 'content-type': 'application/json' }).end(PAID_TEXT);
  };
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  s.port = (server.address() as AddressInfo).port;
  s.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return s;
}

type Input = Parameters<typeof badSignatureGet>[0];
async function withSeller(
  unpaid: Unpaid,
  bad: Bad,
  fn: (s: Seller, input: Input & { ctx: ReturnType<typeof createRunContext> }) => Promise<void>,
) {
  const seller = await startSeller(unpaid, bad);
  try {
    await fn(seller, {
      target: { origin: `http://127.0.0.1:${seller.port}` },
      budget: new RequestBudget({ requestsPerRoute: 8, burst: 1 }),
      route: ROUTE,
      path: ROUTE,
      payer: PAYER,
      policy: POLICY,
      ctx: createRunContext(),
      clock: () => T0,
    });
  } finally {
    await seller.close();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('badSignatureGet: the payment', () => {
  it("copies the route's own terms, names the payer given, and carries a well-formed signature, a random nonce and a fresh window", async () => {
    await withSeller('terms', 'refuse', async (seller, input) => {
      await badSignatureGet(input);
      expect(seller.log).toEqual([
        [ROUTE, 'none'],
        [ROUTE, 'payment'],
      ]);
      const sent = decode(seller.payments[0] ?? '');
      expect(Object.keys(sent).sort()).toEqual(['accepted', 'payload', 'resource', 'x402Version']);
      expect(sent.x402Version).toBe(2);
      expect(sent.accepted).toEqual(TERMS);
      expect(sent.resource).toEqual({ url: `http://127.0.0.1:${seller.port}${ROUTE}` });
      expect(Object.keys(sent.payload).sort()).toEqual(['authorization', 'signature']);
      const { authorization: a, signature } = sent.payload;
      expect(signature).toMatch(new RegExp(`^0x[0-9a-f]{${SIGNATURE_BYTES * 2}}$`));
      expect(SIGNATURE_BYTES).toBe(65);
      expect(hasForm(signature)).toBe(true);
      expect(a).toEqual({
        from: PAYER,
        to: TERMS.payTo,
        value: TERMS.amount,
        validAfter: '0',
        validBefore: String(T0 + TERMS.maxTimeoutSeconds),
        nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      });
    });
  });

  it('the signature recovers to an address, and it is not the payer', async () => {
    await withSeller('terms', 'refuse', async (seller, input) => {
      await badSignatureGet(input);
      const by = signedBy(readPayment(seller.payments[0] ?? ''));
      expect(by).toMatch(/^0x[0-9a-f]{40}$/);
      expect(by).not.toBe(PAYER.toLowerCase());
    });
  });

  it('a different signature and nonce on every run, and the same payer', async () => {
    const seen: { signature: string; nonce: string; from: string }[] = [];
    for (let i = 0; i < 3; i++) {
      await withSeller('terms', 'refuse', async (seller, input) => {
        await badSignatureGet(input);
        const { authorization: a, signature } = decode(seller.payments[0] ?? '').payload;
        seen.push({ signature, nonce: a.nonce, from: a.from });
      });
    }
    for (const key of ['signature', 'nonce'] as const) {
      expect(new Set(seen.map((s) => s[key])).size, key).toBe(3);
    }
    expect(seen.map((s) => s.from)).toEqual([PAYER, PAYER, PAYER]);
  });

  it('the header, signature, nonce and payer are registered as secrets, and none is in the result or printed', async () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'debug'),
      vi.spyOn(process.stdout, 'write'),
      vi.spyOn(process.stderr, 'write'),
    ];
    await withSeller('terms', 'refuse', async (seller, input) => {
      const r = await badSignatureGet(input);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      const header = seller.payments[0] ?? '';
      const { authorization: a, signature } = decode(header).payload;
      for (const secret of [header, signature, a.nonce, a.from]) {
        expect(input.ctx.holdsSecret(secret)).toBe(true);
        expect(inspect(r, { depth: 9 }).includes(secret)).toBe(false);
        expect(JSON.stringify(r).includes(secret)).toBe(false);
      }
    });
  });
});

describe('badSignatureGet: the connection is lost after the payment was sent', () => {
  // No reply comes, so core never reads the payment back: only the sender's own registering hides its parts.
  it('the payer, signature, nonce and header are still registered, and a log line that holds one is withheld', async () => {
    await withSeller('terms', 'reset', async (seller, input) => {
      const r = await badSignatureGet(input);
      expect([r.unpaidStatus, r.sent, r.status]).toEqual([402, true, null]);
      const header = seller.payments[0] ?? '';
      const { authorization: a, signature } = decode(header).payload;
      expect(a.from).toBe(PAYER);
      for (const [name, secret] of Object.entries({ payer: a.from, signature, nonce: a.nonce, header })) {
        expect(input.ctx.holdsSecret(secret), name).toBe(true);
        expect(JSON.stringify(r).includes(secret), name).toBe(false);
        // Short enough for the logger's own length limit, so that only the register can withhold it.
        const lines: string[] = [];
        createLogger(input.ctx, (l) => lines.push(l)).log({
          event: 'request-recorded',
          method: 'GET',
          path: `/${secret.slice(0, 200)}`,
          status: null,
        });
        expect(lines, name).toEqual(['{"event":"withheld"}']);
      }
      // The logger does print a line that holds none of them.
      const lines: string[] = [];
      createLogger(input.ctx, (l) => lines.push(l)).log({
        event: 'request-recorded',
        method: 'GET',
        path: ROUTE,
        status: null,
      });
      expect(lines[0]).toContain(ROUTE);
    });
  });
});

describe('formedSignature: 65 bytes with the right form that nobody made', () => {
  const asHex = (b: Uint8Array | null) => `0x${Buffer.from(b ?? []).toString('hex')}`;

  it('always the right form, with the stated bits clear, and both last bytes come up', () => {
    const last = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const b = formedSignature();
      expect(b?.length).toBe(SIGNATURE_BYTES);
      expect(hasForm(asHex(b))).toBe(true);
      expect([(b?.[0] ?? 255) & 0x80, (b?.[32] ?? 255) & 0xc0]).toEqual([0, 0]);
      last.add(b?.[64] ?? 0);
    }
    expect([...last].sort()).toEqual([27, 28]);
  });

  /** Gives these values in turn, each as n bytes with the value at the end, and counts the draws. */
  const scripted = (values: readonly number[]) => {
    const asked: number[] = [];
    const draw = (n: number) => {
      const out = new Uint8Array(n);
      out[n - 1] = values[asked.length] ?? 0;
      asked.push(n);
      return out;
    };
    return { asked, draw };
  };

  // On this curve 1 is the x-coordinate of a point, and 5 is not.
  it('an r that is not on the curve is drawn again', () => {
    const { asked, draw } = scripted([5, 1, 9, 1]);
    const b = formedSignature(draw);
    expect(asked).toEqual([32, 32, 32, 1]);
    expect([b?.[31], b?.[63], b?.[64]]).toEqual([1, 9, 28]);
    expect(hasForm(asHex(b))).toBe(true);
  });

  it('an s of zero is drawn again', () => {
    const { asked, draw } = scripted([1, 0, 1, 9, 0]);
    const b = formedSignature(draw);
    expect(asked).toEqual([32, 32, 32, 32, 1]);
    expect([b?.[31], b?.[63], b?.[64]]).toEqual([1, 9, 27]);
  });

  it('stops after the stated number of draws, with null', () => {
    const { asked, draw } = scripted(Array(1000).fill(5));
    expect(formedSignature(draw)).toBe(null);
    expect(asked.length).toBe(MAX_SIGNATURE_DRAWS);
  });
});

describe('badSignatureGet: the facts', () => {
  it('a refusal gives the two statuses and the digest only', async () => {
    await withSeller('terms', 'refuse', async (_seller, input) => {
      const r = await badSignatureGet(input);
      expect(Object.keys(r).sort()).toEqual([
        'bodyLength',
        'bodySha256',
        'sent',
        'status',
        'unpaidSent',
        'unpaidStatus',
      ]);
      expect([r.unpaidSent, r.unpaidStatus, r.sent, r.status, r.bodyLength]).toEqual([true, 402, true, 402, 2]);
      expect(r.bodySha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.isFrozen(r)).toBe(true);
    });
  });

  it('served content gives 200 with its digest and length', async () => {
    await withSeller('terms', 'serve', async (_seller, input) => {
      const r = await badSignatureGet(input);
      expect([r.sent, r.status, r.bodyLength]).toEqual([true, 200, PAID_TEXT.length]);
      expect('unavailable' in r).toBe(false);
    });
  });

  it('a 402 carrying the facilitator-unavailable code gives unavailable: true, and only then', async () => {
    await withSeller('terms', 'outage', async (_seller, input) => {
      const r = await badSignatureGet(input);
      expect([r.status, r.unavailable]).toEqual([402, true]);
    });
    await withSeller('terms', 'refuse', async (_seller, input) => {
      expect('unavailable' in (await badSignatureGet(input))).toBe(false);
    });
  });

  it.each([
    { name: 'a 500', bad: 'fail' as Bad, status: 500, sent: true },
    { name: 'a reset connection', bad: 'reset' as Bad, status: null, sent: true },
  ])('$name for the payment is kept as it came', async ({ bad, status, sent }) => {
    await withSeller('terms', bad, async (_seller, input) => {
      const r = await badSignatureGet(input);
      expect([r.unpaidStatus, r.sent, r.status]).toEqual([402, sent, status]);
    });
  });

  it('no 402, or a 402 without terms: the payment is never sent', async () => {
    await withSeller('ok', 'serve', async (seller, input) => {
      expect(await badSignatureGet(input)).toEqual({
        unpaidSent: true,
        unpaidStatus: 200,
        sent: false,
        status: null,
        bodySha256: null,
        bodyLength: null,
      });
      expect(seller.payments).toEqual([]);
    });
    await withSeller('no-terms', 'serve', async (seller, input) => {
      const r = await badSignatureGet(input);
      expect([r.unpaidStatus, r.sent]).toEqual([402, false]);
      expect(seller.payments).toEqual([]);
    });
  });
});

describe("badSignatureGet: the caller's headers", () => {
  const NOTHING = {
    unpaidSent: false,
    unpaidStatus: null,
    sent: false,
    status: null,
    bodySha256: null,
    bodyLength: null,
  };

  it('an ordinary header reaches both requests, and only the second carries the payment', async () => {
    await withSeller('terms', 'serve', async (seller, input) => {
      const r = await badSignatureGet({ ...input, headers: { 'X-Demo-Tier': 'gold' } });
      expect([r.unpaidStatus, r.sent, r.status]).toEqual([402, true, 200]);
      expect(seller.headers.map((h) => h['x-demo-tier'])).toEqual(['gold', 'gold']);
      expect(seller.headers.map((h) => typeof h['payment-signature'])).toEqual(['undefined', 'string']);
    });
  });

  it.each(['PAYMENT-SIGNATURE', 'X-PAYMENT', 'pAyMeNt-ReQuIrEd', 'x-My-PayMent-Id'])(
    'a header named %s: nothing is sent on either request, and no budget is used',
    async (name) => {
      await withSeller('terms', 'serve', async (seller, input) => {
        const budget = new RequestBudget({ requestsPerRoute: 1, burst: 1 });
        const r = await badSignatureGet({ ...input, budget, headers: { 'x-demo-tier': 'gold', [name]: 'made-up' } });
        expect(r).toEqual(NOTHING);
        expect(seller.log).toEqual([]);
        expect(budget.begin(ROUTE).ok).toBe(true);
      });
    },
  );

  it('the headers are read once, into a copy: what was checked is what both requests carry', async () => {
    await withSeller('terms', 'serve', async (seller, input) => {
      const reads = { headers: 0, tier: 0 };
      const headers = {
        get 'x-demo-tier'() {
          reads.tier += 1;
          return `read-${reads.tier}`;
        },
      };
      const given = {
        ...input,
        get headers() {
          reads.headers += 1;
          return reads.headers === 1 ? headers : { 'X-PAYMENT': 'made-up' };
        },
      };
      await badSignatureGet(given);
      expect(reads).toEqual({ headers: 1, tier: 1 });
      expect(seller.headers.map((h) => h['x-demo-tier'])).toEqual(['read-1', 'read-1']);
      expect(seller.headers.map((h) => h['x-payment'])).toEqual([undefined, undefined]);
    });
  });

  it.each([
    { name: 'null', headers: null },
    { name: 'a list', headers: [['x-demo-tier', 'gold']] },
    { name: 'text', headers: 'x-demo-tier: gold' },
    { name: 'a value that is not text', headers: { 'x-demo-tier': 7 } },
  ])('headers of the wrong shape ($name): nothing is sent', async ({ headers }) => {
    await withSeller('terms', 'serve', async (seller, input) => {
      expect(await badSignatureGet({ ...input, headers })).toEqual(NOTHING);
      expect(seller.log).toEqual([]);
    });
  });
});

describe('badSignatureGet: refusals before anything is sent', () => {
  it.each([
    { name: 'a target the loopback check refuses (no port)', change: { target: { origin: 'http://127.0.0.1' } } },
    { name: 'a target the loopback check refuses (https)', change: { target: { origin: 'https://127.0.0.1:9' } } },
    { name: 'a route not starting with /', change: { route: 'api/paid' } },
    { name: 'no budget', change: { budget: null } },
    { name: 'no run context', change: { ctx: {} } },
    { name: 'no payer', change: { payer: undefined } },
    { name: 'a payer that is not an address', change: { payer: `0x${'a'.repeat(39)}` } },
    { name: 'a payer that is not text', change: { payer: { address: PAYER } } },
    { name: 'no clock', change: { clock: null } },
    { name: 'a clock that gives no whole seconds', change: { clock: () => 1.5 } },
  ])('$name', async ({ change }) => {
    await withSeller('terms', 'serve', async (seller, input) => {
      const r = await badSignatureGet({ ...input, ...change });
      expect([r.unpaidSent, r.sent]).toEqual([false, false]);
      expect(seller.log).toEqual([]);
    });
  });

  it.each([
    { name: 'no policy', policy: undefined },
    { name: 'a policy that allows another payee only', policy: { ...POLICY, payees: [`0x${'4'.repeat(40)}`] } },
  ])('$name: only the request for terms leaves', async ({ policy }) => {
    await withSeller('terms', 'serve', async (seller, input) => {
      const r = await badSignatureGet({ ...input, policy });
      expect([r.unpaidSent, r.unpaidStatus, r.sent]).toEqual([true, 402, false]);
      expect(seller.payments).toEqual([]);
    });
  });

  it('a budget with no room left for the payment: only the request for terms leaves', async () => {
    await withSeller('terms', 'serve', async (seller, input) => {
      const r = await badSignatureGet({ ...input, budget: new RequestBudget({ requestsPerRoute: 1, burst: 1 }) });
      expect([r.unpaidSent, r.unpaidStatus, r.sent]).toEqual([true, 402, false]);
      expect(seller.payments).toEqual([]);
    });
  });
});
