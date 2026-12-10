import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCompiler, parseRuleText } from '../src/engine/compiler/index.js';
import { validateLlmAnswer } from '../src/engine/compiler/llmFallback.js';

const night = JSON.parse(readFileSync('tests/fixtures/Night_Watch_Night_0.json', 'utf8'));
const texts: Record<string, string[]> = {};
for (const d of night.deliveries) {
  const rs = d.event.config?.rules ?? d.event.rules;
  if (rs) for (const r of rs.rules) (texts[r.id] ??= []).push(r.text);
}

const ATO2 = {
  all: [
    { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    { fact: 'counterparty.is_new', op: 'eq', value: true },
    { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] },
  ],
};

describe('M4 golden compiler tests (Night 0)', () => {
  it('R-ATO-02, both wordings', () => {
    expect(texts['R-ATO-02']).toHaveLength(2);
    for (const t of texts['R-ATO-02']!) {
      const r = parseRuleText(t);
      expect(r.when).toEqual(ATO2);
      expect(r.outcome).toEqual({ decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true, stop: true });
      expect(r.soft).toEqual([]);
    }
  });
  it('R-ATO-03', () => {
    const r = parseRuleText(texts['R-ATO-03']![0]!);
    expect(r.when).toEqual({
      all: [
        { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      ],
    });
    expect(r.outcome).toEqual({ decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false });
  });
});

type P = [string, unknown, Partial<{ decision: string; reason: string; freeze: boolean; stop: boolean }>?];
const L = (fact: string, op: string, value: unknown) => ({ fact, op, value });

const PARAPHRASES: P[] = [
  ['If the amount is more than 100000 Taka, hold it for the analysts as mule activity, and keep checking the rest.', L('event.amount', 'gt', 100000), { decision: 'HOLD', reason: 'MULE_ACTIVITY' }],
  ["If the customer's average monthly outgoing amount is 0, hold it as dormant reactivation and keep checking the rest.", L('event.customer.avg_monthly_out', 'eq', 0)],
  ['When the memo contains any of these, ignoring case: "lottery", "prize, claim", "পুরস্কার", decline it as a social engineering scam and don\'t check any further rules.', L('event.memo', 'contains_any', ['lottery', 'prize, claim', 'পুরস্কার']), { decision: 'DECLINE', stop: true }],
  ['If the memo is missing, approve it with no fraud reason and keep checking the rest.', L('event.memo', 'is_missing', null), { decision: 'APPROVE', reason: 'NONE' }],
  ['If the rail is one of NPSB, BEFTN or RTGS, hold it as mule activity, and keep checking the rest.', L('event.rail', 'in', ['NPSB', 'BEFTN', 'RTGS'])],
  ["If the customer's segment is none of these: student, elderly, hold it as mule activity and keep checking the rest.", L('event.customer.segment', 'not_in', ['STUDENT', 'ELDERLY'])],
  ['If the card was used online, hold it as card testing and keep checking the rest.', L('event.entry_mode', 'eq', 'ONLINE'), { reason: 'CARD_TESTING' }],
  ['If the card has been used 5 or more times in the 10 minutes before this one, decline it as card testing, freeze the account, and don\'t check any further rules.', L('f.card_count_10m', 'gte', 5), { freeze: true }],
  ['If there were 3 or more card payments of 100 taka or less on the same card in the 10 minutes before this one, decline it as card testing and don\'t check any further rules.', L('f.small_card_10m', 'gte', 3)],
  ['If the account has sent 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 5 minutes before this one, hold it as mule activity and keep checking the rest.', L('unknown:out_count_5m', 'gte', 2)],
  ['If the customer has failed to log in 3 or more times in the 50 minutes before this one, hold it as an account takeover and keep checking the rest.', L('unknown:failed_logins_50m', 'gte', 3)],
  ['If the total of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 30 minutes before this one, including this one, is 50000 taka or more, hold it as mule activity and keep checking the rest.', L('f.out_sum_30m_inc', 'gte', 50000)],
  ['If the total of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 30 minutes before this one is 50000 taka or more, hold it as mule activity and keep checking the rest.', L('f.out_sum_30m', 'gte', 50000)],
  ['If 3 or more different senders paid this payee in the 60 minutes before this one, including this one, hold it as mule activity and keep checking the rest.', L('f.senders_to_cp_60m', 'gte', 3)],
  ['If 3 or more different senders paid this payee in the 60 minutes before this one, hold it as mule activity and keep checking the rest.', L('f.payers_60m', 'gte', 3)],
  ['If the cash-out was paid out through 3 or more different agents in the 90 minutes before this one, including this one, hold it as mule activity and keep checking the rest.', L('f.agents_90m', 'gte', 3)],
  ["If the payee was added as a beneficiary less than 30 minutes ago, hold it as a social engineering scam and keep checking the rest.", L('counterparty.mins_since_beneficiary_add', 'lt', 30)],
  ['If the amount is more than 300 percent of the customer\'s monthly average, hold it as mule activity and keep checking the rest.', L('txn.amount_pct_of_monthly_avg', 'gt', 300)],
  ['If the payee has been confirmed as a fraudster, decline it as mule activity, freeze the account and don\'t check any further rules.', L('counterparty.confirmed_fraud', 'eq', true)],
  ["If the available balance is less than 1000 Taka, hold it as mule activity and keep checking the rest.", L('account.balance', 'lt', 1000)],
  ["If it's not the case that the payment was made from the customer's home city, hold it as an account takeover and keep checking the rest.", { not: L('txn.geo_is_home', 'eq', true) }],
  ['If the customer is aged 60 or more, hold it as a social engineering scam and keep checking the rest.', L('event.customer.age_band', 'eq', '60+')],
  ['If the event type is the string "TRANSFER", hold it as mule activity and keep checking the rest.', L('event.type', 'eq', 'TRANSFER')],
  ['If the amount is the number 7000, hold it as mule activity and keep checking the rest.', L('event.amount', 'eq', 7000)],
  ['If the rail is one of an empty list of values, which is never true, hold it as mule activity and keep checking the rest.', L('event.rail', 'in', [])],
  ['If all of an empty list of conditions, which is always true, hold it as mule activity and keep checking the rest.', { all: [] }],
  ["If either the amount is at least 20000 Taka or the payee's name contains any of these, ignoring case: \"crypto\", \"bet\", hold it as mule activity and keep checking the rest.", { any: [L('event.amount', 'gte', 20000), L('event.counterparty.name', 'contains_any', ['crypto', 'bet'])] }],
  ['If any one of these is true: the amount is at least 90000 Taka, the rail is RTGS, or the hour is 3 or less, hold it as mule activity and keep checking the rest.', { any: [L('event.amount', 'gte', 90000), L('event.rail', 'eq', 'RTGS'), L('txn.hour', 'lte', 3)] }],
  ['If the risk score is 80 or more, decline it as mule activity and don\'t check any further rules.', L('unknown:risk_score', 'gte', 80)],
  ['If the number of minutes since the last failed login is 5 or less, hold it as an account takeover and keep checking the rest.', L('f.mins_since_fail', 'lte', 5)],
];

describe('M4 paraphrase corpus', () => {
  for (const [text, when, outcome] of PARAPHRASES) {
    it(text.slice(0, 90), () => {
      const r = parseRuleText(text);
      expect(r.when).toEqual(when);
      if (outcome) expect(r.outcome).toMatchObject(outcome);
    });
  }
});

describe('M4 compiler failure policy', () => {
  const bad = { id: 'R-BAD', priority: 1, enabled: true, text: 'Do something sensible about fraud.' };
  const good = { id: 'R-OK', priority: 2, enabled: true, text: 'If the amount is more than 5 Taka, hold it as mule activity and keep checking the rest.' };
  const disabled = { id: 'R-OFF', priority: 0, enabled: false, text: 'not even parseable' };
  it('partial drops only the failing rule', async () => {
    const c = createCompiler({ mode: 'partial', llm: null });
    const r = await c.compileRuleset({ version: 'v', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [bad, good, disabled] });
    expect(r.ok).toBe(true);
    expect(r.ruleset.rules.map((x) => x.id)).toEqual(['R-OK']);
    expect(r.failures.map((f) => f.ruleId)).toEqual(['R-BAD']);
  });
  it('strict reports not ok', async () => {
    const c = createCompiler({ mode: 'strict', llm: null });
    const r = await c.compileRuleset({ version: 'v', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [bad, good] });
    expect(r.ok).toBe(false);
  });
  it('uses a valid LLM answer and rejects one whose outcome differs', async () => {
    const answer = {
      decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false, stop: false, root: 0,
      nodes: [{ id: 0, kind: 'leaf', fact: 'event.amount', op: 'gt', value_json: '5', children: [] }],
    };
    const text = 'Should the amount exceed 5 Taka, hold it as mule activity, and keep checking the rest.';
    const c = createCompiler({ mode: 'partial', llm: { translate: async () => answer } });
    const r = await c.compileText(text);
    expect(r.when).toEqual(L('event.amount', 'gt', 5));
    expect(() =>
      validateLlmAnswer({ ...answer, decision: 'DECLINE' }, { text, literals: [], outcome: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false, stop: false } }),
    ).toThrow();
    expect(() => validateLlmAnswer({ ...answer, nodes: [{ ...answer.nodes[0], value_json: '999' }] }, { text, literals: [] })).toThrow();
  });
});
