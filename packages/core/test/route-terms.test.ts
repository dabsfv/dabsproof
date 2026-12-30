// The live report's one information line for the route's own payment flow and transfer method. It is
// there only when at least one is stated, shows only values on the fixed lists (anything else is other,
// never the route's own text), and changes no outcome, count, note, exit code or JSON field. With no
// route terms, every report is exactly as before. All inputs are invented and fixed.
import { brand } from '@dabsproof/brand';
import { describe, expect, it } from 'vitest';
import {
  buildLiveReportDocument,
  type LiveCheckResult,
  PAYMENT_FLOWS,
  ROUTE_TERMS_TEXT,
  renderJson,
  renderMarkdown,
  renderTerminal,
  TRANSFER_METHODS,
} from '../src/index.js';
import { lintWording } from '../src/lint/wording.js';

const SERVICE = '127.0.0.1:4319';
const RESULTS: LiveCheckResult[] = [
  {
    checkId: 'X402-02',
    checkVersion: 2,
    subCheckId: 'X402-02.balance-race',
    outcome: 'found-no-problem',
    verifiedBy: 'run',
    settlementPath: 'local-facilitator',
    counts: { copies: 2, sent: 2, delivered: 1, refused: 1, unclear: 0 },
    note: null,
  },
];
const doc = (terms?: unknown, results: readonly unknown[] = RESULTS, counted?: number) =>
  buildLiveReportDocument(brand.productName, SERVICE, results as LiveCheckResult[], counted, terms as never);
const FLOW = ROUTE_TERMS_TEXT.paymentFlowLabel;
const METHOD = ROUTE_TERMS_TEXT.transferMethodLabel;
/** The lines of the terminal output that carry either label. */
const lines = (terms?: unknown) =>
  renderTerminal(doc(terms))
    .split('\n')
    .filter((l) => l.includes(FLOW) || l.includes(METHOD));

describe('the route terms line', () => {
  it('has fixed lists and fixed labels that pass the wording lint', () => {
    expect([...PAYMENT_FLOWS]).toEqual(['upfront', 'escrow', 'authorization']);
    expect([...TRANSFER_METHODS]).toEqual(['eip3009', 'permit2', 'erc7710']);
    expect(ROUTE_TERMS_TEXT).toEqual({
      paymentFlowLabel: 'Payment flow stated by the route:',
      transferMethodLabel: 'Transfer method stated by the route:',
      other: 'other',
    });
    for (const s of Object.values(ROUTE_TERMS_TEXT)) expect(lintWording(s), s).toEqual([]);
  });

  it('is one line with both, or with the one that is stated', () => {
    expect(lines({ paymentFlow: 'upfront', transferMethod: 'eip3009' })).toEqual([
      `${FLOW} upfront. ${METHOD} eip3009.`,
    ]);
    expect(lines({ paymentFlow: 'escrow' })).toEqual([`${FLOW} escrow.`]);
    expect(lines({ transferMethod: 'permit2' })).toEqual([`${METHOD} permit2.`]);
    expect(lines({ transferMethod: 'erc7710' })).toEqual([`${METHOD} erc7710.`]);
    for (const f of PAYMENT_FLOWS) expect(lines({ paymentFlow: f })).toEqual([`${FLOW} ${f}.`]);
    for (const m of TRANSFER_METHODS) expect(lines({ transferMethod: m })).toEqual([`${METHOD} ${m}.`]);
  });

  it('shows any value off the lists as other, never the route’s own text', () => {
    const off = [
      'zq-flow',
      'Upfront',
      ' upfront',
      'upfront ',
      'EIP3009',
      'eip-3009',
      'EIP-3009',
      'permit-2',
      'ERC7710',
      'erc-7710',
    ];
    for (const v of [...off, 'transaction-proof', 'other', '', 1, true, {}, ['upfront']]) {
      const out = lines({ paymentFlow: v, transferMethod: v });
      expect(out, JSON.stringify(v)).toEqual([`${FLOW} other. ${METHOD} other.`]);
    }
    const all = [renderTerminal, renderMarkdown, renderJson].map((r) =>
      r(doc({ paymentFlow: 'zq-flow', transferMethod: 'zq-method' })),
    );
    for (const out of all) expect(out.includes('zq-')).toBe(false);
  });

  it('is left out when neither is stated, or the facts cannot be read', () => {
    const before = doc();
    const getter = Object.defineProperty({}, 'paymentFlow', {
      get() {
        throw new Error('zq');
      },
    });
    for (const t of [undefined, null, {}, { paymentFlow: undefined, transferMethod: null }, 'upfront', 7, getter]) {
      const d = doc(t);
      expect(d, String(t)).toEqual(before);
      expect(lines(t)).toEqual([]);
    }
  });

  it('changes no outcome, count, note, exit code or JSON field, in a report with problems and notes too', () => {
    const mixed = [
      ...RESULTS,
      {
        ...RESULTS[0],
        outcome: 'found-a-problem',
        counts: { copies: 2, sent: 2, delivered: 2, refused: 0, unclear: 0 },
      },
      { ...RESULTS[0], outcome: 'could-not-verify', note: 'settlement-pending' },
    ];
    for (const results of [RESULTS, mixed, []]) {
      const plain = doc(undefined, results, 12);
      const stated = doc({ paymentFlow: 'upfront', transferMethod: 'zq-method' }, results, 12);
      expect(stated.json).toEqual(plain.json);
      expect(renderJson(stated)).toBe(renderJson(plain));
      // The blocks are the same but for one paragraph, just before the requests-counted line.
      const extra = stated.blocks.filter((b) => !plain.blocks.some((p) => JSON.stringify(p) === JSON.stringify(b)));
      expect(extra).toEqual([{ type: 'para', text: [{ t: `${FLOW} upfront. ${METHOD} other.` }] }]);
      const i = stated.blocks.findIndex((b) => JSON.stringify(b) === JSON.stringify(extra[0]));
      expect(stated.blocks.filter((_, j) => j !== i)).toEqual(plain.blocks);
    }
  });
});
