// The Express bench: our checks and a small probe against a seller built on the published Express middleware,
// with stand-in facilitators of ours, all on 127.0.0.1. OPT-IN: the bench itself runs only when
// BENCH_EXPRESS_RUN=1 is set, with BENCH_EXPRESS_DIR (the full path of a folder outside the repo that holds
// the packages and a copy of bench/express-seller.mjs) and BENCH_EXPRESS_GROUP (one of the groups below). The
// maintainer runs it; CI does not. The tests at the top always run: they check the seller's network guard and
// this harness itself, with a small fake seller made here, and load no Express or x402 package.
//
// Before a bench run starts anything else it checks the package versions, that the copied seller matches the
// tracked one, and the copy's own guard self-test, and it stops if any of these fails. Each case then has its
// own stand-in and its own seller start. At most 20 requests go to the seller in one group.
//
// The expected results were worked out by reading version 2.31.0, before any run. A row that differs is a
// finding to look into, not something to tune away. The probe's rows are observations, not check results: a
// stand-in is a fake, and none of this says anything about a real facilitator, chain, settlement or signature.
//
// The payments are unsigned fakes with random parts, made at run time. They, the replies and everything the
// seller prints stay in memory: only the fixed words and numbers in the table are printed, and nothing is saved.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunContext } from '@dabsproof/core';
import { getCheck } from '@dabsproof/registry';
import { afterAll, describe, expect, it } from 'vitest';
import { RequestBudget, sendLocal, startStandIn } from '../src/index.ts';
import { runHeaderCheck } from '../src/live-x402-05-run.ts';
import { runFacilitatorCheck } from '../src/live-x402-06-run.ts';
import { parseRequiredHeader } from '../src/terms.ts';
import { startBehaviourStandIn } from './bench/behaviour-standin.mjs';

const ASKED = process.env.BENCH_EXPRESS_RUN === '1';
const run = ASKED ? describe : describe.skip;

const HOST = '127.0.0.1';
const SELLER_PORT = 18570;
const ROUTE = '/api/paid';
const PAID_CONTENT = 'bench-paid-content';
const MAX_REQUESTS = 20;
const LABEL = 'local-facilitator';
const WANTED = { '@x402/express': '2.31.0', '@x402/core': '2.31.0', '@x402/evm': '2.31.0', express: '5.3.0' };
const REPO = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
const SELLER_FILE = fileURLToPath(new URL('./bench/express-seller.mjs', import.meta.url));

/** A stop that carries only a fixed code. */
class StepError extends Error {}
const check = (ok, code) => {
  if (!ok) throw new StepError(code);
};

// ---- The expected results, as in the bench plan ----

const probeText = (r) =>
  [
    `without payment ${r.unpaid}`,
    `reply ${r.reply}`,
    `verify ${r.verify}`,
    `settle ${r.settle}`,
    `handler ${r.handler ? 'ran' : 'did not run'}`,
    `content ${r.content ? 'sent' : 'not sent'}`,
  ].join(', ');
