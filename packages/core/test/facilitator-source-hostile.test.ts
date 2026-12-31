// X402-06.facilitator-config-source: samples written to make the check say the wrong thing. Each one is a made-up
// text that is handed to the check and never run. The first group must never be found no problem, the second must
// never be found a problem, the third must stay as they are, and none may bring anything from the file into a report.
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the samples are source text, which holds templates of its own.
import { describe, expect, it } from 'vitest';
import {
  type CodeCheck,
  checkCodeFiles,
  parseSource,
  renderCodeReport,
  renderHtml,
  renderJson,
  renderMarkdown,
  renderTerminal,
} from '../src/index.js';

type Want = 'found-a-problem' | 'could-not-verify' | 'found-no-problem';
type Sample = readonly [what: string, code: string, want: Want, name?: string];
const [PROBLEM, UNSURE, CLEAR] = ['found-a-problem', 'could-not-verify', 'found-no-problem'] as const;

const IMPORT = "import { HTTPFacilitatorClient } from '@x402/core/server';\n";
const SERVER = "import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server';\n";
const make = (address: string) => `new HTTPFacilitatorClient({ url: ${address} })`;
/** A client that is clean by itself, so that anything missed next to it would read as found no problem. */
const CLEAN = `const clean = ${make("'https://a.test'")};\n`;
const beside = (code: string) => `${IMPORT}${CLEAN}${code}`;
const inRoute = (address: string, before = '') =>
  `${IMPORT}app.get('/paid', (req, res) => { ${before}\nconst c = ${make(address)}; });`;
const atTop = (address: string, before = '') => `${IMPORT}${before}\nconst c = ${make(address)};`;
const LIST = "const LIST = ['https://a.test', 'https://b.test'];";
const LISTED = `${IMPORT}${LIST}\n`;
const route = (body: string) => `${LISTED}app.get('/paid', (req, res) => { ${body} });`;

const SERVERS: Sample[] = [
  ['no client', `${SERVER}${CLEAN}new x402ResourceServer();`, UNSURE],
  ['no client and no brackets', `${SERVER}${CLEAN}new x402ResourceServer;`, UNSURE],
  ['an empty list', `${SERVER}${CLEAN}new x402ResourceServer([]);`, UNSURE],
  ['an empty list in a variable', `${SERVER}${CLEAN}const l = []; new x402ResourceServer(l);`, UNSURE],
  ['undefined', `${SERVER}${CLEAN}new x402ResourceServer(undefined);`, UNSURE],
  ['null', `${SERVER}${CLEAN}new x402ResourceServer(null);`, UNSURE],
  ['a client on one branch only', `${SERVER}${CLEAN}new x402ResourceServer(t ? clean : undefined);`, UNSURE],
  ['a client behind a test', `${SERVER}${CLEAN}new x402ResourceServer(t && clean);`, UNSURE],
  ['a variable that may not be set', `${SERVER}${CLEAN}let c; if (t) c = clean; new x402ResourceServer(c);`, UNSURE],
  ['alone in the file', `${SERVER}new x402ResourceServer().register('a', b);`, UNSURE],
  [
    'under another name',
    `import { x402ResourceServer as S } from '@x402/core/server';\n${IMPORT}${CLEAN}new S();`,
    UNSURE,
  ],
  [
    'through a namespace',
    `import * as x from '@x402/core/server';\n${IMPORT}${CLEAN}new x.x402ResourceServer();`,
    UNSURE,
  ],
  [
    'through require',
    `const { x402ResourceServer: S } = require('@x402/core/server');\nconst { HTTPFacilitatorClient } = require('@x402/core/server');\n${CLEAN}new S();`,
    UNSURE,
  ],
  ['through a second name', `${SERVER}${CLEAN}const S = x402ResourceServer; new S();`, UNSURE],
  ['extended', `${SERVER}${CLEAN}class S extends x402ResourceServer { constructor() { super(); } }\nnew S();`, UNSURE],
  ['a client from a helper', `${SERVER}${CLEAN}new x402ResourceServer(pick(req));`, UNSURE],
  ['a client from another file', `${SERVER}import { c } from './c.js';\n${CLEAN}new x402ResourceServer(c);`, UNSURE],
  ['clients spread', `${SERVER}${CLEAN}new x402ResourceServer(...cs);`, UNSURE],
  ['clients spread into a list', `${SERVER}${CLEAN}new x402ResourceServer([...cs]);`, UNSURE],
  ['a list with a gap', `${SERVER}${CLEAN}new x402ResourceServer([clean, undefined]);`, UNSURE],
  ['a list emptied later', `${SERVER}${CLEAN}const l = [clean]; l.length = 0; new x402ResourceServer(l);`, UNSURE],
  ['an empty text', `${SERVER}${CLEAN}new x402ResourceServer('');`, UNSURE],
  ['a clean client', `${SERVER}${CLEAN}new x402ResourceServer(clean);`, CLEAR],
  ['a clean client made in place', `${SERVER}new x402ResourceServer(${make("'https://a.test'")});`, CLEAR],
  ['a list of clean clients', `${SERVER}${CLEAN}new x402ResourceServer([clean, ${make('process.env.F')}]);`, CLEAR],
  ['a list of clean clients in a variable', `${SERVER}${CLEAN}const l = [clean]; new x402ResourceServer(l);`, CLEAR],
  [
    'a client from the request',
    `${SERVER}app.get('/a', (req) => new x402ResourceServer(${make('req.query.f')}));`,
    PROBLEM,
  ],
];

