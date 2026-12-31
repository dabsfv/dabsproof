// X402-06.facilitator-config-source: the finder, the parser step, the judgement and the report. Every source file
// here is a made-up text, handed to the check by a reader that knows no file, and none of it is ever run. No limit
// is tested with a clock: a file that needs too much work is told by counting.
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the samples are source text, which holds templates of its own.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COVERS_ONLY, getCheck } from '@dabsproof/registry';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildCodeReportDocument,
  CODE_PROBLEM_TEXT,
  CODE_REPORT_TEXT,
  type CodeReport,
  checkCodeFiles,
  findFacilitatorSources,
  MAX_LISTED,
  MAX_SOURCE_BYTES,
  parseSource,
  plain,
  ReportJsonSchema,
  renderCodeReport,
  renderHtml,
  renderJson,
  renderMarkdown,
  renderTerminal,
  SOURCE_PROBLEMS,
} from '../src/index.js';

const check = (code: string, name = 'server.js') => checkCodeFiles([name], () => ({ ok: true, text: code })).report;
/** What was found, in short: the outcome, then each reason for could not verify, in order. */
const verdict = (code: string, name?: string) => {
  const r = check(code, name);
  return [r.outcome, ...r.unclear.map((u) => u.problem)];
};
const PROBLEM = ['found-a-problem'];
const CLEAR = ['found-no-problem'];
const unclear = (...problems: string[]) => ['could-not-verify', ...problems];

const IMPORT = "import { HTTPFacilitatorClient } from '@x402/core/server';\n";
const make = (address: string) => `new HTTPFacilitatorClient({ url: ${address} })`;
/** A client made inside an Express handler. */
const inRoute = (address: string, before = '') =>
  `${IMPORT}app.get('/api/paid', (req, res) => { ${before}\nconst c = ${make(address)}; });`;
/** A client made at the top of the file. */
const atTop = (address: string, before = '') => `${IMPORT}${before}\nconst c = ${make(address)};`;

describe('found a problem: the address may come from the request', () => {
  it.each([
    ['the planted fault of the plan', `app.get('/api/paid', (req, res) => { const c = ${make('req.query.f')}; })`],
    ['the query', inRoute('req.query.f')],
    ['the query, by a written key', inRoute("req.query['f']")],
    ['the query, by a key that is not fixed', inRoute('req.query[name]')],
    ['the body', inRoute('req.body.facilitator.url')],
    ['a header, as a part', inRoute("req.headers['x-facilitator']")],
    ['a header, by a call', inRoute("req.get('x-facilitator')")],
    ['a cookie', inRoute('req.cookies.f')],
    ['the path', inRoute('req.params.f')],
    ['optional chaining', inRoute('req?.query?.f')],
    ['as the options themselves', `${IMPORT}app.post('/a', (req) => new HTTPFacilitatorClient(req.body));`],
    ['spread into the options', `${IMPORT}app.post('/a', (req) => new HTTPFacilitatorClient({ ...req.body }));`],
    ['part of a text', inRoute('`https://${req.query.host}/facilitator`')],
    ['part of a sum', inRoute("'https://' + req.query.host + '/facilitator'")],
    ['changed by calls', inRoute("decodeURIComponent(String(req.query.f)).trim().replace(/x$/, '')")],
    ['put into a clean text', inRoute("process.env.F.replace('HOST', req.query.f)")],
    ['a URL object', inRoute("new URL('/facilitator', req.query.f).href")],
    ['the search part of the URL', inRoute("new URL(req.url, 'http://a.test').searchParams.get('f')")],
    ['a parsed body', inRoute('JSON.parse(req.body).f')],
    ['through a variable', inRoute('f', 'const f = req.query.f;')],
    ['through three variables', inRoute('f', 'const a = req; const b = a.query; const f = b.f;')],
    ['taken apart', inRoute('f', 'const { f } = req.query;')],
    ['taken apart with another name and a preset', inRoute('g', "const { query: { f: g = 'https://a.test' } } = req;")],
    ['the rest of a pattern', inRoute('rest.f', 'const { a, ...rest } = req.query;')],
    ['given later', inRoute('f', "let f = 'https://a.test'; f = req.query.f;")],
    ['given later, inside a pattern', inRoute('f', 'let f; ({ f } = req.query);')],
    ['added to a text', inRoute('f', "let f = 'https://'; f += req.query.f;")],
    ['one item of a list', inRoute('u', 'for (const u of req.body.urls)').replace('\nconst c =', '\n')],
    ['in an object', inRoute('config.f', 'const config = { f: req.query.f };')],
    ['written into an object', inRoute('config.f', 'const config = { f: process.env.F }; config.f = req.query.f;')],
    ['written into a setting', inRoute('process.env.F', 'process.env.F = req.query.f;')],
    ['written into the client', `${atTop('process.env.F')}\napp.get('/a', (req) => { c.url = req.query.f; });`],
    ['written into one of two objects', inRoute('o.f', 'const o = t ? { f: A } : { f: B }; o.f = req.query.f;')],
    [
      'written into a part taken out',
      inRoute('x.f', "const { x } = { x: { f: 'https://a.test' } }; x.f = req.query.f;"),
    ],
    ['written into the settings by another name', inRoute('e.F', 'const e = process.env; e.F = req.query.f;')],
    ['the settings filled from the request', inRoute('process.env.F', 'Object.assign(process.env, req.body);')],
    [
      'the host of a URL object',
      "app.get('/a', (req) => { const u = new URL('/verify', process.env.F); u.host = req.query.h; fetch(u); });",
    ],
    ['a second client', `${atTop('process.env.F')}\napp.get('/a', (req) => ${make('req.query.f')});`],
  ])('%s', (_, code) => {
    expect(verdict(code)).toEqual(PROBLEM);
  });

  it.each([
    ['first choice, with a setting to fall back on', inRoute('req.query.f || process.env.F')],
    ['second choice, after a setting', inRoute('process.env.F ?? req.query.f')],
    ['one branch of a choice', inRoute("req.query.f ? req.query.f : 'https://a.test'")],
    ['one branch, next to an unknown one', inRoute('test ? req.query.f : pick()')],
    ['assigned on one branch', inRoute('f', 'let f = process.env.F; if (test) f = req.query.f;')],
  ])('on one branch only: %s', (_, code) => {
    expect(check(code).outcome).toBe('found-a-problem');
  });

  it('a problem wins over anything unclear, in the same file or another, and the unclear parts are still listed', () => {
    const files = [inRoute('req.query.f', `const d = ${make('pick()')};`), 'const = ;', atTop('process.env.F')];
    const { report } = checkCodeFiles(['a.js', 'b.js', 'c.js'], (p) => ({
      ok: true,
      text: files['abc'.indexOf(p[0] ?? '')] ?? '',
    }));
    expect([report.outcome, report.exitCode]).toEqual(['found-a-problem', 1]);
    expect(report.fromRequest).toEqual([{ file: 1, line: 3 }]);
    expect(report.unclear.map((u) => [u.problem, u.file])).toEqual([
      ['not-followed', 1],
      ['cannot-parse', 2],
    ]);
  });
});

