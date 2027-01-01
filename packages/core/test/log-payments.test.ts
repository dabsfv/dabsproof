// X402-05.logging: the finder, the judgement, the file reader and the report. Every payment here is built when
// the test runs, from random bytes, and is only ever held in memory: log texts are handed to the check by a
// reader that knows no file. The files the reader tests write hold no payment and nothing shaped like one.
import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { gzipSync } from 'node:zlib';
import { COVERS_ONLY, getCheck } from '@dabsproof/registry';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildLogReportDocument,
  checkLogFiles,
  findLogPayments,
  isLogMarker,
  LOG_PROBLEM_TEXT,
  LOG_REPORT_TEXT,
  type LogReport,
  MAX_LISTED,
  MAX_TEXT_BYTES,
  plain,
  ReportJsonSchema,
  readNamedText,
  renderHtml,
  renderJson,
  renderLogReport,
  renderMarkdown,
  renderTerminal,
} from '../src/index.js';
import { address, b64, hex, paymentHeader, permit2Header, shows, txHash } from './evidence-helpers.js';

const signature = () => `0x${hex(65)}`;
const digits = () => BigInt(`0x${hex(31)}`).toString();
const exactHeader = (sig = signature()) =>
  paymentHeader({ from: address(), to: address(), nonce: txHash(), signature: sig });
const permitHeader = (sig = signature()) => permit2Header(address(), address(), sig, digits());
const decode = (header: string) => JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
/** What console.log writes for these values. */
const printed = (...values: unknown[]) =>
  values.map((v) => (typeof v === 'string' ? v : inspect(v, { compact: 3, breakLength: 80 }))).join(' ');

const find = (text: string) => findLogPayments(text, () => {});
const CLEAR = { payments: [], loneSignatures: [], cutShort: [], incomplete: false };
const FORMS = [
  { form: 'exact, EIP-3009', header: exactHeader },
  { form: 'Permit2', header: permitHeader },
];

