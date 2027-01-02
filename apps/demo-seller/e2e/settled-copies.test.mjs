// The test-only switch for the replay check's burst, end to end: `next start` on 127.0.0.1:4319, once per case
// below, with DEMO_FACILITATOR_URL pointing at a small fake facilitator on 127.0.0.1 (port 0, in this test
// only). The fake settles a payment once, by its nonce, naming a new transaction each time, and refuses a
// payment it has already settled. It waits a little before each settle reply, so copies sent at once are all
// in the seller before the first is settled. With DEMO_SETTLED_COPIES=serve, every copy of a payment gets
// the content and the one receipt of its one settlement. There is no chain. The fake payments are base64 of
// JSON texts made at run time from random bytes; they are not payments, and nothing here signs anything.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { portOpen, startServer } from './harness.mjs';
import { TEST_XPUB, XPUB_VARIABLE } from './helpers.mjs';

const COPIES = 10;
const SETTLE_WAIT_MS = 300;

/** verify and settle: how many of each the fake has had; transactions: the ones it named. */
const facilitator = { verify: 0, settle: 0, used: new Set(), transactions: [], origin: '', close: async () => {} };

async function startFacilitator() {
  const server = createServer((req, res) => {
    const parts = [];
    req.on('data', (chunk) => parts.push(chunk));
    req.on('end', () => {
      const json = (status, body) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      const { nonce } = JSON.parse(Buffer.concat(parts).toString('utf8')).paymentPayload.payload.authorization;
      if (req.url === '/verify') {
        facilitator.verify += 1;
        return json(200, { isValid: !facilitator.used.has(nonce) });
      }
      if (req.url !== '/settle') return json(404, { error: 'not-found' });
      facilitator.settle += 1;
      if (facilitator.used.has(nonce)) return json(200, { success: false, transaction: '' });
      facilitator.used.add(nonce);
      const transaction = `0x${randomBytes(32).toString('hex')}`;
      facilitator.transactions.push(transaction);
      return setTimeout(() => json(200, { success: true, transaction, network: 'eip155:84532' }), SETTLE_WAIT_MS);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  facilitator.origin = `http://127.0.0.1:${server.address().port}`;
  facilitator.close = () =>
    new Promise((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
}

/** A stand-in payment made at run time from random bytes. */
const payment = () =>
  Buffer.from(
    JSON.stringify({
      x402Version: 2,
      payload: {
        signature: `0x${randomBytes(65).toString('hex')}`,
        authorization: {
          from: `0x${randomBytes(20).toString('hex')}`,
          to: `0x${'2'.repeat(40)}`,
          value: '1000',
          validAfter: '0',
          validBefore: String(Math.floor(Date.now() / 1000) + 600),
          nonce: `0x${randomBytes(32).toString('hex')}`,
        },
      },
    }),
  ).toString('base64');

beforeAll(startFacilitator);
afterAll(async () => {
  await facilitator.close();
  expect(await portOpen()).toBe(false);
});

describe.each([
  { name: '=serve: every copy is served on one settlement', extra: { DEMO_SETTLED_COPIES: 'serve' }, on: true },
  { name: ' unset: one copy is served', extra: {}, on: false },
])('DEMO_SETTLED_COPIES$name (one server start)', ({ extra, on }) => {
  let seller = null;
  beforeAll(async () => {
    seller = await startServer({ [XPUB_VARIABLE]: TEST_XPUB, DEMO_FACILITATOR_URL: facilitator.origin, ...extra });
  });
  afterAll(async () => {
    if (seller) expect((await seller.stop()).processesLeft).toBe(false);
  });

  it('ten copies of one payment at once, then one more', async () => {
    Object.assign(facilitator, { verify: 0, settle: 0, transactions: [] });
    const headers = { 'payment-signature': payment() };
    const get = () => seller.get('paid', '/api/paid', headers);
    const replies = [...(await Promise.all(Array.from({ length: COPIES }, get))), await get()];
    const served = replies.filter((r) => r.status === 200);
    expect(served.length).toBe(on ? COPIES + 1 : 1);
    expect(replies.filter((r) => r.status === 402).length).toBe(replies.length - served.length);
    // Either way the payment settles once, and each reply with the content carries that settlement's receipt.
    expect(facilitator.transactions.length).toBe(1);
    for (const r of served) {
      expect(r.body).toEqual({ content: 'demo-paid-content' });
      expect(JSON.parse(atob(r.headers['payment-response']))).toEqual({
        success: true,
        transaction: facilitator.transactions[0],
        network: 'eip155:84532',
      });
    }
    // With the switch on, the seller itself asks once.
    if (on) expect([facilitator.verify, facilitator.settle]).toEqual([1, 1]);
    else expect(facilitator.verify).toBe(COPIES + 1);
  });
});