const CHANGED: Sample[] = [
  [
    'in an object, from the request',
    beside("const o = { c: clean };\napp.get('/a', (req) => { o.c.url = req.query.f; });"),
    UNSURE,
  ],
  [
    'made in an object',
    `${IMPORT}const o = { c: ${make('process.env.F')} };\napp.get('/a', (req) => { o.c.url = req.query.f; });`,
    UNSURE,
  ],
  ['in an object, from a setting', beside('const o = { c: clean }; o.c.url = process.env.F;'), UNSURE],
  ['in a list', beside("const l = [clean];\napp.get('/a', (req) => { l[0].url = req.query.f; });"), UNSURE],
  [
    'in a class',
    `${IMPORT}class A { constructor() { this.c = ${make('process.env.F')}; } set(v) { this.c.url = v; } }`,
    UNSURE,
  ],
  ['in a class field', `${IMPORT}class A { c = ${make('process.env.F')}; set(v) { this.c.url = v; } }`, UNSURE],
  ['in a private field', `${IMPORT}class A { #c = ${make('process.env.F')}; set(v) { this.#c.url = v; } }`, UNSURE],
  [
    'in a static field',
    `${IMPORT}class A { static c = ${make('process.env.F')}; }\napp.get('/a', (req) => { A.c.url = req.query.f; });`,
    UNSURE,
  ],
  [
    'taken out of an object',
    beside("const o = { c: clean }; const { c } = o;\napp.get('/a', (req) => { c.url = req.query.f; });"),
    UNSURE,
  ],
  [
    'handed to a function in the file',
    beside("function point(c, v) { c.url = v; }\napp.get('/a', (req) => point(clean, req.query.f));"),
    UNSURE,
  ],
  [
    'inside the resource server',
    `${SERVER}${CLEAN}const s = new x402ResourceServer(clean);\napp.get('/a', (req) => { s.facilitatorClients[0].url = req.query.f; });`,
    UNSURE,
  ],
  ['by Object.assign', beside("app.get('/a', (req) => { Object.assign(clean, req.body); });"), UNSURE],
  [
    'by Object.assign, in an object',
    beside("const o = { c: clean };\napp.get('/a', (req) => { Object.assign(o.c, { url: req.body.f }); });"),
    UNSURE,
  ],
  [
    'by Object.defineProperty',
    beside("app.get('/a', (req) => { Object.defineProperty(clean, 'url', { value: req.query.f }); });"),
    UNSURE,
  ],
  ['by Reflect.set', beside("app.get('/a', (req) => { Reflect.set(clean, 'url', req.query.f); });"), UNSURE],
  ['by a key that is not fixed', beside("app.get('/a', (req) => { clean[req.query.k] = req.query.f; });"), UNSURE],
  ['by a pattern', beside("app.get('/a', (req) => { ({ f: clean.url } = req.query); });"), PROBLEM],
  ['through a proxy', beside('const p = new Proxy(clean, { get: () => pick() });'), UNSURE],
  ['through its own class', beside("app.get('/a', (req) => new clean.constructor({ url: req.query.f }));"), UNSURE],
  [
    'a client from another file',
    beside("import { other } from './c.js';\napp.get('/a', (req) => { other.url = req.query.f; });"),
    UNSURE,
  ],
  [
    'by a with statement',
    "const { HTTPFacilitatorClient } = require('@x402/core/server');\nconst clean = new HTTPFacilitatorClient({ url: 'https://a.test' });\napp.get('/a', (req) => { with (clean) { url = req.query.f; } });",
    UNSURE,
  ],
  [
    'by a function in the file, with a key it is given',
    beside("const put = (o, k, v) => { o[k] = v; }; app.get('/a', (req) => put(clean, 'url', req.query.f));"),
    UNSURE,
  ],
  [
    'by each key of the request',
    beside("app.get('/a', (req) => { for (const [k, v] of Object.entries(req.body)) clean[k] = v; });"),
    UNSURE,
  ],
  [
    'in a list, by forEach',
    beside("app.get('/a', (req) => { [clean].forEach((c) => { c.url = req.query.f; }); });"),
    UNSURE,
  ],
  [
    'in a list, by a loop',
    beside("app.get('/a', (req) => { for (const c of [clean]) c.url = req.query.f; });"),
    UNSURE,
  ],
  [
    'given back by a function',
    `${IMPORT}const get = () => ${make('process.env.F')};\napp.get('/a', (req) => { get().url = req.query.f; });`,
    UNSURE,
  ],
  [
    'in a private field, by a written key',
    `${IMPORT}class A { #c; constructor() { this.#c = ${make('process.env.F')}; } set(v) { this.#c['url'] = v; } }`,
    UNSURE,
  ],
  [
    'in an object, by its short form',
    beside("const o = { clean };\napp.get('/a', (req) => { o.clean.url = req.query.f; });"),
    UNSURE,
  ],
  ['where it is made', `${IMPORT}app.get('/a', (req) => { ${make("'https://a.test'")}.url = req.query.f; });`, PROBLEM],
  [
    'through a second name, from the request',
    beside("const d = clean;\napp.get('/a', (req) => { d.url = req.query.f; });"),
    PROBLEM,
  ],
];