/** One behaviour: its row, what it is, the stand-in's settings, and what we expect of the seller. */
const row = (id, what, standin, [reply, verify, settle, handler, content], unpaid = 402) => ({
  id,
  what,
  standin,
  expected: probeText({ unpaid, reply, verify, settle, handler, content }),
});
const SHORT = 1000;
const RAN = true;
const SENT = true;
const BEHAVIOURS_1 = [
  row('1', 'accepts', { behaviour: 'accepts' }, [200, 1, 1, RAN, SENT]),
  row('2a', 'refuses at verify, HTTP 200', { behaviour: 'refuses-verify' }, [402, 1, 0, !RAN, !SENT]),
  row('2b', 'refuses at verify, HTTP 400', { behaviour: 'refuses-verify-400' }, [402, 1, 0, !RAN, !SENT]),
  row('2c', 'verify answers HTTP 500, no verdict', { behaviour: 'verify-error-500' }, [402, 1, 0, !RAN, !SENT]),
  row('3a', 'fails at settle, HTTP 200', { behaviour: 'fails-settle' }, [402, 1, 1, RAN, !SENT]),
  row('3b', 'fails at settle, HTTP 400', { behaviour: 'fails-settle-400' }, [402, 1, 1, RAN, !SENT]),
  row('4a', 'pending, both times', { behaviour: 'pending' }, [402, 1, 2, RAN, !SENT]),
  row('4b', 'pending, then settled', { behaviour: 'pending-then-settled' }, [200, 1, 2, RAN, SENT]),
  row('4c', 'pending, no transaction named', { behaviour: 'pending-no-transaction' }, [402, 1, 1, RAN, !SENT]),
];
const late = (behaviour) => ({ behaviour, delayMs: 2000, timeoutMs: SHORT });
const BEHAVIOURS_2 = [
  row('5a', 'slow, inside the deadline', { behaviour: 'slow', delayMs: 200, timeoutMs: SHORT }, [200, 1, 1, RAN, SENT]),
  row('5b', 'slow verify, past the deadline', late('slow-verify'), [502, 1, 0, !RAN, !SENT]),
  row('5c', 'slow settle, past the deadline', late('slow-settle'), [502, 1, 1, RAN, !SENT]),
  row('6a', 'garbled verify (not JSON)', { behaviour: 'garbled-verify' }, [502, 1, 0, !RAN, !SENT]),
  row('6b', 'garbled settle (not JSON)', { behaviour: 'garbled-settle' }, [502, 1, 1, RAN, !SENT]),
  row('6c', 'settle says success, no transaction, other network', { behaviour: 'settles-without-details' }, [
    200,
    1,
    1,
    RAN,
    SENT,
  ]),
  row('7a', 'unreachable from the start', { behaviour: 'accepts', stopped: 'start' }, [500, 0, 0, !RAN, !SENT], 500),
  row('7b', 'unreachable after a good start', { behaviour: 'accepts', stopped: 'later' }, [402, 0, 0, !RAN, !SENT]),
  row('7c', 'closes the connection, no answer', { behaviour: 'closes-on-verify' }, [402, 1, 0, !RAN, !SENT]),
];
const CHECKS = {
  legacy: 'found-no-problem, note none, delivered 1, refused 0, unclear 0, verified [standard], settled [standard]',
  duplicate: 'found-no-problem, note none, delivered 0, refused 1, unclear 0, verified [], settled []',
  headerCalls: 'supported 1, verify 2, settle 2, other 0, refused 0',
  alwaysValid: 'found-no-problem, note none, delivered 0, refused 1, unclear 0',
  facilitatorError: 'could-not-verify, note standin-not-called, delivered 0, refused 2, unclear 0',
  facilitatorCalls: 'supported 1, verify 0, settle 0, other 0, refused 0',
  noDescription: 'without payment 402, description empty, mimeType empty, our parser says terms-resource-invalid',
};
/** True of every case: the guard refused nothing, and no part of a fake payment is in the seller's output. */
const QUIET = 'connections refused by the guard 0, payment text in the seller output no';

// ---- Starting the real seller ----

const children = new Set();
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
});

/** Starts this Node on a seller file, with one setting in its environment and nothing inherited. */
function launch(file, args, cwd) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd,
    env: { NODE_ENV: 'production' },
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  children.add(child);
  const parts = [];
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => parts.push(d));
  const closed = new Promise((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', (code) => {
      children.delete(child);
      resolve(code);
    });
  });
  return { child, closed, output: () => Buffer.concat(parts).toString('utf8') };
}
const linesOf = (output) => output.split('\n');
const countOf = (output, text) => linesOf(output).filter((l) => l === text).length;

const portFree = (port) =>
  new Promise((resolve) => {
    const s = createConnection({ host: HOST, port });
    s.once('connect', () => {
      s.destroy();
      resolve(false);
    });
    s.once('error', () => resolve(true));
  });