describe('how the request is recognised', () => {
  const f = make('X');
  const withAddress = (code: string, address: string) => IMPORT + code.replace('X', address);
  it.each([
    ['an Express route', `app.post('/a', (r, s) => ${f})`, 'r.query.f'],
    ['a route written as a pattern', `app.get(/a/, (r, s) => ${f})`, 'r.query.f'],
    ['a route whose path is a constant', `const P = '/a'; app.get(P, (r, s) => ${f})`, 'r.query.f'],
    ['a list of handlers', `app.get('/a', [one, (r, s) => ${f}])`, 'r.query.f'],
    ['a named handler', `function paid(r, s) { ${f} } app.get('/a', paid);`, 'r.query.f'],
    ['a named arrow function', `const paid = (r, s) => ${f}; app.get('/a', paid);`, 'r.query.f'],
    ['app.route', `app.route('/a').post(one).get((r, s) => ${f});`, 'r.query.f'],
    ['middleware', `app.use((r, s, next) => ${f});`, 'r.headers.f'],
    ['an Express error handler', `app.use((err, r, s, next) => ${f});`, 'r.query.f'],
    ['a handler inside a wrapper', `app.get('/a', wrap(async (req, res) => ${f}));`, 'req.params.f'],
    ['Fastify, with options', `server.get('/a', { schema }, async (request, reply) => ${f});`, 'request.params.f'],
    ['Fastify, route()', `server.route({ url: '/a', handler: async (r, s) => ${f} });`, 'r.query.f'],
    ['Koa', `router.get('/a', async (ctx) => ${f});`, 'ctx.query.f'],
    ['Koa, the body', `router.post('/a', async (ctx) => ${f});`, 'ctx.request.body.f'],
    ['Hono, the query', `app.get('/a', (c) => ${f});`, "c.req.query('f')"],
    ['Hono, the body', `app.post('/a', async (c) => ${f});`, '(await c.req.json()).f'],
    ['node:http', `http.createServer((a, b) => ${f});`, 'a.headers.f'],
    ['a server event', `server.on('request', (a, b) => ${f});`, 'a.headers.f'],
    ['Deno.serve', `Deno.serve((r) => ${f});`, "r.headers.get('f')"],
    ['Bun.serve', `Bun.serve({ fetch(r) { ${f} } });`, 'new URL(r.url).searchParams.get("f")'],
    ['a Next.js route', `export async function GET(r) { ${f} }`, "r.nextUrl.searchParams.get('f')"],
    ['a Next.js route, the path', `export const GET = async (r, { params }) => ${f};`, '(await params).f'],
    ['a Next.js route, exported apart', `const go = async (r) => ${f}; export { go as POST };`, '(await r.json()).f'],
    ['Next.js headers()', `import { headers } from 'next/headers'; ${f};`, "(await headers()).get('f')"],
    ['a page handler', `export default function handler(req, res) { ${f} }`, 'req.query.f'],
    ['a worker', `export default { async fetch(r, env) { ${f} } };`, 'new URL(r.url).searchParams.get("f")'],
    ['CommonJS', `module.exports = async (req, res) => ${f};`, 'req.url'],
    ['a function on a host', `exports.handler = async (event) => ${f};`, 'event.queryStringParameters.f'],
    ['a parameter called req in any function', `function client(req) { return ${f}; }`, 'req.query.f'],
    ['a parameter called request in any function', `const client = (request) => ${f};`, 'request.headers.f'],
    ['a first parameter taken apart', `app.get('/a', ({ query }, res) => ${f});`, 'query.f'],
  ])('%s', (_, code, address) => {
    expect(verdict(withAddress(code, address))).toEqual(PROBLEM);
  });

  it.each([
    ['the settings of the app, through the request', inRoute("req.app.get('facilitator')")],
    ['the signed-in user', inRoute('req.user.facilitator')],
    ['the session', inRoute('req.session.f')],
    ['the reply', inRoute('res.locals.f')],
    ['a variable set by other middleware', `${IMPORT}app.get('/a', (c) => ${make("c.get('facilitator')")});`],
    ['settings handed to a worker', `export default { fetch(r, env) { ${make('env.F')} } };`],
    ['a parameter with another name', `${IMPORT}function client(options) { return ${make('options.url')}; }`],
    ['the url of something only called request', `${IMPORT}function send(request) { ${make('request.url')} }`],
    ['a callback that is no route', `${IMPORT}cache.get(key, (x) => ${make('x.query.f')});`],
    ['a default export with another parameter', `export default function client(config) { ${make('config.url')} }`],
  ])('not recognised, so could not verify: %s', (_, code) => {
    expect(verdict(code)).toEqual(unclear('not-followed'));
  });
});