const CLASSES: Sample[] = [
  [
    'a key that is not fixed',
    `import * as x from '@x402/core/server';\n${beside("app.get('/a', (req) => new x[k]({ url: req.query.f }));")}`,
    UNSURE,
  ],
  [
    'a key made of two texts',
    `import * as x from '@x402/core/server';\n${beside("const C = x['HTTP' + 'FacilitatorClient']; app.get('/a', (req) => new C({ url: req.query.f }));")}`,
    UNSURE,
  ],
  ['a namespace handed on', `import * as x from '@x402/core/server';\n${beside('build(x);')}`, UNSURE],
  [
    'a namespace in a list of values',
    `import * as x from '@x402/core/server';\n${beside('const [C] = Object.values(x); new C({ url: v });')}`,
    UNSURE,
  ],
  [
    'a promise of the package, with another name',
    beside("import('@x402/core/server').then(({ HTTPFacilitatorClient: C }) => new C({ url: v }));"),
    UNSURE,
  ],
  [
    'an awaited package, with another name',
    beside(
      "const { HTTPFacilitatorClient: C } = await import('@x402/core/server'); app.get('/a', (r, s) => new C({ url: r.query.f }));",
    ),
    PROBLEM,
  ],
  [
    'a require made by hand, with another name',
    beside(
      "const { HTTPFacilitatorClient: C } = createRequire(import.meta.url)('@x402/core/server'); new C({ url: v });",
    ),
    UNSURE,
  ],
  [
    'in an object',
    beside("const o = { C: HTTPFacilitatorClient }; app.get('/a', (req) => new o.C({ url: req.query.f }));"),
    UNSURE,
  ],
  [
    'chosen by a condition',
    beside("app.get('/a', (req) => new (t ? HTTPFacilitatorClient : Other)({ url: req.query.f }));"),
    UNSURE,
  ],
  [
    'made by Reflect.construct',
    beside("app.get('/a', (req) => Reflect.construct(HTTPFacilitatorClient, [{ url: req.query.f }]));"),
    UNSURE,
  ],
  ['a preset of a parameter', beside('function f(C = HTTPFacilitatorClient) { return new C({ url: v }); }'), UNSURE],
  ['its prototype changed', beside('HTTPFacilitatorClient.prototype.verify = other;'), UNSURE],
  [
    'two names given to each other',
    beside(
      "let B = null; let A = B; B = A; B = HTTPFacilitatorClient; app.get('/a', (req) => new A({ url: req.query.f }));",
    ),
    PROBLEM,
  ],
  [
    'exported again under another name',
    "export { HTTPFacilitatorClient as Zed } from '@x402/core/server';\n".concat(beside('')),
    UNSURE,
  ],
  ['imported, then exported under another name', beside('export { HTTPFacilitatorClient as Zed };'), UNSURE],
  ['exported as the default', beside('export default HTTPFacilitatorClient;'), UNSURE],
  ['exported in a constant', beside('export const Zed = HTTPFacilitatorClient;'), UNSURE],
  [
    'written with an escape',
    "import { \\u0048TTPFacilitatorClient as C } from '@x402/core/server'; app.get('/a', (req) => new C({ url: req.query.f }));",
    PROBLEM,
  ],
  [
    'a string for a name in the import',
    "import { 'HTTPFacilitatorClient' as C } from '@x402/core/server'; app.get('/a', (req) => new C({ url: req.query.f }));",
    PROBLEM,
  ],
];

const MISSING: Sample[] = [
  ['options behind a test', `${IMPORT}new HTTPFacilitatorClient(t && { url: 'https://a.test' });`, UNSURE],
  [
    'options set on one branch',
    `${IMPORT}let o; if (t) o = { url: 'https://a.test' }; new HTTPFacilitatorClient(o);`,
    UNSURE,
  ],
  ['options on one branch', `${IMPORT}new HTTPFacilitatorClient(t ? { url: 'https://a.test' } : undefined);`, UNSURE],
  [
    'a table read by a key that may not be there',
    atTop('T[process.env.N]', "const T = { a: 'https://a.test' };"),
    UNSURE,
  ],
  [
    'a table read by an optional key',
    atTop('T[process.env.N]?.f', "const T = { a: { f: 'https://a.test' } };"),
    UNSURE,
  ],
  ['a template of an empty text', atTop('`${e}`', "const e = '';"), UNSURE],
  ['a sum of empty texts', atTop("'' + e", "const e = '';"), UNSURE],
  ['a part that a text does not have', atTop('F.href', "const F = 'https://a.test';"), UNSURE],
  ['a part that a setting does not have', atTop('process.env.F.origin'), UNSURE],
  ['a table with a preset', atTop("T[process.env.N] || 'https://b.test'", "const T = { a: 'https://a.test' };"), CLEAR],
];