/** Starts the seller copy in the bench folder; stop() ends it and gives everything it printed. */
const sellerIn = (dir) => async (settings) => {
  const { facilitator, timeoutMs, described = true } = settings;
  check(await portFree(SELLER_PORT), 'seller-port-in-use');
  const args = [
    `--facilitator=${facilitator}`,
    `--port=${SELLER_PORT}`,
    `--description=${described ? 'yes' : 'no'}`,
    ...(timeoutMs === undefined ? [] : [`--timeout-ms=${timeoutMs}`]),
  ];
  const { child, closed, output } = launch(join(dir, 'express-seller.mjs'), args, dir);
  let ended = false;
  closed.then(() => {
    ended = true;
  });
  const stop = async () => {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(timer);
    return output();
  };
  for (let i = 0; i < 300 && !ended; i++) {
    if (countOf(output(), 'bench-seller ready') === 1) return { origin: `http://127.0.0.1:${SELLER_PORT}`, stop };
    await new Promise((done) => setTimeout(done, 50));
  }
  // The seller's own fixed code, if it gave one; never anything else that it printed.
  const [, code] = output().match(/^bench-seller stopped: ([a-z-]{1,40})$/m) ?? [];
  await stop();
  throw new StepError(`seller-not-ready ${code ?? 'no-code'}`);
};

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** The bench folder's real path and package versions; stops unless all is as this harness expects. */
function checkBench(dir) {
  check(typeof dir === 'string' && isAbsolute(dir), 'bench-folder-not-a-full-path');
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    throw new StepError('bench-folder-not-found');
  }
  check(real !== REPO && !real.startsWith(REPO + sep), 'bench-folder-inside-the-repo');
  const versions = {};
  for (const [name, wanted] of Object.entries(WANTED)) {
    try {
      versions[name] = JSON.parse(readFileSync(join(real, 'node_modules', name, 'package.json'), 'utf8')).version;
    } catch {
      throw new StepError(`package-not-found ${name}`);
    }
    check(versions[name] === wanted, `package-version-not-${wanted} ${name}`);
  }
  const copy = join(real, 'express-seller.mjs');
  // A real file, not a link: Node looks for packages from where the file really is.
  check(lstatSync(copy, { throwIfNoEntry: false })?.isFile() === true, 'seller-copy-not-found');
  check(sha256(copy) === sha256(SELLER_FILE), 'seller-copy-differs');
  return { dir: real, versions };
}

/** Runs a seller file's own guard self-test, which loads no package. */
async function selfTest(file, cwd, flag = '--self-test') {
  const { closed, output } = launch(file, [flag], cwd);
  const code = await closed;
  return { code, last: linesOf(output()).filter(Boolean).at(-1) };
}

// ---- The cases ----

/** One unsigned fake payment with the route's own terms, its random parts and itself registered as secrets. */
function fakeFor(ctx, { terms, accepted, resource }) {
  const nonce = `0x${randomBytes(32).toString('hex')}`;
  const from = `0x${randomBytes(20).toString('hex')}`;
  const validBefore = String(Math.floor(Date.now() / 1000) + 60);
  const authorization = { from, to: terms.payTo, value: terms.amount, validAfter: '0', validBefore, nonce };
  const fake = btoa(JSON.stringify({ x402Version: 2, payload: { authorization }, resource, accepted }));
  check(
    [nonce, from, fake].every((s) => ctx.registerSecret(s)),
    'fake-not-registered',
  );
  return fake;
}

/** Runs one case with its own seller, whatever happens stops it, and reads what it printed. */
async function withSeller(bench, settings, ctx, use) {
  const seller = await bench.startSeller(settings);
  let output = '';
  let result;
  try {
    result = await use(seller);
  } finally {
    output = await seller.stop();
  }
  bench.received += countOf(output, 'bench-request');
  const quiet = `connections refused by the guard ${countOf(output, 'bench-guard refused')}, payment text in the seller output ${ctx.holdsSecret(output) ? 'yes' : 'no'}`;
  return { result, quiet, handler: countOf(output, 'bench-handler') > 0 };
}

