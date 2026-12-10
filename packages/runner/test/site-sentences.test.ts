// Every sentence an outside run can show: each passes the wording lint, and none says "passed", because a
// good result covers only what was tried. A new list named ..._SENTENCES in a site file is picked up here
// by itself.
import { readdirSync } from 'node:fs';
import { lintWording } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, with no types
import { SIGN_TEXT } from '../scripts/site-sign.mjs';
import { PROOF_CODES, proofRefusal } from '../src/site-proof.js';

const textsIn = (list: unknown): string[] => Object.values(list as Record<string, string>);

async function outsideSentences(): Promise<Map<string, string[]>> {
  const lists = new Map<string, string[]>([
    ['proof', PROOF_CODES.map((code) => proofRefusal(code).sentence)],
    ['site-sign', textsIn(SIGN_TEXT)],
  ]);
  const names = readdirSync(new URL('../src/', import.meta.url)).filter(
    // The commands' entries run when they are loaded. Neither has a sentence of its own.
    (f) => /^site-.*\.ts$/.test(f) && f !== 'site-cli-main.ts' && f !== 'site-check-cli-main.ts',
  );
  for (const name of names) {
    const file: Record<string, unknown> = await import(`../src/${name.replace('.ts', '')}.ts`);
    for (const [key, value] of Object.entries(file)) if (key.endsWith('SENTENCES')) lists.set(key, textsIn(value));
  }
  return lists;
}
const saysPassed = (text: string) => /\bpass(?:ed|es)?\b/i.test(text);

describe('every outside sentence', () => {
  it('is found, list by list', async () => {
    expect([...(await outsideSentences()).keys()].sort()).toEqual([
      'BUNDLE_SENTENCES',
      'CLI_SENTENCES',
      'GATE_SENTENCES',
      'PAID_CLI_SENTENCES',
      'PLAN_SENTENCES',
      'POLICY_SENTENCES',
      'PREFLIGHT_SENTENCES',
      'SIGNATURE_SENTENCES',
      'SITE_SENTENCES',
      'STATEMENT_SENTENCES',
      'TARGET_SENTENCES',
      'proof',
      'site-sign',
    ]);
  });
  it('passes the wording lint', async () => {
    for (const text of [...(await outsideSentences()).values()].flat()) expect(lintWording(text), text).toEqual([]);
  });
  it('never says "passed"', async () => {
    expect([...(await outsideSentences()).values()].flat().filter(saysPassed)).toEqual([]);
    // The search does find it.
    expect(['X402-03 passed.', 'Passed', 'This passes.', 'It took a password.'].map(saysPassed)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});