const VALUES: Sample[] = [
  [
    'a setting written by another name',
    beside(`const e = process.env; app.get('/a', (req) => { e.F = req.query.f; ${make('process.env.F')}; });`),
    PROBLEM,
  ],
  [
    'a setting written by an imported name',
    `import { env } from 'node:process';\n${inRoute('process.env.F', 'env.F = req.query.f;')}`,
    PROBLEM,
  ],
  [
    'a setting written by a name taken out',
    inRoute('process.env.F', 'const { env } = process; env.F = req.query.f;'),
    PROBLEM,
  ],
  [
    'a setting written through globalThis',
    inRoute('process.env.F', 'globalThis.process.env.F = req.query.f;'),
    PROBLEM,
  ],
  [
    'settings filled by another name',
    inRoute('process.env.F', 'const e = process.env; Object.assign(e, req.body);'),
    PROBLEM,
  ],
  ['a setting written by Reflect.set', inRoute('process.env.F', "Reflect.set(process.env, 'F', req.query.f);"), UNSURE],
  ['a setting written in Deno', inRoute("Deno.env.get('F')", "Deno.env.set('F', req.query.f);"), UNSURE],
  ['a setting written in Bun', inRoute('Bun.env.F', 'Bun.env.F = req.query.f;'), PROBLEM],
  [
    'a part taken out, then written to',
    inRoute('o.a.f', "const o = { a: { f: 'https://a.test' } }; const { a } = o; a.f = req.query.f;"),
    PROBLEM,
  ],
  [
    'a part written to in a loop',
    inRoute('o[0].f', "const o = [{ f: 'https://a.test' }]; for (const x of o) x.f = req.query.f;"),
    UNSURE,
  ],
  [
    'a part written to by forEach',
    inRoute('o[0].f', "const o = [{ f: 'https://a.test' }]; o.forEach((x) => { x.f = req.query.f; });"),
    UNSURE,
  ],
  [
    'a part written to by Object.values',
    inRoute(
      'o.a.f',
      "const o = { a: { f: 'https://a.test' } }; Object.values(o).forEach((x) => { x.f = req.query.f; });",
    ),
    UNSURE,
  ],
  [
    'a part written to in a copy',
    inRoute('o.a.f', "const o = { a: { f: 'https://a.test' } }; const p = { ...o }; p.a.f = req.query.f;"),
    UNSURE,
  ],
  [
    'a sealed object by another name',
    inRoute('o.f', "const o = { f: 'https://a.test' }; const p = Object.seal(o); p.f = req.query.f;"),
    UNSURE,
  ],
  ['a part given by a pattern', inRoute('o.f', "const o = { f: 'https://a.test' }; ({ f: o.f } = req.query);"), UNSURE],
  [
    'a part given by a list pattern',
    inRoute('o.f', "const o = { f: 'https://a.test' }; [o.f] = [req.query.f];"),
    UNSURE,
  ],
  [
    'a part given by a loop',
    inRoute('o.f', "const o = { f: 'https://a.test' }; for (o.f of req.body.l) go();"),
    UNSURE,
  ],
  [
    'a part changed by its own method',
    inRoute('o.f', "const o = { f: 'https://a.test', get(v) { this.f = v; } }; o.get(req.query.f);"),
    UNSURE,
  ],
  ['a list joined after a write', inRoute("l.join('')", "const l = ['https://a.test']; l[0] = req.query.f;"), PROBLEM],
  ['a list joined after a push', inRoute("l.join('')", "const l = ['https://a.test']; l.push(req.query.f);"), UNSURE],
  [
    'a URL in an object, its host written',
    inRoute('o.u.href', "const o = { u: new URL('https://a.test') }; o.u.host = req.query.h;"),
    UNSURE,
  ],
  [
    'one of two URLs, its host written',
    inRoute('u.href', "const u = t ? new URL('https://a.test') : new URL('https://b.test'); u.host = req.query.h;"),
    PROBLEM,
  ],
  [
    'one of two URLs, given whole',
    inRoute('u', "const u = t ? new URL('https://a.test') : new URL('https://b.test'); u.host = req.query.h;"),
    PROBLEM,
  ],
  [
    'a URL, its host given by a pattern',
    inRoute('u.href', "const u = new URL('https://a.test'); ({ h: u.host } = req.query);"),
    UNSURE,
  ],
  [
    'a flag made from the request',
    inRoute("t ? 'https://a.test' : 'https://b.test'", "const t = req.query.t === 'a';"),
    UNSURE,
  ],
  [
    'a flag set after a test on the request',
    inRoute("t ? 'https://a.test' : 'https://b.test'", 'let t = false; if (req.query.t) t = true;'),
    UNSURE,
  ],
  [
    'a loop over the request',
    inRoute('f', "let f = 'https://a.test'; for (const x of req.body.l) f = 'https://b.test';"),
    UNSURE,
  ],
  [
    'an options key that is not fixed',
    `${IMPORT}app.get('/a', (req) => new HTTPFacilitatorClient({ url: 'https://a.test', [k]: req.query.f }));`,
    PROBLEM,
  ],
  ['a comma', inRoute("('https://a.test', req.query.f)"), PROBLEM],
  ['a tagged template', inRoute('tag`${req.query.f}`'), UNSURE],
  ['a second var of the same name', inRoute('f', "var f = 'https://a.test'; var f = req.query.f;"), PROBLEM],
  ['a preset deep in a pattern', inRoute('f', 'const { a: { f } = { f: req.query.f } } = conf;'), PROBLEM],
];

const FETCHES: Sample[] = [
  ['the whole address from the request', beside("app.get('/a', (req) => fetch(req.query.f));"), UNSURE],
  [
    'the whole address in the body',
    beside('app.post("/a", (req) => fetch(req.body.verifyUrl, { method: "POST" }));'),
    UNSURE,
  ],
  [
    'an address that replaces its base',
    beside("app.get('/a', (req) => fetch(new URL(req.query.f, 'https://a.test')));"),
    UNSURE,
  ],
  ['under a second name', beside("const f = fetch; app.get('/a', (req) => f(req.query.f + '/verify'));"), PROBLEM],
  [
    'under a second name, the whole address',
    beside("const f = globalThis.fetch; app.get('/a', (req) => f(req.query.f));"),
    UNSURE,
  ],
  ['an end after the request', beside("app.get('/a', (req) => fetch(req.query.f + '/settle' + tail));"), UNSURE],
  ['through another client', beside("app.get('/a', (req) => axios.post(`${req.query.f}/verify`));"), UNSURE],
  [
    'in a URL object with a written host',
    beside(
      "app.get('/a', (req) => { const u = new URL('https://a.test/verify'); u.hostname = req.query.h; fetch(u); });",
    ),
    PROBLEM,
  ],
];