const yesNo = (v) => (v ? 'yes' : 'no');

/** One request without payment, then one unsigned fake with matching terms. Facts only, never a check result. */
async function probeBehaviour(bench, { id, what, standin, expected }) {
  const { behaviour, delayMs, timeoutMs, stopped } = standin;
  const ctx = createRunContext();
  const s = await startBehaviourStandIn({ host: HOST, behaviour, delayMs });
  check(s.ok, `stand-in-not-started ${s.code}`);
  try {
    if (stopped === 'start') await s.stop();
    const { result, quiet, handler } = await withSeller(
      bench,
      { facilitator: s.origin, timeoutMs },
      ctx,
      async ({ origin }) => {
        const send = (headers) => sendLocal({ origin }, bench.budget, ROUTE, ROUTE, headers);
        const unpaid = await send({});
        check(unpaid.ok, `request-failed ${unpaid.code}`);
        const parsed = parseRequiredHeader(unpaid.headers['payment-required'], { expectedPath: ROUTE });
        if (parsed.ok) bench.terms = { ...parsed.required.entries[0], resource: parsed.required.resource };
        // With no facilitator from the start there are no terms to copy: those of the case before are used.
        check(parsed.ok || (stopped === 'start' && bench.terms !== null), 'no-terms');
        if (stopped === 'later') await s.stop();
        const paid = await send({ 'payment-signature': fakeFor(ctx, bench.terms) });
        check(paid.ok, `request-failed ${paid.code}`);
        return { unpaid: unpaid.status, reply: paid.status, headers: paid.headers, body: Buffer.from(paid.body) };
      },
    );
    const { verify, settle } = s.seen().counts;
    const { unpaid, reply, headers, body } = result;
    const seen = probeText({ unpaid, reply, verify, settle, handler, content: body.includes(PAID_CONTENT) });
    const also = [
      `ETag ${yesNo('etag' in headers)}`,
      `payment receipt ${yesNo('payment-response' in headers)}`,
      `facilitator's own text passed on ${yesNo(body.includes('stand-in reply'))}`,
    ].join(', ');
    return [
      { id, what, expected, seen, also },
      { id, what: 'seller output', expected: QUIET, seen: quiet },
    ];
  } finally {
    await s.stop();
  }
}

const verdict = (r) =>
  `${r.outcome}, note ${r.note ?? 'none'}, delivered ${r.counts.delivered}, refused ${r.counts.refused}, unclear ${r.counts.unclear}`;
const callsOf = (s) =>
  Object.entries({ supported: 0, ...s.seen().counts })
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');

/** One of our two checks, run unchanged against its own stand-in and seller. */
async function withCheck(bench, use) {
  const ctx = createRunContext();
  const s = await startStandIn({ host: HOST, mode: 'always-valid', holdMs: 2000 });
  check(s.ok, `stand-in-not-started ${s.code}`);
  try {
    const { result, quiet } = await withSeller(bench, { facilitator: s.origin }, ctx, ({ origin }) =>
      use({ target: { origin }, route: ROUTE, path: ROUTE, budget: bench.budget, ctx, settlementPath: LABEL }, s),
    );
    return { result, quiet, calls: callsOf(s) };
  } finally {
    await s.stop();
  }
}

async function headerCheck(bench) {
  const { result, quiet, calls } = await withCheck(bench, (common, s) =>
    runHeaderCheck({
      ...common,
      standin: { setMode: s.setMode, seen: s.seen },
      clock: () => Math.floor(Date.now() / 1000),
      checkVersion: getCheck('X402-05')?.version,
    }),
  );
  const seen = (part) => {
    const { verified, settled } = result.evidence[part];
    return `${verdict(result[part])}, verified [${verified.join(' ')}], settled [${settled.join(' ')}]`;
  };
  return [
    { id: 'X402-05', what: 'legacy-header', expected: CHECKS.legacy, seen: seen('legacy') },
    { id: 'X402-05', what: 'duplicate-header', expected: CHECKS.duplicate, seen: seen('duplicate') },
    { id: 'X402-05', what: 'stand-in calls', expected: CHECKS.headerCalls, seen: calls },
    { id: 'X402-05', what: 'seller output', expected: QUIET, seen: quiet },
  ];
}

