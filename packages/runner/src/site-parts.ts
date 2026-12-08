// The real clock, timer, DNS resolver, Node settings and own addresses, for the gate. The
// rules that use them are in other files and take them as inputs, so those files need none of their own.
// Loading this file does nothing, and only the gate uses it.
//
// Each step, which is the address lookup or one proof check, gets a resolver and an abort signal of its own.
// Cancelling a step stops only that step's lookups and request. A fresh resolver also starts with nothing
// remembered from an earlier step. It asks each of this computer's DNS servers at most once.
import { Resolver } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';

/** Milliseconds for one DNS server, and how many times each is asked. */
export const RESOLVER_OPTIONS = Object.freeze({ timeout: 5000, tries: 1 });

// Both types are written out, because the build cannot name a type it has to work out from AbortController.
export interface SiteStep {
  readonly resolve4: (host: string) => Promise<unknown>;
  readonly resolve6: (host: string) => Promise<unknown>;
  readonly resolveTxt: (name: string) => Promise<unknown>;
  readonly resolveCname: (name: string) => Promise<unknown>;
  /** For this step's request. */
  readonly signal: AbortSignal;
  readonly cancel: () => void;
}
export interface SiteParts {
  /** Whole seconds. */
  readonly now: () => number;
  readonly startTimer: (ms: number, done: () => void) => () => void;
  readonly newStep: () => SiteStep;
  readonly ownAddresses: () => readonly string[] | null;
  /** Not a copy: the rules look only for the names they refuse. */
  readonly settings: () => unknown;
  readonly startupFlags: () => unknown;
}

/** A step that does its lookups with this resolver, which nothing else may use. */
export function newStepOn(resolver: Resolver): SiteStep {
  const controller = new AbortController();
  return Object.freeze({
    resolve4: (host: string) => resolver.resolve4(host),
    resolve6: (host: string) => resolver.resolve6(host),
    resolveTxt: (name: string) => resolver.resolveTxt(name),
    resolveCname: (name: string) => resolver.resolveCname(name),
    signal: controller.signal,
    cancel: () => {
      controller.abort();
      resolver.cancel();
    },
  });
}

/** This computer's addresses as text, or null if they cannot be read. The rules refuse null or an empty list. */
function ownAddresses(): readonly string[] | null {
  try {
    return Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((item) => item.address));
  } catch {
    return null;
  }
}

/** Each is read when it is called, not before. */
export const realParts: SiteParts = Object.freeze({
  now: () => Math.floor(Date.now() / 1000),
  startTimer: (ms: number, done: () => void) => {
    const timer = setTimeout(done, ms);
    return () => clearTimeout(timer);
  },
  newStep: () => newStepOn(new Resolver(RESOLVER_OPTIONS)),
  ownAddresses,
  settings: () => process.env,
  startupFlags: () => process.execArgv,
});
