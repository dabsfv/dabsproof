// Every sentence this package may return, and the three ways a result may read. Anything else is refused before it
// leaves, so text from a seller's files, names or arguments cannot reach the AI app through a result.
import {
  CODE_PROBLEM_TEXT,
  CODE_REPORT_TEXT,
  MANIFEST_TEXT,
  REPORT_TEXT,
  STATIC_IMPLEMENTATIONS,
} from '@dabsproof/core';
import type { Outcome } from '@dabsproof/registry';
import type { ArgumentProblem } from './arguments.js';
import type { FileProblem, FolderProblem } from './folder.js';

/** The only three ways a result reads. */
export const RESULT_WORDS = Object.freeze({
  'found-a-problem': 'found a problem',
  'found-no-problem': 'found no problem in what was tried',
  'could-not-verify': 'could not verify',
} as const);
export type ResultWords = (typeof RESULT_WORDS)[keyof typeof RESULT_WORDS];

export const RESULT_TEXT = Object.freeze({
  manifestNotCompared: 'The manifest was not compared with your code or your running service.',
  nothingApplied: 'None of the checks applied to what was given, so nothing was judged.',
  withheld: 'This result was withheld, because it held something that a result may not hold, or left something out.',
});

/** One sentence for each reason the arguments are refused. None of them repeats an argument. */
export const ARGUMENT_TEXT: Readonly<Record<ArgumentProblem, string>> = Object.freeze({
  'secret-shape':
    'Part of the request has the shape of a key, a recovery phrase or a signed payment, so the request was refused and nothing was read. It is not repeated or kept here, but it is already in your chat. If it is real, treat it as exposed.',
  'bad-form': 'The request was not in the expected form, so nothing was read.',
});

/** One sentence for each reason a folder is refused. */
export const FOLDER_TEXT: Readonly<Record<FolderProblem, string>> = Object.freeze({
  'folder-unusable': 'The chosen folder could not be used. Choose a folder that exists, by its full path.',
  'folder-too-wide':
    'Your home folder, and every folder above it, is refused. Choose a folder that holds only the project you want to check.',
  'folder-protected':
    'This folder is refused, because it belongs to the computer, it is beside your home folder, or a name in its path suggests keys, wallets or other private values. Choose a folder that holds only the project you want to check.',
});

/** One sentence for each reason a file is refused. A missing file and one outside the folder share a sentence. */
export const FILE_TEXT: Readonly<Record<FileProblem, string>> = Object.freeze({
  'not-available':
    'This file cannot be read. Name a file that exists inside the chosen folder, without ".." in its path.',
  'env-refused': MANIFEST_TEXT.envRefused,
  'key-refused': CODE_PROBLEM_TEXT['key-refused'],
  'private-refused':
    'This file is not read, because its name, or the name of a folder it is in, suggests keys, wallets or other private values.',
  'linked-refused':
    'This file is not read, because it has more than one name on the disk (a hard link). Name a copy of it instead.',
  'ending-refused':
    'Files with this ending are not read. A manifest ends in .json. Source code ends in .js, .mjs, .cjs, .jsx, .ts, .mts, .cts or .tsx.',
});

/** What each kind of result covers. These go with every result of that kind for which something was read. */
export const COVERAGE = Object.freeze({
  code: Object.freeze([CODE_REPORT_TEXT.coverage]),
  manifest: Object.freeze([REPORT_TEXT.coverage, RESULT_TEXT.manifestNotCompared]),
});
export type ResultKind = keyof typeof COVERAGE;

/** What is said in place of the coverage when nothing was read. */
export const NOTHING_READ: Readonly<Record<ResultKind, string>> = Object.freeze({
  code: 'No source file was read, so this result covers nothing.',
  manifest: 'No manifest was read, so this result covers nothing.',
});

/** How many parts of the manifest check did not apply: one fixed sentence for each count, from 1 to all of them. */
export const NOT_APPLIED_COUNTS: readonly string[] = Object.freeze(
  STATIC_IMPLEMENTATIONS.map(
    (_, i, all) => `Parts of the manifest check that did not apply, so were not judged: ${i + 1} of ${all.length}.`,
  ),
);

/**
 * The sentences that each outcome may give as its reasons. A file that was not read can stand beside a problem found in
 * another one, but never beside found no problem. The tools will add each check's own sentences here.
 */
const REASONS: Readonly<Record<Outcome, ReadonlySet<unknown>>> = Object.freeze({
  'found-a-problem': new Set(Object.values(FILE_TEXT)),
  'found-no-problem': new Set(),
  'could-not-verify': new Set(Object.values(FILE_TEXT)),
  'not-applicable': new Set(),
});

const FIXED: ReadonlySet<unknown> = new Set([
  ...Object.values(RESULT_TEXT),
  ...Object.values(ARGUMENT_TEXT),
  ...Object.values(FOLDER_TEXT),
  ...Object.values(FILE_TEXT),
  ...Object.values(COVERAGE).flat(),
  ...Object.values(NOTHING_READ),
  ...NOT_APPLIED_COUNTS,
]);

/** The fixed list, for the tests that read every sentence. */
export const fixedSentences = (): string[] => [...FIXED].map(String);

/** True only for a whole sentence on the fixed list, letter for letter. */
export const isFixedSentence = (text: unknown): text is string => FIXED.has(text);

/** True only for a whole sentence that this outcome may give as a reason, letter for letter. */
export const isReasonFor = (outcome: Outcome, text: unknown): text is string => REASONS[outcome].has(text);
