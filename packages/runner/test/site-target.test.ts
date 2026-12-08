// The outside target rules, on their own. The resolver, the timer, this computer's addresses and Node's
// settings are all fakes, so there is no DNS and no network here, and the real time is never waited for.
import { readdirSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { lintWording } from '@dabsproof/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequestBudget } from '../src/budget.js';
import { type LocalTarget, sendLocal, sendLocalJson } from '../src/index.js';
import type { SiteAuthorisation } from '../src/site-authorisation.js';
import {
  checkAddresses,
  checkSiteUrl,
  LOOKUP_TIMEOUT_MS,
  type LookupDeps,
  lookUpSite,
  MAX_ADDRESSES,
  REFUSED_SETTINGS,
  TARGET_SENTENCES,
} from '../src/site-target.js';

const HOST = 'staging.example.com';
const PROOF = `https://${HOST}/.well-known/proof.txt`;
/** Only the parts these rules read. */
const AUTHORISATION = {
  host: HOST,
  routes: [{ url: `https://${HOST}/api/paid`, path: '/api/paid', payTo: `0x${'1'.repeat(40)}` }],
  proof: { method: 'file', url: PROOF },
} as unknown as SiteAuthorisation;
const OWN = ['127.0.0.1', '::1', '192.168.1.20', '2a00:1450:4009:81f::20'];
/** Ordinary public addresses, used as data only. */
const GOOD4 = '8.8.8.8';
const GOOD6 = '2606:4700:4700::1111';

const codeOf = (r: { ok: boolean; code?: string }): string => (r.ok ? 'ok' : (r.code ?? ''));
const check = (...addresses: unknown[]): string => codeOf(checkAddresses(addresses, OWN));

describe('ranges: the first and last address of each, and the ones just outside', () => {
  // [first, last, code, the one before and its code, the one after and its code]
  const ROWS: [string, string, string, [string, string] | null, [string, string] | null][] = [
    ['0.0.0.0', '0.255.255.255', 'address-reserved', null, ['1.0.0.0', 'ok']],
    ['10.0.0.0', '10.255.255.255', 'address-private', ['9.255.255.255', 'ok'], ['11.0.0.0', 'ok']],
    ['100.64.0.0', '100.127.255.255', 'address-carrier', ['100.63.255.255', 'ok'], ['100.128.0.0', 'ok']],
    ['127.0.0.0', '127.255.255.255', 'address-loopback', ['126.255.255.255', 'ok'], ['128.0.0.0', 'ok']],
    ['169.254.0.0', '169.254.255.255', 'address-link-local', ['169.253.255.255', 'ok'], ['169.255.0.0', 'ok']],
    ['172.16.0.0', '172.31.255.255', 'address-private', ['172.15.255.255', 'ok'], ['172.32.0.0', 'ok']],
    ['192.0.0.0', '192.0.0.255', 'address-reserved', ['191.255.255.255', 'ok'], ['192.0.1.0', 'ok']],
    ['192.0.2.0', '192.0.2.255', 'address-reserved', ['192.0.1.255', 'ok'], ['192.0.3.0', 'ok']],
    ['192.31.196.0', '192.31.196.255', 'address-reserved', ['192.31.195.255', 'ok'], ['192.31.197.0', 'ok']],
    ['192.52.193.0', '192.52.193.255', 'address-reserved', ['192.52.192.255', 'ok'], ['192.52.194.0', 'ok']],
    ['192.88.99.0', '192.88.99.255', 'address-reserved', ['192.88.98.255', 'ok'], ['192.88.100.0', 'ok']],
    ['192.168.0.0', '192.168.255.255', 'address-private', ['192.167.255.255', 'ok'], ['192.169.0.0', 'ok']],
    ['192.175.48.0', '192.175.48.255', 'address-reserved', ['192.175.47.255', 'ok'], ['192.175.49.0', 'ok']],
    ['198.18.0.0', '198.19.255.255', 'address-reserved', ['198.17.255.255', 'ok'], ['198.20.0.0', 'ok']],
    ['198.51.100.0', '198.51.100.255', 'address-reserved', ['198.51.99.255', 'ok'], ['198.51.101.0', 'ok']],
    ['203.0.113.0', '203.0.113.255', 'address-reserved', ['203.0.112.255', 'ok'], ['203.0.114.0', 'ok']],
    ['224.0.0.0', '239.255.255.255', 'address-multicast', ['223.255.255.255', 'ok'], ['240.0.0.0', 'address-reserved']],
    ['240.0.0.0', '255.255.255.255', 'address-reserved', ['239.255.255.255', 'address-multicast'], null],
    ['::', '::', 'address-reserved', null, ['::1', 'address-loopback']],
    ['::2', '::ffff:ffff', 'address-ipv4-inside-ipv6', ['::1', 'address-loopback'], ['::1:0:0', 'address-reserved']],
    [
      '::ffff:0:0',
      '::ffff:ffff:ffff',
      'address-ipv4-inside-ipv6',
      ['::fffe:ffff:ffff', 'address-reserved'],
      ['::1:0:0:0', 'address-reserved'],
    ],
    [
      '::ffff:0:0:0',
      '::ffff:0:ffff:ffff',
      'address-ipv4-inside-ipv6',
      ['::fffe:ffff:ffff:ffff', 'address-reserved'],
      ['::ffff:1:0:0', 'address-reserved'],
    ],
    [
      '64:ff9b::',
      '64:ff9b::ffff:ffff',
      'address-ipv4-inside-ipv6',
      ['64:ff9a:ffff:ffff:ffff:ffff:ffff:ffff', 'address-reserved'],
      ['64:ff9b::1:0:0', 'address-reserved'],
    ],
    [
      '64:ff9b:1::',
      '64:ff9b:1:ffff:ffff:ffff:ffff:ffff',
      'address-ipv4-inside-ipv6',
      ['64:ff9b:0:ffff:ffff:ffff:ffff:ffff', 'address-reserved'],
      ['64:ff9b:2::', 'address-reserved'],
    ],
    // Everything from here up to 2000:: is outside the public space.
    ['100::', '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'address-reserved', null, ['2000::', 'ok']],
    [
      '2001::',
      '2001:0:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-ipv4-inside-ipv6',
      ['2000:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'ok'],
      ['2001:1::', 'address-reserved'],
    ],
    ['2001:1::', '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff', 'address-reserved', null, ['2001:200::', 'ok']],
    [
      '2001:db8::',
      '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-reserved',
      ['2001:db7:ffff:ffff:ffff:ffff:ffff:ffff', 'ok'],
      ['2001:db9::', 'ok'],
    ],
    [
      '2002::',
      '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-ipv4-inside-ipv6',
      ['2001:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'ok'],
      ['2003::', 'ok'],
    ],
    [
      '2620:4f:8000::',
      '2620:4f:8000:ffff:ffff:ffff:ffff:ffff',
      'address-reserved',
      ['2620:4f:7fff:ffff:ffff:ffff:ffff:ffff', 'ok'],
      ['2620:4f:8001::', 'ok'],
    ],
    [
      '3fff::',
      '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-reserved',
      ['3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'ok'],
      ['3fff:1000::', 'ok'],
    ],
    [
      '4000::',
      'fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-reserved',
      ['3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'ok'],
      ['fc00::', 'address-private'],
    ],
    [
      'fc00::',
      'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-private',
      ['fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'address-reserved'],
      ['fe00::', 'address-reserved'],
    ],
    [
      'fe80::',
      'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-link-local',
      ['fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'address-reserved'],
      ['fec0::', 'address-private'],
    ],
    [
      'fec0::',
      'feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-private',
      ['febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'address-link-local'],
      ['ff00::', 'address-multicast'],
    ],
    [
      'ff00::',
      'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'address-multicast',
      ['feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'address-private'],
      null,
    ],
  ];
  it.each(ROWS)('%s to %s: %s', (first, last, code, before, after) => {
    expect([check(first), check(last)]).toEqual([code, code]);
    for (const next of [before, after]) if (next !== null) expect([next[0], check(next[0])]).toEqual(next);
  });

  // One address from every block in IANA's two special-purpose registries, as fetched on 8 December 2026.
  it.each([
    '0.0.0.1',
    '10.1.2.3',
    '100.64.1.1',
    '127.0.0.53',
    '169.254.1.1',
    '172.20.0.1',
    '192.0.0.1',
    '192.0.0.8',
    '192.0.0.9',
    '192.0.0.10',
    '192.0.0.170',
    '192.0.0.171',
    '192.0.2.1',
    '192.31.196.1',
    '192.52.193.1',
    '192.88.99.1',
    '192.88.99.2',
    '192.168.0.1',
    '192.175.48.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '240.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    '::ffff:8.8.8.8',
    '64:ff9b::8.8.8.8',
    '64:ff9b:1::1',
    '100::1',
    '100:0:0:1::1',
    '2001:100::1',
    '2001::1',
    '2001:1::1',
    '2001:1::2',
    '2001:1::3',
    '2001:2::1',
    '2001:3::1',
    '2001:4:112::1',
    '2001:10::1',
    '2001:20::1',
    '2001:30::1',
    '2001:db8::1',
    '2002::1',
    '2620:4f:8000::1',
    '3fff::1',
    '5f00::1',
    'fc00::1',
    'fe80::1',
  ])('IANA special-purpose: %s is refused', (address) => {
    expect(check(address)).toMatch(/^address-(?!invalid)/);
  });

  it.each([
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    '192.0.0.192',
    '168.63.129.16',
    'fd00:ec2::254',
    'fd20:ce::254',
  ])('cloud metadata: %s has its own code, not its range’s', (address) => {
    expect(check(address)).toBe('address-metadata');
  });

  it('ordinary public addresses pass', () => {
    for (const address of [GOOD4, '1.1.1.1', '93.184.215.14', '223.255.255.254', GOOD6, '2a00:1450:4009:820::200e']) {
      expect([address, check(address)]).toEqual([address, 'ok']);
    }
    expect(check('168.63.129.15', '168.63.129.17')).toBe('ok');
  });
});

describe('other ways of writing an address', () => {
  it('every spelling of one address gives the same answer', () => {
    for (const mapped of [
      '::ffff:127.0.0.1',
      '::FFFF:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:7F00:0001',
      '0:0:0:0:0:ffff:7f00:1',
      '0000:0000:0000:0000:0000:ffff:127.0.0.1',
      '0::ffff:7f00:1',
    ]) {
      expect([mapped, check(mapped)]).toEqual([mapped, 'address-ipv4-inside-ipv6']);
    }
    for (const one of [
      '::1',
      '0::1',
      '::0:1',
      '0:0:0:0:0:0:0:1',
      '0000:0000:0000:0000:0000:0000:0000:0001',
      '::0.0.0.1',
    ]) {
      expect([one, check(one)]).toEqual([one, 'address-loopback']);
    }
    for (const aws of ['fd00:ec2::254', 'FD00:0EC2::0254', 'fd00:ec2:0:0:0:0:0:254', 'fd00:ec2::0.0.2.84']) {
      expect([aws, check(aws)]).toEqual([aws, 'address-metadata']);
    }
  });
  it('a public IPv4 address hidden in an IPv6 one is refused too', () => {
    for (const hidden of [
      '::8.8.8.8',
      '::ffff:8.8.8.8',
      '::ffff:0:8.8.8.8',
      '64:ff9b::8.8.8.8',
      '2002:808:808::1',
      '2606:4700::5efe:8.8.8.8',
      '2606:4700::200:5efe:8.8.8.8',
    ]) {
      expect([hidden, check(hidden)]).toEqual([hidden, 'address-ipv4-inside-ipv6']);
    }
  });
  it.each([
    '',
    ' ',
    ' 8.8.8.8',
    '8.8.8.8 ',
    '8.8.8.8\n',
    '8.8.8',
    '8.8.8.8.8',
    '8.8.8.256',
    '8.8.8.-1',
    '8.8.8.',
    '.8.8.8.8',
    '010.0.0.1',
    '8.8.8.08',
    '0x7f.0.0.1',
    '0x7f000001',
    '0177.0.0.1',
    '127.1',
    '2130706433',
    '８.8.8.8',
    'localhost',
    HOST,
    '8.8.8.8:443',
    '8.8.8.8/32',
    '[::1]',
    ':',
    ':::',
    '::1::',
    '1::2::3',
    ':1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:',
    '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4::5:6:7:8',
    '12345::',
    'g::1',
    'fe80::1%en0',
    '::1%lo0',
    '::ffff:127.0.0.01',
    '::ffff:127.1',
    '::127.0.0.1:1',
    '1:2:3:4:5:6:7:8.8.8.8',
  ])('"%s" is not an address', (text) => {
    expect(check(text)).toBe('address-invalid');
  });
  it('agrees with Node on what is an address, apart from zones, which are refused here', () => {
    const tried = ['8.8.8.8', '08.8.8.8', '::', '::1', '1::', '1:2:3:4:5:6:7:8', '1:2:3:4:5:6:1.2.3.4', '1::1.2.3.4'];
    for (const text of [...tried, '1:2:3:4:5:6:7::', '::2:3:4:5:6:7:8', '1:2', '1.2.3.4::', '::1.2.3']) {
      expect([text, check(text) !== 'address-invalid']).toEqual([text, isIP(text) !== 0]);
    }
  });
  it('anything that is not text is refused', () => {
    for (const bad of [undefined, null, 8, {}, [GOOD4], { address: GOOD4, family: 4 }]) {
      expect(check(bad)).toBe('address-invalid');
    }
  });
});

describe('lists, and this computer’s own network', () => {
  it('one bad address anywhere refuses the whole list', () => {
    for (let at = 0; at < 5; at++) {
      const list = [GOOD4, '1.1.1.1', GOOD6, '9.9.9.9', '1.0.0.1'];
      list[at] = '10.0.0.1';
      expect(check(...list)).toBe('address-private');
    }
  });
  it('16 addresses are allowed and 17 are refused', () => {
    expect(MAX_ADDRESSES).toBe(16);
    const many = (n: number) => check(...Array.from({ length: n }, (_x, i) => `8.8.4.${i}`));
    expect([many(16), many(17)]).toEqual(['ok', 'address-too-many']);
  });
  it('refuses this computer’s own address, and any IPv6 address on the same /64', () => {
    const own = ['127.0.0.1', '81.2.69.142', '2a00:1450:4009:81f::20'];
    const got = (address: string) => codeOf(checkAddresses([address], own));
    expect([got('81.2.69.142'), got('81.2.69.143')]).toEqual(['address-own-network', 'ok']);
    expect([got('2a00:1450:4009:81f::1'), got('2a00:1450:4009:81f:ffff:ffff:ffff:ffff')]).toEqual([
      'address-own-network',
      'address-own-network',
    ]);
    expect([got('2a00:1450:4009:81e:ffff:ffff:ffff:ffff'), got('2a00:1450:4009:820::')]).toEqual(['ok', 'ok']);
    expect([check('192.168.1.20'), check('192.168.1.21')]).toEqual(['address-own-network', 'address-private']);
  });
  it('refuses if this computer’s own addresses are missing or cannot be read', () => {
    for (const own of [undefined, null, [], '127.0.0.1', ['127.0.0.1', 'zqmarker'], ['fe80::1%en0'], [5]]) {
      expect(codeOf(checkAddresses([GOOD4], own))).toBe('own-addresses-unknown');
    }
  });
});

describe('the URL', () => {
  const url = (text: unknown) => codeOf(checkSiteUrl(text, AUTHORISATION));
  it('allows the listed route and the proof file, and nothing else', () => {
    expect([url(`https://${HOST}/api/paid`), url(PROOF)]).toEqual(['ok', 'ok']);
    const dns = { ...AUTHORISATION, proof: { method: 'dns', url: null } } as SiteAuthorisation;
    expect(codeOf(checkSiteUrl(PROOF, dns))).toBe('url-not-listed');
  });
  it.each([
    ['target-not-https', `http://${HOST}/api/paid`],
    ['target-not-https', `HTTPS://${HOST}/api/paid`],
    ['target-not-https', `//${HOST}/api/paid`],
    ['target-not-https', ` https://${HOST}/api/paid`],
    ['target-not-https', 'file:///etc/hosts'],
    ['target-not-https', ''],
    ['target-port', `https://${HOST}:443/api/paid`],
    ['target-port', `https://${HOST}:8443/api/paid`],
    ['target-port', `https://${HOST}:/api/paid`],
    ['target-host-mismatch', 'https://example.com/api/paid'],
    ['target-host-mismatch', `https://a.${HOST}/api/paid`],
    ['target-host-mismatch', `https://${HOST}.other.com/api/paid`],
    ['target-host-mismatch', `https://${HOST}./api/paid`],
    ['target-host-mismatch', 'https://STAGING.example.com/api/paid'],
    ['target-host-mismatch', `https://user@${HOST}/api/paid`],
    ['target-host-mismatch', `https://${HOST}@other.com/api/paid`],
    ['target-host-mismatch', `https://${HOST}\\@other.com/api/paid`],
    ['target-host-mismatch', 'https://[::1]/api/paid'],
    ['target-host-mismatch', 'https:///api/paid'],
    ['url-not-listed', `https://${HOST}`],
    ['url-not-listed', `https://${HOST}/`],
    ['url-not-listed', `https://${HOST}/api/paid/`],
    ['url-not-listed', `https://${HOST}/api/paid?x=1`],
    ['url-not-listed', `https://${HOST}/api/paid#x`],
    ['url-not-listed', `https://${HOST}//api/paid`],
    ['url-not-listed', `https://${HOST}/api/../api/paid`],
    ['url-not-listed', `https://${HOST}/API/paid`],
  ])('%s: "%s"', (code, text) => {
    expect(url(text)).toBe(code);
  });
  it('anything that is not text is refused', () => {
    for (const bad of [undefined, null, 5, {}, new URL(`https://${HOST}/api/paid`)]) {
      expect(url(bad)).toBe('target-not-https');
    }
  });
});

/** An answer, a failure with this code, or one that never comes. */
type Fake = readonly unknown[] | { error: string } | 'never';
function fakes(four: Fake, six: Fake, change: Partial<LookupDeps> = {}) {
  const log: string[] = [];
  const answer = (kind: string, fake: Fake) => (host: string) => {
    log.push(`${kind} ${host}`);
    if (fake === 'never') return new Promise<unknown>(() => {});
    return 'error' in fake
      ? Promise.reject(Object.assign(new Error('zqmarker'), { code: fake.error }))
      : Promise.resolve(fake);
  };
  const timer: { ms: number; fire: () => void } = { ms: 0, fire: () => {} };
  const deps: LookupDeps = {
    resolve4: answer('A', four),
    resolve6: answer('AAAA', six),
    cancel: () => void log.push('cancel'),
    startTimer: (ms, done) => {
      timer.ms = ms;
      timer.fire = done;
      return () => void log.push('timer stopped');
    },
    ownAddresses: OWN,
    settings: {},
    startupFlags: [],
    ...change,
  };
  return { deps, log, timer };
}
const ASKED = [`A ${HOST}`, `AAAA ${HOST}`];
/** Lets every promise that can settle do so. */
const settle = () => new Promise((done) => setImmediate(done));
const look = async (four: Fake, six: Fake) => codeOf(await lookUpSite(AUTHORISATION, fakes(four, six).deps));

describe('the lookup', () => {
  it('asks once for each kind, checks every address, and gives the first IPv4 one as frozen plain data', async () => {
    const { deps, log, timer } = fakes([GOOD4, '1.1.1.1'], [GOOD6]);
    const r = await lookUpSite(AUTHORISATION, deps);
    expect(r).toEqual({
      ok: true,
      address: { kind: 'looked-up-address', host: HOST, address: GOOD4, family: 4, port: 443 },
    });
    expect([Object.isFrozen(r), r.ok && Object.isFrozen(r.address)]).toEqual([true, true]);
    expect([log, timer.ms, LOOKUP_TIMEOUT_MS]).toEqual([[...ASKED, 'timer stopped'], 5000, 5000]);
  });

  it('a resolver that changes its answer is asked only once', async () => {
    let asked = 0;
    const { deps } = fakes([], [], { resolve4: async () => (asked++ === 0 ? [GOOD4] : ['127.0.0.1']) });
    const r = await lookUpSite(AUTHORISATION, deps);
    expect([r.ok && r.address.address, asked]).toEqual([GOOD4, 1]);
  });

  it('a bad address in either answer refuses the host', async () => {
    expect(await look([GOOD4, '127.0.0.1'], [])).toBe('address-loopback');
    expect(await look(['10.0.0.1', GOOD4], [GOOD6])).toBe('address-private');
    expect(await look([GOOD4], [GOOD6, '::1'])).toBe('address-loopback');
    expect(await look([GOOD4], ['::ffff:8.8.8.8'])).toBe('address-ipv4-inside-ipv6');
    expect(await look([], ['fd00::1'])).toBe('address-private');
  });

  it('counts both answers together: 16 are allowed, 17 are not', async () => {
    const four = Array.from({ length: 10 }, (_x, i) => `8.8.4.${i}`);
    const six = (n: number) => Array.from({ length: n }, (_x, i) => `2606:4700::${i + 1}`);
    expect([await look(four, six(6)), await look(four, six(7))]).toEqual(['ok', 'address-too-many']);
  });

  it('a failed IPv6 lookup does not stop the run', async () => {
    for (const error of ['ESERVFAIL', 'ETIMEOUT', 'EREFUSED', 'ENODATA', 'ENOTFOUND', '']) {
      expect(await look([GOOD4], { error })).toBe('ok');
    }
  });

  it('a slow IPv6 lookup is cancelled at 5 seconds, and the run goes on', async () => {
    const { deps, log, timer } = fakes([GOOD4], 'never');
    const pending = lookUpSite(AUTHORISATION, deps);
    await settle();
    expect(log).toEqual(ASKED);
    timer.fire();
    expect(codeOf(await pending)).toBe('ok');
    expect(log).toEqual([...ASKED, 'timer stopped', 'cancel']);
  });

  it('a failed IPv4 lookup stops the run at once, without waiting for IPv6', async () => {
    for (const error of ['ESERVFAIL', 'ETIMEOUT', 'EREFUSED', 'ECANCELLED', '']) {
      expect(await look({ error }, [GOOD6])).toBe('lookup-failed');
      expect(await look({ error }, 'never')).toBe('lookup-failed');
    }
  });

  it('a slow IPv4 lookup is cancelled at 5 seconds, and a late answer changes nothing', async () => {
    let answer: (v: unknown) => void = () => {};
    const { deps, log, timer } = fakes([], [GOOD6], { resolve4: () => new Promise((done) => (answer = done)) });
    const pending = lookUpSite(AUTHORISATION, deps);
    await settle();
    timer.fire();
    const r = await pending;
    answer([GOOD4]);
    await settle();
    expect([codeOf(r), log]).toEqual(['lookup-timeout', [`AAAA ${HOST}`, 'timer stopped', 'cancel']]);
  });

  it('no IPv4 address: empty if there is nothing at all, IPv6-only if there is an IPv6 one', async () => {
    for (const none of [[], { error: 'ENODATA' }, { error: 'ENOTFOUND' }]) {
      expect([await look(none, []), await look(none, { error: 'ESERVFAIL' })]).toEqual([
        'lookup-empty',
        'lookup-empty',
      ]);
      expect(await look(none, [GOOD6])).toBe('address-ipv6-only');
    }
    // An IPv6 address in the IPv4 answer is never chosen.
    expect(await look([GOOD6], [])).toBe('address-ipv6-only');
  });

  it('an answer that is not a list of addresses is refused', async () => {
    const bad = async (value: unknown) =>
      codeOf(await lookUpSite(AUTHORISATION, fakes([], [], { resolve4: async () => value }).deps));
    for (const value of [undefined, null, {}, 5, HOST, [HOST], [null]])
      expect(await bad(value)).toBe('address-invalid');
    expect(await look([GOOD4], ['zqmarker'])).toBe('address-invalid');
  });

  it('a resolver or a cancel that throws gives a code, not an error', async () => {
    const boom = () => {
      throw new Error('zqmarker');
    };
    expect(codeOf(await lookUpSite(AUTHORISATION, fakes([], [], { resolve4: boom }).deps))).toBe('lookup-failed');
    const { deps } = fakes({ error: 'ESERVFAIL' }, 'never', { cancel: boom });
    expect(codeOf(await lookUpSite(AUTHORISATION, deps))).toBe('lookup-failed');
  });

  it('each refused Node setting stops it before anything is looked up, whatever its value', async () => {
    expect(REFUSED_SETTINGS).toEqual([
      'NODE_TLS_REJECT_UNAUTHORIZED',
      'NODE_EXTRA_CA_CERTS',
      'NODE_USE_ENV_PROXY',
      'NODE_OPTIONS',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
      'OPENSSL_CONF',
      'NODE_USE_SYSTEM_CA',
      'NODE_DEBUG',
    ]);
    const on = [
      ...REFUSED_SETTINGS.flatMap((name) => ['0', '1', ''].map((value) => ({ [name]: value }))),
      null,
      undefined,
    ];
    for (const settings of on) {
      const { deps, log } = fakes([GOOD4], [], { settings });
      expect([codeOf(await lookUpSite(AUTHORISATION, deps)), log]).toEqual(['node-setting', []]);
    }
    const { deps } = fakes([GOOD4], [], { settings: { PATH: '/usr/bin', NODE_ENV: 'test' } });
    expect(codeOf(await lookUpSite(AUTHORISATION, deps))).toBe('ok');
  });

  it('any startup flag, or a list of flags that cannot be read, stops it before anything is looked up', async () => {
    for (const startupFlags of [
      ['--use-env-proxy'],
      ['--use-system-ca'],
      ['--made-up'],
      [''],
      '',
      {},
      null,
      undefined,
    ]) {
      const { deps, log } = fakes([GOOD4], [], { startupFlags });
      expect([codeOf(await lookUpSite(AUTHORISATION, deps)), log]).toEqual(['node-setting', []]);
    }
  });

  it('unreadable own addresses stop it before anything is looked up', async () => {
    const { deps, log } = fakes([GOOD4], [], { ownAddresses: [] });
    expect([codeOf(await lookUpSite(AUTHORISATION, deps)), log]).toEqual(['own-addresses-unknown', []]);
  });
});

describe('it cannot be used to send', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('neither sender accepts what the lookup gives back', async () => {
    const urls: unknown[] = [];
    vi.stubGlobal('fetch', async (url: unknown) => {
      urls.push(url);
      return new Response('{}');
    });
    const r = await lookUpSite(AUTHORISATION, fakes([GOOD4], []).deps);
    if (!r.ok) throw new Error(r.code);
    const target = r.address as unknown as LocalTarget;
    const budget = new RequestBudget({ requestsPerRoute: 20, burst: 10 });
    const refused = { ok: false, code: 'target-not-loopback' };
    expect(await sendLocal(target, budget, '/a', '/a')).toEqual(refused);
    expect(await sendLocalJson(target, budget, '/a', '/a', {})).toEqual(refused);
    expect([urls, budget.sent()]).toEqual([[], 0]);
  });
  it('the source has no DNS, network, clock, environment or output, and imports one file', () => {
    const source = readFileSync(new URL('../src/site-target.ts', import.meta.url), 'utf8');
    expect(source.match(/^import .*$/gm)).toEqual([
      "import { SITE_SENTENCES, type SiteAuthorisation } from './site-authorisation.js';",
    ]);
    expect(
      /\bimport\s*\(|\brequire\s*\(|\bfetch\b|['"`]node:|process\.|console|Date\b|setTimeout|Socket|connect\(/.test(
        source,
      ),
    ).toBe(false);
    expect(source).toContain(
      "compared on 8 December 2026 with IANA's IPv4 and IPv6 special-purpose address registries",
    );
  });
  it('nothing else in the runner uses it yet', () => {
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'site-target.ts');
    expect(files.length > 0).toBe(true);
    const using = files.filter((f) => /site-target|lookUpSite/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(using).toEqual([]);
  });
});

describe('refusals', () => {
  it('every sentence passes the wording lint', () => {
    for (const text of Object.values(TARGET_SENTENCES)) expect(lintWording(text), text).toEqual([]);
  });
  it('a refusal is the code and its fixed sentence, with no address and no host', async () => {
    const refusals = [
      checkAddresses(['10.11.12.13'], OWN),
      checkSiteUrl('https://zqmarker.example.com/', AUTHORISATION),
      await lookUpSite(AUTHORISATION, fakes({ error: 'zqmarker' }, []).deps),
    ];
    expect(refusals).toEqual(
      (['address-private', 'target-host-mismatch', 'lookup-failed'] as const).map((code) => ({
        ok: false,
        code,
        sentence: TARGET_SENTENCES[code],
      })),
    );
  });
});