describe('found no problem: every address is fixed or comes from a setting', () => {
  it.each([
    ['fixed text', atTop("'https://a.test'"), 0],
    ['fixed text in parts', atTop('`${HOST}/facilitator`', "const HOST = 'https://a.test';"), 0],
    ['a setting', atTop('process.env.F'), 1],
    ['a setting, by a written key', atTop("process.env['F']"), 1],
    ['a setting, taken apart', atTop('F', 'const { F, PORT = 1 } = process.env;'), 1],
    ['a setting, imported', `import { env } from 'node:process';\n${atTop('env.F')}`, 1],
    ['a setting, from the build', atTop('import.meta.env.F'), 1],
    ['a setting, in Deno', atTop("Deno.env.get('F')"), 1],
    ['a setting, in Bun', atTop('Bun.env.F'), 1],
    ['a setting, tidied', atTop("process.env.F?.trim().replace(/\\/$/, '')"), 1],
    ['a setting with a fixed text to fall back on', atTop("process.env.F || 'https://a.test'"), 0],
    ['a setting that may stay empty, with ??', atTop("process.env.F ?? 'https://a.test'"), 1],
    ['a setting with an empty text to fall back on', atTop("process.env.F || ''"), 1],
    ['a setting inside a longer text', atTop('`${process.env.F}/facilitator`'), 0],
    ['a setting with a preset written by the file', atTop('process.env.F', "process.env.F ||= 'https://a.test';"), 1],
    ['a setting handed on, then tidied', atTop('f.trim()', 'const f = process.env.F; start(f);'), 1],
    ['the settings handed on', atTop('e.F', 'const e = process.env; start(e);'), 1],
    ['a settings object', atTop('config.x402.url', 'const config = { x402: { url: process.env.F } };'), 1],
    ['a frozen object handed on', atTop('c1.f', "const c1 = Object.freeze({ f: 'https://a.test' }); start(c1);"), 0],
    ['options in a variable', `${IMPORT}const o = { url: 'https://a.test' }; new HTTPFacilitatorClient(o);`, 0],
    ['a choice between fixed texts by a setting', atTop("process.env.T ? 'https://a.test' : 'https://b.test'"), 0],
    ['no import at all', `const c = ${make('process.env.F')};`, 1],
    [
      'another name',
      "import { HTTPFacilitatorClient as C } from '@x402/core/http'; new C({ url: 'https://a.test' });",
      0,
    ],
    [
      'a namespace',
      "import * as x from '@x402/core/server'; new x.HTTPFacilitatorClient({ url: 'https://a.test' });",
      0,
    ],
    [
      'CommonJS',
      "const { HTTPFacilitatorClient: C } = require('@x402/core/server'); new C({ url: 'https://a.test' });",
      0,
    ],
    [
      'other options next to the address',
      `${IMPORT}new HTTPFacilitatorClient({ url: 'https://a.test', timeoutMs: 1 });`,
      0,
    ],
    ['inside a handler, with the request used for other things', inRoute('process.env.F', 'log(req.query.f);'), 1],
    ['two clients', `${atTop('process.env.F')}\nconst d = ${make("'https://a.test'")};`, 1],
    ['strings and comments that only look like a fault', `// ${make('req.query.f')}\n${atTop("'https://a.test'")}`, 0],
  ])('%s', (_, code, emptySettings) => {
    const r = check(code);
    expect([r.outcome, ...r.unclear.map((u) => u.problem)]).toEqual(CLEAR);
    expect([r.exitCode, r.emptySetting.length]).toEqual([0, emptySettings]);
  });
});

