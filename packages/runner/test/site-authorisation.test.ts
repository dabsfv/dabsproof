// The authorisation file reader, on its own, with made-up files only: nothing is read from disk but this
// repo's own source and page, and nothing is sent. The host is under example.com, which is kept for examples.
import { readdirSync, readFileSync } from 'node:fs';
import { brand } from '@dabsproof/brand';
import { lintWording } from '@dabsproof/core';
import { ALLOWED_NETWORKS, BASE_SEPOLIA } from '@dabsproof/evm';
import { describe, expect, it } from 'vitest';
import {
  hasRepeatedKey,
  LATER_CODES,
  MAX_FILE_BYTES,
  readSiteAuthorisation,
  SITE_SENTENCES,
  type SiteCode,
  STATEMENT,
  STATEMENT_SENTENCES,
  siteSentence,
  TOKEN,
} from '../src/site-authorisation.js';

const HOST = 'staging.example.com';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const PAY_TO = `0x${'1'.repeat(40)}`;
const KEY = Buffer.alloc(32, 7).toString('base64');
const PROOF_URL = `https://${HOST}/.well-known/${brand.wellKnownFile}`;
const seconds = (text: string) => Date.parse(text) / 1000;
const STARTS = '2026-12-08T09:00:00Z';
const NOW = seconds('2026-12-09T09:00:00Z');

// biome-ignore lint/suspicious/noExplicitAny: each test breaks one part of a made-up file
type Loose = any;
const route = (path = '/api/paid') => ({ url: `https://${HOST}${path}`, payTo: PAY_TO });
const base = (): Loose => ({
  version: 1,
  id: 'made-up-0001',
  starts: STARTS,
  expires: '2026-12-11T09:00:00Z',
  host: HOST,
  routes: [route(), route('/api/beta')],
  network: 'eip155:84532',
  asset: USDC,
  checks: ['X402-01', 'X402-03', 'X402-04'],
  proof: { method: 'file', url: PROOF_URL },
  tester: 'A made-up tester',
  signer: { name: 'A made-up person', role: 'Owner', organisation: 'A made-up shop', publicKey: KEY },
  statementVersion: 1,
  statement: STATEMENT,
});
const textOf = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
/** The base file after one change, as text. */
const changed = (change: (f: Loose) => void) => {
  const f = base();
  change(f);
  return textOf(f);
};
/** 'ok', or the code, with the field after a space when there is one. */
const result = (contents: unknown, now: unknown = NOW) => {
  const r = readSiteAuthorisation(contents, now);
  return r.ok ? 'ok' : r.field === null ? r.code : `${r.code} ${r.field}`;
};
const after = (change: (f: Loose) => void, now: unknown = NOW) => result(changed(change), now);
const withRoute = (url: string) => after((f) => (f.routes[0].url = url));

describe('a good file', () => {
  it('gives the checked authorisation, with the defaults filled in, frozen all the way down', () => {
    const r = readSiteAuthorisation(textOf(base()), NOW);
    if (!r.ok) throw new Error(r.code);
    expect(r.authorisation).toEqual({
      id: 'made-up-0001',
      starts: seconds(STARTS),
      expires: seconds('2026-12-11T09:00:00Z'),
      host: HOST,
      routes: [
        { url: `https://${HOST}/api/paid`, path: '/api/paid', payTo: PAY_TO },
        { url: `https://${HOST}/api/beta`, path: '/api/beta', payTo: PAY_TO },
      ],
      network: 'eip155:84532',
      asset: USDC,
      checks: ['X402-01', 'X402-03', 'X402-04'],
      proof: { method: 'file', url: PROOF_URL },
      burstAllowed: false,
      facilitatorPermission: false,
      limits: { perSignature: '10000', perRun: '100000', requests: 100 },
      maxRuns: 3,
      publicKey: KEY,
      statementVersion: 1,
      statementStatus: 'draft',
    });
    const frozen = (v: unknown): boolean =>
      typeof v !== 'object' || v === null || (Object.isFrozen(v) && Object.values(v).every(frozen));
    expect(frozen(r)).toBe(true);
  });

  it('does not pass on the names of the tester or the signer', () => {
    expect(JSON.stringify(readSiteAuthorisation(textOf(base()), NOW))).not.toMatch(
      /made-up (?:tester|person|shop)|Owner/,
    );
  });

  it('takes bytes as well as text, the DNS proof, bursts with permission, and lower limits', () => {
    expect(result(new TextEncoder().encode(textOf(base())))).toBe('ok');
    expect(after((f) => (f.proof = { method: 'dns' }))).toBe('ok');
    const r = readSiteAuthorisation(
      changed((f) => {
        f.burstAllowed = true;
        f.facilitatorPermission = true;
        f.limits = { perSignature: '1', perRun: '1', requests: 1 };
        f.maxRuns = 1;
      }),
      NOW,
    );
    expect(r.ok && [r.authorisation.burstAllowed, r.authorisation.limits, r.authorisation.maxRuns]).toEqual([
      true,
      { perSignature: '1', perRun: '1', requests: 1 },
      1,
    ]);
  });
});