async function facilitatorCheck(bench) {
  const { result, quiet, calls } = await withCheck(bench, (common, s) =>
    runFacilitatorCheck({
      ...common,
      standin: { setMode: s.setMode, requestCount: () => Object.values(s.seen().counts).reduce((a, b) => a + b, 0) },
      checkVersion: getCheck('X402-06')?.version,
    }),
  );
  const { alwaysValid, facilitatorError } = result;
  return [
    { id: 'X402-06', what: 'standin-always-valid', expected: CHECKS.alwaysValid, seen: verdict(alwaysValid) },
    { id: 'X402-06', what: 'facilitator-error', expected: CHECKS.facilitatorError, seen: verdict(facilitatorError) },
    { id: 'X402-06', what: 'stand-in calls', expected: CHECKS.facilitatorCalls, seen: calls },
    { id: 'X402-06', what: 'seller output', expected: QUIET, seen: quiet },
  ];
}

/** A seller with no description or mimeType: what its 402 holds, and what our terms parser says of it. */
async function noDescription(bench) {
  const ctx = createRunContext();
  const s = await startBehaviourStandIn({ host: HOST, behaviour: 'accepts' });
  check(s.ok, `stand-in-not-started ${s.code}`);
  try {
    const { result, quiet } = await withSeller(
      bench,
      { facilitator: s.origin, described: false },
      ctx,
      async ({ origin }) => {
        const r = await sendLocal({ origin }, bench.budget, ROUTE, ROUTE, {});
        check(r.ok, `request-failed ${r.code}`);
        const header = r.headers['payment-required'];
        check(typeof header === 'string', 'no-terms');
        const { resource } = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
        const state = (v) => (v === '' ? 'empty' : v === undefined ? 'missing' : 'set');
        const parsed = parseRequiredHeader(header, { expectedPath: ROUTE });
        return `without payment ${r.status}, description ${state(resource?.description)}, mimeType ${state(resource?.mimeType)}, our parser says ${parsed.ok ? 'ok' : parsed.reason}`;
      },
    );
    return [
      { id: 'none', what: 'no description or mimeType', expected: CHECKS.noDescription, seen: result },
      { id: 'none', what: 'seller output', expected: QUIET, seen: quiet },
    ];
  } finally {
    await s.stop();
  }
}

const GROUPS = {
  checks: [headerCheck, facilitatorCheck, noDescription],
  'behaviours-1': BEHAVIOURS_1.map((b) => (bench) => probeBehaviour(bench, b)),
  'behaviours-2': BEHAVIOURS_2.map((b) => (bench) => probeBehaviour(bench, b)),
};

/** Runs the cases one after another on one budget of 20. A case that stops becomes a row that differs. */
async function runCases(cases, startSeller) {
  const budget = new RequestBudget({ requestsPerRoute: MAX_REQUESTS, burst: 1 });
  const bench = { startSeller, budget, received: 0, terms: null };
  const rows = [];
  for (const [i, one] of cases.entries()) {
    try {
      rows.push(...(await one(bench)));
    } catch (e) {
      const code = e instanceof StepError ? e.message : 'unexpected-error';
      rows.push({ id: `case ${i + 1}`, what: 'did not finish', expected: 'finished', seen: `stopped: ${code}` });
    }
  }
  return { rows, counted: budget.sent(ROUTE), received: bench.received };
}

