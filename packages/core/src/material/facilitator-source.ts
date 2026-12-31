// Finds where a facilitator address is used in one file's syntax tree, and follows it back inside that file.
// It touches no file, runs nothing and prints nothing. It returns line numbers and fixed codes only.
//
// Two places are recognised: "new HTTPFacilitatorClient(...)", the client in the published x402 core package, and
// a fetch to an address that ends in /verify or /settle. Every value that may reach such a place is followed: the
// request, an environment setting, fixed text, or anything else, which is "unknown" and never reads as clear.
//
// The request is recognised by position: the first parameter of a function given to a route or server call, or
// exported under a framework's name for a handler. It is also recognised by name, more narrowly: a parameter
// called req or request in any other function. Only the parts listed below count as the sender's.
//
// The published resource server is looked at too, because it makes a client of its own when it is given none.
//
// Code is untrusted: the work is counted and capped, and a file that needs more is reported as incomplete.
import type { AnyNode, ArrowFunctionExpression, FunctionDeclaration, FunctionExpression } from './parse-source.js';

export const SOURCE_PROBLEMS = [
  'no-url',
  'no-client',
  'request-tested',
  'request-picks',
  'not-followed',
  'client-not-followed',
  'fetch-not-followed',
  'address-not-followed',
] as const;
/** Why one place could not be judged. */
export type SourceProblem = (typeof SOURCE_PROBLEMS)[number];

export interface SourceFindings {
  /** How many places a facilitator address is used. */
  places: number;
  /** Lines where the address may come from the request. */
  fromRequest: number[];
  /** Lines where the client's address comes from an environment setting that could be empty. */
  emptySetting: number[];
  unclear: { problem: SourceProblem; line: number }[];
  /** True when the work cap was reached or the file is nested too deeply, so part of it was not looked at. */
  incomplete: boolean;
}

/** The most work done on one file: nodes visited, names looked up and values followed. */
export const MAX_WORK = 3_000_000;
/** How far one value is followed, and how many parts of an object deep. */
const MAX_DEPTH = 100;
const MAX_PATH = 12;
/** How many possible texts of one address are kept, and how much of the end of each. */
const MAX_TEXTS = 16;
const MAX_TEXT = 300;

const CLIENT = 'HTTPFacilitatorClient';
/** Makes a client with its own built-in address when it is given no client, or an empty list. */
const SERVER = 'x402ResourceServer';
type Published = typeof CLIENT | typeof SERVER;
const PUBLISHED = /^@x402\//;
const PROCESS = /^(?:node:)?process$/;

// What a value may be. Several can be true at once, because code can choose between values.
const FIXED = 1;
const SETTING = 2;
/** Empty, or not given at all. */
const EMPTY = 4;
const REQUEST = 8;
/** Chosen by something in the request, though not made from it. */
const PICKED = 16;
const UNKNOWN = 32;
/** From the request, but used only after a test against values that are not the request's. */
const TESTED = 64;
const SENDER = REQUEST | TESTED;

