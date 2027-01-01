// badSignatureGet when no draw ever gives a point on the curve: the curve helper is replaced here by one that
// always refuses. It must stop after its stated number of draws and send nothing at all. In its own file, so
// that the replacement reaches no other test.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRunContext } from '@dabsproof/core';
import { decompressPublicKey } from '@dabsproof/evm';
import { expect, it, vi } from 'vitest';
import { badSignatureGet, MAX_SIGNATURE_DRAWS } from '../src/bad-signature-get.js';
import { RequestBudget } from '../src/budget.js';

vi.mock('@dabsproof/evm', async (original) => ({
  ...(await original<typeof import('@dabsproof/evm')>()),
  decompressPublicKey: vi.fn(() => {
    throw new Error('not-a-point');
  }),
}));

it('128 draws with no point: nothing is sent, not even the request for terms, and no budget is used', async () => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(402).end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const budget = new RequestBudget({ requestsPerRoute: 1, burst: 0 });
    const r = await badSignatureGet({
      target: { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
      budget,
      route: '/api/paid',
      path: '/api/paid',
      payer: `0x${'3'.repeat(40)}`,
      policy: null,
      ctx: createRunContext(),
      clock: () => 1_700_000_000,
    });
    expect(r).toEqual({
      unpaidSent: false,
      unpaidStatus: null,
      sent: false,
      status: null,
      bodySha256: null,
      bodyLength: null,
    });
    expect(MAX_SIGNATURE_DRAWS).toBe(128);
    expect(vi.mocked(decompressPublicKey).mock.calls.length).toBe(128);
    expect(requests).toBe(0);
    expect(budget.begin('/api/paid').ok).toBe(true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