describe('could not verify', () => {
  it.each([
    ['no argument', `${IMPORT}new HTTPFacilitatorClient();`],
    ['no url in the options', `${IMPORT}new HTTPFacilitatorClient({ timeoutMs: 1 });`],
    ['empty options', `${IMPORT}new HTTPFacilitatorClient({});`],
    ['an empty text', atTop("''")],
    ['undefined', atTop('undefined')],
    ['null', atTop('null')],
    ['a variable that is never given a value', atTop('f', 'let f;')],
    ['a variable that may not be given one', atTop('f', "let f; if (test) f = 'https://a.test';")],
    ['one branch with none', atTop("test ? 'https://a.test' : undefined")],
    ['a settings object without it', atTop('config.f', 'const config = { g: 1 };')],
  ])('no url given: %s', (_, code) => {
    expect(verdict(code)).toEqual(unclear('no-url'));
  });

  it.each([
    ['the plan’s example, a helper', atTop('pickFacilitator()')],
    ['a helper in the same file', atTop('pick()', 'const pick = () => process.env.F;')],
    ['a helper given the request', inRoute('pick(req)')],
    ['another file', atTop('URL_F', "import { URL_F } from './config.js';")],
    ['another file, with require', atTop("require('./config').url")],
    ['a parameter', `${IMPORT}function client(address) { return ${make('address')}; }`],
    ['a parameter with a preset', `${IMPORT}const client = (a = process.env.F) => ${make('a')};`],
    ['a part of this', `${IMPORT}class A { b() { return ${make('this.url')}; } }`],
    ['the command line', atTop('process.argv[2]')],
    ['a name that is not in the file', atTop('SOMEWHERE')],
    ['given again from somewhere unknown', atTop('f', 'let f = process.env.F; f = pick();')],
    ['given again inside a function', atTop('f', 'let f = process.env.F; function set(v) { f = v; }')],
    ['one branch unknown', atTop('process.env.F || pick()')],
    ['the options spread', `${IMPORT}new HTTPFacilitatorClient({ ...options });`],
    [
      'the options spread, with a clean url as well',
      `${IMPORT}new HTTPFacilitatorClient({ ...o, url: process.env.F });`,
    ],
    ['the options as a list of arguments', `${IMPORT}new HTTPFacilitatorClient(...args);`],
    ['a getter', `${IMPORT}new HTTPFacilitatorClient({ get url() { return 1; } });`],
    ['an object changed by a key that is not fixed', atTop('o.f', "const o = { f: 'https://a.test' }; o[k] = v;")],
    ['an object handed to a function', atTop('o.f', "const o = { f: 'https://a.test' }; fill(o);")],
    ['an object with a second name', atTop('o.f', "const o = { f: 'https://a.test' }; const p = o; p.f = v;")],
    [
      'one of two objects handed to a function',
      atTop('o.f', "const o = t ? { f: 'https://a.test' } : { f: 'https://b.test' }; fill(o);"),
    ],
    ['a part of a frozen object', atTop('o.a.f', "const o = Object.freeze({ a: { f: 'https://a.test' } }); fill(o);")],
    ['settings replaced as a whole', atTop('process.env.F', 'process.env = load();')],
    ['a URL object handed to a function', "const u = new URL('https://a.test/verify'); change(u); fetch(u);"],
    ['a deleted part', atTop('o.f', "const o = { f: 'https://a.test' }; delete o.f;")],
    ['a value made from itself only', atTop('a', 'let a = b, b = a;')],
  ])('not followed: %s', (_, code) => {
    expect(verdict(code)[0]).toBe('could-not-verify');
    expect(
      verdict(code)
        .slice(1)
        .every((p) => p === 'not-followed'),
    ).toBe(true);
    expect(verdict(code).length).toBe(2);
  });

  it.each([
    [
      'a list in the code, by a key from the request',
      inRoute('LIST[req.query.f]', "const LIST = { a: 'https://a.test' };"),
    ],
    ['a choice between fixed texts', inRoute("req.query.t ? 'https://a.test' : 'https://b.test'")],
    ['a comparison first', inRoute("(req.query.t === 'a' && 'https://a.test') || process.env.F")],
    ['an if around the assignment', inRoute('f', "let f = process.env.F; if (req.query.t) f = 'https://a.test';")],
    ['a switch', inRoute('f', "let f = 'https://a.test'; switch (req.query.t) { case 'b': f = 'https://b.test'; }")],
    ['a setting named by the request', inRoute('process.env[`F_${req.query.n}`]')],
  ])('the request only picks: %s', (_, code) => {
    expect(verdict(code)).toEqual(unclear('request-picks'));
  });

  it.each([
    ['extended', `${IMPORT}class Mine extends HTTPFacilitatorClient {}`],
    ['handed to a function', `${IMPORT}make(HTTPFacilitatorClient);`],
    ['a class of that name in the file', `class HTTPFacilitatorClient {} ${make('process.env.F')};`],
    [
      'a class of that name from another file',
      `import { HTTPFacilitatorClient } from './mine.js'; ${make('process.env.F')};`,
    ],
  ])('the client is not followed: %s', (_, code) => {
    const { outcome, unclear: all } = check(`${code}\n`);
    expect(outcome).toBe('could-not-verify');
    expect(all.map((u) => u.problem)).toContain('client-not-followed');
    // A clean client elsewhere does not make up for it.
    expect(
      verdict(
        `${code}\nimport * as x from '@x402/core/server'; new x.HTTPFacilitatorClient({ url: 'https://a.test' });`,
      )[0],
    ).toBe('could-not-verify');
  });

  it('no place at all: an empty file, a file about something else, and one that only imports the client', () => {
    for (const code of ['', 'export const a = 1;\n', IMPORT, "const s = 'new HTTPFacilitatorClient({})';"]) {
      expect(verdict(code)).toEqual(unclear('no-place'));
    }
    expect(checkCodeFiles([]).report.unclear.map((u) => u.problem)).toEqual(['no-files', 'no-place']);
  });
});

