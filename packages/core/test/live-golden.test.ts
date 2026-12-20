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
  { dir: 'html', ext: 'html' },
] as const;
const read = (dir: string, name: string, ext: string) =>
  readFileSync(fileURLToPath(new URL(`./golden/${dir}/${name}.${ext}`, import.meta.url)), 'utf8');
/** The five entities the HTML renderer writes, turned back into their characters (&amp; last). */
const decode = (s: string) =>
  s
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
/** How each format's file ends: the coverage line, last. */
const ENDING = {
  terminal: `${L.coverage}\n`,
  markdown: `${L.coverage}\n`,
  html: `<p>${L.coverage}</p>\n</body>\n</html>\n`,
} as const;
/** Every static text of every sub-check in the registry. */
const ALL_STATIC = checks.flatMap((e) =>
  e.status === 'active' || e.status === 'experimental'
    ? e.subChecks.flatMap((s) => Object.values(s.static ?? {}) as string[])
    : [],
);

describe('live golden files', () => {
  it('are the eight live cases, each in four formats', () => {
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
        const raw = read(f.dir, c.name, f.ext);
        // The HTML file is read with its entities decoded, so its words compare as the other formats' do.
        const text = f.dir === 'html' ? decode(raw) : raw;
        expect(text).toContain(L.fromLiveRun);
        expect(text).toContain(L.coverage);
        if (f.dir !== 'json') expect(text.endsWith(ENDING[f.dir])).toBe(true);
        for (const s of ALL_STATIC) expect(text.includes(s), s).toBe(false);
        expect(/0x[0-9a-fA-F]{8,}|[0-9a-fA-F]{32,}/.test(raw)).toBe(false);
        expect(/0x[0-9a-fA-F]{8,}|[0-9a-fA-F]{32,}/.test(text)).toBe(false);
      });
    }
  }
});