describe.each(FORMS)('finds a signed payment: $form', ({ header }) => {
  it.each([
    { name: 'the header in a line of text', text: (h: string) => `GET /api/paid headers={"payment-signature":"${h}"}` },
    { name: 'the header with nothing around it', text: (h: string) => h },
    { name: 'the header after a word that is also base64', text: (h: string) => `payment-signature/${h}` },
    { name: 'base64url without padding', text: (h: string) => Buffer.from(h, 'base64').toString('base64url') },
    { name: 'the header percent-encoded', text: (h: string) => `GET /a?payment=${encodeURIComponent(h)} 200` },
    { name: 'JSON on one line', text: (h: string) => `verify ${JSON.stringify(decode(h))} done` },
    {
      name: 'a JSON log line',
      text: (h: string) => JSON.stringify({ level: 30, msg: "can't settle", req: { payment: decode(h) } }),
    },
    { name: 'JSON inside a JSON string', text: (h: string) => JSON.stringify({ msg: JSON.stringify(decode(h)) }) },
    {
      name: 'JSON inside a JSON string, twice',
      text: (h: string) => JSON.stringify({ a: JSON.stringify({ b: JSON.stringify(decode(h)) }) }),
    },
    { name: 'percent-encoded JSON', text: (h: string) => `/a?p=${encodeURIComponent(JSON.stringify(decode(h)))}` },
    { name: 'the payload on its own', text: (h: string) => JSON.stringify(decode(h).payload) },
    { name: 'base64 of an object that holds the header', text: (h: string) => b64({ headers: { 'x-payment': h } }) },
    {
      name: 'text before it with an unclosed brace and quote',
      text: (h: string) => `don't { ${JSON.stringify(decode(h))}`,
    },
  ])('$name', ({ text }) => {
    expect(find(text(header()))).toEqual({ ...CLEAR, payments: [1] });
  });

  it('spread over several lines, as pretty JSON: the line named is the one with the signature', () => {
    const text = `one\ntwo\n${JSON.stringify(decode(header()), null, 2)}\nlast`;
    const at = text.split('\n').findIndex((l) => l.includes('"signature"')) + 1;
    expect(at).toBeGreaterThan(3);
    for (const t of [text, text.replaceAll('\n', '\r\n')]) expect(find(t)).toEqual({ ...CLEAR, payments: [at] });
  });

  it('the decoded object as console.log prints it: single quotes, bare keys, several lines', () => {
    const text = printed('got a payment', decode(header()));
    expect(text).toMatch(/\n\s+signature: '0x/);
    expect(text).not.toContain('"');
    const at = text.split('\n').findIndex((l) => l.includes('signature:')) + 1;
    expect(at).toBeGreaterThan(1);
    expect(find(`start\n${text}\nend`)).toEqual({ ...CLEAR, payments: [at + 1] });
  });

  it('the payload object as console.log prints it, at every depth that shows the fields, and in colour', () => {
    const { payload } = decode(header());
    for (const value of [payload, { payload }]) expect(find(printed(value)).payments).toHaveLength(1);
    expect(find(inspect(decode(header()), { colors: true }))).toMatchObject({ payments: [expect.any(Number)] });
    expect(find(inspect(decode(header()), { compact: true, breakLength: Number.POSITIVE_INFINITY })).payments).toEqual([
      1,
    ]);
  });

  it('a headers object as console.log prints it', () => {
    const h = header();
    const headers = { host: '127.0.0.1:1', accept: '*/*', 'payment-signature': h, connection: 'keep-alive' };
    const text = printed(headers);
    expect(text).toContain(`'payment-signature': '`);
    const at = text.split('\n').findIndex((l) => l.includes('payment-signature')) + 1;
    expect(find(text)).toEqual({ ...CLEAR, payments: [at] });
    for (const v of [new Headers(headers), { req: { headers } }, Object.entries(headers).flat(), new Map([['p', h]])]) {
      expect(find(printed(v)).payments, inspect(v).slice(0, 8)).toHaveLength(1);
    }
  });

  it('several payments, each on its own line, and one logged twice', () => {
    const [a, b] = [header(), header()];
    expect(find(`${a}\nnothing\n${JSON.stringify(decode(b))}\n${a}`)).toEqual({ ...CLEAR, payments: [1, 3, 4] });
  });

  it('a signature logged alone is explained by its payment elsewhere in the file', () => {
    const sig = signature();
    expect(find(`sig ${sig}\n${JSON.stringify(decode(header(sig)))}`)).toEqual({ ...CLEAR, payments: [2] });
    expect(find(`sig ${signature()}\n${header(sig)}`)).toEqual({ ...CLEAR, payments: [2], loneSignatures: [1] });
  });

  it('a signature longer than 130 hex characters, as a contract wallet may make', () => {
    expect(find(header(`0x${hex(200)}`)).payments).toEqual([1]);
  });

  it('cut short at any place, it never reads as clear', () => {
    const h = header();
    for (let n = 40; n < h.length - 4; n++) expect(find(`h=${h.slice(0, n)}`), `cut at ${n}`).not.toEqual(CLEAR);
    const json = JSON.stringify(decode(h));
    const from = json.indexOf('0x', json.indexOf('"signature"')) + 18;
    for (let n = from; n < json.length; n++) expect(find(json.slice(0, n)), `cut at ${n}`).not.toEqual(CLEAR);
  });
});

describe('what is not a payment', () => {
  it('payment terms, a settlement receipt, a transaction hash and a login token are not flagged', () => {
    const terms = {
      x402Version: 2,
      error: 'Payment required',
      resource: { url: 'http://127.0.0.1:1/api/paid', description: '', mimeType: '' },
      accepts: [{ scheme: 'exact', network: 'eip155:84532', asset: address(), amount: '1000', payTo: address() }],
    };
    const receipt = { success: true, transaction: txHash(), network: 'eip155:84532', payer: address() };
    const jwt = [b64({ alg: 'HS256', typ: 'JWT' }), b64({ sub: hex(20) }), hex(32)].join('.');
    for (const v of [terms, receipt]) {
      for (const t of [b64(v), JSON.stringify(v), printed(v), `payment-required: ${b64(v)}`])
        expect(find(t)).toEqual(CLEAR);
    }
    expect(
      find(`tx ${txHash()}\nauthorization: Bearer ${jwt}\n${printed({ authorization: `Bearer ${jwt}` })}`),
    ).toEqual(CLEAR);
  });

  it('an authorisation with no signature is not a signed payment', () => {
    const { payload } = decode(exactHeader());
    const unsigned = { authorization: payload.authorization };
    for (const t of [JSON.stringify(unsigned), printed(unsigned), b64({ payload: unsigned })])
      expect(find(t)).toEqual(CLEAR);
  });

  it('a clean line and an empty text', () => {
    expect(find('2026-01-01T00:00:00Z GET /api/paid 200 payment=present length=812')).toEqual(CLEAR);
    expect(find('')).toEqual(CLEAR);
  });
});

describe('signature-shaped values with no payment around them', () => {
  it('0x and 130 or more hex characters is a lone signature; 129 is not', () => {
    for (const n of [130, 131, 132, 400]) {
      expect(find(`a\nvalue 0x${hex(200).slice(0, n)} b`), String(n)).toEqual({ ...CLEAR, loneSignatures: [2] });
    }
    expect(find(`value 0x${hex(65).slice(0, 129)} b`)).toEqual(CLEAR);
  });

  it('a payment printed too deep, with its authorisation shown only as [Object]', () => {
    const text = printed({ a: { payment: decode(exactHeader()) } });
    expect(text).not.toContain('validBefore');
    const deep = printed({ payment: decode(exactHeader()) });
    expect(deep).toContain('authorization: [Object]');
    const at = deep.split('\n').findIndex((l) => l.includes('signature:')) + 1;
    expect(find(deep)).toEqual({ ...CLEAR, loneSignatures: [at] });
  });

  it('a payment with one field masked or missing is not called a payment, and not called clear', () => {
    for (const form of ['authorization', 'permit2Authorization'] as const) {
      const base = decode(form === 'authorization' ? exactHeader() : permitHeader()).payload;
      for (const field of Object.keys(base[form])) {
        const { [field]: _, ...rest } = base[form];
        const missing = { ...base, [form]: rest };
        expect(find(JSON.stringify(missing)), `${form}.${field}`).toEqual({ ...CLEAR, loneSignatures: [1] });
        if (field === 'permitted' || field === 'witness') continue;
        const masked = { ...base, [form]: { ...rest, [field]: '***' } };
        expect(find(JSON.stringify(masked)), `${form}.${field}`).toEqual({ ...CLEAR, loneSignatures: [1] });
      }
    }
  });

  it('a payment printed with a prefix on every line, as some log collectors do', () => {
    const text = printed(decode(exactHeader())).replace(/^/gm, 'app-1  | ');
    const r = find(text);
    expect(r.payments).toEqual([]);
    expect(r.loneSignatures).toHaveLength(1);
  });

  it('a short value next to the word signature looks cut short', () => {
    expect(find(`signature: '0x${hex(20)}...'`)).toEqual({ ...CLEAR, cutShort: [1] });
    expect(find(`{"signature":"0x${hex(64)}"}`)).toEqual({ ...CLEAR, cutShort: [1] });
  });
});

describe('untrusted text', () => {
  it('text made to be slow is given up on, and says so', { timeout: 20_000 }, () => {
    // The limit is a count of steps, so where the finder stops is the same on every machine. One of these needs
    // 1.3 million of the 5.8 million steps allowed; twelve need 15.7 million, and only 14.5 million are allowed.
    // So the work is fixed, and the longer timeout above only allows for a slow machine.
    const nested = `${'{"signature":['.repeat(19)}${'1,'.repeat(33_000)}`;
    const header = exactHeader();
    expect(find(`${nested}\n${header}`)).toEqual({ ...CLEAR, payments: [2] });
    // Given up on before it reaches the payment, so the payment is not found, and the result must not be clear.
    const { report } = check({ 'a.log': `${CLEAN}${nested.repeat(12)}\n${header}` });
    expect(report.payments).toEqual([]);
    expect([report.outcome, report.exitCode, problems(report)]).toEqual(['could-not-verify', 2, ['incomplete']]);
  });

  it('many opening braces before one very long word do not make it slow', () => {
    const started = Date.now();
    const r = find(`${'{a:'.repeat(680)}${'x'.repeat(5_000_000)} signature`.replace('{a:', '{signature:'));
    expect(r.payments).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('odd text neither throws nor reads as a payment', () => {
    for (const t of [
      '{',
      '{"signature":',
      "{ signature: '",
      '\\',
      '%',
      '{"signature":"\\',
      '{{{{signature',
      '[{,signature',
    ]) {
      expect(find(t)).toMatchObject({ payments: [], loneSignatures: [], incomplete: false });
    }
  });

  it('base64 wrapped in base64 more than three times is not followed, and says so', () => {
    let t = exactHeader();
    for (let i = 0; i < 4; i++) t = b64({ inner: t });
    expect(find(t)).toMatchObject({ payments: [], incomplete: true });
  });
});

const MARKER = 'paid-test-20260101';
const CLEAN = `2026-01-01T00:00:00Z GET /api/paid?t=${MARKER} 200 payment=present length=812\n`;
/** The check, over texts held in memory: the name of each, and its text. */
const check = (files: Record<string, string>, marker = MARKER) =>
  checkLogFiles(Object.keys(files), marker, (path) => ({ ok: true, text: files[path] ?? '' }));
const problems = (r: LogReport) => r.unclear.map((u) => u.problem);

describe('the judgement', () => {
  it('found no problem: every file read, nothing found, and a line that holds the marker', () => {
    const { report } = check({ 'a.log': CLEAN, 'b.log': 'nothing\n' });
    expect(report).toEqual({
      files: [
        { name: 'a.log', lines: 1 },
        { name: 'b.log', lines: 1 },
      ],
      markerLines: 1,
      payments: [],
      unclear: [],
      outcome: 'found-no-problem',
      exitCode: 0,
    });
  });

  it('found a problem: the planted line, with its file and line, whether or not the marker is there', () => {
    const fault = `2026-01-01T00:00:00Z GET /api/paid headers={"payment-signature":"${exactHeader()}"}\n`;
    const { report } = check({ 'a.log': CLEAN, 'b.log': `x\n${fault}` });
    expect([report.outcome, report.exitCode, report.payments]).toEqual(['found-a-problem', 1, [{ file: 2, line: 2 }]]);
    const without = check({ 'b.log': fault }).report;
    expect([without.outcome, problems(without)]).toEqual(['found-a-problem', ['no-marker']]);
  });

  it('could not verify: no marker line, a lone signature, a cut payment, or a text given up on', () => {
    const cases: [string, string][] = [
      ['GET /api/paid 200\n', 'no-marker'],
      [`${CLEAN}sig=${signature()}\n`, 'lone-signature'],
      [`${CLEAN}h=${exactHeader().slice(0, 200)}\n`, 'cut-short'],
    ];
    for (const [text, problem] of cases) {
      const { report } = check({ 'a.log': text });
      expect([report.outcome, report.exitCode, problems(report)]).toEqual(['could-not-verify', 2, [problem]]);
    }
    let deep = exactHeader();
    for (let i = 0; i < 4; i++) deep = b64({ inner: deep });
    expect(problems(check({ 'a.log': `${CLEAN}${deep}` }).report)).toEqual(['incomplete']);
  });

  it('could not verify: one unreadable file among others, and no file at all', () => {
    const r = checkLogFiles(['a.log', 'b.log'], MARKER, (path) =>
      path === 'a.log' ? { ok: true, text: CLEAN } : { ok: false, problem: 'too-large' },
    ).report;
    expect([r.outcome, r.exitCode, problems(r)]).toEqual(['could-not-verify', 2, ['too-large']]);
    expect(checkLogFiles([], MARKER).report.outcome).toBe('could-not-verify');
  });

  it('the marker: 8 or more letters, digits, hyphens and underscores; a shorter one is never searched for', () => {
    for (const ok of ['abcdefgh', '12345678', 'paid_test-1']) expect(isLogMarker(ok), ok).toBe(true);
    for (const no of ['', 'abcdefg', 'two words', '-abcdefgh', 'abcdefg?', 'x'.repeat(129), undefined, 12345678]) {
      expect(isLogMarker(no), String(no)).toBe(false);
    }
    const { report } = check({ 'a.log': 'GET /api/paid 200\n' }, 'paid');
    expect([report.markerLines, report.outcome]).toEqual([0, 'could-not-verify']);
  });

  it('counts lines that hold the marker, not each time it appears', () => {
    expect(check({ 'a.log': `${MARKER} ${MARKER}\nx\n${MARKER}` }).report.markerLines).toBe(2);
  });
});

const FORMATS = [renderTerminal, renderMarkdown, renderJson, renderHtml];
const all = (c: ReturnType<typeof check>) => FORMATS.map((f) => renderLogReport('Product', c, f));

describe('the report', () => {
  const entry = getCheck('X402-05');
  const texts =
    entry?.status === 'experimental' ? entry.subChecks.find((s) => s.id.endsWith('.logging'))?.static : undefined;

  it('uses the registry texts, which say what the check cannot tell and which forms it knows', () => {
    expect(texts?.['found-a-problem']).toContain('may be able to use a signed payment that has not been settled');
    expect(texts?.['found-no-problem']).toContain(
      'You state that the request with that word was paid; this check cannot tell.',
    );
    expect(texts?.['found-no-problem']).toContain(
      'the exact form with an EIP-3009 authorisation, and the Permit2 form',
    );
    expect(texts?.['found-no-problem']).toContain('It did not look for any other form.');
    expect(texts?.['found-no-problem'].endsWith(COVERS_ONLY)).toBe(true);
    for (const [files, outcome] of [
      [{ 'a.log': exactHeader() }, 'found-a-problem'],
      [{ 'a.log': CLEAN }, 'found-no-problem'],
      [{ 'a.log': 'x' }, 'could-not-verify'],
    ] as const) {
      const [terminal, markdown, json] = all(check(files));
      for (const out of [terminal, markdown, json]) expect(out).toContain(texts?.[outcome]);
      expect(terminal).toContain(LOG_REPORT_TEXT.markerMeaning);
    }
  });

  it('names the file by position and name, never its folder, and gives the line', () => {
    const c = check({ '/Users/zq-someone/logs/app.log': CLEAN, '/srv/zq-b/app.log': `x\n${exactHeader()}` });
    const [terminal, markdown, json, html] = all(c);
    expect(terminal).toContain('- file 2 of 2, app.log, line 2');
    expect(markdown).toContain('- file 2 of 2, `app.log`, line 2');
    expect(html).toContain('<li>file 2 of 2, <code>app.log</code>, line 2</li>');
    expect(JSON.parse(json ?? '').checks[0].results[0].payments).toEqual([{ file: 2, line: 2 }]);
    for (const out of [terminal, markdown, json, html]) expect(out).not.toMatch(/zq-|Users|srv/);
  });

  it('never shows the marker word, and gives the advice only with a problem', () => {
    for (const files of [{ 'a.log': CLEAN }, { 'a.log': `${CLEAN}${exactHeader()}` }]) {
      const outs = all(check(files));
      for (const out of outs) expect(out).not.toContain(MARKER);
      expect(outs[0]?.includes('How to fix')).toBe(Object.values(files)[0] !== CLEAN);
    }
  });

  it('lists at most the first lines and counts the rest; a reason about a whole file is never left out', () => {
    const many = `${`${exactHeader()}\n`.repeat(MAX_LISTED + 5)}${Array.from({ length: MAX_LISTED + 7 }, signature).join('\n')}`;
    const { report } = check({ 'a.log': many });
    const doc = buildLogReportDocument('Product', report);
    const r = doc.json.checks[0]?.results[0];
    expect([r?.payments.length, r?.paymentsNotListed, r?.unclear.length]).toEqual([MAX_LISTED, 5, MAX_LISTED]);
    expect(r?.unclearNotListed).toBe(8);
    expect(r?.unclear[0]?.reason).toBe(LOG_PROBLEM_TEXT['no-marker']);
    expect(renderTerminal(doc)).toContain(`${LOG_REPORT_TEXT.moreLabel} 5`);
  });

  it('a file name with a backtick or a line break cannot change the layout', () => {
    const { report } = check({ 'a`\n# b.log': CLEAN });
    const doc = buildLogReportDocument('Product', report);
    expect(renderMarkdown(doc)).toContain('`a??# b.log`');
    expect(doc.blocks.flatMap((b) => (b.type === 'list' ? b.items.map(plain) : []))).toEqual([
      'file 1 of 1, a??# b.log: lines read: 1',
    ]);
  });

  it('the JSON schema refuses a report that does not agree with itself', () => {
    const json = JSON.parse(renderJson(buildLogReportDocument('Product', check({ 'a.log': exactHeader() }).report)));
    expect(ReportJsonSchema.safeParse(json).success).toBe(true);
    const change = (over: object) => {
      const j = structuredClone(json);
      Object.assign(j.checks[0].results[0], over);
      return ReportJsonSchema.safeParse(j).success;
    };
    expect(change({ payments: [] })).toBe(false);
    expect(change({ outcome: 'found-no-problem' })).toBe(false);
    expect(change({ value: 'x' })).toBe(false);
    expect(change({ unclear: [{ file: 1, line: 1, reason: 'free text' }] })).toBe(false);
  });
});

describe('a payment typed in place of a file name', () => {
  it('is never shown, in any format, and the result is could not verify', () => {
    const h = exactHeader();
    const { signature: sig, authorization } = decode(h).payload;
    const typedForms: [string, string[]][] = [
      [h, [h]],
      // Its field names are ordinary words that a report may use, so its private values are looked for.
      [JSON.stringify(decode(h)), [sig, authorization.nonce, authorization.from, authorization.to]],
      [sig, [sig]],
    ];
    const p = permitHeader();
    typedForms.push([p, [p]]);
    for (const [typed, values] of typedForms) {
      const c = checkLogFiles([typed], MARKER);
      expect(c.report.outcome).toBe('could-not-verify');
      expect(problems(c.report)).toContain('name-withheld');
      for (const out of all(c)) {
        for (const v of values) expect(shows(out, v)).toBe(false);
        expect(out).toContain(LOG_PROBLEM_TEXT['name-withheld']);
      }
    }
  });

  it('a file named after a payment that is in another file is not shown either', () => {
    const sig = signature();
    const c = check({ [`${sig.slice(20, 40)}.log`]: CLEAN, 'b.log': exactHeader(sig) });
    expect(c.report.files.map((f) => f.name)).toEqual([null, 'b.log']);
    for (const out of all(c)) expect(shows(out, sig)).toBe(false);
  });

  it('the last check: a name that holds a private value is dropped from the finished text', () => {
    const c = check({ 'a.log': CLEAN });
    const secret = hex(20);
    c.ctx.registerSecret(secret);
    const report = { ...c.report, files: [{ name: `${secret}.log`, lines: 1 }] };
    for (const f of FORMATS) expect(shows(renderLogReport('Product', { ctx: c.ctx, report }, f), secret)).toBe(false);
  });
});

describe('readNamedText', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'log-check-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name: string, content: string | Buffer) => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };
  const problem = (path: string, limit?: number) => {
    const r = readNamedText(path, limit);
    return r.ok ? null : r.problem;
  };

  it('reads a text file to the end', () => {
    expect(readNamedText(put('a.log', 'one\ntwo\n'))).toEqual({ ok: true, text: 'one\ntwo\n' });
    expect(readNamedText(put('empty.log', ''))).toEqual({ ok: true, text: '' });
    const long = 'line\n'.repeat(50_000);
    expect(readNamedText(put('long.log', long))).toEqual({ ok: true, text: long });
  });

  it('reads a file that is already open, as redirected input is', () => {
    const fd = openSync(put('redirected.log', 'one\ntwo\n'), 'r');
    try {
      expect(readNamedText(`/dev/fd/${fd}`)).toEqual({ ok: true, text: 'one\ntwo\n' });
    } finally {
      closeSync(fd);
    }
  });

  it('refuses a name with an accent mark after its last letter, or with an invisible character in it', () => {
    for (const name of ['.env\u0323.local', '.e\u200bnv', '.env\u00ad', 'prod.en\u{e0001}v']) {
      expect(problem(join(dir, 'missing', name)), JSON.stringify(name)).toBe('env-refused');
    }
    for (const name of ['id_rsa\u0301.log', 'id_\u2060rsa', 'a.pe\u034fm', 'a.key\ufe0f']) {
      expect(problem(join(dir, 'missing', name)), JSON.stringify(name)).toBe('key-refused');
    }
  });

  it('refuses an environment file and a file named like a key, by name alone', () => {
    for (const name of ['.env', '.env.local', '.ENV', 'prod.env', '.envrc']) {
      expect(problem(join(dir, 'missing', name)), name).toBe('env-refused');
    }
    for (const name of ['a.pem', 'a.key', 'id_rsa', 'id_ed25519.bak', 'my-keystore-1.json', 'a.p12']) {
      expect(problem(join(dir, 'missing', name)), name).toBe('key-refused');
    }
  });

  it('checks the real file behind a link as well as the name typed', () => {
    const real = put('settings.key', 'nothing\n');
    const link = join(dir, 'innocent.log');
    symlinkSync(real, link);
    expect(problem(link)).toBe('key-refused');
  });

  it('gives back nothing from a file named like a key when a letter of its name is typed as an unusual one', () => {
    const made = 'made-up content that must not come back';
    put('shop-keystore.json', made);
    put('id_rsa.json', made);
    // A long s, and two joined forms of "st". A Mac disk takes these as the same names; on Linux they are other names.
    const odd = ['shop-key\u017ftore.json', 'shop-key\ufb05ore.json', 'shop-key\ufb06ore.json', 'id_r\u017fa.json'];
    for (const [i, name] of odd.entries()) {
      const link = join(dir, `plain-${i}.log`);
      symlinkSync(join(dir, name), link);
      for (const path of [join(dir, name), link]) {
        const r = readNamedText(path);
        expect(r.ok, `spelling ${i + 1}`).toBe(false);
        expect(JSON.stringify(r)).not.toContain(made);
      }
    }
  });

  it('refuses a missing file, a folder, a pipe, a file that is too large, compressed or not text', () => {
    mkdirSync(join(dir, 'folder'));
    execFileSync('mkfifo', [join(dir, 'pipe')]);
    expect(problem(join(dir, 'none.log'))).toBe('cannot-open');
    expect(problem(join(dir, 'folder'))).toBe('not-a-file');
    expect(problem(join(dir, 'pipe'))).toBe('not-a-file');
    const ten = put('ten.log', '0123456789');
    expect([problem(ten, 9), problem(ten, 10)]).toEqual(['too-large', null]);
    expect(problem(put('a.log.gz', gzipSync('some text')))).toBe('compressed');
    expect(problem(put('b.log', Buffer.from([65, 0, 66])))).toBe('not-text');
    expect(MAX_TEXT_BYTES).toBe(20 * 1024 * 1024);
  }, 30_000);
});
