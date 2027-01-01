// What a result may hold: the three wordings, sentences that belong to them, part IDs and counting numbers.
import { lintWording } from '@dabsproof/core';
import type { Outcome } from '@dabsproof/registry';
import { describe, expect, it } from 'vitest';
import { MAX_PLACES, PARTS, type PartFindings, type Place, toolResult } from '../src/result.js';
import { FILE_TEXT, fixedSentences, RESULT_TEXT, RESULT_WORDS, type ResultKind } from '../src/wording.js';
import { makeWords, printed, shows } from './helpers.js';

const WITHHELD = { overall: 'could not verify', parts: [], notApplicable: [], notes: [RESULT_TEXT.withheld] };
const UNREAD = FILE_TEXT['not-available'];

/** Findings for one part that are allowed for the outcome: could not verify has its reason, a problem has its place. */
const finding = (id: string, outcome: string): PartFindings => ({
  id,
  outcome: outcome as Outcome,
  reasons: outcome === 'could-not-verify' ? [UNREAD] : [],
  places: outcome === 'found-a-problem' ? [{ file: 1, line: 2 }] : [],
});
/** Findings for all six manifest parts, with the outcomes given and found no problem for the rest. */
const manifest = (...outcomes: string[]): PartFindings[] =>
  PARTS.manifest.map((id, i) => finding(id, outcomes[i] ?? 'found-no-problem'));
const code = (change: object = {}, outcome = 'found-a-problem'): PartFindings[] => [
  { ...finding(PARTS.code[0] ?? '', outcome), ...change },
];
/** A result for which one file was named, and read. */
const result = (kind: ResultKind, findings: PartFindings[]) => toolResult(kind, findings, 1, 1);