const differs = (r) => r.expected !== r.seen;
const tableOf = ({ rows, counted, received }) =>
  [
    ...rows.flatMap((r) => [
      `${differs(r) ? 'DIFFERS' : 'as expected'}  ${r.id}  ${r.what}`,
      `    expected: ${r.expected}`,
      `    seen:     ${r.seen}`,
      ...(r.also === undefined ? [] : [`    also seen, not compared: ${r.also}`]),
    ]),
    `Rows: ${rows.length}, differing: ${rows.filter(differs).length}`,
    `Requests to the seller: ${counted} counted, ${received} received, at most ${MAX_REQUESTS} in a group`,
  ].join('\n');

// ---- Always run: the guard, the start-up checks, and this harness against a small fake seller ----

/**
 * A small fake seller in this process, for testing the harness only. It is not the middleware, and says
 * nothing about it: it compares terms, asks the stand-in, and answers in the ways the tests below need.
 */
async function fakeSeller({ facilitator, described = true }) {
  const output = [];
  const supported = await fetch(`${facilitator}/supported`).then(
    (r) => r.ok,
    () => false,
  );
  const accepted = {
    scheme: 'exact',
    network: 'eip155:84532',
    amount: '1000',
    asset: `0x${'0'.repeat(38)}03`,
    payTo: `0x${'0'.repeat(38)}02`,
    maxTimeoutSeconds: 300,
    extra: { name: 'USDC', version: '2' },
  };
  const ask = async (path, body) => {
    const r = await fetch(`${facilitator}${path}`, { method: 'POST', body: JSON.stringify(body) });
    return r.json();
  };
  const paymentOf = (header) => {
    try {
      // Two header lines arrive joined with a comma, which is not base64: no payment, as for none at all.
      return /^[A-Za-z0-9+/]+={0,2}$/.test(header ?? '') ? JSON.parse(atob(header)) : null;
    } catch {
      return null;
    }
  };
  const server = createServer(async (req, res) => {
    output.push('bench-request');
    const answer = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    try {
      if (!supported) return answer(500, {});
      const text = described ? { description: 'd', mimeType: 'm' } : { description: '', mimeType: '' };
      const resource = { url: `http://${req.headers.host}${req.url}`, ...text };
      const required = { 'payment-required': btoa(JSON.stringify({ x402Version: 2, resource, accepts: [accepted] })) };
      const paymentPayload = paymentOf(req.headers['payment-signature']);
      if (paymentPayload === null || JSON.stringify(paymentPayload.accepted) !== JSON.stringify(accepted)) {
        return answer(402, {}, required);
      }
      const body = { x402Version: 2, paymentPayload, paymentRequirements: accepted };
      if ((await ask('/verify', body)).isValid !== true) return answer(402, {}, required);
      output.push('bench-handler');
      if ((await ask('/settle', body)).success !== true) return answer(402, {});
      answer(200, { content: PAID_CONTENT });
    } catch {
      answer(402, {});
    }
  });
  const port = await new Promise((resolve) => server.listen(0, HOST, () => resolve(server.address().port)));
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    return output.join('\n');
  };
  return { origin: `http://127.0.0.1:${port}`, stop };
}

