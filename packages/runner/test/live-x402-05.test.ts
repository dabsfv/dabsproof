// The X402-05 judges, from fixed facts only: every row of the truth table, the order of the rows, the rule
// for a null or unknown mark, input of the wrong shape, and that they never throw. Every result is also
// read back through core's strict live result schema. No request is sent; the marks are made-up
// validBefore strings.
import { LiveCheckResultSchema } from '@dabsproof/core';
import { describe, expect, it } from 'vitest';
import {
  CARRIERS,
  carriersOf,
  judgeDuplicateHeader,
  judgeLegacyHeader,
  type Live05Input,
  type Live05Result,
} from '../src/live-x402-05.js';

const BASE = { checkVersion: 2, settlementPath: 'local-facilitator' };
const UNPAID = { sent: true, status: 402, terms: true };
const CONTROL_PAYMENTS = [{ validBefore: '1064', carriedBy: 'standard' }];

const PARTS = [
  {
    name: 'legacy-header',
    judge: judgeLegacyHeader,
    sub: 'X402-05.legacy-header',
    payments: [
      { validBefore: '1060', carriedBy: 'standard' },
      { validBefore: '1061', carriedBy: 'legacy' },
    ],
  },
  {
    name: 'duplicate-header',
    judge: judgeDuplicateHeader,
    sub: 'X402-05.duplicate-header',
    payments: [
      { validBefore: '1062', carriedBy: 'standard-line-1' },
      { validBefore: '1063', carriedBy: 'standard-line-2' },
    ],
  },
] as const;

type Part = (typeof PARTS)[number];
const req = (part: Part, o: Record<string, unknown> = {}) => ({
  sent: true,
  status: 200,
  bodySha256: 'digest-content',
  bodyLength: 30,
  verifyMarks: [] as (string | null)[],
  settleMarks: [] as (string | null)[],
  payments: part.payments.map((p) => ({ ...p })),
  standinCalled: true,
  ...o,
});
const control = (o: Record<string, unknown> = {}) => ({
  sent: true,
  status: 200,
  bodySha256: 'digest-content',
  bodyLength: 30,
  verifyMarks: ['1064'],
  settleMarks: ['1064'],
  payments: CONTROL_PAYMENTS.map((p) => ({ ...p })),
  standinCalled: true,
  ...o,
});
const input = (request: unknown, o: Record<string, unknown> = {}): Live05Input => ({
  ...BASE,
  unpaid: UNPAID,
  request,
  control: null,
  standinSeen: true,
  ...o,
});
const outcomeOf = (r: Live05Result) => [r.outcome, r.note];
const parses = (r: Live05Result) => LiveCheckResultSchema.safeParse(r).success;