describe('the result wording', () => {
  it('allows only the three wordings, and withholds a result with any other outcome', () => {
    expect(Object.values(RESULT_WORDS)).toEqual([
      'found a problem',
      'found no problem in what was tried',
      'could not verify',
    ]);
    for (const [outcome, words] of Object.entries(RESULT_WORDS)) {
      const made = result('code', code({}, outcome));
      expect([made.overall, made.parts[0]?.result]).toEqual([words, words]);
    }
    for (const outcome of ['passed', 'found a problem', '', 'toString', '__proto__', null, undefined, 1]) {
      expect(result('code', code({ outcome })), String(outcome)).toEqual(WITHHELD);
    }
  });

  it('takes the overall result from the parts: a problem first, then could not verify', () => {
    const overall = (...o: string[]) => result('manifest', manifest(...o)).overall;
    expect(overall()).toBe('found no problem in what was tried');
    expect(overall('not-applicable')).toBe('found no problem in what was tried');
    expect(overall('could-not-verify')).toBe('could not verify');
    expect(overall('could-not-verify', 'found-a-problem')).toBe('found a problem');
  });

  it('lists a part that did not apply with no result, and gives could not verify if nothing applied', () => {
    const some = result('manifest', manifest('not-applicable'));
    expect(some.notApplicable).toEqual([{ id: PARTS.manifest[0], reasons: [] }]);
    expect(some.parts.map((p) => p.id)).toEqual(PARTS.manifest.slice(1));
    const none = result('manifest', manifest(...PARTS.manifest.map(() => 'not-applicable')));
    expect([none.overall, none.parts, none.notes[0]]).toEqual(['could not verify', [], RESULT_TEXT.nothingApplied]);
  });

  it('counts the parts of the manifest check that did not apply, in a note', () => {
    const LEAD = 'Parts of the manifest check that did not apply, so were not judged:';
    const counted = (n: number) =>
      result('manifest', manifest(...PARTS.manifest.slice(0, n).map(() => 'not-applicable'))).notes.filter((s) =>
        s.includes('did not apply'),
      );
    expect(counted(0)).toEqual([]);
    for (let n = 1; n <= 6; n++) expect(counted(n)).toEqual([`${LEAD} ${n} of 6.`]);
  });

  it('refuses a sentence that is not on the fixed list, and does not repeat it', () => {
    const marker = makeWords(4).join(' ');
    const fixed = UNREAD;
    expect(result('code', code({ reasons: [fixed] })).parts[0]?.reasons).toEqual([fixed]);
    const notFixed = [marker, `${fixed} ${marker}`, fixed.toLowerCase(), `${fixed} `, fixed.slice(0, -1), '', null, 7];
    for (const reason of notFixed) {
      for (const made of [
        result('code', code({ reasons: [fixed, reason] })),
        result('code', code({ reasons: [fixed, reason] }, 'could-not-verify')),
        result('code', code({ reasons: [reason] }, 'not-applicable')),
      ]) {
        expect(made).toEqual(WITHHELD);
        expect(shows(printed(made), marker)).toBe(false);
      }
    }
  });

  it('lets each outcome carry only the sentences that belong to it', () => {
    const files = Object.values(FILE_TEXT);
    const own: Record<string, string[]> = {
      'found-a-problem': files,
      'found-no-problem': [],
      'could-not-verify': files,
      'not-applicable': [],
    };
    for (const [outcome, sentences] of Object.entries(own)) {
      for (const sentence of fixedSentences()) {
        const made = result('code', code({ reasons: [sentence] }, outcome));
        const words = RESULT_WORDS[outcome as keyof typeof RESULT_WORDS];
        if (sentences.includes(sentence))
          expect(made.parts[0], sentence).toMatchObject({ result: words, reasons: [sentence] });
        else expect(made, `${outcome}: ${sentence}`).toEqual(WITHHELD);
      }
    }
  });

  it('refuses could not verify without a reason, found no problem with a place, and a problem without one', () => {
    expect(result('code', code({ reasons: [] }, 'could-not-verify'))).toEqual(WITHHELD);
    expect(result('code', code({ places: [] }))).toEqual(WITHHELD);
    expect(result('code', code({ places: [{ file: 1, line: 3 }] }, 'found-no-problem'))).toEqual(WITHHELD);
    const findings = manifest();
    findings[5] = { ...finding(PARTS.manifest[5] ?? '', 'could-not-verify'), reasons: [] };
    expect(result('manifest', findings)).toEqual(WITHHELD);
  });

  it('says so when nothing was read, and then allows only could not verify', () => {
    const all = PARTS.manifest.map(() => 'could-not-verify');
    const unread = { code: code({}, 'could-not-verify'), manifest: manifest(...all) };
    const said = {
      code: 'No source file was read, so this result covers nothing.',
      manifest: 'No manifest was read, so this result covers nothing.',
    };
    for (const kind of ['code', 'manifest'] as const) {
      for (const named of [0, 1, 2]) {
        const made = toolResult(kind, unread[kind], named, 0);
        expect([made.overall, made.notes]).toEqual(['could not verify', [said[kind]]]);
      }
      expect(toolResult(kind, unread[kind], 2, 2).notes.join(' ')).not.toContain(said[kind]);
    }
    for (const outcome of ['found-a-problem', 'found-no-problem', 'not-applicable']) {
      expect(toolResult('code', code({}, outcome), 1, 0), outcome).toEqual(WITHHELD);
    }
    for (const place of [{ file: 1 }, { file: 1, line: 2 }, { route: 1, of: 3 }]) {
      expect(toolResult('code', code({ places: [place] }, 'could-not-verify'), 1, 0)).toEqual(WITHHELD);
    }
    for (const count of [-1, 1.5, Number.NaN, '1', null, undefined, 1e9]) {
      expect(toolResult('code', code(), 1, count as number), String(count)).toEqual(WITHHELD);
      expect(toolResult('code', code(), count as number, 1), String(count)).toEqual(WITHHELD);
    }
  });

  it('refuses more files read than named, and found no problem when fewer were read than named', () => {
    for (const outcome of Object.keys(RESULT_WORDS)) {
      expect(toolResult('code', code({}, outcome), 1, 2), outcome).toEqual(WITHHELD);
      expect(toolResult('code', code({}, outcome), 2, 2).overall).toBe(
        RESULT_WORDS[outcome as keyof typeof RESULT_WORDS],
      );
    }
    expect(toolResult('code', code({}, 'found-no-problem'), 2, 1)).toEqual(WITHHELD);
    expect(toolResult('manifest', manifest('could-not-verify'), 2, 1)).toEqual(WITHHELD);
    expect(toolResult('code', code(), 2, 1).overall).toBe('found a problem');
    expect(toolResult('code', code({}, 'could-not-verify'), 2, 1).overall).toBe('could not verify');
  });

  it('refuses anything but counting numbers as a place, and drops a field it does not know', () => {
    const marker = makeWords(2).join('');
    const withPlace = (place: unknown) => result('code', code({ places: [place] }));
    for (const line of [marker, '2', 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e9, null, [2], {}]) {
      expect(withPlace({ file: 1, line }), String(line)).toEqual(WITHHELD);
    }
    for (const place of [{}, null, marker, { [marker]: 1 }]) expect(withPlace(place)).toEqual(WITHHELD);
    const extra = result('code', code({ places: [{ file: 1, line: 2, name: marker }], name: marker }));
    expect(extra.parts[0]?.places).toEqual([{ file: 1, line: 2 }]);
    expect(shows(printed(extra), marker)).toBe(false);
  });

  it('refuses a number above the total, a line with no file, and a total with no route', () => {
    const withPlace = (place: Place) =>
      toolResult(
        'manifest',
        manifest('found-a-problem').map((f, i) => (i ? f : { ...f, places: [place] })),
        2,
        2,
      );
    for (const place of [
      { route: 13, of: 12 },
      { route: 2, of: 1 },
      { line: 2 },
      { line: 2, route: 1, of: 3 },
      { file: 3 },
      { file: 3, line: 1 },
      { of: 12 },
      { file: 1, of: 12 },
    ]) {
      expect(withPlace(place), JSON.stringify(place)).toEqual(WITHHELD);
    }
    for (const place of [
      { route: 12, of: 12 },
      { route: 1, of: 12 },
      { route: 3 },
      { file: 2 },
      { file: 2, line: 14 },
    ]) {
      expect(withPlace(place).parts[0]?.places, JSON.stringify(place)).toEqual([place]);
    }
  });

  it('refuses a list with a gap in it', () => {
    const withGap = (...items: unknown[]) => {
      const list = [...items, ...items];
      delete list[0];
      return list;
    };
    expect(result('code', code({ reasons: withGap(UNREAD) }))).toEqual(WITHHELD);
    expect(result('code', code({ reasons: withGap(UNREAD) }, 'could-not-verify'))).toEqual(WITHHELD);
    expect(result('code', code({ places: withGap({ file: 1, line: 2 }) }))).toEqual(WITHHELD);
    const findings = manifest();
    delete findings[2];
    expect(result('manifest', findings)).toEqual(WITHHELD);
  });

  it('refuses an unknown part or kind, and a result that leaves out, repeats or reorders a part', () => {
    const six = manifest();
    const wrong = [six.slice(1), [...six, ...six.slice(0, 1)], [...six].reverse(), [], code()];
    for (const findings of wrong) expect(result('manifest', findings)).toEqual(WITHHELD);
    expect(result('code', code({ id: 'X402-06' }))).toEqual(WITHHELD);
    expect(result('other' as 'code', code())).toEqual(WITHHELD);
    expect(result('code', null as unknown as PartFindings[])).toEqual(WITHHELD);
  });

  it('lists at most 50 places, then a count', () => {
    const places: Place[] = Array.from({ length: MAX_PLACES + 3 }, (_, i) => ({ route: i + 1, of: 60 }));
    const part = result('code', code({ places })).parts[0];
    expect([part?.places.length, part?.morePlaces]).toEqual([50, 3]);
  });

  it('says what it covers on every result, and that a manifest was not compared with code or a service', () => {
    for (const outcome of Object.keys(RESULT_WORDS)) {
      const notes = result('code', code({}, outcome)).notes;
      expect(notes.join(' ')).toContain('covers only the source files named');
      const manifestNotes = result('manifest', manifest(outcome)).notes;
      expect(manifestNotes.join(' ')).toContain('covers only the manifest given');
      expect(manifestNotes).toContain('The manifest was not compared with your code or your running service.');
    }
  });

  it('has only sentences that pass the wording lint', () => {
    expect(fixedSentences().length).toBeGreaterThan(10);
    for (const text of [...fixedSentences(), ...Object.values(RESULT_WORDS)])
      expect(lintWording(text), text).toEqual([]);
  });
});