describe('a fetch to /verify or /settle', () => {
  const env = 'const F = process.env.F;';
  it.each([
    ['a setting and a fixed end', `${env} fetch(\`\${F}/verify\`); fetch(F + '/settle', { method: 'POST' });`, CLEAR],
    ['a fixed address', "fetch('https://a.test/verify');", CLEAR],
    ['a URL object', `${env} fetch(new URL('/settle', F));`, CLEAR],
    ['a URL object, relative', `${env} fetch(new URL('settle', F).href);`, CLEAR],
    ['a Request', `${env} fetch(new Request(\`\${F}/verify\`));`, CLEAR],
    ['a variable', `${env} const u = \`\${F}/verify\`; await fetch(u);`, CLEAR],
    ['an end chosen between the two', `${env} fetch(F + (a ? '/verify' : '/settle'));`, CLEAR],
    ['a URL object given its path later', `${env} const u = new URL(F); u.pathname = '/settle'; fetch(u);`, CLEAR],
    [
      'a URL object given a query later',
      `${env} const u = new URL('/verify', F); u.searchParams.set('v', '2'); fetch(u.href);`,
      CLEAR,
    ],
    ['an end in a variable', `${env} const end = 'verify'; fetch(\`\${F}/\${end}\`);`, CLEAR],
    ['with a query', `${env} fetch(\`\${F}/verify?v=2\`);`, CLEAR],
    [
      'a fetch from a package',
      `import f from 'x'; import { fetch as go } from 'undici'; ${env} go(\`\${F}/verify\`);`,
      CLEAR,
    ],
    ['from the request', "app.get('/a', (req) => fetch(`${req.query.f}/verify`));", PROBLEM],
    ['from the request, as a member', "app.get('/a', (req) => globalThis.fetch(req.body.f + '/settle'));", PROBLEM],
    ['from a parameter', 'const verify = (base) => fetch(`${base}/verify`);', unclear('not-followed')],
    ['from this', 'class A { verify() { return fetch(`${this.url}/verify`); } }', unclear('not-followed')],
    [
      'an end that is not known',
      `${env} const post = (end) => fetch(\`\${F}/\${end}\`);`,
      unclear('fetch-not-followed', 'no-place'),
    ],
    ['an address that is not known', 'const go = (u) => fetch(u);', unclear('fetch-not-followed', 'no-place')],
    [
      'the same shape, given to something else',
      `${env} axios.post(\`\${F}/verify\`);`,
      unclear('address-not-followed', 'no-place'),
    ],
    ['the seller’s own route', `${env} app.post(\`/\${F}/verify\`, (a, b) => 1);`, unclear('no-place')],
  ])('%s', (_, code, want) => {
    const [outcome, ...problems] = verdict(code);
    expect([outcome, ...problems.sort()]).toEqual([want[0], ...want.slice(1).sort()]);
  });

  it('a fetch to anything else does not count, whatever its address is made from', () => {
    for (const other of [
      "fetch('https://a.test/data');",
      'fetch(process.env.UPSTREAM);',
      "app.get('/a', (req) => fetch(`https://a.test/items/${req.params.id}`));",
      'const item = (id) => fetch(`https://a.test/items/${id}`);',
      'const item = (id) => fetch(`${process.env.UPSTREAM}/items/${id}/data`);',
    ]) {
      const r = check(`${atTop('process.env.F')}\n${other}`);
      expect([r.outcome, r.places], other).toEqual(['found-no-problem', 1]);
    }
  });
});