describe('every code this reader can give', () => {
  const CASES: Partial<Record<SiteCode, () => string>> = {
    'authorisation-missing': () => result(undefined),
    'authorisation-too-large': () => result(' '.repeat(MAX_FILE_BYTES + 1)),
    'authorisation-not-readable': () => result('not json'),
    'authorisation-layout': () => result(JSON.stringify(base())),
    'field-missing': () => after((f) => delete f.host),
    'field-unknown': () => after((f) => (f.password = 'x')),
    'field-wrong-type': () => after((f) => (f.host = 1)),
    'version-not-supported': () => after((f) => (f.version = 2)),
    'id-invalid': () => after((f) => (f.id = 'short')),
    'text-invalid': () => after((f) => (f.tester = '')),
    'key-invalid': () => after((f) => (f.signer.publicKey = 'x')),
    'statement-not-exact': () => after((f) => (f.statement += ' ')),
    'time-invalid': () => after((f) => (f.starts = 'today')),
    'expiry-before-start': () => after((f) => (f.expires = '2026-12-08T08:59:59Z')),
    'authorisation-too-long': () => after((f) => (f.expires = '2026-12-16T09:00:00Z')),
    'authorisation-not-started': () => result(textOf(base()), 0),
    'authorisation-expired': () => result(textOf(base()), seconds('2027-01-01T00:00:00Z')),
    'host-not-allowed': () => after((f) => (f.host = 'localhost')),
    'route-count-invalid': () => after((f) => (f.routes = [])),
    'route-repeated': () => after((f) => (f.routes = [route(), route()])),
    'url-not-allowed': () => withRoute(`http://${HOST}/api/paid`),
    'url-host-mismatch': () => withRoute('https://other.example.com/api/paid'),
    'pay-to-not-allowed': () => after((f) => (f.routes[0].payTo = '0x1')),
    'network-not-allowed': () => after((f) => (f.network = 'eip155:8453')),
    'asset-not-allowed': () => after((f) => (f.asset = PAY_TO)),
    'check-not-allowed': () => after((f) => (f.checks = ['X402-02'])),
    'check-needs-two-routes': () => after((f) => (f.routes = [route()])),
    'proof-not-allowed': () => after((f) => (f.proof.method = 'email')),
    'burst-needs-facilitator-permission': () => after((f) => (f.burstAllowed = true)),
    'limit-invalid': () => after((f) => (f.maxRuns = 0)),
    'limit-too-high': () => after((f) => (f.maxRuns = 11)),
  };

  it('the cases cover every code but the three given when requests are made', () => {
    const all = Object.keys(SITE_SENTENCES);
    expect(LATER_CODES).toEqual(['url-not-listed', 'login-required', 'run-request-limit']);
    expect([...Object.keys(CASES), ...LATER_CODES].sort()).toEqual(all.sort());
  });
  it.each(Object.entries(CASES))('%s', (code, run) => {
    expect(run().split(' ')[0]).toBe(code);
  });
});

