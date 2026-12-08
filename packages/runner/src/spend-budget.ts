// One spending counter for a whole run against an outside site. A price is added to the total before anything
// is signed, and the total only ever goes up: there is no way to give an amount back, whatever happens to the
// payment later. It never asks how a payment ended.
//
// The limits come from the authorisation, which can lower this tool's own limits but never raise them. The
// authorisation reader refuses a higher one first, and this counter refuses it again, never reducing it.
// Amounts are whole units of test USDC as plain digits. A refusal counts nothing. The loopback live script
// does not use this. No network, file, clock, environment, key or signing.

// 0.01 and 0.1 test USDC. The authorisation reader has its own copies. A test keeps them the same.
const MAX_PER_SIGNATURE = 10_000n;
const MAX_PER_RUN = 100_000n;

export type SpendCode = 'spend-amount' | 'spend-signature-limit' | 'spend-run-limit';

/** From the authorisation. Both must be given, so that neither limit can be left out by mistake. */
export interface SpendLimits {
  readonly perSignature: string;
  readonly perRun: string;
}

export type SpendResult =
  /** before: everything reserved before this amount. */
  | { readonly ok: true; readonly amount: string; readonly before: string }
  | { readonly ok: false; readonly code: SpendCode };

const WHOLE = /^[1-9][0-9]{0,77}$/;
/** Text only, above zero, with no sign, point, space or leading zero; or null. */
const units = (value: unknown): bigint | null =>
  typeof value === 'string' && WHOLE.test(value) ? BigInt(value) : null;
const no = (code: SpendCode): SpendResult => Object.freeze({ ok: false, code });

export class SpendBudget {
  readonly #perSignature: bigint;
  readonly #perRun: bigint;
  #reserved = 0n;

  constructor(limits: SpendLimits) {
    const { perSignature, perRun } = limits ?? {};
    const signature = units(perSignature);
    const run = units(perRun);
    if (signature === null || run === null || run < signature) throw new Error('spend-budget-limits-invalid');
    if (signature > MAX_PER_SIGNATURE || run > MAX_PER_RUN) throw new Error('spend-budget-limits-invalid');
    this.#perSignature = signature;
    this.#perRun = run;
  }

  /** Adds one payment's price to the total for good, or refuses and adds nothing. */
  reserve(amount: unknown): SpendResult {
    const price = units(amount);
    if (price === null) return no('spend-amount');
    if (price > this.#perSignature) return no('spend-signature-limit');
    const before = this.#reserved;
    if (before + price > this.#perRun) return no('spend-run-limit');
    this.#reserved = before + price;
    return Object.freeze({ ok: true, amount: String(price), before: String(before) });
  }

  /** Read-only: everything reserved so far. */
  reserved(): string {
    return String(this.#reserved);
  }
}
