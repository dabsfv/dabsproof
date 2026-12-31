// Turns the text of one JavaScript or TypeScript file into a syntax tree. This is the only file that names the
// parser. The text is read, never run or imported. Every failure is one fixed code, because a parser's message
// can quote the text.
import { stripTypeScriptTypes } from 'node:module';
import { type AnyNode, type Options, parse } from 'acorn';

export type { AnyNode, ArrowFunctionExpression, FunctionDeclaration, FunctionExpression } from 'acorn';

/** The largest source file read: 1 MB. A larger one could need more memory than there is. */
export const MAX_SOURCE_BYTES = 1024 * 1024;

/**
 * The deepest nesting of brackets given to Node's type stripper, the most words and signs in a row with nothing to
 * end them, and the most elses in one file. Far more of any of these breaks it for later files.
 */
const MAX_TYPED_NESTING = 400;
const MAX_TYPED_RUN = 1500;
const MAX_ELSES = 1500;

export type ParsedSource = { ok: true; program: AnyNode; lineOf: (at: number) => number } | { ok: false };

/** How deep the brackets go, counting those in strings and comments too. */
function nesting(text: string): number {
  let depth = 0;
  let deepest = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') deepest = Math.max(deepest, ++depth);
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
  }
  return deepest;
}

/** True when one long chain, such as a sum, a run of choices or a deep type, may be nested too deeply. */
function hasLongRun(text: string): boolean {
  // Short texts in quotes are taken out first, because an encoded one can hold many signs.
  const plain = text.replace(/'[^'\\\n]*'|"[^"\\\n]*"/g, '0');
  let run = 0;
  let elses = 0;
  for (const [part] of plain.matchAll(/[;,{}]|[\w$]+|[^\s\w$;,{}]/g)) {
    if (part === ';' || part === ',' || part === '{' || part === '}') run = 0;
    else if (++run > MAX_TYPED_RUN) return true;
    if (part === 'else' && ++elses > MAX_ELSES) return true;
  }
  return false;
}

/** Runs the type stripper without the warning Node prints the first time it is used. Other warnings still show. */
function quietly<T>(run: () => T): T {
  const emit = process.emitWarning;
  process.emitWarning = ((...args: unknown[]) => {
    const [message, type] = args;
    if (type === 'ExperimentalWarning' && String(message).startsWith('stripTypeScriptTypes')) return;
    Reflect.apply(emit, process, args);
  }) as typeof process.emitWarning;
  try {
    return run();
  } finally {
    process.emitWarning = emit;
  }
}

/** The text with its types replaced by spaces, so that every line keeps its number; null if that cannot be done. */
function withoutTypes(text: string): string | null {
  if (nesting(text) > MAX_TYPED_NESTING || hasLongRun(text)) return null;
  const plain = quietly(() => stripTypeScriptTypes(text, { mode: 'strip' }));
  return plain.split('\n').length === text.split('\n').length ? plain : null;
}

/** The line number, from 1, of a place in the text. */
function lineFinder(text: string): (at: number) => number {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (at) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= at) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

/** Parses the text. The file's name only says whether it holds types and which kind of module it is. */
export function parseSource(source: string, name: string): ParsedSource {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const ending = /\.([cm]?)([jt])sx?$/i.exec(name);
  const kinds: NonNullable<Options['sourceType']>[] =
    ending?.[1]?.toLowerCase() === 'm'
      ? ['module']
      : ending?.[1]?.toLowerCase() === 'c'
        ? ['commonjs']
        : ['module', 'commonjs'];
  let plain: string | null;
  try {
    plain = ending?.[2]?.toLowerCase() === 't' ? withoutTypes(text) : text;
  } catch {
    return { ok: false };
  }
  if (plain === null) return { ok: false };
  for (const sourceType of kinds) {
    try {
      // A file nested too deeply for the parser ends here too, as an error that is caught.
      const program = parse(plain, { ecmaVersion: 'latest', sourceType });
      return { ok: true, program, lineOf: lineFinder(plain) };
    } catch {
      // Tried as the next kind of module, if there is one.
    }
  }
  return { ok: false };
}