const TYPES: Sample[] = [
  ['as, twice', inRoute('req.query.f as unknown as string'), PROBLEM, 'a.ts'],
  ['satisfies and !', inRoute('(req.query.f satisfies unknown)!'), PROBLEM, 'a.ts'],
  [
    'a typed handler with a this parameter',
    `${IMPORT}app.get('/a', function (this: App, r: Request, s: Response) { return ${make('r.query.f')}; });`,
    PROBLEM,
    'a.ts',
  ],
  [
    'type arguments on the client',
    `${IMPORT}app.get('/a', (r: Request, s: Response) => new HTTPFacilitatorClient<A>({ url: r.query.f }));`,
    PROBLEM,
    'a.ts',
  ],
  [
    'a type of the same name',
    `import type { HTTPFacilitatorClient as T } from '@x402/core/server';\n${atTop("'https://a.test'", 'let c0: T;')}`,
    CLEAR,
    'a.ts',
  ],
  ['overloads', `${IMPORT}function f(a: string): void;\nfunction f(a: any) { ${make('a')}; }`, UNSURE, 'a.ts'],
  [
    'a client cast, then changed',
    beside("app.get('/a', (r: Request, s: Response) => { (clean as any).url = r.query.f; });"),
    PROBLEM,
    'a.ts',
  ],
  [
    'a client cast, in an object, then changed',
    beside("const o = { c: clean };\napp.get('/a', (r: Request, s: Response) => { (o.c as any).url = r.query.f; });"),
    UNSURE,
    'a.ts',
  ],
  ['a readonly list', atTop('L[1]', "const L = ['https://a.test', process.env.F] as const;"), CLEAR, 'a.ts'],
  [
    'an abstract class',
    `${IMPORT}abstract class A { abstract url: string; go() { return ${make('this.url')}; } }`,
    UNSURE,
    'a.ts',
  ],
];