describe('TypeScript and the parser step', () => {
  const TYPED = `${IMPORT}import type { Request } from 'express';
interface Config {
  url: string;
}
const config = { url: process.env.F as \`\${string}://\${string}\` } satisfies Config;
const c: HTTPFacilitatorClient = new HTTPFacilitatorClient({ url: config.url! });
app.get('/a', (req: Request) => new HTTPFacilitatorClient({
  url: req.query.f as string }));
`;

  it('types are removed, and every line keeps its number', () => {
    for (const name of ['server.ts', 'server.mts', 'SERVER.TS', 'page.tsx']) {
      const r = check(TYPED, name);
      expect([r.outcome, r.fromRequest, r.emptySetting], name).toEqual([
        'found-a-problem',
        [{ file: 1, line: 8 }],
        [{ file: 1, line: 7 }],
      ]);
    }
    const crlf = check(TYPED.replaceAll('\n', '\r\n'), 'server.ts');
    expect(crlf.fromRequest).toEqual([{ file: 1, line: 8 }]);
  });

  it.each([
    ['types in a file that is not named as TypeScript', 'const a: string = 1;', 'server.js'],
    ['an enum', 'enum A { B }', 'server.ts'],
    ['a parameter property', 'class A { constructor(private b: string) {} }', 'server.ts'],
    ['a namespace with values', 'namespace A { export const b = 1; }', 'server.ts'],
    ['a decorator', '@A() class B {}', 'server.ts'],
    ['a type in angle brackets before a value', 'const a = <string>b;', 'server.ts'],
    ['JSX', 'const a = <b>c</b>;', 'page.jsx'],
    ['JSX with types', 'const a: X = <b>c</b>;', 'page.tsx'],
    ['a file cut short', `${IMPORT}const c = new HTTP`.slice(0, 40), 'server.js'],
    ['another language', 'def f(): pass', 'server.py'],
    ['JSON', '{"url": "https://a.test"}', 'config.json'],
  ])('a file that cannot be read as code: %s', (_, code, name) => {
    const r = check(code, name);
    expect(r.unclear.map((u) => u.problem)).toEqual(['cannot-parse', 'no-place']);
    expect([r.exitCode, r.files[0]?.lines]).toEqual([2, null]);
  });

  it('CommonJS, a first line for the shell and a byte order mark are read', () => {
    expect(verdict(`#!/usr/bin/env node\n${atTop("'https://a.test'")}`)).toEqual(CLEAR);
    expect(verdict(`\uFEFF${atTop("'https://a.test'")}`)).toEqual(CLEAR);
    expect(verdict(`\uFEFF${atTop("'https://a.test' as string")}`, 'a.ts')).toEqual(CLEAR);
    const old =
      "with (a) {}\nconst x = require('@x402/core/server'); new x.HTTPFacilitatorClient({ url: 'https://a.test' }); return;";
    expect([verdict(old), verdict(old, 'a.cjs')]).toEqual([CLEAR, CLEAR]);
    expect(verdict(old, 'a.mjs')).toEqual(unclear('cannot-parse', 'no-place'));
  });

  it('removing types leaves no warning behind, and leaves other warnings alone', () => {
    const heard: string[] = [];
    const emit = process.emitWarning;
    process.emitWarning = ((w: unknown) => heard.push(String(w))) as typeof process.emitWarning;
    try {
      const mine = process.emitWarning;
      expect(parseSource('const a: string = b;', 'a.ts').ok).toBe(true);
      expect(process.emitWarning).toBe(mine);
      process.emitWarning('another');
    } finally {
      process.emitWarning = emit;
    }
    expect(heard).toEqual(['another']);
  });

  it('the code is never run', () => {
    const mark = '__facilitator_source_mark__';
    const code = `globalThis.${mark} = 1; process.exitCode = 9; throw new Error('ran');\n${atTop('process.env.F')}`;
    const before = process.exitCode;
    for (const name of ['a.js', 'a.ts', 'a.cjs']) check(code, name);
    expect([mark in globalThis, process.exitCode]).toEqual([false, before]);
  });
});