describe('sentences', () => {
  it('a refusal is the code, our own field name and the fixed sentence, and nothing else', () => {
    expect(
      readSiteAuthorisation(
        changed((f) => delete f.signer.role),
        NOW,
      ),
    ).toEqual({
      ok: false,
      code: 'field-missing',
      field: 'signer.role',
      sentence: 'The authorisation file has no signer.role.',
    });
    expect(siteSentence('limit-too-high', 'maxRuns')).toBe(
      "maxRuns is above this tool's limit. A seller can lower it, not raise it.",
    );
    expect(siteSentence('statement-not-exact')).toBe('The staging statement is not the expected wording.');
    for (const code of Object.keys(SITE_SENTENCES) as SiteCode[]) expect(siteSentence(code)).not.toContain('FIELD');
  });

  it('every sentence and every line of the statement passes the wording lint', () => {
    for (const text of [...Object.values(SITE_SENTENCES), ...STATEMENT_SENTENCES]) {
      expect(lintWording(text), text).toEqual([]);
    }
  });

  it('a refusal never repeats anything from the file', () => {
    const MARK = 'zqmarker';
    const places: ((f: Loose) => void)[] = [
      (f) => (f[MARK] = 1),
      (f) => (f.signer[MARK] = 1),
      (f) => (f.routes[0][MARK] = 1),
      (f) => (f.version = MARK),
      (f) => (f.id = `${MARK}!`),
      (f) => (f.starts = MARK),
      (f) => (f.expires = MARK),
      (f) => (f.host = MARK),
      (f) => (f.routes[0].url = `https://${HOST}/${MARK}?x`),
      (f) => (f.routes[0].url = `https://${MARK}.example.com/a`),
      (f) => (f.routes[0].payTo = MARK),
      (f) => (f.network = MARK),
      (f) => (f.asset = MARK),
      (f) => (f.checks = [MARK]),
      (f) => (f.proof.method = MARK),
      (f) => (f.proof.url = MARK),
      (f) => (f.burstAllowed = MARK),
      (f) => (f.limits = { perRun: MARK }),
      (f) => (f.maxRuns = MARK),
      (f) => (f.tester = `${MARK}\n`),
      (f) => (f.signer.name = `${MARK}\n`),
      (f) => (f.signer.publicKey = MARK),
      (f) => (f.statement = MARK),
    ];
    for (const place of places) {
      const r = readSiteAuthorisation(changed(place), NOW);
      expect([r.ok, JSON.stringify(r).includes(MARK)]).toEqual([false, false]);
    }
    for (const text of [MARK, `{"${MARK}": 1, "${MARK}": 2}`]) {
      expect(JSON.stringify(readSiteAuthorisation(text, NOW))).not.toContain(MARK);
    }
  });
});

describe('the contents', () => {
  it('a file of exactly 16 KiB is read, and one byte more is refused, counted in bytes', () => {
    expect(MAX_FILE_BYTES).toBe(16_384);
    expect(result(' '.repeat(MAX_FILE_BYTES))).toBe('authorisation-not-readable');
    expect(result(' '.repeat(MAX_FILE_BYTES + 1))).toBe('authorisation-too-large');
    expect(result(new Uint8Array(MAX_FILE_BYTES + 1))).toBe('authorisation-too-large');
    expect(result('é'.repeat(MAX_FILE_BYTES / 2 + 1))).toBe('authorisation-too-large');
  });

  it('refuses nothing at all, invalid UTF-8, a byte-order mark and anything that is not text', () => {
    for (const none of [undefined, null, '', new Uint8Array(0)]) expect(result(none)).toBe('authorisation-missing');
    const good = new TextEncoder().encode(textOf(base()));
    const bad = Uint8Array.from(good);
    bad[bad.length - 5] = 0xff;
    const marked = Uint8Array.from([0xef, 0xbb, 0xbf, ...good]);
    for (const contents of [bad, marked, `\ufeff${textOf(base())}`, '"\ud800"\n', 5, {}, []]) {
      expect(result(contents)).toBe('authorisation-not-readable');
    }
    for (const notObject of ['[]\n', '1\n', 'null\n']) expect(result(notObject)).toBe('field-wrong-type authorisation');
  });

  it.each([
    ['a missing last newline', (t: string) => t.slice(0, -1)],
    ['an extra space', (t: string) => t.replace('"version": 1', '"version":  1')],
    ['Windows line ends', (t: string) => t.replaceAll('\n', '\r\n')],
    ['a number in another form', (t: string) => t.replace('"version": 1', '"version": 1.0')],
    ['an escaped letter', (t: string) => t.replace('made-up-0001', 'made-up-000\\u0031')],
  ])('refuses another layout: %s', (_name, change) => {
    const text = change(textOf(base()));
    expect(text).not.toBe(textOf(base()));
    expect(result(text)).toBe('authorisation-layout');
  });

  // Each text repeats a key in the right layout. JSON.parse alone would keep the last copy and say nothing.
  it.each([
    ['host', `"host": "${HOST}",`, '  '],
    ['payTo', `"payTo": "${PAY_TO}"`, '      '],
    ['url inside routes', `"url": "https://${HOST}/api/paid",`, '      '],
    ['name inside signer', '"name": "A made-up person",', '    '],
  ])('refuses a repeated %s before parsing', (_name, line, indent) => {
    const good = textOf(base());
    const copy = line.endsWith(',') ? line : `${line},`;
    const twice = good.replace(`${indent}${line}`, `${indent}${copy}\n${indent}${line}`);
    expect(twice.length).toBe(good.length + copy.length + indent.length + 1);
    expect(() => JSON.parse(twice)).not.toThrow();
    expect([hasRepeatedKey(good), hasRepeatedKey(twice)]).toEqual([false, true]);
    expect(result(twice)).toBe('authorisation-layout');
  });

  it('the repeated-key scan sees escaped spellings and every level, and is not fooled by values', () => {
    for (const twice of [
      '{"a":1,"a":2}',
      '{"a":1,"\\u0061":2}',
      '{"a" : 1, "b": {}, "a"\n: 2}',
      '{"x":[{"a":1},{"b":1,"b":2}]}',
      '{"x":{"y":{"a":1,"a":1}}}',
      '{"\\"":1,"\\"":2}',
    ]) {
      expect(hasRepeatedKey(twice), twice).toBe(true);
    }
    for (const once of [
      '{"a":1,"b":{"a":1}}',
      '[{"a":1},{"a":1}]',
      '{"a":"a","b":"a"}',
      '{"a":"\\"a\\":","b":"{\\"a\\":1,\\"a\\":2}"}',
      '{"a":["a","a"],"A":1}',
      '',
      '"',
      '}}]{"a":1',
    ]) {
      expect(hasRepeatedKey(once), once).toBe(false);
    }
  });
});

