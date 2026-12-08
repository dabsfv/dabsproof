// The real clock, timer, DNS resolver, Node settings and own addresses, for the gate, a later step. The
// rules that use them are in other files and take them as inputs, so those files need none of their own.
// Loading this file does nothing, and nothing in the runner uses it yet.
//
// Each step, which is the address lookup or one proof check, gets a resolver and an abort signal of its own.
// Cancelling a step stops only that step's lookups and request. A fresh resolver also starts with nothing
// remembered from an earlier step. It asks each of this computer's DNS servers at most once.
import { Resolver } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';

/** Milliseconds for one DNS server, and how many times each is asked. */
export const RESOLVER_OPTIONS = Object.freeze({ timeout: 5000, tries: 1 });

/** A step that does its lookups with this resolver, which nothing else may use. */
export function newStepOn(resolver: Resolver) {
  const controller = new AbortController();
  return Object.freeze({
    resolve4: (host: string): Promise<unknown> => resolver.resolve4(host),
    resolve6: (host: string): Promise<unknown> => resolver.resolve6(host),
    resolveTxt: (name: string): Promise<unknown> => resolver.resolveTxt(name),
    resolveCname: (name: string): Promise<unknown> => resolver.resolveCname(name),
    /** For this step's request. */
    signal: controller.signal,
    cancel: (): void => {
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
export const realParts = Object.freeze({
  /** Whole seconds. */
  now: (): number => Math.floor(Date.now() / 1000),
  startTimer: (ms: number, done: () => void): (() => void) => {
    const timer = setTimeout(done, ms);
    return () => clearTimeout(timer);
  },
  newStep: () => newStepOn(new Resolver(RESOLVER_OPTIONS)),
  ownAddresses,
  /** Not a copy: the rules look only for the names they refuse. */
  settings: (): unknown => process.env,
  startupFlags: (): unknown => process.execArgv,
});
