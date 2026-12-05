// The live golden files, read from disk: each says it is from a live run and ends with the coverage
// line, and none holds a static sentence from the registry, a digest, an address or a key-like value.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checks } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { LIVE_REPORT_TEXT as L } from '../src/report/text.js';
import { LIVE_CASES } from './golden-cases.js';

const FORMATS = [
  { dir: 'terminal', ext: 'txt' },
  { dir: 'markdown', ext: 'md' },
  { dir: 'json', ext: 'json' },
] as const;
const read = (dir: string, name: string, ext: string) =>
  readFileSync(fileURLToPath(new URL(`./golden/${dir}/${name}.${ext}`, import.meta.url)), 'utf8');
/** Every static text of every sub-check in the registry. */
const ALL_STATIC = checks.flatMap((e) =>
  e.status === 'active' || e.status === 'experimental'
    ? e.subChecks.flatMap((s) => Object.values(s.static ?? {}) as string[])
    : [],
);

describe('live golden files', () => {
  it('are the eight live cases, each in three formats', () => {
    expect(LIVE_CASES.map((c) => c.name)).toEqual([
      'live-all-clear',
      'live-balance-race-problem',
      'live-cache-problem',
      'live-could-not-verify',
      'live-input-invalid',
      'live-empty',
      'live-mixed',
      'live-with-count',
    ]);
    expect(ALL_STATIC.length > 0).toBe(true);
  });

  for (const c of LIVE_CASES) {
    for (const f of FORMATS) {
      it(`${f.dir}/${c.name}.${f.ext}: from a live run, the coverage line, no static text, digest, address or key`, () => {
        const text = read(f.dir, c.name, f.ext);
        expect(text).toContain(L.fromLiveRun);
        expect(text).toContain(L.coverage);
        if (f.dir !== 'json') expect(text.endsWith(`${L.coverage}\n`)).toBe(true);
        for (const s of ALL_STATIC) expect(text.includes(s), s).toBe(false);
        expect(/0x[0-9a-fA-F]{8,}|[0-9a-fA-F]{32,}/.test(text)).toBe(false);
      });
    }
  }
});