describe('missing, extra and wrong-type fields', () => {
  const at = (f: Loose, path: string): [Loose, string] => {
    const keys = path.replace('[]', '.0').split('.');
    const last = keys.pop() as string;
    return [keys.reduce((o, k) => o[k], f), last];
  };
  const REQUIRED = [
    'version',
    'id',
    'starts',
    'expires',
    'host',
    'routes',
    'routes[].url',
    'routes[].payTo',
    'network',
    'asset',
    'checks',
    'proof',
    'proof.method',
    'proof.url',
    'tester',
    'signer',
    'signer.name',
    'signer.role',
    'signer.organisation',
    'signer.publicKey',
    'statementVersion',
    'statement',
  ];
  const OPTIONAL = [
    'burstAllowed',
    'facilitatorPermission',
    'limits',
    'limits.perSignature',
    'limits.perRun',
    'limits.requests',
    'maxRuns',
  ];
  const full = (f: Loose) => {
    f.limits = {};
    return f;
  };

  it.each(REQUIRED)('%s is required', (path) => {
    expect(
      after((f) => {
        const [o, k] = at(f, path);
        delete o[k];
      }),
    ).toBe(`field-missing ${path}`);
  });
  it.each([...REQUIRED, ...OPTIONAL])('%s: null, and a list in a list, are the wrong type', (path) => {
    for (const wrong of [null, [[]]]) {
      const got = after((f) => {
        const [o, k] = at(full(f), path);
        o[k] = wrong;
      });
      const inList = wrong !== null && (path === 'routes' || path === 'checks');
      expect(got).toBe(`field-wrong-type ${inList && path === 'routes' ? 'routes[]' : path}`);
    }
  });
  it.each(['version', 'statementVersion', 'limits.requests', 'maxRuns'])('%s as text is the wrong type', (path) => {
    expect(
      after((f) => {
        const [o, k] = at(full(f), path);
        o[k] = '1';
      }),
    ).toBe(`field-wrong-type ${path}`);
  });
  it.each(['limits.perSignature', 'limits.perRun', 'burstAllowed', 'facilitatorPermission'])(
    '%s as a number is the wrong type',
    (path) => {
      expect(
        after((f) => {
          const [o, k] = at(full(f), path);
          o[k] = 1;
        }),
      ).toBe(`field-wrong-type ${path}`);
    },
  );
  it('an extra field is refused at every level', () => {
    const extras: ((f: Loose) => void)[] = [
      (f) => (f.cookie = 'x'),
      (f) => (f.routes[0].headers = {}),
      (f) => (f.proof.token = 'x'),
      (f) => (f.signer.email = 'x'),
      (f) => (f.limits = { burst: 10 }),
    ];
    for (const extra of extras) expect(after(extra)).toBe('field-unknown');
    expect(result(textOf(base()).replace('"version": 1,', '"version": 1,\n  "__proto__": 1,'))).toBe('field-unknown');
  });
  it('a later version is refused as a version, even with fields this one does not know', () => {
    for (const version of [0, 2, 1.5, -1]) {
      expect(
        after((f) => {
          f.version = version;
          f.somethingNew = true;
        }),
      ).toBe('version-not-supported');
    }
  });
});