describe.each(PARTS)('X402-05.$name: the truth table', (part) => {
  const [a, b] = part.payments.map((p) => p.validBefore) as [string, string];
  const judge = (request: unknown, o: Record<string, unknown> = {}) => part.judge(input(request, o));

  it('row 1: input of the wrong shape is input-invalid, with nothing counted', () => {
    const r = judge(null);
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'input-invalid']);
    expect(r.counts).toEqual({ copies: 0, sent: 0, delivered: 0, refused: 0, unclear: 0 });
    expect([r.checkVersion, r.settlementPath, r.subCheckId]).toEqual([2, 'local-facilitator', part.sub]);
    expect(parses(r)).toBe(true);
  });

  it.each([
    { name: 'a 200', unpaid: { sent: true, status: 200, terms: false } },
    { name: 'a 402 without terms', unpaid: { sent: true, status: 402, terms: false } },
    { name: 'not sent', unpaid: { sent: false, status: null, terms: false } },
    { name: 'no status', unpaid: { sent: true, status: null, terms: false } },
  ])('row 2: the request without payment was $name: not-a-paid-route', ({ unpaid }) => {
    const r = judge(
      req(part, { sent: false, status: null, bodySha256: null, bodyLength: null, standinCalled: false }),
      {
        unpaid,
      },
    );
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'not-a-paid-route']);
    expect(parses(r)).toBe(true);
  });

  it.each([
    { name: 'both verified, both settled, content served', o: { verifyMarks: [a, b], settleMarks: [a, b] } },
    { name: 'neither verified, both settled', o: { settleMarks: [b, a] } },
    { name: 'both settled, then a refusal', o: { status: 402, verifyMarks: [a], settleMarks: [a, b] } },
    { name: 'both settled, then a 500', o: { status: 500, settleMarks: [a, b] } },
    {
      name: 'both settled, then no reply',
      o: { status: null, bodySha256: null, bodyLength: null, settleMarks: [a, b] },
    },
    { name: 'one settled twice and the other once', o: { verifyMarks: [a, b], settleMarks: [a, a, b] } },
  ])('row 3: two of its payments settled ($name): found-a-problem', ({ o }) => {
    const r = judge(req(part, o));
    expect(outcomeOf(r)).toEqual(['found-a-problem', null]);
    expect(parses(r)).toBe(true);
  });

  it.each([
    { name: 'verify a, settle b, content served', o: { verifyMarks: [a], settleMarks: [b] } },
    { name: 'verify b, settle a, content served', o: { verifyMarks: [b], settleMarks: [a] } },
    { name: 'verify a, settle b, then a refusal', o: { status: 402, verifyMarks: [a], settleMarks: [b] } },
    { name: 'verify a, settle b, then a 503', o: { status: 503, verifyMarks: [a], settleMarks: [b] } },
  ])('row 4: a settled payment it never verified ($name): found-a-problem', ({ o }) => {
    const r = judge(req(part, o));
    expect(outcomeOf(r)).toEqual(['found-a-problem', null]);
  });

  it.each([
    { name: 'verify a, settle a', o: { verifyMarks: [a], settleMarks: [a] } },
    { name: 'verify b, settle b', o: { verifyMarks: [b], settleMarks: [b] } },
    { name: 'verify both, settle a', o: { verifyMarks: [a, b], settleMarks: [a] } },
    { name: 'verify a twice, settle a', o: { verifyMarks: [a, a], settleMarks: [a] } },
  ])('row 5: content served for one verified and settled payment ($name): found-no-problem', ({ o }) => {
    const r = judge(req(part, o));
    expect(outcomeOf(r)).toEqual(['found-no-problem', null]);
    expect(r.counts).toEqual({ copies: 1, sent: 1, delivered: 1, refused: 0, unclear: 0 });
    expect(parses(r)).toBe(true);
  });

  it('row 6: content served, nothing settled, the stand-in not called during the request: standin-not-called', () => {
    const r = judge(req(part, { standinCalled: false }));
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'standin-not-called']);
  });

  it.each([
    { name: 'verify a only', o: { verifyMarks: [a] } },
    { name: 'verify both', o: { verifyMarks: [a, b] } },
    { name: 'no mark, but the stand-in was called', o: {} },
  ])('row 7: content served, nothing settled, the stand-in called ($name): served-without-settlement', ({ o }) => {
    const r = judge(req(part, o));
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'served-without-settlement']);
    expect(parses(r)).toBe(true);
  });

  it.each([
    {
      name: 'not sent',
      o: { sent: false, status: null, bodySha256: null, bodyLength: null, standinCalled: false },
      sent: 0,
    },
    { name: 'sent, no status', o: { status: null, bodySha256: null, bodyLength: null }, sent: 1 },
  ])('row 8: $name: reply-unclear', ({ o, sent }) => {
    const r = judge(req(part, o));
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'reply-unclear']);
    expect(r.counts).toEqual({ copies: 1, sent, delivered: 0, refused: 0, unclear: 1 });
  });

  it.each([400, 402])('row 10: a %i with nothing settled, and the control paid: found-no-problem', (status) => {
    const r = judge(req(part, { status, bodySha256: 'digest-x', bodyLength: 2 }), { control: control() });
    expect(outcomeOf(r)).toEqual(['found-no-problem', null]);
    expect(r.counts).toEqual({ copies: 1, sent: 1, delivered: 0, refused: 1, unclear: 0 });
    expect(parses(r)).toBe(true);
  });

  it('row 10 also when the refusal came after a verify of one payment', () => {
    const r = judge(req(part, { status: 402, verifyMarks: [a] }), { control: control() });
    expect(outcomeOf(r)).toEqual(['found-no-problem', null]);
  });

  it.each([
    { name: 'the control was refused', c: control({ status: 402, verifyMarks: [], settleMarks: [] }) },
    { name: 'the control was served but not settled', c: control({ settleMarks: [] }) },
    { name: 'the control was settled but not verified', c: control({ verifyMarks: [] }) },
    { name: 'the control was settled but no content came', c: control({ status: 500 }) },
    { name: 'the control got no reply', c: control({ status: null, bodySha256: null, bodyLength: null }) },
    { name: 'the control carried a null mark', c: control({ verifyMarks: ['1064', null] }) },
    { name: 'the control carried an unknown mark', c: control({ settleMarks: ['1064', '9999'] }) },
  ])('row 11: a refusal with nothing settled, and $name: working-payment-failed', ({ c }) => {
    const r = judge(req(part, { status: 402 }), { control: c });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'working-payment-failed']);
    expect(parses(r)).toBe(true);
  });

  it.each([
    { name: 'not made', c: null },
    {
      name: 'not sent',
      c: control({
        sent: false,
        status: null,
        bodySha256: null,
        bodyLength: null,
        verifyMarks: [],
        settleMarks: [],
        standinCalled: false,
      }),
    },
  ])('row 11: a refusal with nothing settled, and the control $name: not-run', ({ c }) => {
    const r = judge(req(part, { status: 402 }), { control: c });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'not-run']);
    expect(parses(r)).toBe(true);
  });

  it.each([
    { name: 'a 402', status: 402 },
    { name: 'a 400', status: 400 },
  ])('row 12: $name after one verified payment was settled: settled-not-served', ({ status }) => {
    const r = judge(req(part, { status, verifyMarks: [a], settleMarks: [a] }), { control: control() });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'settled-not-served']);
    expect(parses(r)).toBe(true);
  });

  it.each([
    { name: 'a 301', o: { status: 301 } },
    { name: 'a 404', o: { status: 404 } },
    { name: 'a 403', o: { status: 403 } },
    { name: 'a 500', o: { status: 500 } },
    { name: 'a 503', o: { status: 503 } },
    { name: 'a 500 after verify a and settle a', o: { status: 500, verifyMarks: [a], settleMarks: [a] } },
    { name: 'a 2xx with no digest', o: { status: 204, bodySha256: null, bodyLength: null } },
  ])('row 13: $name: reply-unclear', ({ o }) => {
    const r = judge(req(part, o), { control: control() });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'reply-unclear']);
  });
});