/** Stands for the part of a text that is not fixed. */
const GAP = '\0';
/** The same, for a part that comes from the request. */
const SENT = '\uE000';
/** In a path, stands for calling what the path has reached. */
const CALL = '()';
/** In a path, stands for each item in turn, as in a for...of loop. */
const EACH = '\0each';
const ENDS_AS_FACILITATOR = /(?:^|[/\0\uE000])(?:verify|settle)\/?(?:[?#][\s\S]*)?$/;
/** An address whose host is written in the code, whatever comes after it. */
const FIXED_HOST = /^https?:\/\/[^/\0\uE000?#]+[/?#]/i;
/** An address whose host is complete before anything from the request is added to it. */
const OWN_HOST = /^(?:https?:\/\/[^/\\?#@\uE000]+[/?#]|\0(?:\/(?!\/)|[?#]))/i;
/** An address that takes no notice of the base it is given. */
const WHOLE_ADDRESS = /^(?:[\0\uE000\\]|\/\/|[a-z][a-z0-9+.-]*:)/i;

interface Value {
  bits: number;
  texts: readonly string[];
}
/** The parts taken from a value, in order: a name, null when it is not fixed, or CALL. */
type Path = readonly (string | null)[];
type Fn = FunctionDeclaration | FunctionExpression | ArrowFunctionExpression;

type Source = {
  /** The assignment this value comes from, when it is not the declaration. */
  at?: AnyNode;
} & (
  | { kind: 'expression'; node: AnyNode; path: Path; joined?: boolean }
  | { kind: 'parameter'; fn: Fn; index: number; path: Path }
  | { kind: 'import'; from: string; name: string; path: Path }
  | { kind: 'each'; node: AnyNode; path: Path }
  | { kind: 'function'; fn: Fn }
  | { kind: 'none' }
  | { kind: 'other' }
);
interface Binding {
  id: number;
  name: string;
  scope: Scope;
  sources: Source[];
  refs: AnyNode[];
}
interface Scope {
  node: AnyNode;
  up: Scope | null;
  /** True where var declarations stop. */
  whole: boolean;
  names: Map<string, Binding>;
}
/** What a function's first parameter is: a request, or an object that holds one. */
type RequestKind = 'request' | 'context' | 'event' | 'data' | 'named' | 'route';
interface Role {
  index: number;
  kind: 'request' | 'context' | 'event' | 'data';
  /** True when the next parameter holds the parts of the path, as in a Next.js route. */
  route: boolean;
}

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '));
const REQUEST_NAMES = words('req request');
const CONTEXT_NAMES = words('req request ctx c context');
/** Parts of a request that its sender controls. Others, such as app, user or session, are unknown. */
const REQUEST_PARTS = words(
  'query body headers url originalUrl params cookies signedCookies path pathname hostname host nextUrl rawBody rawHeaders subdomains protocol method ip ips querystring search href origin header get param json text formData blob arrayBuffer bytes parseBody queries valid file files',
);
/** The same for an object that may be a request or may hold one, where a call may be about the reply. */
const CONTEXT_PARTS = words(
  'query headers header url originalUrl params cookies path hostname host nextUrl method protocol ip querystring search href origin',
);
const EVENT_PARTS = words(
  'queryStringParameters multiValueQueryStringParameters body headers multiValueHeaders pathParameters path rawPath rawQueryString rawQuery rawUrl cookies',
);
/** The parts that count when only the parameter's name says that it is a request. */
const NAMED_PARTS = words('query body headers cookies nextUrl originalUrl header json formData');
const PARTS = {
  request: REQUEST_PARTS,
  context: CONTEXT_PARTS,
  event: EVENT_PARTS,
  data: words('params'),
  named: NAMED_PARTS,
  route: words('params'),
} as const;

const ROUTE_CALLS = words('get post put patch delete del head options all');
const EXPORTED_HANDLERS = words('GET POST PUT PATCH DELETE HEAD OPTIONS');
/** Exports handed an object that holds the request, under its own name, and the parts of the path. */
const DATA_HANDLERS = words('loader action');
/** First names that say a callback is given a reply or settings, as in api.get('/config', (config) => ...). */
const REPLY_NAMES: ReadonlySet<string> = new Set([
  'res',
  'response',
  'reply',
  'data',
  'result',
  'body',
  'config',
  'cfg',
  'options',
  'settings',
  'err',
  'error',
]);
/** Exports that are handlers only when the parameter is named like a request. */
const MAYBE_HANDLERS = words('default handler middleware proxy');
const HOOKS = words('handler preHandler onRequest preValidation preParsing');
/** Calls on a text that give a text made from it and from their arguments. */
const TEXT_CALLS = words(
  'trim trimStart trimEnd toString valueOf toLowerCase toUpperCase replace replaceAll slice substring split concat at normalize padEnd padStart join',
);
const KEEPS_TEXT = words('trim trimStart trimEnd toString valueOf href');
const URL_PARTS = words('href origin host hostname protocol pathname port search');
const PASSES_ON = words('String encodeURI encodeURIComponent decodeURI decodeURIComponent');
/** Calls on an object or list that do not change it. */
const READS = words('includes indexOf find filter map some every join slice at forEach keys values entries has get');
/** Those that hand none of the items on, so that no item can be changed through them. */
const LOOKS = words('includes indexOf has join keys toString');
const GLOBAL_OBJECTS = words('globalThis global window self');
/** Calls that look a value up in a list, a set or a table. */
const LOOKUPS = words('includes indexOf lastIndexOf has get some every find findIndex filter hasOwnProperty');
/** Built-in objects and functions whose answer about a value says nothing about which value it is. */
const TELLS_LITTLE = words(
  'Array Number URL Math JSON String Boolean BigInt Date RegExp Object console isNaN parseInt',
);
/** Names of calls that stop when what they are given is not right. */
const GUARD_NAME = /assert|invariant|ensure|requir|allow|check|valid|verify|guard/i;
/** Names of calls after which nothing more is run. */
const STOP_NAME = /^(?:throw|exit|fail|abort|assert)$/;
/** Names of calls that only make a note of something. */
const NOTES_NAME = /^(?:log|debug|info|warn|trace|print|track|record|report|count)/i;
/** The parts of a URL that say where it leads. */
const URL_PLACES = words('href origin host hostname toString');

// What an expression may give, when a client is looked for. Several can be true at once.
/** A client made in this file. */
const MADE = 1;
/** The same, reached through an object or a list. */
const KEPT = 2;
/** Nothing at all. */
const MISSING = 4;
/** Something that is plainly no client. */
const OTHER = 8;
const UNSEEN = 16;

const value = (bits: number, ...texts: string[]): Value => ({
  bits,
  texts: texts.length ? texts : [bits & SENDER ? SENT : GAP],
});
/** The same value with nothing known of its text. */
const loose = ({ bits }: Value): Value => value(bits);
const NOTHING: Value = { bits: 0, texts: [] };
const unknown = value(UNKNOWN);
const isNode = (v: unknown): v is AnyNode =>
  typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';
const isFn = (n: AnyNode): n is Fn =>
  n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';

function childrenOf(node: AnyNode): AnyNode[] {
  const out: AnyNode[] = [];
  for (const v of Object.values(node)) {
    for (const item of Array.isArray(v) ? v : [v]) if (isNode(item)) out.push(item);
  }
  return out;
}

const few = (texts: string[]): string[] => {
  const all = [...new Set(texts)];
  return all.length > MAX_TEXTS ? [all.some((t) => t.includes(SENT)) ? SENT : GAP] : all;
};
const anyOf = (values: readonly Value[]): Value => ({
  bits: values.reduce((bits, v) => bits | v.bits, 0),
  texts: few(values.flatMap((v) => v.texts)),
});
/** A value used as part of a longer text, where an empty one leaves no trace. */
const asPart = (v: Value): Value => (v.bits & EMPTY ? { bits: (v.bits & ~EMPTY) | FIXED, texts: v.texts } : v);
function joined(values: readonly Value[]): Value {
  let bits = 0;
  let texts = [''];
  for (const part of values.map(asPart)) {
    bits |= part.bits || UNKNOWN;
    const ends = part.texts.length ? part.texts : [GAP];
    texts = few(texts.flatMap((a) => ends.map((b) => (a + b).slice(-MAX_TEXT))));
  }
  // A text made only of parts that may be empty may be empty itself.
  if (values.length > 0 && values.every((v) => v.bits & EMPTY)) bits |= EMPTY;
  return { bits, texts };
}
/** What is left of a followed value once some part of it is taken, or some call on it made. */
function partOf(from: Value, path: Path, isUrl = false): Value {
  if (path.length === 0) return from;
  if (from.bits & SENDER) return loose(from);
  let keeps = true;
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    if (typeof key === 'string' && TEXT_CALLS.has(key) && path[i + 1] === CALL) i++;
    // Only a URL has parts with names: the same name on a text gives nothing.
    else if (isUrl && i === 0 && URL_PARTS.has(key ?? '')) keeps &&= key === 'href';
    else if (key !== null && key !== EACH && !/^\d+$/.test(key ?? '')) return unknown;
    if (key === null || !KEEPS_TEXT.has(key ?? '')) keeps = false;
  }
  return keeps ? from : loose(from);
}
/** True when the request can only change what comes after the host. */
const onOwnHost = (texts: readonly string[]): boolean =>
  texts.some((t) => t.includes(SENT)) && texts.every((t) => !t.includes(SENT) || OWN_HOST.test(t));

/** The node without what does not change its value: brackets, await and optional chaining. */
function bare(node: AnyNode): AnyNode {
  let n = node;
  for (;;) {
    if (n.type === 'ChainExpression' || n.type === 'ParenthesizedExpression') n = n.expression;
    else if (n.type === 'AwaitExpression') n = n.argument;
    else return n;
  }
}

/** A member's or property's name when it is written in the code; otherwise null. */
function writtenKey(key: AnyNode, computed: boolean): string | null {
  if (!computed && key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) {
    return String(key.value);
  }
  return null;
}
const calledName = (callee: AnyNode): string | null => {
  const c = bare(callee);
  if (c.type === 'Identifier') return c.name;
  return c.type === 'MemberExpression' ? writtenKey(c.property, c.computed) : null;
};

class TooMuchWork extends Error {}

class Follower {
  readonly findings: SourceFindings = { places: 0, fromRequest: [], emptySetting: [], unclear: [], incomplete: false };
  #work: number;
  #depth = 0;
  private readonly parents = new Map<AnyNode, AnyNode>();
  private readonly scopes = new Map<AnyNode, Scope>();
  /** Names where they are declared, which are not uses of them. */
  private readonly declared = new Set<AnyNode>();
  /** Names where they are given a new value. */
  private readonly targets = new Set<AnyNode>();
  private readonly bindings: Binding[] = [];
  private readonly bindingOf = new Map<AnyNode, Binding | null>();
  private readonly roles = new Map<Fn, Role>();
  /** Calls that register a handler for a route, so that their first argument is a path of the seller's own. */
  private readonly registers = new Set<AnyNode>();
  private readonly news: AnyNode[] = [];
  private readonly calls: AnyNode[] = [];
  private readonly texts: AnyNode[] = [];
  private readonly exports: AnyNode[] = [];
  /** Where the published classes are named without a declaration, as a member, or in an export from a package. */
  private readonly classUses: AnyNode[] = [];
  private readonly packages: AnyNode[] = [];
  private readonly constructors: AnyNode[] = [];
  private readonly withs: AnyNode[] = [];
  /** What is copied into the settings, as in Object.assign(process.env, ...). */
  private readonly settingsFrom: AnyNode[] = [];
  /** True when the settings are written to in a way that is not followed. */
  private settingsUnsure = false;
  /** Writes to a part of something. The path leads from what is on the right to the value given. */
  private readonly memberWrites: { target: AnyNode; right: AnyNode | null; path: Path }[] = [];
  /** Parts that are given a value by a pattern or a loop. */
  private readonly patternTargets = new Set<AnyNode>();
  private readonly active = new Map<Binding, Set<string>>();
  private readonly writing = new Set<AnyNode>();
  private readonly classes = {
    [CLIENT]: new Map<Binding, 'sure' | 'unsure' | null>(),
    [SERVER]: new Map<Binding, 'sure' | 'unsure' | null>(),
  };
  #classDepth = 0;
  /** The binding that each name in a declaration makes. */
  private readonly madeBy = new Map<AnyNode, Binding>();
  private readonly changing = new Set<Binding>();
  private readonly comparisons = new Map<AnyNode, Set<string>>();
  /** While a test is read: where it is, because what is given to a name after it was not tested. */
  #testAt = Number.POSITIVE_INFINITY;
  /** Above zero while the only question is whether something comes from the request. */
  #asking = 0;
  private readonly made = new Set<AnyNode>();
  /** Parameters that some call in this file hands a client to. */
  private readonly handedClient = new Set<string>();
  /** The texts that a fetch was followed to; null while something else is being followed. */
  private marking: Set<AnyNode> | null = null;

  constructor(
    private readonly program: AnyNode,
    private readonly lineOf: (at: number) => number,
    work: number,
  ) {
    this.#work = work;
  }

  private spend(n = 1): void {
    this.#work -= n;
    if (this.#work < 0) throw new TooMuchWork();
  }

  run(): void {
    this.declare();
    this.link();
    this.findSettingsWrites();
    this.findHandlers();
    this.judgeClients();
    this.judgeWrites();
    this.judgeServers();
    this.judgeClasses();
    this.judgeFetches();
  }

  // ---- Names: what is declared where, and what is ever assigned to it ----

  private newScope(node: AnyNode, up: Scope | null, whole: boolean): Scope {
    const scope: Scope = { node, up, whole, names: new Map() };
    this.scopes.set(node, scope);
    return scope;
  }

  private add(scope: Scope, name: string, source: Source): Binding {
    let b = scope.names.get(name);
    if (b === undefined) {
      b = { id: this.bindings.length, name, scope, sources: [], refs: [] };
      scope.names.set(name, b);
      this.bindings.push(b);
    }
    b.sources.push(source);
    return b;
  }

  /** Gives every name in a pattern its share of the sources. */
  private spread(
    pattern: AnyNode,
    sources: readonly Source[],
    give: (name: AnyNode & { type: 'Identifier' }, sources: readonly Source[]) => void,
    member: (target: AnyNode, sources: readonly Source[]) => void,
  ): void {
    this.spend(1 + sources.length);
    const taken = (key: string | null): Source[] =>
      sources.map((s) => ('path' in s ? { ...s, path: [...s.path, key] } : s.kind === 'none' ? s : { kind: 'other' }));
    if (pattern.type === 'Identifier') give(pattern, sources);
    else if (pattern.type === 'AssignmentPattern') {
      const preset: Source = { kind: 'expression', node: pattern.right, path: [] };
      this.spread(pattern.left, [...sources, preset], give, member);
    } else if (pattern.type === 'RestElement') this.spread(pattern.argument, sources, give, member);
    else if (pattern.type === 'ObjectPattern') {
      for (const p of pattern.properties) {
        if (p.type === 'RestElement') this.spread(p, sources, give, member);
        else this.spread(p.value, taken(writtenKey(p.key, p.computed)), give, member);
      }
    } else if (pattern.type === 'ArrayPattern') {
      pattern.elements.forEach((e, i) => {
        if (e !== null) this.spread(e, e.type === 'RestElement' ? [{ kind: 'other' }] : taken(String(i)), give, member);
      });
    } else member(pattern, sources);
  }

  /** The first walk: scopes, declarations and parents. The stack is a list, so deep code cannot overflow it. */
  private declare(): void {
    const stack: { node: AnyNode; scope: Scope | null }[] = [{ node: this.program, scope: null }];
    for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
      this.spend();
      const { node } = frame;
      const scope = this.enter(node, frame.scope);
      for (const child of childrenOf(node)) {
        this.parents.set(child, node);
        stack.push({ node: child, scope });
      }
    }
  }

  private enter(node: AnyNode, up: Scope | null): Scope {
    if (up === null) return this.newScope(node, null, true);
    const into =
      (scope: Scope) =>
      (name: AnyNode & { type: 'Identifier' }, sources: readonly Source[]): void => {
        this.declared.add(name);
        for (const s of sources) this.madeBy.set(name, this.add(scope, name.name, s));
      };
    const none = (): void => {};
    if (isFn(node)) {
      const scope = this.newScope(node, up, true);
      if (node.type !== 'ArrowFunctionExpression' && node.id) {
        into(node.type === 'FunctionDeclaration' ? up : scope)(node.id, [{ kind: 'function', fn: node }]);
      }
      node.params.forEach((p, index) => {
        const source: Source =
          p.type === 'RestElement' ? { kind: 'other' } : { kind: 'parameter', fn: node, index, path: [] };
        this.spread(p, [source], into(scope), none);
      });
      return scope;
    }
    switch (node.type) {
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (node.id) into(up)(node.id, [{ kind: 'other' }]);
        return up;
      case 'StaticBlock':
        return this.newScope(node, up, true);
      case 'BlockStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'SwitchStatement':
        return this.newScope(node, up, false);
      case 'CatchClause': {
        const scope = this.newScope(node, up, false);
        if (node.param) this.spread(node.param, [{ kind: 'other' }], into(scope), none);
        return scope;
      }
      case 'ImportDeclaration':
        for (const s of node.specifiers) {
          const name =
            s.type === 'ImportSpecifier'
              ? s.imported.type === 'Identifier'
                ? s.imported.name
                : String(s.imported.value)
              : s.type === 'ImportNamespaceSpecifier'
                ? '*'
                : 'default';
          into(up)(s.local, [{ kind: 'import', from: String(node.source.value), name, path: [] }]);
        }
        return up;
      case 'VariableDeclaration': {
        let scope = up;
        while (node.kind === 'var' && !scope.whole && scope.up !== null) scope = scope.up;
        const loop = this.parents.get(node);
        for (const d of node.declarations) {
          let source: Source = { kind: 'none' };
          if (d.init) source = { kind: 'expression', node: d.init, path: [] };
          else if (loop?.type === 'ForOfStatement' && loop.left === node) {
            source = { kind: 'each', node: loop.right, path: [EACH] };
          } else if (loop?.type === 'ForInStatement' && loop.left === node) source = { kind: 'other' };
          this.spread(d.id, [source], into(scope), none);
        }
        return up;
      }
      default:
        return up;
    }
  }

  private lookUp(scope: Scope, name: string): Binding | null {
    for (let s: Scope | null = scope; s !== null; s = s.up) {
      this.spend();
      const b = s.names.get(name);
      if (b !== undefined) return b;
    }
    return null;
  }

  /** True when an identifier stands for a value, and is not a name of a part, a label or the like. */
  private isUse(node: AnyNode, parent: AnyNode | undefined): boolean {
    switch (parent?.type) {
      case 'MemberExpression':
        return parent.property !== node || parent.computed;
      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition':
        return parent.key !== node || parent.computed;
      case 'ExportSpecifier': {
        const list = this.parents.get(parent);
        return parent.local === node && !(list?.type === 'ExportNamedDeclaration' && list.source);
      }
      case 'LabeledStatement':
        return parent.label !== node;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'ImportSpecifier':
      case 'ImportAttribute':
      case 'ExportAllDeclaration':
        return false;
      default:
        return true;
    }
  }

  /** The second walk: ties each name to its declaration, and notes assignments and the places of interest. */
  private link(): void {
    const stack: { node: AnyNode; scope: Scope | null }[] = [{ node: this.program, scope: null }];
    for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
      this.spend();
      const { node } = frame;
      const scope = this.scopes.get(node) ?? frame.scope;
      if (scope === null) return;
      this.note(node, scope);
      // Pushed last first, so that places are met in the order they are written.
      for (const child of childrenOf(node).reverse()) stack.push({ node: child, scope });
    }
  }

  private assign(pattern: AnyNode, sources: readonly Source[], scope: Scope, at: AnyNode): void {
    this.spread(
      pattern,
      sources,
      (name, given) => {
        this.targets.add(name);
        this.lookUp(scope, name.name)?.sources.push(...given.map((s) => ({ ...s, at })));
      },
      (target, given) => {
        const only = given.length === 1 ? given[0] : undefined;
        const plain = only?.kind === 'expression' && !only.joined ? only : null;
        this.memberWrites.push({ target, right: plain?.node ?? null, path: plain?.path ?? [] });
        if (target !== pattern || at.type !== 'AssignmentExpression') this.patternTargets.add(target);
      },
    );
  }

  private note(node: AnyNode, scope: Scope): void {
    switch (node.type) {
      case 'Identifier': {
        if (this.declared.has(node) || !this.isUse(node, this.parents.get(node))) return;
        const b = this.lookUp(scope, node.name);
        this.bindingOf.set(node, b);
        b?.refs.push(node);
        if (b === null && (node.name === CLIENT || node.name === SERVER)) this.classUses.push(node);
        return;
      }
      case 'AssignmentExpression': {
        const plain = ['=', '||=', '??=', '&&='].includes(node.operator);
        const source: Source =
          plain || node.operator === '+='
            ? { kind: 'expression', node: node.right, path: [], joined: !plain }
            : { kind: 'other' };
        this.assign(node.left, [source], scope, node);
        return;
      }
      case 'UpdateExpression':
        this.assign(node.argument, [{ kind: 'other' }], scope, node);
        return;
      case 'ForOfStatement':
        if (node.left.type !== 'VariableDeclaration') {
          this.assign(node.left, [{ kind: 'each', node: node.right, path: [EACH] }], scope, node);
        }
        return;
      case 'ForInStatement':
        if (node.left.type !== 'VariableDeclaration') this.assign(node.left, [{ kind: 'other' }], scope, node);
        return;
      case 'NewExpression':
        this.news.push(node);
        this.texts.push(node);
        return;
      case 'CallExpression':
        this.calls.push(node);
        if (calledName(node.callee) === 'require') this.packages.push(node);
        return;
      case 'ImportExpression':
        this.packages.push(node);
        return;
      case 'WithStatement':
        if (node.body.type !== 'BlockStatement' || node.body.body.length > 0) this.withs.push(node);
        return;
      case 'MemberExpression': {
        const key = writtenKey(node.property, node.computed);
        if (key === CLIENT || key === SERVER) this.classUses.push(node);
        if (key === 'constructor') this.constructors.push(node);
        return;
      }
      case 'ExportSpecifier': {
        const list = this.parents.get(node);
        const name = node.local.type === 'Identifier' ? node.local.name : String(node.local.value);
        const again = list?.type === 'ExportNamedDeclaration' && list.source;
        if (again && (name === CLIENT || name === SERVER)) this.classUses.push(node.local);
        return;
      }
      case 'TemplateLiteral':
      case 'BinaryExpression':
        this.texts.push(node);
        return;
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
        this.exports.push(node);
        return;
      default:
    }
  }

  // ---- The request: which functions are handed one ----

  /** The functions an argument stands for: written there, named, in a list, or inside a wrapping call. */
  private functionsIn(given: AnyNode, wrapped = false, depth = 0): { fn: Fn; wrapped: boolean }[] {
    this.spend();
    const node = bare(given);
    if (depth > 4) return [];
    if (isFn(node)) return [{ fn: node, wrapped }];
    if (node.type === 'ArrayExpression') {
      return node.elements.flatMap((e) => (e === null ? [] : this.functionsIn(e, wrapped, depth + 1)));
    }
    if (node.type === 'CallExpression') return node.arguments.flatMap((a) => this.functionsIn(a, true, depth + 1));
    if (node.type !== 'Identifier') return [];
    return (this.bindingOf.get(node)?.sources ?? []).flatMap((s) => {
      if (s.kind === 'function') return [{ fn: s.fn, wrapped }];
      return s.kind === 'expression' && s.path.length === 0 ? this.functionsIn(s.node, wrapped, depth + 1) : [];
    });
  }

  private firstName(fn: Fn, index: number): string | null {
    const p = fn.params[index];
    const name = p?.type === 'AssignmentPattern' ? p.left : p;
    return name?.type === 'Identifier' ? name.name : null;
  }

  private handedRequest(given: AnyNode, kind: Role['kind'], least = 1, route = false): boolean {
    const found = this.functionsIn(given).filter(({ fn }) => fn.params.length >= least);
    for (const { fn, wrapped } of found) {
      const index = kind === 'context' && fn.params.length === 4 ? 1 : 0;
      // Inside another call the position proves less, so the name must say what it is as well.
      if (wrapped && !CONTEXT_NAMES.has(this.firstName(fn, index) ?? '')) continue;
      if (kind === 'context' && REPLY_NAMES.has(this.firstName(fn, index) ?? '')) continue;
      if (!this.roles.has(fn)) this.roles.set(fn, { index, kind, route });
    }
    return found.length > 0;
  }

  /** The value of a property written in an object. */
  private written(object: AnyNode | undefined, name: string): AnyNode[] {
    if (object?.type !== 'ObjectExpression') return [];
    return object.properties.flatMap((p) =>
      p.type === 'Property' && writtenKey(p.key, p.computed) === name ? [p.value] : [],
    );
  }

  private isRoutePath(node: AnyNode | undefined): boolean {
    if (node === undefined) return false;
    const n = bare(node);
    if (n.type === 'ArrayExpression') return n.elements.length > 0 && this.isRoutePath(n.elements[0] ?? undefined);
    if (n.type === 'Literal' && n.regex) return true;
    return this.follow(n, []).texts.some((t) => t.startsWith('/') || t === '*');
  }

  /** True for app.route('/a') and for calls made on it, as in app.route('/a').get(f).post(g). */
  private onRoute(node: AnyNode): boolean {
    let n = bare(node);
    while (n.type === 'CallExpression') {
      this.spend();
      const callee = bare(n.callee);
      if (callee.type !== 'MemberExpression') return false;
      if (writtenKey(callee.property, callee.computed) === 'route') return this.isRoutePath(n.arguments[0]);
      n = bare(callee.object);
    }
    return false;
  }

  private findHandlers(): void {
    for (const call of this.calls) {
      if (call.type !== 'CallExpression') continue;
      const callee = bare(call.callee);
      const name = calledName(callee);
      const args = call.arguments;
      if (name === null) continue;
      if (name === 'createServer') for (const a of args) this.handedRequest(a, 'request');
      else if (name === 'serve') {
        for (const a of args) {
          this.handedRequest(a, 'request');
          for (const f of this.written(bare(a), 'fetch')) this.handedRequest(f, 'request');
        }
      } else if (callee.type !== 'MemberExpression') continue;
      else if (ROUTE_CALLS.has(name)) {
        if (!this.isRoutePath(args[0]) && !this.onRoute(callee.object)) continue;
        for (const a of args) if (this.handedRequest(a, 'context')) this.registers.add(call);
      } else if (name === 'use') {
        const least = this.isRoutePath(args[0]) ? 1 : 2;
        for (const a of args) if (this.handedRequest(a, 'context', least)) this.registers.add(call);
      } else if (name === 'addHook') for (const a of args) this.handedRequest(a, 'context', 2);
      else if (name === 'route') {
        const options = args[0] && bare(args[0]);
        for (const h of HOOKS) for (const f of this.written(options, h)) this.handedRequest(f, 'context');
      } else if ((name === 'on' || name === 'addListener') && args[0]?.type === 'Literal') {
        if (args[0].value === 'request') for (const a of args.slice(1)) this.handedRequest(a, 'request');
      }
    }
    for (const node of this.exports) this.exported(node);
    for (const { target, right, path } of this.memberWrites) {
      const t = bare(target);
      if (right === null || path.length > 0 || t.type !== 'MemberExpression' || t.object.type === 'Super') continue;
      const [object, name] = [bare(t.object), writtenKey(t.property, t.computed)];
      const root = object.type === 'MemberExpression' ? calledName(object) : null;
      const isExports = object.type === 'Identifier' && object.name === 'exports';
      if (object.type === 'Identifier' && object.name === 'module' && name === 'exports') this.sent(right, 'default');
      else if ((isExports || root === 'exports') && name !== null) this.sent(right, name);
    }
  }

  private exported(node: AnyNode): void {
    if (node.type === 'ExportDefaultDeclaration') this.sent(node.declaration, 'default');
    if (node.type !== 'ExportNamedDeclaration') return;
    const d = node.declaration;
    if (d?.type === 'FunctionDeclaration') this.sent(d, d.id.name);
    if (d?.type === 'VariableDeclaration') {
      for (const { id, init } of d.declarations) if (id.type === 'Identifier' && init) this.sent(init, id.name);
    }
    if (node.source) return;
    for (const s of node.specifiers) {
      this.sent(s.local, s.exported.type === 'Identifier' ? s.exported.name : String(s.exported.value));
    }
  }

  /** Something exported: a handler if it has a framework's name for one and, for some names, a parameter that fits. */
  private sent(given: AnyNode, name: string): void {
    if (EXPORTED_HANDLERS.has(name)) {
      this.handedRequest(given, 'request', 1, true);
      return;
    }
    if (DATA_HANDLERS.has(name)) {
      this.handedRequest(given, 'data');
      return;
    }
    if (!MAYBE_HANDLERS.has(name)) return;
    if (name === 'default') for (const f of this.written(bare(given), 'fetch')) this.handedRequest(f, 'request');
    for (const { fn } of this.functionsIn(given)) {
      const first = this.firstName(fn, 0) ?? '';
      const kind = REQUEST_NAMES.has(first) ? 'request' : name === 'handler' && first === 'event' ? 'event' : null;
      if (kind !== null && !this.roles.has(fn)) this.roles.set(fn, { index: 0, kind, route: false });
    }
  }

  private requestKind(fn: Fn, index: number): RequestKind | null {
    const role = this.roles.get(fn);
    const named = REQUEST_NAMES.has(this.firstName(fn, index) ?? '');
    if (role?.index === index) return named && ['context', 'data'].includes(role.kind) ? 'request' : role.kind;
    if (role?.route && index === role.index + 1) return 'route';
    return named ? 'named' : null;
  }

  private requestPart(kind: RequestKind, path: Path): Value {
    const [head, next] = path;
    if (head === undefined) return kind === 'request' ? value(REQUEST) : unknown;
    if (head === null) return unknown;
    // Hono's c.req, Koa's ctx.request, Fastify's request.raw and the like.
    if (['request', 'context', 'data'].includes(kind) && (REQUEST_NAMES.has(head) || head === 'raw')) {
      return this.requestPart('request', path.slice(1));
    }
    return PARTS[kind].has(head) && !(kind === 'context' && next === CALL) ? value(REQUEST) : unknown;
  }

  // ---- Values: everything an expression may be ----

  /** Everything the part of this expression that the path leads to may be. */
  private follow(node: AnyNode, path: Path): Value {
    this.spend();
    if (this.#depth >= MAX_DEPTH || path.length > MAX_PATH) return unknown;
    this.#depth++;
    try {
      const found = this.followed(node, path);
      this.spend(found.texts.length);
      if (!(found.bits & REQUEST) || this.#asking > 0 || !this.isTested(node, path)) return found;
      return { bits: (found.bits & ~REQUEST) | TESTED, texts: found.texts };
    } finally {
      this.#depth--;
    }
  }

  private followed(node: AnyNode, path: Path): Value {
    switch (node.type) {
      case 'ChainExpression':
      case 'ParenthesizedExpression':
        return this.follow(node.expression, path);
      case 'AwaitExpression':
        return this.follow(node.argument, path);
      case 'Literal': {
        if (typeof node.value === 'string' && node.value !== '') {
          return partOf(value(FIXED, node.value.slice(-MAX_TEXT)), path);
        }
        return path.length === 0 ? (node.value || node.regex ? value(FIXED) : value(EMPTY, '')) : unknown;
      }
      case 'TemplateLiteral': {
        this.marking?.add(node);
        const parts = node.quasis.flatMap((q, i) => {
          const text = q.value.cooked ?? GAP;
          const e = node.expressions[i];
          const fixed = text === '' ? [] : [value(FIXED, text.slice(-MAX_TEXT))];
          return e === undefined ? fixed : [...fixed, this.follow(e, [])];
        });
        return parts.length === 0 ? partOf(value(EMPTY, ''), path) : partOf(joined(parts), path);
      }
      case 'BinaryExpression':
        if (node.operator !== '+' || node.left.type === 'PrivateIdentifier') return unknown;
        this.marking?.add(node);
        return partOf(joined([this.follow(node.left, []), this.follow(node.right, [])]), path);
      case 'ConditionalExpression': {
        const both = anyOf([this.follow(node.consequent, path), this.follow(node.alternate, path)]);
        return this.asksRequest(node.test) ? { ...both, bits: both.bits | PICKED } : both;
      }
      case 'LogicalExpression':
        return this.either(node, path);
      case 'AssignmentExpression': {
        const right = this.follow(node.right, path);
        if (node.operator === '=') return right;
        return ['||=', '??=', '&&='].includes(node.operator) ? anyOf([this.follow(node.left, path), right]) : unknown;
      }
      case 'SequenceExpression': {
        const last = node.expressions.at(-1);
        return last === undefined ? unknown : this.follow(last, path);
      }
      case 'UnaryExpression':
        return node.operator === 'void' && path.length === 0 ? value(EMPTY, '') : unknown;
      case 'ObjectExpression':
        return this.fromObject(node, path);
      case 'ArrayExpression':
        return this.fromList(node, path);
      case 'MemberExpression':
        return this.fromMember(node, path);
      case 'CallExpression':
        return this.fromCall(node, path);
      case 'NewExpression':
        return this.fromNew(node, path);
      case 'Identifier': {
        const b = this.bindingOf.get(node);
        return b ? this.fromBinding(b, path, node) : this.fromGlobal(node.name, path);
      }
      default:
        return unknown;
    }
  }

  private either(node: AnyNode & { type: 'LogicalExpression' }, path: Path): Value {
    const left = this.follow(node.left, path);
    const right = this.follow(node.right, path);
    const kept =
      node.operator === '&&'
        ? value(EMPTY, '')
        : path.length === 0 && node.operator === '||'
          ? { bits: left.bits & ~EMPTY, texts: left.texts.filter((t) => t !== '') }
          : left;
    const all = anyOf([kept, right]);
    return all.bits & SENDER || !this.asksRequest(node.left) ? all : { ...all, bits: all.bits | PICKED };
  }

  private fromObject(node: AnyNode & { type: 'ObjectExpression' }, path: Path): Value {
    const [key, ...rest] = path;
    if (key === undefined || key === CALL) return unknown;
    const found: Value[] = [];
    let spread = false;
    for (const p of node.properties) {
      this.spend();
      if (p.type === 'SpreadElement') {
        // A spread is never read as clear, even when the wanted part is also written out.
        found.push(this.follow(p.argument, path), unknown);
        spread = true;
        continue;
      }
      const name = writtenKey(p.key, p.computed);
      if (name !== null && key !== null) {
        if (name !== key) continue;
        // The last one written is the one that counts.
        found.length = 0;
        if (spread) found.push(unknown);
      }
      if (p.kind !== 'init' || p.method) found.push(unknown);
      else found.push(this.follow(p.value, rest), ...(name === null ? [unknown] : []));
    }
    if (found.length > 0) return anyOf(found);
    return rest.length === 0 ? value(EMPTY, '') : unknown;
  }

  private fromList(node: AnyNode & { type: 'ArrayExpression' }, path: Path): Value {
    const [key, ...rest] = path;
    const items = node.elements.filter((e) => e !== null);
    if (items.some((e) => e.type === 'SpreadElement')) return unknown;
    if (key === null || key === EACH) return anyOf(items.map((e) => this.follow(e, rest)));
    if (key === 'join' && rest[0] === CALL) {
      const parts = items.map((e) => this.follow(e, []));
      return partOf(joined(parts.flatMap((v, i) => (i === 0 ? [v] : [value(FIXED), v]))), rest.slice(1));
    }
    const item = /^\d+$/.test(key ?? '') ? node.elements[Number(key)] : undefined;
    return item ? this.follow(item, rest) : unknown;
  }

  private fromMember(node: AnyNode & { type: 'MemberExpression' }, path: Path): Value {
    if (node.object.type === 'Super' || node.property.type === 'PrivateIdentifier') return unknown;
    if (node.object.type === 'MetaProperty') {
      const env = node.object.meta.name === 'import' && writtenKey(node.property, node.computed) === 'env';
      return env ? this.fromSettings(path) : unknown;
    }
    let key = writtenKey(node.property, node.computed);
    let picks = false;
    if (key === null) {
      const name = this.follow(node.property, []);
      if (name.bits === FIXED && name.texts.length === 1 && !name.texts[0]?.includes(GAP)) key = name.texts[0] ?? null;
      picks = this.asksRequest(node.property);
    }
    const { bits, texts } = this.follow(node.object, [key, ...path]);
    // A key that is not fixed may lead to nothing.
    const missing = key === null ? EMPTY : 0;
    return { bits: bits | missing | (picks && !(bits & SENDER) ? PICKED : 0), texts };
  }

  private fromCall(node: AnyNode & { type: 'CallExpression' }, path: Path): Value {
    const callee = bare(node.callee);
    const first = node.arguments[0];
    if (callee.type === 'Identifier') {
      if (this.bindingOf.get(callee)) return this.follow(callee, [CALL, ...path]);
      return PASSES_ON.has(callee.name) && first ? partOf(asPart(this.follow(first, [])), path) : unknown;
    }
    if (callee.type !== 'MemberExpression' || callee.object.type === 'Super') return unknown;
    const key = writtenKey(callee.property, callee.computed);
    const object = bare(callee.object);
    if (object.type === 'Identifier' && !this.bindingOf.get(object) && first) {
      if (object.name === 'Object' && (key === 'freeze' || key === 'seal')) return this.follow(first, path);
      if (object.name === 'JSON' && key === 'parse') {
        // A part of a parsed text comes from wherever the text did.
        const whole = this.follow(first, []);
        return loose(whole);
      }
    }
    if (key === null) return unknown;
    const found = this.follow(callee.object, [key, CALL, ...path]);
    if (found.bits & (SENDER | UNKNOWN) || !TEXT_CALLS.has(key)) return found;
    // A clean text changed by a call is as clean as what the call was given.
    const given = node.arguments.map((a) => (a.type === 'SpreadElement' ? unknown : asPart(this.follow(a, []))));
    const bits = given.reduce((all, v) => all | v.bits, found.bits);
    return bits & SENDER ? value(bits) : { bits, texts: found.texts };
  }

  private fromNew(node: AnyNode & { type: 'NewExpression' }, path: Path): Value {
    const callee = bare(node.callee);
    if (callee.type !== 'Identifier') return unknown;
    const source = this.bindingOf.get(callee)?.sources[0];
    const known = source === undefined || (source.kind === 'import' && /^(?:node:)?url$/.test(source.from));
    const [address, base] = node.arguments;
    if (!known || address === undefined) return unknown;
    if (callee.name === 'Request' && path.length === 0) return this.follow(address, []);
    if (callee.name !== 'URL') return unknown;
    this.marking?.add(node);
    const whole = asPart(this.follow(address, []));
    if (base === undefined) return partOf(joined([whole]), path, true);
    const under = this.follow(base, []);
    const start = { bits: under.bits, texts: under.texts.map((t) => t.replace(/\/+$/, '')) };
    const { bits } = joined([start, whole]);
    const texts = whole.texts.flatMap((t) =>
      WHOLE_ADDRESS.test(t) ? [t] : joined([start, value(FIXED, `/${t.replace(/^\//, '')}`)]).texts,
    );
    return partOf({ bits, texts: few(texts) }, path, true);
  }

  private fromGlobal(name: string, path: Path): Value {
    const [head, ...rest] = path;
    if (name === 'undefined') return head === undefined ? value(EMPTY, '') : unknown;
    if (GLOBAL_OBJECTS.has(name) && typeof head === 'string') return this.fromGlobal(head, rest);
    if (head === 'env' && (name === 'process' || name === 'Bun')) return this.fromSettings(rest);
    if (name === 'Deno' && head === 'env' && rest[0] === 'get' && rest[1] === CALL) {
      return anyOf([partOf(value(SETTING | EMPTY), rest.slice(2)), ...(this.settingsUnsure ? [unknown] : [])]);
    }
    return unknown;
  }

  /** One setting, such as process.env.NAME, and whatever this file itself writes to it. */
  private fromSettings(path: Path): Value {
    const [name, ...rest] = path;
    if (name === undefined || name === CALL) return unknown;
    const values = [partOf(value(SETTING | EMPTY), rest)];
    if (this.settingsUnsure) values.push(unknown);
    for (const { target, right, path: to } of this.memberWrites) {
      this.spend();
      const t = bare(target);
      if (t.type !== 'MemberExpression' || t.object.type === 'Super') continue;
      const key = writtenKey(t.property, t.computed);
      if (key === 'env' && this.isSettings(t)) {
        values.push(right === null ? unknown : this.fromWrite(t, right, [...to, ...path]));
      }
      if ((key !== null && name !== null && key !== name) || !this.isSettings(t.object)) continue;
      values.push(right === null || key === null ? unknown : this.fromWrite(t, right, [...to, ...rest]));
    }
    for (const from of this.settingsFrom) {
      const { bits, texts } = this.fromWrite(from, from, path);
      values.push({ bits: bits & ~EMPTY, texts });
    }
    return anyOf(values);
  }

  /** True when an expression is the settings themselves, by any name they have in this file. */
  private isSettings(given: AnyNode, depth = 0): boolean {
    this.spend();
    const node = bare(given);
    if (depth > 4) return false;
    if (node.type === 'Identifier') {
      return (this.bindingOf.get(node)?.sources ?? []).some((s) => {
        if (s.kind === 'import') return s.name === 'env' && s.path.length === 0 && PROCESS.test(s.from);
        if (s.kind !== 'expression') return false;
        if (s.path.length === 0) return this.isSettings(s.node, depth + 1);
        return s.path.length === 1 && s.path[0] === 'env' && this.isProcess(s.node, depth + 1);
      });
    }
    if (node.type !== 'MemberExpression' || writtenKey(node.property, node.computed) !== 'env') return false;
    return node.object.type === 'MetaProperty' || (node.object.type !== 'Super' && this.isProcess(node.object, depth));
  }

  private isProcess(given: AnyNode, depth: number): boolean {
    this.spend();
    const node = bare(given);
    if (depth > 4) return false;
    if (node.type === 'Identifier') {
      const b = this.bindingOf.get(node);
      if (!b) return node.name === 'process' || node.name === 'Bun';
      return b.sources.some((s) =>
        s.kind === 'import'
          ? PROCESS.test(s.from)
          : s.kind === 'expression' && s.path.length === 0 && this.isProcess(s.node, depth + 1),
      );
    }
    if (node.type === 'MemberExpression') {
      const root = bare(node.object);
      const isGlobal = root.type === 'Identifier' && !this.bindingOf.get(root) && GLOBAL_OBJECTS.has(root.name);
      return isGlobal && ['process', 'Bun'].includes(writtenKey(node.property, node.computed) ?? '');
    }
    return PROCESS.test(this.moduleOf(node) ?? '');
  }

  /** Calls that write to the settings: those that copy into them are followed, and any other is not. */
  private findSettingsWrites(): void {
    for (const call of this.calls) {
      if (call.type !== 'CallExpression') continue;
      const callee = bare(call.callee);
      const name = calledName(callee) ?? '';
      const [first, ...others] = call.arguments;
      if (!['assign', 'set', 'defineProperty', 'defineProperties'].includes(name) || first === undefined) continue;
      if (this.isSettings(first)) {
        if (name === 'assign') this.settingsFrom.push(...others);
        else this.settingsUnsure = true;
      } else if (callee.type === 'MemberExpression' && calledName(callee.object) === 'env') this.settingsUnsure = true;
    }
  }

  /** Follows a write to a setting, unless that same write is already being followed. */
  private fromWrite(target: AnyNode, right: AnyNode, path: Path): Value {
    if (this.writing.has(target)) return NOTHING;
    this.writing.add(target);
    try {
      return this.follow(right, path);
    } finally {
      this.writing.delete(target);
    }
  }

  private fromBinding(b: Binding, path: Path, use: AnyNode): Value {
    const key = JSON.stringify(path);
    const active = this.active.get(b) ?? new Set<string>();
    // A value made from itself adds nothing to what its other sources give.
    if (active.has(key)) return NOTHING;
    this.active.set(b, active.add(key));
    try {
      const found = anyOf(b.sources.map((s) => this.fromSource(b, s, path, use)));
      if (this.holdsUrl(b)) {
        return anyOf([found, ...this.urlChanges(b, found)]);
      }
      // A text cannot be changed in place, so only the parts of objects and lists are looked at.
      const isCall = path[1] === CALL && TEXT_CALLS.has(path[0] ?? '');
      // Only a list has join, and every item of it counts.
      if (isCall && path[0] === 'join') return anyOf([found, ...this.changes(b, [null])]);
      return path.length === 0 || isCall ? found : anyOf([found, ...this.changes(b, path)]);
    } finally {
      active.delete(key);
    }
  }

  private fromSource(b: Binding, s: Source, path: Path, use: AnyNode): Value {
    const found = this.sourceValue(s, path);
    if (found.bits & SENDER && s.at && this.onlyLater(b, s.at, use)) return unknown;
    if (s.at === undefined || found.bits & SENDER || !this.pickedByRequest(s.at, b.scope.node)) return found;
    return { ...found, bits: found.bits | PICKED };
  }

  /** True when a name is given a value further down than this use of it, and nothing runs the two the other way. */
  private onlyLater(b: Binding, at: AnyNode, use: AnyNode): boolean {
    if (at.start < use.end) return false;
    // The same function must hold the declaration, the use and the assignment, with no loop around the use.
    const home = (node: AnyNode): AnyNode | null => {
      let up: AnyNode | undefined = node;
      while (up !== undefined && !isFn(up) && up.type !== 'Program') {
        this.spend();
        if (up !== b.scope.node && /^(?:For|While|DoWhile)/.test(up.type)) return null;
        up = this.parents.get(up);
      }
      return up ?? null;
    };
    const own = home(use);
    return own !== null && isFn(own) && own === home(at) && own === home(b.scope.node);
  }

  private sourceValue(s: Source, path: Path): Value {
    switch (s.kind) {
      case 'none':
        return value(EMPTY, '');
      case 'expression': {
        const found = this.follow(s.node, [...s.path, ...path]);
        return s.joined ? joined([value(FIXED), found]) : found;
      }
      case 'each':
        return this.follow(s.node, [...s.path, ...path]);
      case 'parameter': {
        const kind = this.requestKind(s.fn, s.index);
        return kind === null ? unknown : this.requestPart(kind, [...s.path, ...path]);
      }
      case 'import': {
        const full = [...s.path, ...path];
        if (PROCESS.test(s.from)) {
          if (s.name === 'env') return this.fromSettings(full);
          return full[0] === 'env' ? this.fromSettings(full.slice(1)) : unknown;
        }
        const sender = s.from === 'next/headers' && ['headers', 'cookies'].includes(s.name);
        return sender && full[0] === CALL ? value(REQUEST) : unknown;
      }
      default:
        return unknown;
    }
  }

  /** True when a name stands for the settings themselves, which many things are handed and few change. */
  private holdsSettings(b: Binding): boolean {
    return b.sources.some((s) => {
      if (s.kind === 'import') return PROCESS.test(s.from);
      if (s.kind !== 'expression') return false;
      const node = bare(s.node);
      return this.isSettings(node) || (node.type === 'Identifier' && node.name === 'process');
    });
  }

  /** True when the object was frozen as it was made. Freezing covers its own parts, and not the parts of those. */
  private isFrozen(b: Binding): boolean {
    return b.sources.every((s) => {
      const node = s.kind === 'expression' && s.path.length === 0 ? bare(s.node) : null;
      if (node?.type !== 'CallExpression' || calledName(node.callee) !== 'freeze') return false;
      const callee = bare(node.callee);
      const root = callee.type === 'MemberExpression' ? bare(callee.object) : null;
      return root?.type === 'Identifier' && root.name === 'Object' && !this.bindingOf.get(root);
    });
  }

  private isUrl(given: AnyNode, depth = 0): boolean {
    const node = bare(given);
    if (depth > 8) return false;
    if (node.type === 'ConditionalExpression') {
      return this.isUrl(node.consequent, depth + 1) || this.isUrl(node.alternate, depth + 1);
    }
    if (node.type === 'LogicalExpression') return this.isUrl(node.left, depth + 1) || this.isUrl(node.right, depth + 1);
    return node.type === 'NewExpression' && calledName(node.callee) === 'URL';
  }

  private holdsUrl(b: Binding): boolean {
    return b.sources.some((s) => s.kind === 'expression' && s.path.length === 0 && this.isUrl(s.node));
  }

  /** The same for a URL object, where writing one part changes the whole address. */
  private urlChanges(b: Binding, whole: Value): Value[] {
    const out: Value[] = [];
    for (const ref of b.refs) {
      this.spend();
      const up = this.parents.get(ref);
      if (this.targets.has(ref) || up === undefined) continue;
      if (up.type === 'MemberExpression' && up.object === ref) {
        const write = this.parents.get(up);
        if (this.patternTargets.has(up)) out.push({ bits: UNKNOWN, texts: whole.texts });
        if (write?.type !== 'AssignmentExpression' || write.left !== up) continue;
        const { bits, texts } = asPart(this.follow(write.right, []));
        const key = writtenKey(up.property, up.computed);
        const ends = key === 'pathname' || key === 'href' ? texts : whole.texts;
        const picked = this.pickedByRequest(write, b.scope.node) && !(bits & SENDER) ? PICKED : 0;
        out.push({ bits: (key === null ? bits | UNKNOWN : bits) | picked, texts: ends });
      } else if (!this.keepsUrl(up, ref)) out.push({ bits: UNKNOWN, texts: whole.texts });
    }
    return out;
  }

  /** True when this use of a URL object cannot change it. */
  private keepsUrl(parent: AnyNode, node: AnyNode): boolean {
    if (parent.type === 'CallExpression') {
      return (
        this.isFetch(parent.callee) || PASSES_ON.has(calledName(parent.callee) ?? '') || this.onlyReads(parent, node)
      );
    }
    if (parent.type === 'NewExpression') return ['URL', 'Request'].includes(calledName(parent.callee) ?? '');
    return parent.type === 'ReturnStatement' || this.onlyReads(parent, node);
  }

  /** What is written to, or may be done to, an object or list after it is made. */
  private changes(b: Binding, path: Path): Value[] {
    if (this.changing.has(b)) return [];
    this.changing.add(b);
    try {
      return this.changesTo(b, path);
    } finally {
      this.changing.delete(b);
    }
  }

  private changesTo(b: Binding, path: Path): Value[] {
    const out: Value[] = [];
    const kept = this.holdsSettings(b) || (path.length === 1 && this.isFrozen(b));
    const same = (k: string | null, i: number): boolean => {
      const at = path[i];
      return at === undefined || k === null || at === null || at === EACH || k === at;
    };
    // Writing one part of a URL changes its other parts.
    const related = (keys: Path): boolean =>
      keys.every((k, i) => same(k, i) || (URL_PARTS.has(k ?? '') && URL_PARTS.has(path[i] ?? '')));
    for (const ref of b.refs) {
      this.spend();
      if (this.targets.has(ref)) continue;
      const keys: (string | null)[] = [];
      let node = ref;
      let up = this.parents.get(node);
      while (
        up !== undefined &&
        ((up.type === 'MemberExpression' && up.object === node) || up.type === 'ChainExpression')
      ) {
        this.spend();
        if (up.type === 'MemberExpression') keys.push(writtenKey(up.property, up.computed));
        node = up;
        up = this.parents.get(node);
      }
      if (up === undefined) continue;
      // How many parts deep the wanted value still is: past one, it lies in an object that others may share.
      const left = path.length - keys.length;
      if (this.patternTargets.has(node)) {
        if (related(keys)) out.push(unknown);
      } else if (up.type === 'AssignmentExpression' && up.left === node) {
        if (!related(keys)) continue;
        const plain = ['=', '||=', '??=', '&&='].includes(up.operator);
        const exact = plain && left >= 0 && !keys.includes(null) && keys.every(same);
        const found = exact ? this.follow(up.right, path.slice(keys.length)) : unknown;
        const picked = this.pickedByRequest(up, b.scope.node) && !(found.bits & SENDER);
        out.push(picked ? { ...found, bits: found.bits | PICKED } : found);
      } else if (up.type === 'UpdateExpression' || (up.type === 'UnaryExpression' && up.operator === 'delete')) {
        if (related(keys)) out.push(unknown);
      } else if (up.type === 'CallExpression' && up.callee === node && keys.length > 0) {
        const called = keys.at(-1) ?? '';
        const reads = (READS.has(called) || TEXT_CALLS.has(called)) && !this.hasOwnCall(b, called);
        if (!(reads && (left < 1 || LOOKS.has(called))) && related(keys.slice(0, -1))) out.push(unknown);
      } else if (kept || left < 1 || !related(keys)) {
        // Nothing here can reach the wanted value.
      } else if (up.type === 'VariableDeclarator' && up.id.type === 'ObjectPattern') {
        if (left > 1) out.push(...this.takenOut(up.id, path.slice(keys.length)));
      } else if (!(left > 1 ? this.onlyLooks(up, node) : this.onlyReads(up, node))) out.push(unknown);
    }
    return out;
  }

  /** What is written to the wanted value through the names that a pattern gives to the object it lies in. */
  private takenOut(pattern: AnyNode & { type: 'ObjectPattern' }, path: Path): Value[] {
    return pattern.properties.flatMap((p) => {
      if (p.type === 'RestElement') return [unknown];
      const name = writtenKey(p.key, p.computed);
      if (name !== null && typeof path[0] === 'string' && path[0] !== EACH && name !== path[0]) return [];
      const b = this.madeBy.get(p.value.type === 'AssignmentPattern' ? p.value.left : p.value);
      return b === undefined || name === null ? [unknown] : this.changes(b, path.slice(1));
    });
  }

  /** True when an object written in the code has a call of its own under a name that lists use. */
  private hasOwnCall(b: Binding, name: string): boolean {
    return b.sources.some((s) => s.kind === 'expression' && this.written(bare(s.node), name).length > 0);
  }

  /** True when this use of an object hands on neither the object nor anything inside it. */
  private onlyLooks(parent: AnyNode, node: AnyNode): boolean {
    if (parent.type === 'CallExpression') {
      const callee = bare(parent.callee);
      const root = callee.type === 'MemberExpression' ? bare(callee.object) : null;
      return root?.type === 'Identifier' && ['console', 'JSON'].includes(root.name) && !this.bindingOf.get(root);
    }
    const hands = ['VariableDeclarator', 'SpreadElement', 'ForOfStatement'].includes(parent.type);
    return !hands && this.onlyReads(parent, node);
  }

  /** True when handing an object to this parent cannot change it. */
  private onlyReads(parent: AnyNode, node: AnyNode): boolean {
    switch (parent.type) {
      case 'NewExpression':
        return this.classOf(parent.callee) === 'sure' || this.classOf(parent.callee, SERVER) === 'sure';
      case 'CallExpression': {
        const callee = bare(parent.callee);
        const root = callee.type === 'MemberExpression' ? bare(callee.object) : null;
        if (root?.type !== 'Identifier' || this.bindingOf.get(root)) return false;
        if (root.name === 'console' || root.name === 'JSON') return true;
        return root.name === 'Object' && ['freeze', 'keys', 'values', 'entries'].includes(calledName(callee) ?? '');
      }
      case 'VariableDeclarator':
        return parent.id.type === 'ObjectPattern' || parent.id.type === 'ArrayPattern';
      case 'IfStatement':
      case 'ConditionalExpression':
        return parent.test === node;
      case 'MemberExpression':
      case 'SpreadElement':
      case 'BinaryExpression':
      case 'UnaryExpression':
      case 'TemplateLiteral':
      case 'ExpressionStatement':
      case 'ExportSpecifier':
      case 'ExportDefaultDeclaration':
      case 'ForOfStatement':
      case 'ForInStatement':
        return true;
      default:
        return false;
    }
  }

  // ---- Choices: whether the request decides between values ----

  /** True when anything in this expression, or in what its names were given, is read from the request. */
  private asksRequest(test: AnyNode, seen = new Set<Binding>()): boolean {
    this.#asking++;
    try {
      const stack = [test];
      for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        this.spend();
        if (node.type === 'Identifier' && !this.bindingOf.has(node)) continue;
        if (node.type === 'Identifier' || node.type === 'MemberExpression' || node.type === 'CallExpression') {
          if (this.follow(node, []).bits & SENDER) return true;
        }
        const b = node.type === 'Identifier' ? this.bindingOf.get(node) : null;
        if (b && !seen.has(b)) {
          seen.add(b);
          for (const s of b.sources) {
            if (s.kind === 'parameter' && this.requestKind(s.fn, s.index) !== null) return true;
            if (s.at !== undefined && this.pickedByRequest(s.at, b.scope.node, seen)) return true;
            if (s.kind === 'expression' || s.kind === 'each') stack.push(s.node);
            else if (s.kind === 'function') stack.push(s.fn);
          }
        }
        stack.push(...childrenOf(node));
      }
      return false;
    } finally {
      this.#asking--;
    }
  }

  /** What decides whether a node is reached from the one around it; null when nothing does. */
  private decides(up: AnyNode, at: AnyNode): AnyNode | null {
    let test: AnyNode | null | undefined;
    if (up.type === 'IfStatement' || up.type === 'ConditionalExpression') test = up.test;
    else if (up.type === 'WhileStatement' || up.type === 'DoWhileStatement' || up.type === 'ForStatement')
      test = up.test;
    else if (up.type === 'ForOfStatement' || up.type === 'ForInStatement') test = up.right;
    else if (up.type === 'LogicalExpression' && up.right === at) test = up.left;
    else if (up.type === 'SwitchStatement') test = up.discriminant;
    else if (up.type === 'SwitchCase') test = up.test;
    return test && test !== at ? test : null;
  }

  /** True when a test on the request decides whether this node, somewhere inside the other one, is reached. */
  private pickedByRequest(node: AnyNode, outside: AnyNode, seen?: Set<Binding>): boolean {
    for (let at = node, up = this.parents.get(at); up !== undefined && at !== outside; ) {
      this.spend();
      const test = this.decides(up, at);
      if (test && this.asksRequest(test, seen)) return true;
      at = up;
      up = this.parents.get(at);
    }
    return false;
  }

  // ---- Tests on a value from the request, before it is used ----
  // Only a membership or equality test against values that are not the request's counts, or a call that may hold
  // one. Which way the test goes, and whether its list is a good one, is not judged: the result is could not verify.

  /** The parts of the request that a value is made from, each as a text, so that two values can be compared. */
  private asked(given: AnyNode, path: readonly string[] = [], seen = new Set<string>()): string[] {
    this.spend();
    const node = bare(given);
    const all = (nodes: readonly (AnyNode | null)[]) => nodes.flatMap((n) => (n ? this.asked(n, [], seen) : []));
    switch (node.type) {
      case 'Identifier': {
        const b = this.bindingOf.get(node);
        const place = `${b?.id} ${path.join('.')}`;
        if (!b || seen.has(place)) return [];
        seen.add(place);
        return b.sources.flatMap((s) => {
          if (s.at && s.at.start > this.#testAt) return [];
          const full = 'path' in s ? [...s.path.map((k) => k ?? '?'), ...path] : path;
          if (s.kind === 'expression' || s.kind === 'each') return this.asked(s.node, full, seen);
          const isRequest = s.kind === 'parameter' && this.requestKind(s.fn, s.index) !== null;
          if (isRequest) return [`${s.fn.start}/${s.index} ${full.join('.')}`];
          return s.kind === 'import' && s.from === 'next/headers' ? [`${s.name} ${full.join('.')}`] : [];
        });
      }
      case 'MemberExpression': {
        if (node.object.type === 'Super') return [];
        const key = writtenKey(node.property, node.computed) ?? `[${this.nameOf(node.property)}]`;
        return this.asked(node.object, [key, ...path], seen);
      }
      case 'CallExpression': {
        const callee = bare(node.callee);
        if (callee.type !== 'MemberExpression' || callee.object.type === 'Super') return all(node.arguments);
        const root = bare(callee.object);
        if (root.type === 'Identifier' && !this.bindingOf.get(root)) {
          return node.arguments.flatMap((a) => this.asked(a, path, seen));
        }
        const key = writtenKey(callee.property, callee.computed) ?? '?';
        if (TEXT_CALLS.has(key)) return [...this.asked(root, [], seen), ...all(node.arguments)];
        const call = `${key}(${node.arguments.map((a) => this.nameOf(a)).join()})`;
        return this.asked(root, [call, ...path], seen);
      }
      case 'NewExpression': {
        const [part] = path;
        const inner = all(node.arguments);
        return part === undefined || URL_PLACES.has(part) ? inner : inner.map((p) => `${p} ${path.join('.')}`);
      }
      case 'ObjectExpression': {
        const [key, ...rest] = path;
        const values = key === undefined ? [] : this.written(node, key);
        return values.length > 0 ? values.flatMap((v) => this.asked(v, rest, seen)) : all(childrenOf(node));
      }
      default:
        return all(childrenOf(node));
    }
  }

  /** A short text that tells one key or argument from another. It is compared and never shown. */
  private nameOf(node: AnyNode): string {
    if (node.type === 'Literal') return JSON.stringify(String(node.value));
    return node.type === 'Identifier' ? node.name : `@${node.start}`;
  }

  /** True when every part of the request in this value was tested before this place is reached. */
  private isTested(node: AnyNode, path: Path): boolean {
    const left = new Set(
      this.asked(
        node,
        path.map((k) => k ?? '?'),
      ),
    );
    if (left.size === 0) return false;
    const strike = (tests: readonly AnyNode[]): void => {
      for (const t of tests) for (const part of this.compared(t)) left.delete(part);
    };
    for (let at = node, up = this.parents.get(at); up !== undefined; at = up, up = this.parents.get(at)) {
      this.spend();
      if (up.type === 'SwitchStatement') {
        if (up.cases.some((c) => c === at && c.test && this.isOwn(c.test))) {
          for (const part of this.asked(up.discriminant)) left.delete(part);
        }
      } else {
        const test = up.type === 'ForOfStatement' || up.type === 'ForInStatement' ? null : this.decides(up, at);
        if (test) strike([test]);
      }
      if (up.type === 'BlockStatement' || up.type === 'StaticBlock' || up.type === 'SwitchCase') {
        for (const before of up.type === 'SwitchCase' ? up.consequent : up.body) {
          this.spend();
          if (before === at) break;
          strike(this.guards(before));
          if (before.type === 'SwitchStatement') {
            const stops = before.cases.some((c) => c.consequent.some((n) => this.stops(n, true)));
            if (stops && before.cases.some((c) => c.test && this.isOwn(c.test))) {
              for (const part of this.asked(before.discriminant)) left.delete(part);
            }
          }
        }
      }
      if (left.size === 0) return true;
      // Nothing outside the function that is handed the request can test it.
      const own = `${up.start}/`;
      if (isFn(up) && [...left].every((part) => part.startsWith(own))) return false;
    }
    return false;
  }

  /** The tests in a statement that keep the code after it from being reached, or replace what they test. */
  private guards(statement: AnyNode): AnyNode[] {
    if (statement.type === 'IfStatement') {
      const { test, consequent, alternate } = statement;
      return this.stops(consequent) || (alternate && this.stops(alternate)) ? [test] : [];
    }
    if (statement.type === 'TryStatement') return statement.block.body.flatMap((n) => this.guards(n));
    if (statement.type !== 'ExpressionStatement') return [];
    const e = bare(statement.expression);
    if (e.type === 'LogicalExpression') return this.stops(e.right) ? [e.left] : [];
    return e.type === 'CallExpression' && GUARD_NAME.test(calledName(e.callee) ?? '') ? [e, ...e.arguments] : [];
  }

  /** True when a branch leaves, gives a new value, or calls something that may leave. */
  private stops(branch: AnyNode, fromSwitch = false): boolean {
    const stack = [branch];
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      this.spend();
      if (isFn(node)) continue;
      if (['ReturnStatement', 'ThrowStatement', 'ContinueStatement'].includes(node.type)) return true;
      if (node.type === 'BreakStatement' && !fromSwitch) return true;
      if (node.type === 'AssignmentExpression' && this.asked(node.left).length > 0) return true;
      if (node.type === 'CallExpression') {
        const callee = bare(node.callee);
        const name = calledName(callee) ?? '';
        if (callee.type === 'Identifier' ? !NOTES_NAME.test(name) : STOP_NAME.test(name)) return true;
      }
      stack.push(...childrenOf(node));
    }
    return false;
  }

  private isOwn(node: AnyNode): boolean {
    return !this.asksRequest(node);
  }

  /** True when being equal to this says only that something is present, or is not. */
  private tellsPresence(node: AnyNode): boolean {
    const n = bare(node);
    return (n.type === 'Literal' && typeof n.value === 'boolean') || this.follow(n, []).bits === EMPTY;
  }

  /** The parts of the request that a test compares with values that are not the request's. */
  private compared(test: AnyNode): ReadonlySet<string> {
    const known = this.comparisons.get(test);
    if (known !== undefined) return known;
    const out = new Set<string>();
    this.comparisons.set(test, out);
    const take = (nodes: readonly AnyNode[]): void => {
      const before = this.#testAt;
      this.#testAt = test.start;
      for (const n of nodes) for (const part of this.asked(n)) out.add(part);
      this.#testAt = before;
    };
    const seen = new Set<Binding>();
    const stack = [test];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      this.spend();
      const node = bare(next);
      if (isFn(node)) continue;
      if (node.type === 'Identifier') {
        // A test kept in a variable, or one that decides what the variable is given.
        const b = this.bindingOf.get(node);
        if (!b || seen.has(b)) continue;
        seen.add(b);
        for (const s of b.sources) {
          if (s.kind === 'expression' && s.path.length === 0) stack.push(s.node);
          for (let at = s.at, up = at && this.parents.get(at); at && up && at !== b.scope.node; ) {
            this.spend();
            const decides = this.decides(up, at);
            if (decides) stack.push(decides);
            at = up;
            up = this.parents.get(at);
          }
        }
        continue;
      }
      if (node.type === 'BinaryExpression' && ['==', '===', '!=', '!=='].includes(node.operator)) {
        for (const [one, other] of [
          [node.left, node.right],
          [node.right, node.left],
        ] as const) {
          if (bare(one).type !== 'UnaryExpression' && this.isOwn(other) && !this.tellsPresence(other)) take([one]);
        }
      } else if (node.type === 'BinaryExpression' && node.operator === 'in') {
        if (this.isOwn(node.right)) take([node.left]);
      } else if (node.type === 'MemberExpression' && node.computed && node.object.type !== 'Super') {
        if (this.isOwn(node.object)) take([node.property]);
      } else if (node.type === 'CallExpression') {
        const callee = bare(node.callee);
        const name = calledName(callee) ?? '';
        const of = callee.type === 'MemberExpression' && callee.object.type !== 'Super' ? bare(callee.object) : null;
        const root = of ?? callee;
        const builtIn = root.type === 'Identifier' && !this.bindingOf.get(root) && TELLS_LITTLE.has(root.name);
        if (of === null || builtIn) {
          // A function of the seller's own may hold any test, so what it is given counts as tested.
          if (!builtIn) take(node.arguments);
          else if (name === 'hasOwn' && node.arguments[0] && this.isOwn(node.arguments[0]))
            take(node.arguments.slice(1));
        } else if (['test', 'exec', 'match'].includes(name) || !this.isOwn(of)) continue;
        else if (LOOKUPS.has(name) || !TEXT_CALLS.has(name)) take(node.arguments);
      }
      stack.push(...childrenOf(node));
    }
    return out;
  }

  // ---- The places: the published client, and a fetch to /verify or /settle ----

  /** The package or file that a namespace, a require or an import() gives. */
  private moduleOf(given: AnyNode, depth = 0): string | null {
    this.spend();
    const node = bare(given);
    if (depth > 4) return null;
    if (node.type === 'ImportExpression') return node.source.type === 'Literal' ? String(node.source.value) : null;
    if (node.type === 'CallExpression') {
      const [from] = node.arguments;
      return calledName(node.callee) === 'require' && from?.type === 'Literal' ? String(from.value) : null;
    }
    const sources = node.type === 'Identifier' ? this.bindingOf.get(node)?.sources : undefined;
    const only = sources?.length === 1 ? sources[0] : undefined;
    if (only?.kind === 'import') return only.name === '*' || only.name === 'default' ? only.from : null;
    return only?.kind === 'expression' && only.path.length === 0 ? this.moduleOf(only.node, depth + 1) : null;
  }

  /** Whether an expression is the published class: sure, something of that name, or null. */
  private classOf(given: AnyNode, wanted: Published = CLIENT): 'sure' | 'unsure' | null {
    this.spend();
    const node = bare(given);
    if (node.type === 'MemberExpression') {
      if (writtenKey(node.property, node.computed) !== wanted || node.object.type === 'Super') return null;
      return PUBLISHED.test(this.moduleOf(node.object) ?? '') ? 'sure' : 'unsure';
    }
    if (node.type !== 'Identifier') return null;
    const b = this.bindingOf.get(node);
    if (!b) return node.name === wanted ? 'sure' : null;
    return this.classOfBinding(b, wanted);
  }

  private classOfBinding(b: Binding, wanted: Published): 'sure' | 'unsure' | null {
    const classes = this.classes[wanted];
    const known = classes.get(b);
    if (known !== undefined) return known;
    classes.set(b, null);
    this.#classDepth++;
    const all = b.sources.map((s) => {
      if (s.kind === 'import' && s.name === wanted) return PUBLISHED.test(s.from) ? 'sure' : 'unsure';
      if (s.kind === 'expression' && s.path.length === 0) return this.classOf(s.node, wanted);
      if (!('path' in s) || s.path.at(-1) !== wanted) return null;
      const whole = s.kind === 'expression' && s.path.length === 1 ? this.moduleOf(s.node) : null;
      return PUBLISHED.test(whole ?? '') ? 'sure' : 'unsure';
    });
    this.#classDepth--;
    const sure = all.length > 0 && all.every((c) => c === 'sure');
    const found = sure ? 'sure' : b.name === wanted || all.some((c) => c !== null) ? 'unsure' : null;
    // Found while another name was being looked at, a null may only mean that the two are given to each other.
    if (found === null && this.#classDepth > 0) classes.delete(b);
    else classes.set(b, found);
    return found;
  }

  private unclear(problem: SourceProblem, node: AnyNode): void {
    this.findings.unclear.push({ problem, line: this.lineOf(node.start) });
  }

  private judge(node: AnyNode, found: Value, client: 'sure' | 'unsure' | null): void {
    let bits = found.bits || UNKNOWN;
    if (bits & REQUEST && onOwnHost(found.texts)) bits = (bits & ~REQUEST) | PICKED;
    const line = this.lineOf(node.start);
    this.findings.places++;
    if (bits & REQUEST) this.findings.fromRequest.push(line);
    else if (client === 'unsure') this.unclear('client-not-followed', node);
    else if (bits & TESTED) this.unclear('request-tested', node);
    else if (bits & PICKED) this.unclear('request-picks', node);
    else if (bits & UNKNOWN) this.unclear('not-followed', node);
    else if (bits & EMPTY && client === null) this.unclear('not-followed', node);
    else if (bits & EMPTY && !(bits & SETTING)) this.unclear('no-url', node);
    else if (bits & EMPTY) this.findings.emptySetting.push(line);
  }

  private judgeClients(): void {
    for (const node of this.news) {
      if (node.type !== 'NewExpression') continue;
      const client = this.classOf(node.callee);
      if (client === null) continue;
      this.made.add(node);
      const [options] = node.arguments;
      this.judge(node, options === undefined ? value(EMPTY, '') : this.follow(options, ['url']), client);
    }
  }

  /** What an expression may give, when a client is looked for. */
  private gives(given: AnyNode, path: Path = [], depth = 0): number {
    this.spend();
    const node = bare(given);
    const go = (n: AnyNode, p: Path = path): number => this.gives(n, p, depth + 1);
    const whole = path.length === 0;
    if (depth > 20) return UNSEEN;
    switch (node.type) {
      case 'Identifier': {
        const b = this.bindingOf.get(node);
        if (!b) return whole && node.name === 'undefined' ? MISSING : UNSEEN;
        return b.sources.reduce((all, s) => {
          if (s.kind === 'expression') return all | go(s.node, [...s.path, ...path]);
          if (s.kind === 'none' && whole) return all | MISSING;
          if (s.kind === 'function' && whole) return all | OTHER;
          if (s.kind === 'parameter' && whole && this.handedClient.has(`${s.fn.start}/${s.index}`)) return all | KEPT;
          const parts = s.kind === 'parameter' ? [...s.path, ...path] : [null];
          const isRequest = s.kind === 'parameter' && this.requestKind(s.fn, s.index) !== null;
          return all | (isRequest && parts.every((k) => REQUEST_NAMES.has(k ?? '') || k === 'raw') ? OTHER : UNSEEN);
        }, 0);
      }
      case 'MemberExpression':
        if (node.object.type === 'Super') return UNSEEN;
        return go(node.object, [writtenKey(node.property, node.computed), ...path]);
      case 'NewExpression':
        if (!whole) return UNSEEN;
        return this.made.has(node) ? MADE : OTHER;
      case 'ObjectExpression': {
        const [key, ...rest] = path;
        if (key === undefined) return OTHER;
        const values = key === null ? [] : this.written(node, key);
        if (values.length === 0) return UNSEEN;
        return this.inside(values.reduce((all, v) => all | go(v, rest), 0));
      }
      case 'ArrayExpression': {
        const [key, ...rest] = path;
        if (key === undefined) return OTHER;
        const item = /^\d+$/.test(key ?? '') ? node.elements[Number(key)] : undefined;
        const items = key === null || key === EACH ? node.elements : [item ?? null];
        return this.inside(items.reduce((all, e) => all | (e ? go(e, rest) : UNSEEN), 0) || UNSEEN);
      }
      case 'ConditionalExpression':
        return go(node.consequent) | go(node.alternate);
      case 'LogicalExpression':
        if (node.operator === '&&') return MISSING | go(node.right);
        return (go(node.left) & ~MISSING) | go(node.right);
      case 'AssignmentExpression':
        return node.operator === '=' ? go(node.right) : UNSEEN;
      case 'Literal':
        return whole ? (node.value === null && !node.regex ? MISSING : OTHER) : UNSEEN;
      case 'ThisExpression':
      case 'TemplateLiteral':
      case 'BinaryExpression':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return whole ? OTHER : UNSEEN;
      default:
        return UNSEEN;
    }
  }

  private inside(found: number): number {
    return found & MADE ? (found & ~MADE) | KEPT : found;
  }

  /** A client whose address is written after it is made. */
  private judgeWrites(): void {
    const held = MADE | KEPT;
    for (const call of this.calls) {
      if (call.type !== 'CallExpression' || this.made.size === 0) continue;
      const given = call.arguments.flatMap((a, i) => (this.gives(a) & held ? [i] : []));
      if (given.length === 0) continue;
      for (const { fn } of this.functionsIn(call.callee))
        for (const i of given) this.handedClient.add(`${fn.start}/${i}`);
    }
    for (const { target, right, path } of this.memberWrites) {
      const t = bare(target);
      if (t.type !== 'MemberExpression' || t.object.type === 'Super') continue;
      if (t.property.type === 'PrivateIdentifier') continue;
      const key = writtenKey(t.property, t.computed);
      if (key !== null && key !== 'url') continue;
      const object = this.gives(t.object);
      if (key === null) {
        if (object & held) this.unclear('client-not-followed', t);
      } else if (object & MADE) this.judge(t, right === null ? unknown : this.follow(right, path), null);
      else if (object & KEPT || (object & UNSEEN && (this.made.size > 0 || (right && this.asksRequest(right))))) {
        this.unclear('client-not-followed', t);
      }
    }
    for (const call of this.calls) {
      if (call.type !== 'CallExpression') continue;
      const callee = bare(call.callee);
      const root = callee.type === 'MemberExpression' ? bare(callee.object) : null;
      if (root?.type !== 'Identifier' || !['Object', 'Reflect'].includes(root.name)) continue;
      const name = calledName(callee) ?? '';
      const [first, ...others] = call.arguments;
      if (first === undefined || !/^(?:assign|set|setPrototypeOf|define)/.test(name)) continue;
      // Whether the address is named in what is written, is plainly not, or cannot be told.
      const names = others.map((a) => {
        const n = bare(a);
        if (n.type === 'Literal') return n.value === 'url';
        if (n.type !== 'ObjectExpression') return null;
        if (this.written(n, 'url').length > 0) return true;
        return n.properties.every((p) => p.type === 'Property' && writtenKey(p.key, p.computed) !== null)
          ? false
          : null;
      });
      const [key] = names;
      const mayBe = name === 'assign' || name === 'defineProperties' ? names.some((n) => n !== false) : key !== false;
      const object = this.gives(first);
      if ((object & held && mayBe) || (object & UNSEEN && this.made.size > 0 && names.includes(true))) {
        this.unclear('client-not-followed', call);
      }
    }
    for (const node of this.news) {
      const [first] = node.type === 'NewExpression' && calledName(node.callee) === 'Proxy' ? node.arguments : [];
      if (first && this.gives(first) & held) this.unclear('client-not-followed', node);
    }
    for (const node of this.constructors) {
      const of = node.type === 'MemberExpression' && node.object.type !== 'Super' ? this.gives(node.object) : 0;
      if (of & held) this.unclear('client-not-followed', node);
    }
    for (const node of this.withs) this.unclear('client-not-followed', node);
  }

  /** The published resource server, which makes a client of its own when it is given none. */
  private judgeServers(): void {
    for (const node of this.news) {
      if (node.type !== 'NewExpression' || this.classOf(node.callee, SERVER) === null) continue;
      const [clients] = node.arguments;
      const found = clients === undefined ? MISSING : this.clientsIn(clients);
      if (found & MISSING) {
        this.findings.places++;
        this.unclear('no-client', node);
      } else if (found & ~(MADE | KEPT)) this.unclear('client-not-followed', node);
    }
  }

  /** The same as gives, for one client or a list of them. An empty list counts as none. */
  private clientsIn(given: AnyNode, depth = 0): number {
    const node = bare(given);
    if (node.type === 'ArrayExpression') {
      if (node.elements.length === 0) return MISSING;
      return node.elements.reduce((all, e) => {
        const found = e === null ? UNSEEN : this.gives(e);
        return all | (found & MISSING ? UNSEEN : found);
      }, 0);
    }
    const b = node.type === 'Identifier' ? this.bindingOf.get(node) : null;
    const only = b?.sources.length === 1 ? b.sources[0] : undefined;
    if (b && depth < 5 && only?.kind === 'expression' && only.path.length === 0) {
      const found = this.clientsIn(only.node, depth + 1);
      return bare(only.node).type === 'ArrayExpression' && this.changes(b, [null]).length > 0 ? found | UNSEEN : found;
    }
    return this.gives(node);
  }

  /** The classes used in any other way, such as being extended, handed to a function or exported. */
  private judgeClasses(): void {
    const uses = [...this.classUses];
    const packages = [...this.packages];
    for (const b of this.bindings) {
      if (this.classOfBinding(b, CLIENT) !== null || this.classOfBinding(b, SERVER) !== null) uses.push(...b.refs);
      const [first] = b.refs;
      if (first && PUBLISHED.test(this.moduleOf(first) ?? '')) packages.push(...b.refs);
    }
    for (const node of uses) {
      this.spend();
      if (!this.targets.has(node) && !this.plainUse(node)) this.unclear('client-not-followed', node);
    }
    for (const node of packages) {
      this.spend();
      const published = PUBLISHED.test(this.moduleOf(node) ?? '');
      if (published && !this.targets.has(node) && !this.plainPackageUse(node))
        this.unclear('client-not-followed', node);
    }
  }

  /** The nearest node around this one that is not just brackets, await or optional chaining, and what it holds. */
  private around(node: AnyNode): { at: AnyNode; up: AnyNode | undefined } {
    let at = node;
    let up = this.parents.get(at);
    while (up && ['ChainExpression', 'ParenthesizedExpression', 'AwaitExpression'].includes(up.type)) {
      at = up;
      up = this.parents.get(at);
    }
    return { at, up };
  }

  private plainUse(node: AnyNode): boolean {
    const { at, up } = this.around(node);
    switch (up?.type) {
      case 'NewExpression':
        return up.callee === at;
      case 'VariableDeclarator': {
        // Exported, it may be used under a name that no other file would be asked about.
        const list = this.parents.get(up);
        return up.id.type === 'Identifier' && !(list && this.parents.get(list)?.type === 'ExportNamedDeclaration');
      }
      case 'AssignmentExpression':
        return up.left.type === 'Identifier';
      case 'BinaryExpression':
        return up.operator === 'instanceof';
      case 'UnaryExpression':
      case 'ExpressionStatement':
        return true;
      default:
        return false;
    }
  }

  /** True when a use of a whole published package shows which part of it is taken. */
  private plainPackageUse(node: AnyNode): boolean {
    const { at, up } = this.around(node);
    if (up?.type === 'ExpressionStatement') return true;
    if (up?.type === 'MemberExpression') {
      const key = up.object === at ? writtenKey(up.property, up.computed) : null;
      return key !== null && key !== 'then' && key !== 'default';
    }
    if (up?.type !== 'VariableDeclarator') return false;
    if (up.id.type === 'Identifier') return true;
    return (
      up.id.type === 'ObjectPattern' &&
      up.id.properties.every((p) => p.type === 'RestElement' || writtenKey(p.key, p.computed) !== null)
    );
  }

  private isFetch(callee: AnyNode, depth = 0): boolean {
    this.spend();
    const c = bare(callee);
    if (calledName(c) === 'fetch') return true;
    const sources = c.type === 'Identifier' && depth < 5 ? (this.bindingOf.get(c)?.sources ?? []) : [];
    return sources.some((s) => {
      if (s.kind === 'import') return s.name === 'fetch';
      return s.kind === 'expression' && s.path.length === 0 && this.isFetch(s.node, depth + 1);
    });
  }

  private judgeFetches(): void {
    const followed = new Set<AnyNode>();
    for (const node of this.calls) {
      if (node.type !== 'CallExpression' || !this.isFetch(node.callee)) continue;
      const [address] = node.arguments;
      this.marking = followed;
      const found = address === undefined ? unknown : this.follow(address, []);
      this.marking = null;
      if (found.texts.some((t) => ENDS_AS_FACILITATOR.test(t))) this.judge(node, found, null);
      // An address followed all the way that ends in anything else is not a facilitator's, and an unknown one with
      // its host written in the code cannot lead anywhere else. One that the request gives could be anything.
      else if (
        !found.bits ||
        found.texts.some(
          (t) =>
            (found.bits & UNKNOWN && /[\0\uE000]$/.test(t) && !FIXED_HOST.test(t)) ||
            (found.bits & SENDER && t.endsWith(SENT) && !OWN_HOST.test(t)),
        )
      ) {
        this.unclear('fetch-not-followed', node);
      }
    }
    // An address of the right shape that no fetch above was given, such as one handed to another client.
    for (const node of this.texts) {
      this.spend();
      const up = this.parents.get(node);
      if (followed.has(node) || (up && this.registers.has(up)) || !this.namesFacilitator(node)) continue;
      const { texts } = this.follow(node, []);
      if (texts.some((t) => /[\0\uE000]/.test(t) && ENDS_AS_FACILITATOR.test(t))) {
        this.unclear('address-not-followed', node);
      }
    }
  }

  /** A quick look, so that only texts that say verify or settle are followed. */
  private namesFacilitator(node: AnyNode): boolean {
    const says = (text: unknown) => typeof text === 'string' && /(?:verify|settle)\/?(?:[?#]|$)/.test(text);
    if (node.type === 'TemplateLiteral') return node.quasis.some((q) => says(q.value.cooked));
    if (node.type === 'BinaryExpression') {
      return node.operator === '+' && [node.left, node.right].some((n) => n.type === 'Literal' && says(n.value));
    }
    const [first] = node.type === 'NewExpression' ? node.arguments : [];
    return first?.type === 'Literal' && says(first.value);
  }
}

const inOrder = (lines: readonly number[]): number[] => [...new Set(lines)].sort((a, b) => a - b);

/** Everything found in one file. A file that needs too much work keeps what was found, and is marked incomplete. */
export function findFacilitatorSources(
  program: AnyNode,
  lineOf: (at: number) => number,
  work = MAX_WORK,
): SourceFindings {
  const follower = new Follower(program, lineOf, work);
  const { findings } = follower;
  try {
    follower.run();
  } catch {
    findings.incomplete = true;
  }
  const seen = new Set<string>();
  return {
    ...findings,
    fromRequest: inOrder(findings.fromRequest),
    emptySetting: inOrder(findings.emptySetting),
    unclear: findings.unclear
      .filter(({ problem, line }) => !seen.has(`${problem} ${line}`) && seen.add(`${problem} ${line}`))
      .sort((a, b) => a.line - b.line),
  };
}