describe('times', () => {
  it('7 days exactly is allowed, and one second more is refused', () => {
    expect(after((f) => (f.expires = '2026-12-15T09:00:00Z'))).toBe('ok');
    expect(after((f) => (f.expires = '2026-12-15T09:00:01Z'))).toBe('authorisation-too-long');
  });
  it('the end must be after the start', () => {
    expect(after((f) => (f.expires = '2026-12-08T09:00:01Z'), seconds(STARTS))).toBe('ok');
    expect(after((f) => (f.expires = STARTS), seconds(STARTS))).toBe('expiry-before-start');
  });
  it('holds from the first second up to, but not at, the end', () => {
    const text = textOf(base());
    const start = seconds(STARTS);
    const end = seconds('2026-12-11T09:00:00Z');
    expect([start - 1, start, end - 1, end].map((now) => result(text, now))).toEqual([
      'authorisation-not-started',
      'ok',
      'ok',
      'authorisation-expired',
    ]);
  });
  it('a time now that is missing or not a number is refused', () => {
    for (const now of [undefined, null, Number.NaN, String(NOW), new Date(NOW * 1000)]) {
      const r = readSiteAuthorisation(textOf(base()), now);
      expect(r.ok ? 'ok' : r.code).toBe('authorisation-not-started');
    }
    expect(result(textOf(base()), Number.POSITIVE_INFINITY)).toBe('authorisation-expired');
    // Milliseconds in place of seconds fail closed.
    expect(result(textOf(base()), NOW * 1000)).toBe('authorisation-expired');
  });
  it.each([
    '2026-12-08',
    '2026-12-08T09:00:00',
    '2026-12-08T09:00:00+00:00',
    '2026-12-08T09:00:00.000Z',
    '2026-12-08t09:00:00z',
    '2026-02-30T09:00:00Z',
    '2026-13-01T09:00:00Z',
    '2026-12-08T24:00:00Z',
    '2026-12-08T09:60:00Z',
    ' 2026-12-08T09:00:00Z',
    '',
  ])('"%s" is not a valid time, for the start or the end', (text) => {
    expect(after((f) => (f.starts = text))).toBe('time-invalid starts');
    expect(after((f) => (f.expires = text))).toBe('time-invalid expires');
  });
});

describe('the host', () => {
  const withHost = (host: string) =>
    after((f) => {
      f.host = host;
      f.routes = [
        { url: `https://${host}/a`, payTo: PAY_TO },
        { url: `https://${host}/b`, payTo: PAY_TO },
      ];
      f.proof = { method: 'dns' };
    });
  it('allows ordinary public names, up to 253 characters and 63 in a label', () => {
    const label = 'a'.repeat(63);
    const longest = `${label}.${label}.${label}.${'a'.repeat(57)}.com`;
    expect(longest.length).toBe(253);
    for (const host of ['example.com', 'a.b-c.example.co.uk', '1.example.com', `${label}.com`, longest]) {
      expect(withHost(host), host).toBe('ok');
    }
    for (const host of [`a${label}.com`, `a.${longest}`]) expect(withHost(host)).toBe('host-not-allowed');
  });
  it.each([
    'localhost',
    'app.localhost',
    'printer.local',
    'db.internal',
    'router.home.arpa',
    'site.test',
    'example',
    '127.0.0.1',
    '127.1',
    '2130706433',
    '1.2.3.0x7f',
    '[::1]',
    '169.254.169.254',
    'staging.example.com:443',
    'user@staging.example.com',
    'Staging.example.com',
    'staging.example.com.',
    '.example.com',
    'staging..example.com',
    '-a.example.com',
    'a-.example.com',
    'a_b.example.com',
    'stáging.example.com',
    'xn--stging-pta.example.com',
    'staging.xn--p1ai',
    '*.example.com',
    'staging.example.com/a',
    ' staging.example.com',
    '',
  ])('refuses "%s"', (host) => {
    expect(withHost(host)).toBe('host-not-allowed');
  });
});