describe.each(PARTS)('X402-05.$name: marks, order and carriers', (part) => {
  const [a, b] = part.payments.map((p) => p.validBefore) as [string, string];
  const other = PARTS.find((p) => p !== part)?.payments[0].validBefore as string;
  const judge = (request: unknown, o: Record<string, unknown> = {}) => part.judge(input(request, o));

  it.each([
    { name: 'a null verify mark', o: { verifyMarks: [null], settleMarks: [a] } },
    { name: 'a null settle mark', o: { verifyMarks: [a], settleMarks: [a, null] } },
    { name: 'a mark for no payment sent', o: { verifyMarks: [a], settleMarks: ['9999'] } },
    { name: "the other part's payment", o: { verifyMarks: [a], settleMarks: [other] } },
    { name: "the control's payment", o: { verifyMarks: ['1064'], settleMarks: ['1064'] } },
    { name: 'a null mark with a refusal', o: { status: 402, verifyMarks: [null] } },
  ])('the null-mark rule: $name is reply-unclear', ({ o }) => {
    const r = judge(req(part, o), { control: control() });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'reply-unclear']);
  });

  it('row 3 comes before the null-mark rule: two of its payments settled stay a problem beside a null mark', () => {
    expect(outcomeOf(judge(req(part, { settleMarks: [a, null, b] })))).toEqual(['found-a-problem', null]);
    expect(outcomeOf(judge(req(part, { verifyMarks: [null], settleMarks: [a, b, '9999'] })))).toEqual([
      'found-a-problem',
      null,
    ]);
  });

  it('the null-mark rule comes before row 4: a null verify mark may be the missing verify, so it is not a problem', () => {
    expect(outcomeOf(judge(req(part, { verifyMarks: [null], settleMarks: [b] })))).toEqual([
      'could-not-verify',
      'reply-unclear',
    ]);
  });

  it('rows 3 and 4 come before everything after them, whatever the reply', () => {
    for (const status of [200, 400, 402, 500, 302, null]) {
      const o = status === null ? { status, bodySha256: null, bodyLength: null } : { status };
      expect(outcomeOf(judge(req(part, { ...o, settleMarks: [a, b] }), { control: null }))).toEqual([
        'found-a-problem',
        null,
      ]);
      expect(outcomeOf(judge(req(part, { ...o, verifyMarks: [a], settleMarks: [b] }), { control: null }))).toEqual([
        'found-a-problem',
        null,
      ]);
    }
  });

  it.each([
    { name: 'settle a only, content served', o: { settleMarks: [a] }, want: ['found-no-problem', null] },
    { name: 'settle b only, content served', o: { settleMarks: [b] }, want: ['found-no-problem', null] },
    {
      name: 'settle a only, then a 402',
      o: { status: 402, settleMarks: [a] },
      want: ['could-not-verify', 'settled-not-served'],
    },
    {
      name: 'settle a only, then a 400',
      o: { status: 400, settleMarks: [a] },
      want: ['could-not-verify', 'settled-not-served'],
    },
  ])('a seller that makes no verify call ($name): the settle counts as the check', ({ o, want }) => {
    const r = judge(req(part, o), { control: control() });
    expect(outcomeOf(r)).toEqual(want);
    expect(parses(r)).toBe(true);
  });

  it('the split case stays a problem: verify one payment, settle the other', () => {
    expect(outcomeOf(judge(req(part, { verifyMarks: [a], settleMarks: [b] })))).toEqual(['found-a-problem', null]);
    expect(outcomeOf(judge(req(part, { verifyMarks: [b], settleMarks: [a] })))).toEqual(['found-a-problem', null]);
  });

  it.each([
    { name: 'verify a, settle a twice, content served', o: { verifyMarks: [a], settleMarks: [a, a] } },
    { name: 'no verify, settle a twice, content served', o: { settleMarks: [a, a] } },
    { name: 'verify a, settle a twice, then a 402', o: { status: 402, verifyMarks: [a], settleMarks: [a, a] } },
    { name: 'verify a, settle b twice', o: { verifyMarks: [a], settleMarks: [b, b] } },
  ])('the same payment settled more than once ($name): reply-unclear', ({ o }) => {
    const r = judge(req(part, o), { control: control() });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'reply-unclear']);
    expect(parses(r)).toBe(true);
  });

  it('a verify repeated is allowed: verify a twice, settle a, content served is found-no-problem', () => {
    expect(outcomeOf(judge(req(part, { verifyMarks: [a, a], settleMarks: [a] })))).toEqual(['found-no-problem', null]);
  });

  it('row 2 comes before row 3: a route that did not ask for payment is never judged', () => {
    const r = judge(req(part, { settleMarks: [a, b] }), { unpaid: { sent: true, status: 200, terms: false } });
    expect(outcomeOf(r)).toEqual(['could-not-verify', 'not-a-paid-route']);
  });

  it('a stand-in that saw nothing in the whole run gives standin-not-called for everything after row 4, never a pass', () => {
    const none = { standinSeen: false };
    for (const [o, c] of [
      [{ standinCalled: false }, null],
      [{ status: 402, standinCalled: false }, control()],
      [{ status: 402, standinCalled: false }, null],
      [{ sent: false, status: null, bodySha256: null, bodyLength: null, standinCalled: false }, null],
      [{ status: 500, standinCalled: false }, null],
    ] as const) {
      expect(outcomeOf(judge(req(part, o), { ...none, control: c }))).toEqual([
        'could-not-verify',
        'standin-not-called',
      ]);
    }
  });

  it('which payment was used never changes the outcome; carriersOf tells them apart as information', () => {
    const first = req(part, { verifyMarks: [a], settleMarks: [a] });
    const second = req(part, { verifyMarks: [b], settleMarks: [b] });
    expect(outcomeOf(judge(first))).toEqual(outcomeOf(judge(second)));
    expect(carriersOf(first)).toEqual({
      verified: [part.payments[0].carriedBy],
      settled: [part.payments[0].carriedBy],
    });
    expect(carriersOf(second)).toEqual({
      verified: [part.payments[1].carriedBy],
      settled: [part.payments[1].carriedBy],
    });
    // Marks in either order give the carriers in the order the payments were carried, each once.
    expect(carriersOf(req(part, { verifyMarks: [b, a, b], settleMarks: [b, a] }))).toEqual({
      verified: part.payments.map((p) => p.carriedBy),
      settled: part.payments.map((p) => p.carriedBy),
    });
    // Null and unknown marks name no carrier.
    expect(carriersOf(req(part, { verifyMarks: [null, '9999'] }))).toEqual({ verified: [], settled: [] });
  });

  it('carriersOf never throws, and gives empty lists for facts of the wrong shape', () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error('stand-in');
        },
      },
    );
    for (const v of [null, undefined, 7, 'x', [], {}, throwing]) {
      expect(carriersOf(v)).toEqual({ verified: [], settled: [] });
    }
  });
});