describe('large, deep and hostile files end in could not verify, never in a crash', () => {
  const n = 20_000;
  it.each([
    ['brackets', `x = ${'['.repeat(n)}${']'.repeat(n)};`],
    ['blocks', `${'{'.repeat(n)}${'}'.repeat(n)}`],
    ['calls', `${'f('.repeat(n)}${')'.repeat(n)};`],
    ['functions', `x = ${'a=>'.repeat(n)}1;`],
    ['objects', `x = ${'{a:'.repeat(n)}1${'}'.repeat(n)};`],
    ['patterns', `let ${'['.repeat(n)}a${']'.repeat(n)} = b;`],
  ])('nested %s, in JavaScript and TypeScript', (_, deep) => {
    for (const name of ['a.js', 'a.ts']) {
      const r = check(`${atTop('process.env.F')}\n${deep}`, name);
      expect([r.outcome, r.exitCode], name).toEqual(['could-not-verify', 2]);
    }
    // A file read after a deep one is still read properly.
    expect(verdict(atTop("'https://a.test' as string"), 'b.ts')).toEqual(CLEAR);
  });

  it('a long sum is followed only so far', () => {
    expect(verdict(atTop(`'https://a.test'${" + '/a'".repeat(300)}`))).toEqual(unclear('not-followed'));
  });

  it('values that double at every step stop at the work cap, by counting', () => {
    const steps = Array.from({ length: 60 }, (_, i) => `const v${i + 1} = v${i} + v${i};`).join('\n');
    const r = check(atTop('v60', `const v0 = 'https://a.test';\n${steps}`));
    expect([r.outcome, r.unclear.map((u) => u.problem)]).toEqual(['could-not-verify', ['incomplete', 'no-place']]);
  });

  it('a problem found before the cap is reached is kept', () => {
    const steps = Array.from({ length: 60 }, (_, i) => `const v${i + 1} = v${i} + v${i};`).join('\n');
    const parsed = parseSource(`${inRoute('req.query.f')}\nconst v0 = 'a';\n${steps}\n${make('v60')};`, 'a.js');
    if (!parsed.ok) throw new Error('did not parse');
    const found = findFacilitatorSources(parsed.program, parsed.lineOf, 50_000);
    expect([found.fromRequest, found.incomplete]).toEqual([[3], true]);
  });

  it('the work grows with the file, not faster: twice the code needs at most a little over twice the work', () => {
    /** The least work that is enough for this code, found by halving. */
    const needed = (code: string) => {
      const parsed = parseSource(code, 'a.js');
      if (!parsed.ok) throw new Error('did not parse');
      let [low, high] = [1, 1_000_000];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (findFacilitatorSources(parsed.program, parsed.lineOf, middle).incomplete) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const lines = (count: number) =>
      `${atTop('o.f', 'const o = { f: process.env.F };')}\n${Array.from({ length: count }, (_, i) => `function f${i}(a) { if (a) { return g(a, o.f); } }`).join('\n')}`;
    const [one, two] = [needed(lines(200)), needed(lines(400))];
    expect(two).toBeLessThan(one * 2.2);
  });

  it('a file over the size limit is not read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'code-size-'));
    try {
      const path = join(dir, 'big.js');
      writeFileSync(path, ' '.repeat(MAX_SOURCE_BYTES + 1));
      expect(checkCodeFiles([path]).report.unclear.map((u) => u.problem)).toEqual(['too-large', 'no-place']);
      writeFileSync(path, `${atTop("'https://a.test'")}${' '.repeat(1000)}`);
      expect(checkCodeFiles([path]).report.outcome).toBe('found-no-problem');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the files named', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'code-files-'));
    writeFileSync(join(dir, 'route.js'), atTop('process.env.F'));
    writeFileSync(join(dir, '.env.local.js'), atTop("'https://a.test'"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('an environment file, a key file, a folder and a missing file are refused by name, and rule out found no problem', () => {
    for (const [name, problem] of [
      ['.env.local.js', 'env-refused'],
      ['a.key', 'key-refused'],
      ['.', 'not-a-file'],
      ['none.js', 'cannot-open'],
    ]) {
      const r = checkCodeFiles([join(dir, 'route.js'), join(dir, name ?? '')]).report;
      expect([r.outcome, r.unclear], name).toEqual(['could-not-verify', [{ problem, file: 2, line: null }]]);
    }
  });

  it('several files are judged together: one clean place is enough when the others have none', () => {
    const files: Record<string, string> = { 'a.js': atTop('process.env.F'), 'b.js': 'export const b = 1;' };
    const { report } = checkCodeFiles(['b.js', 'a.js'], (p) => ({ ok: true, text: files[p] ?? '' }));
    expect([report.outcome, report.places, report.emptySetting]).toEqual([
      'found-no-problem',
      1,
      [{ file: 2, line: 3 }],
    ]);
  });
});

describe('the report', () => {
  const RENDERS = [renderTerminal, renderMarkdown, renderJson, renderHtml];
  const report = (o: Partial<CodeReport>): CodeReport => ({
    files: [{ name: 'server.js', lines: 40 }],
    places: 1,
    fromRequest: [],
    emptySetting: [],
    unclear: [],
    outcome: 'found-no-problem',
    exitCode: 0,
    ...o,
  });

  it('shows no code, no name used in it and no value, in any format', () => {
    const code = `import { HTTPFacilitatorClient as Zebra } from '@x402/core/server';
const quokka = 'https://walrus.test/ocelot'; const { MARMOT_URL } = process.env;
app.get('/lemur', (narwhal, r) => { new Zebra({ url: narwhal.query.axolotl }); new Zebra({ url: MARMOT_URL }); });
new Zebra({ url: gibbon(quokka) }); fetch(tapir);`;
    for (const name of ['server.js', 'server.ts']) {
      const checked = checkCodeFiles([`/home/okapi/${name}`], () => ({ ok: true, text: code }));
      expect(checked.report.outcome).toBe('found-a-problem');
      for (const render of RENDERS) {
        const out = renderCodeReport('Product', checked, render);
        expect(out).toContain(name);
        expect(out).not.toMatch(/zebra|quokka|walrus|ocelot|marmot|lemur|narwhal|axolotl|gibbon|tapir|okapi|test\//i);
      }
    }
  });

  it('the information line is there exactly when a client’s setting could be empty', () => {
    const shown = (code: string) =>
      renderTerminal(buildCodeReportDocument('Product', check(code))).includes(CODE_REPORT_TEXT.emptySettingHeading);
    expect(shown(atTop('process.env.F'))).toBe(true);
    expect(shown(atTop("process.env.F || 'https://a.test'"))).toBe(false);
    expect(shown('fetch(`${process.env.F}/verify`);')).toBe(false);
  });

  it('uses the registry’s static texts, version and severity', () => {
    const entry = getCheck('X402-06');
    const sub = entry && 'subChecks' in entry ? entry.subChecks.find((s) => s.id.endsWith('config-source')) : undefined;
    expect(sub?.static?.['found-no-problem'].endsWith(COVERS_ONLY)).toBe(true);
    for (const [r, outcome] of [
      [report({}), 'found-no-problem'],
      [report({ fromRequest: [{ file: 1, line: 2 }], outcome: 'found-a-problem', exitCode: 1 }), 'found-a-problem'],
      [
        report({ unclear: [{ problem: 'no-url', file: 1, line: 2 }], outcome: 'could-not-verify', exitCode: 2 }),
        'could-not-verify',
      ],
    ] as const) {
      const { json } = buildCodeReportDocument('Product', r);
      expect(json.checks[0]?.version).toBe(4);
      expect(json.checks[0]?.results[0]?.text).toBe(sub?.static?.[outcome]);
      expect(json.checks[0]?.results[0]?.severity).toBe(outcome === 'found-a-problem' ? 'medium' : null);
      expect(json.checks[0]?.fix === null).toBe(outcome !== 'found-a-problem');
    }
  });

  it('a long list is cut, and says how many are not listed', () => {
    const many = Array.from({ length: MAX_LISTED + 5 }, (_, i) => ({ file: 1, line: i + 1 }));
    const r = report({
      places: many.length,
      fromRequest: many,
      emptySetting: many,
      unclear: [
        ...many.map((p) => ({ ...p, problem: 'not-followed' as const })),
        { problem: 'incomplete' as const, file: 1, line: null },
      ],
      outcome: 'found-a-problem',
      exitCode: 1,
    });
    const doc = buildCodeReportDocument('Product', r);
    const result = doc.json.checks[0]?.results[0];
    expect([result?.fromRequestNotListed, result?.unclearNotListed, result?.emptySetting?.notListed]).toEqual([
      5, 6, 5,
    ]);
    expect(result?.unclear[0]?.line).toBe(null);
    expect(doc.blocks.flatMap((b) => (b.type === 'para' ? [plain(b.text)] : []))).toContain('More, not listed here: 5');
    expect(ReportJsonSchema.safeParse(doc.json).success).toBe(true);
  });

  it('the JSON schema refuses a report that contradicts itself', () => {
    const { json } = buildCodeReportDocument('Product', report({}));
    const ok = (change: (j: typeof json) => void) => {
      const copy = structuredClone(json);
      change(copy);
      return ReportJsonSchema.safeParse(copy).success;
    };
    const first = (j: typeof json) => {
      const r = j.checks[0]?.results[0];
      if (!r) throw new Error('no result');
      return r;
    };
    expect(ok(() => {})).toBe(true);
    expect(ok((j) => void Object.assign(j, { places: 0 }))).toBe(false);
    expect(ok((j) => void Object.assign(j, { formatVersion: 3 }))).toBe(false);
    expect(ok((j) => void Object.assign(first(j), { outcome: 'found-a-problem' }))).toBe(false);
    expect(ok((j) => void first(j).fromRequest.push({ file: 1, line: 1 }))).toBe(false);
    expect(ok((j) => void first(j).unclear.push({ file: 1, line: 1, reason: CODE_PROBLEM_TEXT['no-url'] }))).toBe(
      false,
    );
    expect(ok((j) => void Object.assign(first(j), { code: 'x' }))).toBe(false);
  });

  it('every reason has one plain sentence of its own', () => {
    for (const p of SOURCE_PROBLEMS) expect(CODE_PROBLEM_TEXT[p].length, p).toBeGreaterThan(0);
    const all = Object.values(CODE_PROBLEM_TEXT);
    expect(new Set(all).size).toBe(all.length);
  });
});