describe('routes', () => {
  it('1 to 5 are allowed; none and 6 are refused', () => {
    const count = (n: number) =>
      after((f) => {
        f.routes = Array.from({ length: n }, (_x, i) => route(`/api/r${i}`));
        f.checks = ['X402-01'];
      });
    expect([0, 1, 5, 6].map(count)).toEqual(['route-count-invalid', 'ok', 'ok', 'route-count-invalid']);
  });
  it.each([
    ['upper-case scheme', `HTTPS://${HOST}/a`],
    ['plain http', `http://${HOST}/a`],
    ['upper-case host', 'https://STAGING.example.com/a'],
    ['a user name', `https://user@${HOST}/a`],
    ['a user name and password', `https://user:pass@${HOST}/a`],
    ['the host as a user name', `https://${HOST}@other.example.com/a`],
    ['a port', `https://${HOST}:8443/a`],
    ['the default port', `https://${HOST}:443/a`],
    ['a dot after the host', `https://${HOST}./a`],
    ['an IP address', 'https://127.0.0.1/a'],
    ['a backslash after the host', `https://${HOST}\\a`],
    ['three slashes', `https:///${HOST}/a`],
    ['no path', `https://${HOST}`],
    ['a query', `https://${HOST}/a?x=1`],
    ['an empty query', `https://${HOST}/a?`],
    ['a query with no path', `https://${HOST}?x=1`],
    ['a fragment', `https://${HOST}/a#b`],
    ['an escape', `https://${HOST}/%61`],
    ['an escaped slash', `https://${HOST}/a%2fb`],
    ['a double slash', `https://${HOST}/a//b`],
    ['a double slash at the start', `https://${HOST}//a`],
    ['a step up', `https://${HOST}/a/../b`],
    ['a step up at the end', `https://${HOST}/a/..`],
    ['a single dot', `https://${HOST}/a/./b`],
    ['a backslash in the path', `https://${HOST}/a\\b`],
    ['a space', `https://${HOST}/a b`],
    ['a new line', `https://${HOST}/a\n`],
    ['a letter that is not ASCII', `https://${HOST}/á`],
    ['a wildcard', `https://${HOST}/*`],
    ['a semicolon', `https://${HOST}/a;b`],
    ['a well-known path', `https://${HOST}/.well-known/a`],
    ['the well-known folder', `https://${HOST}/.well-known`],
    ['a well-known path in upper case', `https://${HOST}/.WELL-KNOWN/a`],
    ['the proof file', PROOF_URL],
    ['nothing', ''],
  ])('refuses a look-alike address: %s', (_name, url) => {
    expect(withRoute(url)).toBe('url-not-allowed');
  });
  it('refuses another host, a longer one and a parent one', () => {
    for (const host of ['other.example.com', `a.${HOST}`, 'example.com', `${HOST}.other.com`]) {
      expect(withRoute(`https://${host}/a`)).toBe('url-host-mismatch');
    }
  });
  it('a path of 128 characters is allowed, and 129 is refused', () => {
    expect(withRoute(`https://${HOST}/${'a'.repeat(127)}`)).toBe('ok');
    expect(withRoute(`https://${HOST}/${'a'.repeat(128)}`)).toBe('url-not-allowed');
  });
  it('a route that differs only in letter case or a last slash counts as repeated', () => {
    for (const second of ['/api/paid', '/api/paid/', '/API/paid']) {
      expect(after((f) => (f.routes = [route(), route(second)]))).toBe('route-repeated');
    }
  });
  it('refuses a pay-to address that is zero, the token itself or not an address; two routes may share one', () => {
    const payTo = (value: string) => after((f) => (f.routes[1].payTo = value));
    const zero = `0x${'0'.repeat(40)}`;
    for (const bad of [zero, USDC, USDC.toLowerCase(), '', PAY_TO.slice(2), `${PAY_TO}1`, PAY_TO.slice(0, -1)]) {
      expect(payTo(bad)).toBe('pay-to-not-allowed');
    }
    expect([payTo(PAY_TO), payTo(`0x${'a'.repeat(40)}`)]).toEqual(['ok', 'ok']);
  });
});