describe('the bench seller file, with no package loaded', () => {
  it('its network guard passes its own self-test', async () => {
    expect(await selfTest(SELLER_FILE)).toEqual({ code: 0, last: 'bench-self-test ok' });
  }, 30_000);

  it('the self-test fails, naming every way out, when the guard is not there', async () => {
    const { code, last } = await selfTest(SELLER_FILE, undefined, '--self-test-without-guard');
    expect(code).toBe(1);
    expect(last?.split(' ').slice(0, 2)).toEqual(['bench-self-test', 'failed:']);
    expect(last?.split(' ').slice(2)).toEqual([
      'fetch-other-port',
      'fetch-by-name',
      'fetch-redirected',
      'node-fetch-other-port',
      'node-fetch-by-name',
      'socket-other-port',
      'socket-by-name',
      'http-by-name',
      'tls-other-port',
      'lookup-callback',
      'lookup-promise',
      'udp-send',
      'other-port-reached',
      'refusals-miscounted',
    ]);
  }, 30_000);

  it('stops before loading a package unless its facilitator is a port on 127.0.0.1 and every setting is known', async () => {
    const good = ['--facilitator=http://127.0.0.1:1', '--port=2', '--description=yes'];
    const facilitators = ['', 'localhost:1', 'http://localhost:1', 'https://127.0.0.1:1', 'http://127.0.0.1'];
    facilitators.push('http://127.0.0.1:1/', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:01');
    const wrong = [
      [],
      ['--self-test', ...good],
      [...good, '--other=1'],
      [...good, '--port=3'],
      [...good, '--timeout-ms=0'],
      [good[0], good[1]],
      [good[0], '--port=0', good[2]],
      ...facilitators.map((f) => [`--facilitator=${f}`, good[1], good[2]]),
    ];
    for (const args of wrong) {
      const { closed, output } = launch(SELLER_FILE, args);
      expect([args, await closed, output()]).toEqual([args, 2, 'bench-seller stopped: settings-not-allowed\n']);
    }
  }, 60_000);
});

describe('the bench harness itself, with a fake seller and no package', () => {
  it('stops unless the folder, the versions and the seller copy are as expected', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bench-express-')));
    const codeOf = (dir) => {
      try {
        checkBench(dir);
        return 'ok';
      } catch (e) {
        return e instanceof StepError ? e.message : 'unexpected-error';
      }
    };
    try {
      for (const dir of [undefined, '', 'bench']) expect(codeOf(dir)).toBe('bench-folder-not-a-full-path');
      expect(codeOf(join(root, 'none'))).toBe('bench-folder-not-found');
      expect(codeOf(REPO)).toBe('bench-folder-inside-the-repo');
      expect(codeOf(join(REPO, 'packages'))).toBe('bench-folder-inside-the-repo');
      expect(codeOf(root)).toBe('package-not-found @x402/express');
      const write = (name, version) => {
        mkdirSync(join(root, 'node_modules', name), { recursive: true });
        writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ version }));
      };
      for (const [name, version] of Object.entries(WANTED)) write(name, version);
      write('@x402/core', '2.35.0');
      expect(codeOf(root)).toBe('package-version-not-2.31.0 @x402/core');
      write('@x402/core', '2.31.0');
      write('express', '5.2.0');
      expect(codeOf(root)).toBe('package-version-not-5.3.0 express');
      write('express', '5.3.0');
      const copy = join(root, 'express-seller.mjs');
      expect(codeOf(root)).toBe('seller-copy-not-found');
      symlinkSync(SELLER_FILE, copy);
      expect(codeOf(root)).toBe('seller-copy-not-found');
      rmSync(copy);
      writeFileSync(copy, `${readFileSync(SELLER_FILE, 'utf8')}\n`);
      expect(codeOf(root)).toBe('seller-copy-differs');
      copyFileSync(SELLER_FILE, copy);
      expect(checkBench(root)).toEqual({ dir: root, versions: WANTED });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('has the plan’s cases, each group within 20 requests', () => {
    expect([...BEHAVIOURS_1, ...BEHAVIOURS_2].map((b) => b.id).join(' ')).toBe(
      '1 2a 2b 2c 3a 3b 4a 4b 4c 5a 5b 5c 6a 6b 6c 7a 7b 7c',
    );
    expect(BEHAVIOURS_1.length * 2 <= MAX_REQUESTS && BEHAVIOURS_2.length * 2 <= MAX_REQUESTS).toBe(true);
  });

  it('runs the whole checks group and reads every row', async () => {
    const r = await runCases(GROUPS.checks, fakeSeller);
    expect(r.rows.filter(differs)).toEqual([]);
    expect([r.rows.length, r.counted, r.received]).toEqual([10, 11, 11]);
  }, 60_000);

  it('runs the probe, and reports a row that differs without stopping', async () => {
    const pick = (...ids) => [...BEHAVIOURS_1, ...BEHAVIOURS_2].filter((b) => ids.includes(b.id));
    const cases = (list) => list.map((b) => (bench) => probeBehaviour(bench, b));
    const same = await runCases(cases(pick('1', '2a', '3a', '4c', '5a', '6c', '7a', '7b', '7c')), fakeSeller);
    expect(same.rows.filter(differs)).toEqual([]);
    expect([same.rows.length, same.counted, same.received]).toEqual([18, 18, 18]);
    // The fake seller does not settle again when told a payment is pending: the row says so, and the next runs.
    const other = await runCases(cases(pick('4b', '1')).reverse(), fakeSeller);
    expect(other.rows.filter(differs).map((x) => [x.id, x.seen])).toEqual([
      ['4b', 'without payment 402, reply 402, verify 1, settle 1, handler ran, content not sent'],
    ]);
    expect(tableOf(other)).toContain('DIFFERS  4b  pending, then settled');
    expect(tableOf(other)).toContain('Rows: 4, differing: 1');
  }, 60_000);

  it('refuses a 21st request, and shows a case that could not finish as differing', async () => {
    const eleven = Array.from({ length: 11 }, () => (bench) => probeBehaviour(bench, BEHAVIOURS_1[0]));
    const r = await runCases(eleven, fakeSeller);
    expect([r.counted, r.received]).toEqual([20, 20]);
    expect(r.rows.filter(differs)).toEqual([
      {
        id: 'case 11',
        what: 'did not finish',
        expected: 'finished',
        seen: 'stopped: request-failed route-request-limit',
      },
    ]);
  }, 60_000);

  it('notices a seller that prints a payment or tries to connect elsewhere, and prints neither', async () => {
    let fake = '';
    const leaky = async (settings) => {
      const seller = await fakeSeller(settings);
      return {
        origin: seller.origin,
        stop: async () => `${await seller.stop()}\nbench-guard refused\nheld ${fake.slice(40, 90)}`,
      };
    };
    const one = async (bench) => {
      const s = await startBehaviourStandIn({ host: HOST, behaviour: 'accepts' });
      const ctx = createRunContext();
      fake = fakeFor(ctx, { terms: { payTo: 'x', amount: '1' }, accepted: {}, resource: null });
      const { quiet } = await withSeller(bench, { facilitator: s.origin }, ctx, async () => null);
      await s.stop();
      return [{ id: 'leak', what: 'seller output', expected: QUIET, seen: quiet }];
    };
    const r = await runCases([one], leaky);
    expect(r.rows[0]?.seen).toBe('connections refused by the guard 1, payment text in the seller output yes');
    expect(tableOf(r).includes(fake.slice(40, 60))).toBe(false);
  });
});

// ---- Only when asked for ----

run('the Express bench (opt-in)', () => {
  it('runs one group, prints every row, and fails if any differs', async () => {
    const group = process.env.BENCH_EXPRESS_GROUP;
    check(Object.hasOwn(GROUPS, group ?? ''), 'group-not-known: checks, behaviours-1 or behaviours-2');
    const { dir, versions } = checkBench(process.env.BENCH_EXPRESS_DIR);
    // The copy's own guard self-test comes before anything that loads a package.
    const guard = await selfTest(join(dir, 'express-seller.mjs'), dir);
    check(guard.code === 0 && guard.last === 'bench-self-test ok', 'guard-self-test-failed');
    const result = await runCases(GROUPS[group], sellerIn(dir));
    const heading = `Express bench, group ${group}. ${Object.entries(versions)
      .map(([name, v]) => `${name} ${v}`)
      .join(', ')}. Guard self-test passed.`;
    console.log(`${heading}\n${tableOf(result)}`);
    expect(result.counted <= MAX_REQUESTS && result.received <= MAX_REQUESTS).toBe(true);
    expect(result.rows.filter(differs).map((r) => `${r.id} ${r.what}`)).toEqual([]);
  }, 180_000);
});