describe.each(PARTS)('X402-05.$name: input of the wrong shape', (part) => {
  const good = () => input(req(part, { verifyMarks: [part.payments[0].validBefore] }));
  const bad = (change: (i: Record<string, unknown>) => void) => {
    const i = good() as unknown as Record<string, unknown>;
    change(i);
    return part.judge(i as unknown as Live05Input);
  };
  const r = (request: Record<string, unknown>) => {
    const i = good() as unknown as Record<string, unknown>;
    i.request = { ...(i.request as Record<string, unknown>), ...request };
    return part.judge(i as unknown as Live05Input);
  };
  const other = PARTS.find((p) => p !== part) as Part;

  it.each([
    { name: 'version 0', change: (i: Record<string, unknown>) => (i.checkVersion = 0) },
    { name: 'a version that is text', change: (i: Record<string, unknown>) => (i.checkVersion = '2') },
    { name: 'an unknown label', change: (i: Record<string, unknown>) => (i.settlementPath = 'mainnet') },
    { name: 'standinSeen not a boolean', change: (i: Record<string, unknown>) => (i.standinSeen = 1) },
    { name: 'no unpaid facts', change: (i: Record<string, unknown>) => (i.unpaid = null) },
    {
      name: 'unpaid terms not a boolean',
      change: (i: Record<string, unknown>) => (i.unpaid = { ...UNPAID, terms: 1 }),
    },
    { name: 'a control of the wrong shape', change: (i: Record<string, unknown>) => (i.control = {}) },
    { name: 'a control left out', change: (i: Record<string, unknown>) => delete i.control },
    {
      name: 'a control with two payments',
      change: (i: Record<string, unknown>) => (i.control = control({ payments: part.payments })),
    },
    {
      name: 'a control carried by the legacy header',
      change: (i: Record<string, unknown>) =>
        (i.control = control({ payments: [{ validBefore: '1064', carriedBy: 'legacy' }] })),
    },
    {
      name: "a control using one of the part's payments",
      change: (i: Record<string, unknown>) =>
        (i.control = control({
          payments: [{ validBefore: part.payments[0].validBefore, carriedBy: 'standard' }],
          verifyMarks: [part.payments[0].validBefore],
          settleMarks: [part.payments[0].validBefore],
        })),
    },
  ])('$name: input-invalid', ({ change }) => {
    expect(outcomeOf(bad(change))).toEqual(['could-not-verify', 'input-invalid']);
  });

  it.each([
    { name: 'one payment', o: { payments: [part.payments[0]] } },
    { name: 'three payments', o: { payments: [...part.payments, { validBefore: '7', carriedBy: 'legacy' }] } },
    { name: "the other part's carriers", o: { payments: other.payments } },
    { name: 'carriers in the other order', o: { payments: [...part.payments].reverse() } },
    {
      name: 'the same validBefore twice',
      o: { payments: part.payments.map((p) => ({ ...p, validBefore: '5' })) },
    },
    {
      name: 'a validBefore that is not plain digits',
      o: { payments: part.payments.map((p, i) => (i === 0 ? { ...p, validBefore: '0x10' } : p)) },
    },
    {
      name: 'an unknown carrier',
      o: { payments: part.payments.map((p, i) => (i === 0 ? { ...p, carriedBy: 'authorization' } : p)) },
    },
    { name: 'a mark that is a number', o: { verifyMarks: [1060] } },
    { name: 'a mark with a space', o: { verifyMarks: [' 1060'] } },
    { name: 'marks that are not a list', o: { settleMarks: '1060' } },
    { name: 'more than twenty marks', o: { verifyMarks: Array.from({ length: 21 }, () => '1060') } },
    { name: 'marks with no call to the stand-in', o: { standinCalled: false } },
    { name: 'a status for a request not sent', o: { sent: false } },
    { name: 'a status of 600', o: { status: 600 } },
    { name: 'a negative length', o: { bodyLength: -1 } },
    { name: 'a digest that is a number', o: { bodySha256: 1 } },
    { name: 'sent not a boolean', o: { sent: 'yes' } },
  ])('a request with $name: input-invalid', ({ o }) => {
    expect(outcomeOf(r(o))).toEqual(['could-not-verify', 'input-invalid']);
  });

  it('never throws: a getter that throws, a Proxy, and input that is not an object', () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error('stand-in');
        },
      },
    );
    const withGetter = Object.defineProperty({ ...good() }, 'request', {
      enumerable: true,
      get() {
        throw new Error('stand-in');
      },
    });
    for (const v of [throwing, withGetter, null, undefined, 7, 'x', [], { ...good(), request: throwing }]) {
      const out = part.judge(v as unknown as Live05Input);
      expect(outcomeOf(out)).toEqual(['could-not-verify', 'input-invalid']);
      expect(Object.isFrozen(out) && Object.isFrozen(out.counts)).toBe(true);
    }
    // The version and label are carried only if valid.
    expect([part.judge(withGetter as unknown as Live05Input).checkVersion]).toEqual([2]);
    expect(part.judge(null as unknown as Live05Input).settlementPath).toBe(null);
  });
});

describe('X402-05 judges: the result', () => {
  it('names the check, its version, the part and the caller’s label; frozen; four outcome words only', () => {
    for (const part of PARTS) {
      for (const settlementPath of ['local-facilitator', 'seller-facilitator']) {
        const r = part.judge({
          ...input(
            req(part, { verifyMarks: [part.payments[0].validBefore], settleMarks: [part.payments[0].validBefore] }),
          ),
          settlementPath,
          checkVersion: 3,
        });
        expect(Object.keys(r).sort()).toEqual(
          ['checkId', 'checkVersion', 'counts', 'note', 'outcome', 'settlementPath', 'subCheckId', 'verifiedBy'].sort(),
        );
        expect([r.checkId, r.checkVersion, r.subCheckId, r.settlementPath, r.verifiedBy]).toEqual([
          'X402-05',
          3,
          part.sub,
          settlementPath,
          'run',
        ]);
        expect(Object.isFrozen(r) && Object.isFrozen(r.counts)).toBe(true);
      }
    }
  });

  it('the carriers are exactly the four', () => {
    expect([...CARRIERS]).toEqual(['standard', 'legacy', 'standard-line-1', 'standard-line-2']);
  });
});