describe('network, asset, checks and proof', () => {
  it('allows Base Sepolia and its test USDC only', () => {
    for (const network of ['eip155:8453', 'eip155:1', 'base-sepolia', 'eip155:84532 ', '']) {
      expect(after((f) => (f.network = network))).toBe('network-not-allowed');
    }
    // The second is USDC on Base mainnet.
    for (const asset of [PAY_TO, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', USDC.toLowerCase(), '']) {
      expect(after((f) => (f.asset = asset))).toBe('asset-not-allowed');
    }
  });
  it('allows X402-01, X402-03 and X402-04 only, each once, and at least one', () => {
    for (const id of ['X402-02', 'X402-05', 'X402-06', 'X402-07', 'X402-08', 'x402-01', '']) {
      expect(after((f) => (f.checks = ['X402-01', id]))).toBe('check-not-allowed');
    }
    expect(after((f) => (f.checks = []))).toBe('check-not-allowed');
    expect(after((f) => (f.checks = ['X402-01', 'X402-01']))).toBe('check-not-allowed');
  });
  it('X402-03 needs two routes; the others need one', () => {
    const one = (checks: string[]) =>
      after((f) => {
        f.routes = [route()];
        f.checks = checks;
      });
    expect([one(['X402-03']), one(['X402-01', 'X402-04'])]).toEqual(['check-needs-two-routes', 'ok']);
  });
  it('the proof is the known file on this host, or DNS with no address', () => {
    const file = (url: string) => after((f) => (f.proof = { method: 'file', url }));
    for (const url of [
      PROOF_URL.replace('https', 'http'),
      PROOF_URL.replace(HOST, 'other.example.com'),
      `${PROOF_URL}?x`,
      `${PROOF_URL}/`,
      `https://${HOST}/${brand.wellKnownFile}`,
      '',
    ]) {
      expect(file(url)).toBe('proof-not-allowed');
    }
    expect(after((f) => (f.proof = { method: 'dns', url: PROOF_URL }))).toBe('proof-not-allowed');
    expect(after((f) => (f.proof = { method: 'FILE', url: PROOF_URL }))).toBe('proof-not-allowed');
  });
});

describe('bursts, limits and the runs reminder', () => {
  const limits = (value: unknown) => after((f) => (f.limits = value));

  it('a burst needs facilitatorPermission', () => {
    const burst = (permission?: boolean) =>
      after((f) => {
        f.burstAllowed = true;
        if (permission !== undefined) f.facilitatorPermission = permission;
      });
    const refused = 'burst-needs-facilitator-permission';
    expect([burst(), burst(false), burst(true)]).toEqual([refused, refused, 'ok']);
    expect(after((f) => (f.facilitatorPermission = true))).toBe('ok');
  });
  it('each limit is allowed at its maximum and refused one above it', () => {
    expect([limits({ perSignature: '10000' }), limits({ perSignature: '10001' })]).toEqual([
      'ok',
      'limit-too-high limits.perSignature',
    ]);
    expect([limits({ perRun: '100000' }), limits({ perRun: '100001' })]).toEqual([
      'ok',
      'limit-too-high limits.perRun',
    ]);
    expect([limits({ requests: 100 }), limits({ requests: 101 })]).toEqual(['ok', 'limit-too-high limits.requests']);
    expect([after((f) => (f.maxRuns = 10)), after((f) => (f.maxRuns = 11))]).toEqual(['ok', 'limit-too-high maxRuns']);
  });
  it('each limit is allowed at 1 and refused at 0, below it, or if it is not whole', () => {
    expect(limits({ perSignature: '1', perRun: '1', requests: 1 })).toBe('ok');
    expect(after((f) => (f.maxRuns = 1))).toBe('ok');
    for (const bad of ['0', '-1', '1.5', '01', '1e3', ' 1', '', '9'.repeat(79)]) {
      expect(limits({ perSignature: bad })).toBe('limit-invalid limits.perSignature');
      expect(limits({ perRun: bad })).toBe('limit-invalid limits.perRun');
    }
    for (const bad of [0, -1, 1.5]) {
      expect(limits({ requests: bad })).toBe('limit-invalid limits.requests');
      expect(after((f) => (f.maxRuns = bad))).toBe('limit-invalid maxRuns');
    }
  });
  it('perRun may equal perSignature but not be below it, the default perSignature included', () => {
    expect(limits({ perSignature: '500', perRun: '500' })).toBe('ok');
    expect(limits({ perSignature: '500', perRun: '499' })).toBe('limit-invalid limits.perRun');
    expect([limits({ perRun: '10000' }), limits({ perRun: '9999' })]).toEqual(['ok', 'limit-invalid limits.perRun']);
  });
});

describe('names, key and statement', () => {
  it('the ID is 8 to 40 lower-case letters, digits and hyphens', () => {
    const id = (value: string) => after((f) => (f.id = value));
    expect([id('a'.repeat(8)), id('a'.repeat(40))]).toEqual(['ok', 'ok']);
    for (const bad of ['a'.repeat(7), 'a'.repeat(41), 'Abcdefgh', 'abc_defgh', 'abcdefgh\n', '']) {
      expect(id(bad)).toBe('id-invalid');
    }
  });
  it.each(['tester', 'signer.name', 'signer.role', 'signer.organisation'])(
    '%s is 1 to 120 ordinary characters',
    (name) => {
      const put = (value: string) =>
        after((f) => {
          if (name === 'tester') f.tester = value;
          else f.signer[name.slice('signer.'.length)] = value;
        });
      for (const good of ['a', 'a'.repeat(120), 'é'.repeat(120), 'Zoë O’Neil-Smith & Co. (UK)'])
        expect(put(good)).toBe('ok');
      for (const bad of [
        '',
        ' ',
        ' a',
        'a ',
        'a'.repeat(121),
        'a\nb',
        'a\tb',
        'a\u0000',
        'a\u202eb',
        'a\u200bb',
        'a\u2028b',
      ]) {
        expect(put(bad)).toBe(`text-invalid ${name}`);
      }
    },
  );
  it('the public key is 32 bytes in canonical base64', () => {
    const key = (value: string) => after((f) => (f.signer.publicKey = value));
    expect(key(Buffer.alloc(32, 255).toString('base64'))).toBe('ok');
    const loose = `${KEY.slice(0, -2)}d=`;
    expect(Buffer.from(loose, 'base64').length).toBe(32);
    for (const bad of [
      loose,
      KEY.slice(0, -1),
      `${KEY}=`,
      Buffer.alloc(31).toString('base64'),
      `${'_'.repeat(43)}=`,
      '',
    ]) {
      expect(key(bad)).toBe('key-invalid');
    }
  });
  it('the statement and its version must be exact', () => {
    expect(STATEMENT_SENTENCES.length).toBe(12);
    for (const bad of [STATEMENT.toLowerCase(), STATEMENT.replaceAll('\n', ' '), STATEMENT.slice(0, -1), '']) {
      expect(after((f) => (f.statement = bad))).toBe('statement-not-exact');
    }
    for (const version of [0, 2]) expect(after((f) => (f.statementVersion = version))).toBe('statement-not-exact');
  });
});

describe('the source and the page', () => {
  const source = readFileSync(new URL('../src/site-authorisation.ts', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../docs/site-authorisation.md', import.meta.url), 'utf8');

  it('the source imports only the brand values and the allowed network, and reads no file, network, clock or setting', () => {
    expect(source.match(/^import .*$/gm)).toEqual([
      "import { brand } from '@dabsproof/brand';",
      "import { BASE_SEPOLIA } from '@dabsproof/registry';",
    ]);
    // The same network and token as evm's, whose curve library an unpaid run must not load.
    const usdc = ALLOWED_NETWORKS[BASE_SEPOLIA]?.assets.filter((a) => a.symbol === 'USDC').map((a) => a.address);
    expect(usdc).toEqual([TOKEN]);
    expect(
      /\bimport\s*\(|\brequire\s*\(|\bfetch\b|['"`]node:|process\.|console|Date\.now|new Date\(\)|performance|Math\.random/.test(
        source,
      ),
    ).toBe(false);
  });
  it('both say the statement is a draft, and who it is not approved for', () => {
    const oneLine = source.replaceAll(/\n\/\/ /g, ' ');
    for (const text of [oneLine, page]) {
      expect(text).toContain('DRAFT');
      expect(text).toContain(
        "not approved for anyone but the owner's own staging site, until a solicitor's wording replaces it",
      );
    }
    for (const sentence of STATEMENT_SENTENCES) expect(page).toContain(`\n- ${sentence}\n`);
  });
  it('both call maxRuns a reminder, not a limit', () => {
    expect(source).toContain('maxRuns is a reminder, not a limit');
    expect(page).toMatch(/`maxRuns` +\|.*This is a reminder, not a limit/);
  });
  it('only the other outside-site files use it', () => {
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'site-authorisation.ts');
    expect(files.length > 0).toBe(true);
    const using = files.filter((f) =>
      /site-authorisation|SiteAuthorisation/.test(readFileSync(new URL(f, dir), 'utf8')),
    );
    expect(using).toEqual([
      'site-bundle.ts',
      'site-check-cli.ts',
      'site-gate.ts',
      'site-paid-run.ts',
      'site-plan.ts',
      'site-preflight.ts',
      'site-proof.ts',
      'site-results.ts',
      'site-run.ts',
      'site-signature.ts',
      'site-target.ts',
    ]);
  });
});