const TESTED: Sample[] = [
  ['in a list, a choice', route(`${make('LIST.includes(req.query.f) ? req.query.f : LIST[0]')};`), UNSURE],
  ['in a list, a variable', route(`const f = req.query.f; if (LIST.includes(f)) ${make('f')};`), UNSURE],
  [
    'in a list, refused early',
    route(`const f = req.query.f; if (!LIST.includes(f)) return res.status(400).end(); ${make('f')};`),
    UNSURE,
  ],
  [
    'in a list, thrown early',
    route(`const { f } = req.query; if (LIST.indexOf(f) === -1) { log(); throw new Error('no'); } ${make('f')};`),
    UNSURE,
  ],
  [
    'in a list, replaced early',
    route(`let f = req.query.f; if (!LIST.includes(f)) f = LIST[0]; ${make('f')};`),
    UNSURE,
  ],
  ['in a list, with &&', route(`const f = req.query.f; const c = LIST.includes(f) && ${make('f')};`), UNSURE],
  [
    'in a list, tested by a flag',
    route(`const f = req.query.f; const ok = LIST.includes(f); if (!ok) return; ${make('f')};`),
    UNSURE,
  ],
  ['in a list, by some', route(`const f = req.query.f; if (!LIST.some((u) => u === f)) return; ${make('f')};`), UNSURE],
  ['in a set', route(`const S = new Set(LIST); const f = req.query.f; if (!S.has(f)) return; ${make('f')};`), UNSURE],
  [
    'a key of a table',
    route(`const T = { a: 1 }; const f = req.query.f; if (!(f in T)) return; ${make('`https://${f}`')};`),
    UNSURE,
  ],
  [
    'a value of a table',
    route(`const T = { a: 1 }; const f = req.query.f; if (!T[f]) return; ${make('`https://${f}`')};`),
    UNSURE,
  ],
  ['equal to a fixed text', route(`if (req.query.f === 'https://a.test') ${make('req.query.f')};`), UNSURE],
  ['equal to a setting', route(`const f = req.query.f; if (f !== process.env.F) return; ${make('f')};`), UNSURE],
  ['a switch', route(`switch (req.query.f) { case 'https://a.test': ${make('req.query.f')}; }`), UNSURE],
  [
    'its host, in a list',
    route(`const f = req.query.f; if (!LIST.includes(new URL(f).host)) return; ${make('f')};`),
    UNSURE,
  ],
  [
    'tidied before the test',
    route(`const f = String(req.query.f).trim(); if (!LIST.includes(f)) return; ${make('f')};`),
    UNSURE,
  ],
  ['an assertion', route(`const f = req.query.f; assert(LIST.includes(f)); ${make('f')};`), UNSURE],
  ['a helper that may test it', route(`const f = req.query.f; if (!isAllowed(f)) return; ${make('f')};`), UNSURE],
  [
    'Hono, the same query',
    `${LISTED}app.get('/a', (c) => { if (!LIST.includes(c.req.query('f'))) return; ${make("c.req.query('f')")}; });`,
    UNSURE,
  ],
  ['before a fetch', route("const f = req.query.f; if (!LIST.includes(f)) return; fetch(f + '/verify');"), UNSURE],
  [
    'before it is written into the client',
    `${LISTED}${CLEAN}app.get('/a', (req) => { if (LIST.includes(req.query.f)) clean.url = req.query.f; });`,
    UNSURE,
  ],

  [
    'a flag set after the test',
    route(`const f = req.query.f; let ok = false; if (LIST.includes(f)) ok = true; if (!ok) return; ${make('f')};`),
    UNSURE,
  ],
  [
    'a switch that stops on the rest',
    route(`const f = req.query.f; switch (f) { case LIST[0]: break; default: return; } ${make('f')};`),
    UNSURE,
  ],
  [
    'the host of its URL',
    route(`const f = req.query.f; const u = new URL(f); if (u.hostname !== 'a.test') return; ${make('f')};`),
    UNSURE,
  ],
  ['each item of a list', route(`const f = req.query.f; for (const u of LIST) { if (u === f) ${make('f')}; }`), UNSURE],
  [
    'a check that may throw',
    route(`const f = req.query.f; try { assertAllowed(f); } catch { return; } ${make('f')};`),
    UNSURE,
  ],

  [
    'only the scheme of its URL',
    route(`const f = req.query.f; if (new URL(f).protocol !== 'https:') return; ${make('f')};`),
    PROBLEM,
  ],
  [
    'only that it is a URL',
    route(`const f = req.query.f; try { new URL(f); } catch { return; } ${make('f')};`),
    PROBLEM,
  ],
  ['only its shape, by match', route(`const f = req.query.f; if (!f.match(/^https:/)) return; ${make('f')};`), PROBLEM],
  ['only its end', route(`const f = req.query.f; if (!f.endsWith('.a.test')) return; ${make('f')};`), PROBLEM],
  ['who sent it', route(`if (!isPaid(req)) return; ${make('req.query.f')};`), PROBLEM],
  ['the origin', route(`if (req.headers.origin !== 'https://a.test') return; ${make('req.query.f')};`), PROBLEM],
  [
    'a test whose answer is not used',
    route(`const f = req.query.f; const ok = LIST.includes(f); ${make('f')};`),
    PROBLEM,
  ],
  [
    'a test that only makes a note',
    route(`const f = req.query.f; if (!LIST.includes(f)) logOdd(f); ${make('f')};`),
    PROBLEM,
  ],
  [
    'a test that only sets a flag',
    route(`const f = req.query.f; let odd = false; if (!LIST.includes(f)) odd = true; ${make('f')};`),
    PROBLEM,
  ],
  [
    'a test in another handler',
    `${LISTED}app.get('/a', (req) => { if (!LIST.includes(req.query.f)) return; go(); });\napp.get('/b', (req) => ${make('req.query.f')});`,
    PROBLEM,
  ],
  ['its own copy', route(`const f = req.query.f; const g = req.query.f; if (f === g) ${make('f')};`), PROBLEM],
  ['only that it is present', route(`const f = req.query.f; if (!f) return; ${make('f')};`), PROBLEM],
  ['present, as a choice', route(`${make('req.query.f ? req.query.f : LIST[0]')};`), PROBLEM],
  ['not undefined', route(`const f = req.query.f; if (f === undefined) return; ${make('f')};`), PROBLEM],
  ['not null', route(`const f = req.query.f; if (f != null) ${make('f')};`), PROBLEM],
  ['not empty', route(`const f = req.query.f; if (f !== '') ${make('f')};`), PROBLEM],
  ['only its type', route(`const f = req.query.f; if (typeof f !== 'string') return; ${make('f')};`), PROBLEM],
  ['only its length', route(`const f = req.query.f; if (f.length === 0) return; ${make('f')};`), PROBLEM],
  ['only that the query has it', route(`if ('f' in req.query) ${make('req.query.f')};`), PROBLEM],
  ['only that it is a truth value', route(`const f = req.query.f; if (Boolean(f) === true) ${make('f')};`), PROBLEM],
  ['only how it begins', route(`const f = req.query.f; if (!f.startsWith('https://')) return; ${make('f')};`), PROBLEM],
  ['only its shape', route(`const f = req.query.f; if (!/^https:/.test(f)) return; ${make('f')};`), PROBLEM],
  ['another part of the request', route(`if (req.query.t === 'a') ${make('req.query.f')};`), PROBLEM],
  ['the method', route(`if (req.method !== 'POST') return; ${make('req.query.f')};`), PROBLEM],
  [
    'another query, in Hono',
    `${LISTED}app.get('/a', (c) => { if (c.req.query('t') === 'a') ${make("c.req.query('f')")}; });`,
    PROBLEM,
  ],
  ['a list from the request', route(`if (req.body.l.includes(req.query.f)) ${make('req.query.f')};`), PROBLEM],
  [
    'a list from the request, by some',
    route(`if (req.body.l.some((u) => u === req.query.f)) ${make('req.query.f')};`),
    PROBLEM,
  ],
  ['another value from the request', route(`if (req.query.f === req.query.g) ${make('req.query.f')};`), PROBLEM],
  [
    'a test that changes nothing',
    route(`const f = req.query.f; if (!LIST.includes(f)) console.warn('odd'); ${make('f')};`),
    PROBLEM,
  ],
  ['a test after the use', route(`const f = req.query.f; ${make('f')}; if (!LIST.includes(f)) return;`), PROBLEM],
  ['one of two uses', route(`const f = req.query.f; if (LIST.includes(f)) ${make('f')}; ${make('f')};`), PROBLEM],
  [
    'one of two parts',
    route(`const { h, p } = req.query; if (!LIST.includes(p)) return; ${make('`https://${h}/${p}`')};`),
    PROBLEM,
  ],
  [
    'tested, then given again',
    route(`let f = req.query.f; if (LIST.includes(f)) { f = req.query.g; ${make('f')}; }`),
    PROBLEM,
  ],
];

const REASONABLE: Sample[] = [
  [
    'a token in the query of a fixed address',
    "app.get('/a', (req) => fetch(`https://a.test/verify?token=${req.query.t}`));",
    UNSURE,
  ],
  [
    'a token in the query of a setting',
    "app.get('/a', (req) => fetch(`${process.env.F}/verify?token=${req.query.t}`));",
    UNSURE,
  ],
  ['a tenant in the path of a fixed host', inRoute('`https://a.test/t/${req.params.id}`'), UNSURE],
  ['a tenant in the path of a setting', inRoute('`${process.env.F}/t/${req.params.id}`'), UNSURE],
  ['a host that the request can lengthen', inRoute('`https://a.test${req.query.x}`'), PROBLEM],
  ['a setting that the request can lengthen', inRoute('process.env.F + req.query.x'), PROBLEM],
  ['a host after two slashes', inRoute('`${process.env.S}//${req.query.h}`'), PROBLEM],
  ['a user name before the host', inRoute('`https://a.test@${req.query.h}/x`'), PROBLEM],
  [
    'the request spread, then a clean url',
    `${IMPORT}app.post('/a', (req) => new HTTPFacilitatorClient({ ...req.body, url: process.env.F }));`,
    UNSURE,
  ],
  [
    'a clean url, then the request spread',
    `${IMPORT}app.post('/a', (req) => new HTTPFacilitatorClient({ url: process.env.F, ...req.body }));`,
    PROBLEM,
  ],
  ['a callback given a reply', `${IMPORT}$.get('/config', (config) => ${make('config.url')});`, UNSURE],
  ['a callback given a response', `${IMPORT}api.get('/config', (res) => ${make('res.body.url')});`, UNSURE],
  ['a command called action', `${IMPORT}export const action = (options) => ${make('options.url')};`, UNSURE],
  [
    'a loader given the request',
    `${IMPORT}export const loader = ({ request }) => ${make("new URL(request.url).searchParams.get('f')")};`,
    PROBLEM,
  ],
  ['a loader given the path', `${IMPORT}export const loader = ({ params }) => ${make('params.f')};`, PROBLEM],
  [
    'an address picked by the network',
    inRoute('N[req.query.n]', "const N = { a: 'https://a.test', b: 'https://b.test' };"),
    UNSURE,
  ],
  [
    'an address found by the network',
    inRoute('N.find((n) => n.id === req.query.n).f', "const N = [{ id: 'a', f: 'https://a.test' }];"),
    UNSURE,
  ],
  [
    'a name used again for something else',
    inRoute('url', "let url = 'https://a.test';").replace('; });', '; url = req.query.next; go(url); });'),
    UNSURE,
  ],
  [
    'the same in a loop',
    inRoute('1').replace(
      /const c = .*$/,
      `let url = 'https://a.test'; for (;;) { ${make('url')}; url = req.query.next; } });`,
    ),
    PROBLEM,
  ],
  ['the request in the same object', inRoute('ctx.url', "const ctx = { req, url: 'https://a.test' };"), CLEAR],
  [
    'settings taken apart',
    atTop('x402.url', 'const config = { port: 1, x402: { url: process.env.F } }; const { port, x402 } = config;'),
    CLEAR,
  ],
  [
    'the request logged next to a clean client',
    inRoute("'https://a.test'", 'log(req.query, req.headers, req.body);'),
    CLEAR,
  ],
  [
    'the request’s own address written',
    beside("app.use((req, res, next) => { req.url = req.url.replace('/v1', ''); next(); });"),
    CLEAR,
  ],
  ['a class with a url of its own', beside('class Api { constructor(url) { this.url = url; } }'), CLEAR],
  ['another object with a url', beside("const o = { url: 'x' }; o.url = 'y';"), CLEAR],
  ['items by the path', beside("app.get('/a', (req) => fetch(`${process.env.UP}/items/${req.params.id}`));"), CLEAR],
];

const ODD: Sample[] = [
  [
    'used in a function made before the change',
    route(`let f = LIST[0]; const go = () => ${make('f')}; f = req.query.f; go();`),
    PROBLEM,
  ],
  ['one branch whole, one on a fixed host', inRoute('t ? req.query.f : `https://a.test/${req.query.p}`'), PROBLEM],
  ['one branch tested, one not', route(`${make('LIST.includes(req.query.f) ? req.query.f : req.query.g')};`), PROBLEM],
  [
    'options tested by their url',
    route('if (LIST.includes(req.body.url)) new HTTPFacilitatorClient(req.body);'),
    UNSURE,
  ],
  [
    'the class handed to a function made in place',
    beside("app.get('/a', (req) => ((C) => new C({ url: req.query.f }))(HTTPFacilitatorClient));"),
    UNSURE,
  ],
  ['the class in a list', beside('[HTTPFacilitatorClient].map((C) => new C({ url: v }));'), UNSURE],
  [
    'the server from an awaited package',
    beside("const { x402ResourceServer: S } = await import('@x402/core/server'); new S();"),
    UNSURE,
  ],
  ['an item of a list made in place', inRoute('[req.query.f][0]'), PROBLEM],
  ['a part of an object made in place', inRoute('{ f: req.query.f }.f'), PROBLEM],
  [
    'two urls, the last from the request',
    `${IMPORT}app.get('/a', (req) => new HTTPFacilitatorClient({ url: 'https://a.test', url: req.query.f }));`,
    PROBLEM,
  ],
  ['a fixed text with more added by a call', inRoute("'https://a.test'.concat(req.query.f)"), PROBLEM],
  ['a function that hands it back', inRoute('((x) => x)(req.query.f)'), UNSURE],
  ['text that is run', inRoute("eval('req.query.f')"), UNSURE],
  [
    'a setting filled from a list the request picks from',
    inRoute('process.env.F', "process.env.F = { a: 'https://a.test' }[req.query.n];"),
    UNSURE,
  ],
  ['a parsed query', inRoute('f', 'const { f } = schema.parse(req.query);'), UNSURE],
  ['a joined address', "app.get('/a', (req) => fetch([req.query.f, 'verify'].join('/')));", PROBLEM],
  [
    'a request object',
    "app.get('/a', (req) => { const r = new Request(`${req.query.f}/settle`); return fetch(r); });",
    PROBLEM,
  ],
  [
    'the body handed on to a setting',
    "app.post('/a', async (req, res) => { await fetch(`${process.env.F}/verify`, { method: 'POST', body: JSON.stringify(req.body) }); });",
    CLEAR,
  ],
  ['a getter and a setter', `${IMPORT}new HTTPFacilitatorClient({ get url() { return v; }, set url(x) {} });`, UNSURE],
  [
    'a client on a base class',
    beside('class A { c = clean; }\nclass B extends A { set(v) { super.c.url = v; this.c.url = v; } }'),
    UNSURE,
  ],
];

const ALL: [string, Sample[]][] = [
  ['the resource server', SERVERS],
  ['a client changed after it is made', CHANGED],
  ['the client’s class', CLASSES],
  ['an address that may be missing', MISSING],
  ['values, their aliases and what is written to them', VALUES],
  ['fetches', FETCHES],
  ['TypeScript forms', TYPES],
  ['a request value that is tested first', TESTED],
  ['reasonable code', REASONABLE],
  ['odd forms', ODD],
];

const checkOf = ([, code, , name = 'server.js']: Sample): CodeCheck =>
  checkCodeFiles([name], () => ({ ok: true, text: code }));

describe.each(ALL)('%s', (_, samples) => {
  it.each(samples)('%s', (...sample) => {
    const { report } = checkOf(sample as unknown as Sample);
    expect(report.unclear.map((u) => u.problem)).not.toContain('cannot-parse');
    expect(report.outcome).toBe(sample[2]);
  });
});

describe('nothing from a file comes out', () => {
  const RENDERS = [renderTerminal, renderMarkdown, renderJson, renderHtml];

  it('a report holds the file’s name, line numbers and fixed sentences, and is the same whatever the names and texts are', () => {
    for (const [, samples] of ALL) {
      for (const sample of samples) {
        const [what, code, , name = 'server.js'] = sample;
        const checked = checkOf(sample);
        // The report's own words, with nothing of the file: made again from the places and reasons alone.
        const bare: CodeCheck = { ...checkCodeFiles([name], () => ({ ok: true, text: '' })), report: checked.report };
        const words = new Set(code.match(/[a-z]+\.test|\b(?:LIST|clean|Zed|tenant)\b/g) ?? []);
        for (const render of RENDERS) {
          const out = renderCodeReport('Product', checked, render);
          expect(out, what).toBe(renderCodeReport('Product', bare, render));
          for (const word of words) expect(out.includes(word), what).toBe(false);
        }
        const { files, places, outcome, exitCode, ...lists } = checked.report;
        expect([files.length, typeof places, typeof exitCode, typeof outcome], what).toEqual([
          1,
          'number',
          'number',
          'string',
        ]);
        for (const list of Object.values(lists)) {
          for (const item of list) {
            const { file, line, ...rest } = item as { file: unknown; line: unknown; problem?: string };
            expect([null, 1], what).toContain(file);
            expect(line === null || typeof line === 'number', what).toBe(true);
            expect(
              Object.values(rest).every((v) => /^[a-z-]+$/.test(String(v))),
              what,
            ).toBe(true);
          }
        }
      }
    }
  });
});

describe('files made to break the parser or the finder', () => {
  const n = 30_000;
  const GOOD = atTop("'https://a.test' as string");
  it.each([
    ['a long sum', `x = 1${' + 1'.repeat(n)};`],
    ['a long chain of members', `x = a${'.a'.repeat(n)};`],
    ['a long chain of calls', `x = a${'.a()'.repeat(n)};`],
    ['many nots', `x = ${'!'.repeat(n)}a;`],
    ['many ifs', `${'if (a) '.repeat(n)}b;`],
    ['many elses', `${'if (a) b; else '.repeat(n)}c;`],
    ['many choices', `x = ${'a ? b : '.repeat(n)}c;`],
    ['many commas', `x = (a${', a'.repeat(n)});`],
    ['many labels', `${Array.from({ length: 5_000 }, (_, i) => `l${i}: `).join('')}a;`],
    [
      'many names for one class',
      `const a0 = HTTPFacilitatorClient;${Array.from({ length: 5_000 }, (_, i) => `const a${i + 1} = a${i};`).join('')}`,
    ],
    [
      'a name used by every object',
      'const __proto__ = {}; __proto__.constructor.url = toString; new hasOwnProperty();',
    ],
    [
      'a text that holds the marks used inside',
      "fetch('\\0/verify'); fetch('\\uE000/verify'); x = o['()']; new HTTPFacilitatorClient({ url: o['()'] });",
    ],
  ])('%s', (_, code) => {
    for (const name of ['a.js', 'a.ts']) {
      const { report } = checkCodeFiles([name], () => ({
        ok: true,
        text: `${GOOD.replace(' as string', '')}\n${code}`,
      }));
      expect(['found-no-problem', 'could-not-verify']).toContain(report.outcome);
      // What is read after it is still read properly.
      expect(parseSource(GOOD, 'b.ts').ok).toBe(true);
      expect(checkCodeFiles(['b.ts'], () => ({ ok: true, text: GOOD })).report.outcome).toBe(CLEAR);
    }
  });

  it('a long file of handlers that each test the request is read to the end, by counting', () => {
    const handler = (i: number) =>
      `  app.get('/a${i}', (req, res) => { const f = req.query.f; if (!LIST.includes(f)) return; ${make('f')}; });`;
    const code = `${LISTED}function setUp(app) {\n${Array.from({ length: 1000 }, (_, i) => handler(i)).join('\n')}\n}`;
    const { report } = checkCodeFiles(['a.js'], () => ({ ok: true, text: code }));
    expect([report.outcome, report.places]).toEqual([UNSURE, 1000]);
    expect(new Set(report.unclear.map((u) => u.problem))).toEqual(new Set(['request-tested']));
  });

  it('deep types are read or refused, and leave the next file readable', () => {
    for (const code of [
      `type T = ${'A<'.repeat(n)}B${'>'.repeat(n)};`,
      `type T = ${'A extends B ? C : '.repeat(n)}D;`,
      `type T = A${' | A'.repeat(n)};`,
      `let x = a${' as A'.repeat(n)};`,
      `let x = a${'!'.repeat(n)};`,
    ]) {
      const { report } = checkCodeFiles(['a.ts'], () => ({ ok: true, text: `${GOOD}\n${code}` }));
      expect(['found-no-problem', 'could-not-verify']).toContain(report.outcome);
      expect(checkCodeFiles(['b.ts'], () => ({ ok: true, text: GOOD })).report.outcome).toBe(CLEAR);
    }
  });
});
