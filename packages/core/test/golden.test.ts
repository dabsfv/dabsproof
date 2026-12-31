// Golden-file tests: every report case, static, live, log and code, in every format, must equal its file under
// test/golden exactly. Files are written only when UPDATE_GOLDEN=1 is set, and never in CI.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderHtml, renderJson, renderMarkdown, renderTerminal } from '../src/index.js';
import { CASES, CODE_CASES, LIVE_CASES, LOG_CASES, withoutName } from './golden-cases.js';

const FORMATS = [
  { dir: 'terminal', ext: 'txt', render: renderTerminal },
  { dir: 'markdown', ext: 'md', render: renderMarkdown },
  { dir: 'json', ext: 'json', render: renderJson },
  { dir: 'html', ext: 'html', render: renderHtml },
] as const;

const UPDATE = process.env.UPDATE_GOLDEN === '1';
const IN_CI = Boolean(process.env.CI);
if (UPDATE && IN_CI) throw new Error('UPDATE_GOLDEN is refused in CI: golden files are never written there.');

const goldenPath = (dir: string, name: string, ext: string) =>
  fileURLToPath(new URL(`./golden/${dir}/${name}.${ext}`, import.meta.url));

describe('golden files', () => {
  for (const f of FORMATS) {
    // The static cases, then the live ones (golden/<format>/live-*) the log ones (logs-*) and the code ones (code-*).
    for (const c of [...CASES, ...LIVE_CASES, ...LOG_CASES, ...CODE_CASES]) {
      it(`${f.dir}/${c.name}.${f.ext}`, () => {
        const actual = withoutName(f.render(c.doc()));
        const path = goldenPath(f.dir, c.name, f.ext);
        if (UPDATE) {
          mkdirSync(fileURLToPath(new URL(`./golden/${f.dir}/`, import.meta.url)), { recursive: true });
          writeFileSync(path, actual);
        }
        expect(existsSync(path), `missing golden file ${f.dir}/${c.name}.${f.ext}`).toBe(true);
        expect(actual).toBe(readFileSync(path, 'utf8'));
      });
    }
  }
});
