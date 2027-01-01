// The one way a check's result is made. It is built anew from checked pieces: part IDs, the three wordings, fixed
// sentences and plain counting numbers. If any piece is something else, the whole result is withheld.
import { STATIC_IMPLEMENTATIONS } from '@dabsproof/core';
import type { Outcome } from '@dabsproof/registry';
import {
  COVERAGE,
  isFixedSentence,
  isReasonFor,
  NOT_APPLIED_COUNTS,
  NOTHING_READ,
  RESULT_TEXT,
  RESULT_WORDS,
  type ResultKind,
  type ResultWords,
} from './wording.js';

/** Where something is, in numbers only, each counted from 1: file 2, line 14, or route 3 of 12. A line needs its file. */
export interface Place {
  file?: number;
  line?: number;
  route?: number;
  of?: number;
}
const PLACE_FIELDS = ['file', 'line', 'route', 'of'] as const;

/** What a check found for one of its parts. */
export interface PartFindings {
  id: string;
  outcome: Outcome;
  reasons: readonly string[];
  places: readonly Place[];
}

export interface ResultPart {
  id: string;
  result: ResultWords;
  reasons: string[];
  places: Place[];
  /** How many more places there are than the ones listed. */
  morePlaces: number;
}
export interface ToolResult {
  overall: ResultWords;
  parts: ResultPart[];
  /** Parts that did not apply. They carry no result. */
  notApplicable: { id: string; reasons: string[] }[];
  notes: string[];
}

/** At most this many places are listed for a part, then only a count. */
export const MAX_PLACES = 50;
/** Larger than any line, file or route number these checks can give. */
const MAX_NUMBER = 99_999_999;

/** The parts of each kind of result. A result names every one of them, so none can be left out unsaid. */
export const PARTS: Readonly<Record<ResultKind, readonly string[]>> = Object.freeze({
  code: Object.freeze(['X402-06.facilitator-config-source']),
  manifest: Object.freeze(STATIC_IMPLEMENTATIONS.map((s) => s.subCheckId)),
});

class Refused extends Error {}

const isCount = (n: unknown): boolean => Number.isInteger(n) && Number(n) >= 0 && Number(n) <= MAX_NUMBER;

function checkedPlace(place: Place, filesNamed: number): Place {
  const kept: Place = {};
  for (const field of PLACE_FIELDS) {
    const n: unknown = place[field];
    if (n === undefined) continue;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_NUMBER) throw new Refused();
    kept[field] = n;
  }
  if (Object.keys(kept).length === 0) throw new Refused();
  if (kept.line !== undefined && kept.file === undefined) throw new Refused();
  if (kept.file !== undefined && kept.file > filesNamed) throw new Refused();
  if (kept.of !== undefined && (kept.route === undefined || kept.route > kept.of)) throw new Refused();
  return kept;
}

/** The reasons, if this outcome may give every one of them. Copied first, so that a gap in the list is looked at too. */
function checkedReasons(outcome: Outcome, reasons: readonly string[]): string[] {
  const copy = [...reasons];
  if (!copy.every((reason) => isReasonFor(outcome, reason))) throw new Refused();
  if (outcome === 'could-not-verify' && copy.length === 0) throw new Refused();
  return copy;
}

function overallOf(parts: readonly ResultPart[]): ResultWords {
  const has = (words: ResultWords) => parts.some((p) => p.result === words);
  if (has(RESULT_WORDS['found-a-problem'])) return RESULT_WORDS['found-a-problem'];
  if (parts.length === 0 || has(RESULT_WORDS['could-not-verify'])) return RESULT_WORDS['could-not-verify'];
  return RESULT_WORDS['found-no-problem'];
}

/** What the result covers, what did not apply, and how much of it was read. */
function notesFor(kind: ResultKind, judged: number, notApplied: number, filesRead: number): string[] {
  const notes: (string | undefined)[] = [];
  if (judged === 0) notes.push(RESULT_TEXT.nothingApplied);
  if (kind === 'manifest' && notApplied > 0) notes.push(NOT_APPLIED_COUNTS[notApplied - 1]);
  notes.push(...(filesRead === 0 ? [NOTHING_READ[kind]] : COVERAGE[kind]));
  if (!notes.every(isFixedSentence)) throw new Refused();
  return notes;
}

function build(kind: ResultKind, findings: readonly PartFindings[], filesNamed: number, filesRead: number): ToolResult {
  const expected = PARTS[kind];
  if (findings.length !== expected.length) throw new Refused();
  if (!isCount(filesNamed) || !isCount(filesRead) || filesRead > filesNamed) throw new Refused();
  const parts: ResultPart[] = [];
  const notApplicable: ToolResult['notApplicable'] = [];
  for (const [i, id] of expected.entries()) {
    const found = findings[i];
    if (found?.id !== id) throw new Refused();
    const { outcome } = found;
    if (outcome !== 'not-applicable' && !Object.hasOwn(RESULT_WORDS, outcome)) throw new Refused();
    // With nothing read, nothing can be said but could not verify.
    if (filesRead === 0 && outcome !== 'could-not-verify') throw new Refused();
    if (filesRead < filesNamed && outcome === 'found-no-problem') throw new Refused();
    const reasons = checkedReasons(outcome, found.reasons);
    if (outcome === 'not-applicable') {
      notApplicable.push({ id, reasons });
      continue;
    }
    const places = [...found.places].map((place) => checkedPlace(place, filesNamed));
    if ((outcome === 'found-no-problem' || filesRead === 0) && places.length > 0) throw new Refused();
    if (outcome === 'found-a-problem' && places.length === 0) throw new Refused();
    parts.push({
      id,
      result: RESULT_WORDS[outcome],
      reasons,
      places: places.slice(0, MAX_PLACES),
      morePlaces: Math.max(0, places.length - MAX_PLACES),
    });
  }
  const notes = notesFor(kind, parts.length, notApplicable.length, filesRead);
  return { overall: overallOf(parts), parts, notApplicable, notes };
}

/**
 * Makes a result, or a fixed could not verify if any piece is not allowed. It never throws, and never says which.
 * filesNamed is how many files the result is about, and filesRead is how many of them were read. The caller must say
 * both, even when it is none.
 */
export function toolResult(
  kind: ResultKind,
  findings: readonly PartFindings[],
  filesNamed: number,
  filesRead: number,
): ToolResult {
  try {
    return build(kind, findings, filesNamed, filesRead);
  } catch {
    return {
      overall: RESULT_WORDS['could-not-verify'],
      parts: [],
      notApplicable: [],
      notes: [RESULT_TEXT.withheld],
    };
  }
}
