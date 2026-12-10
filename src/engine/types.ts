// Shared types for events, responses and the compiled rule language.

export const EVENT_TYPES = [
  'ANALYST_VERDICT',
  'BENEFICIARY_ADD',
  'BILL_PAY',
  'CARD_TXN',
  'DEVICE_CHANGE',
  'LOGIN',
  'MFS_CASHOUT',
  'PASSWORD_RESET',
  'REMITTANCE_IN',
  'RULES_UPDATE',
  'SALARY_CREDIT',
  'SESSION_END',
  'SESSION_START',
  'SIM_SWAP',
  'TRANSFER',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_SET: ReadonlySet<string> = new Set(EVENT_TYPES);

export const MONEY_IN: ReadonlySet<string> = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
export const MONEY_OUT: ReadonlySet<string> = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);
export const isMoney = (t: string): boolean => MONEY_IN.has(t) || MONEY_OUT.has(t);

export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE';
export type Reason =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';
export const REASONS: readonly Reason[] = [
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
];

export type Op = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'not_in' | 'contains_any' | 'is_missing';
export const OPS: readonly Op[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing'];
export type Scalar = string | number | boolean | null;

export type Leaf = { fact: string; op: Op; value: Scalar | Scalar[] };
export type Condition = Leaf | { all: Condition[] } | { any: Condition[] } | { not: Condition };

export interface CompiledRule {
  id: string;
  priority: number;
  when: Condition;
  then: { decision: Decision; reason: Reason; freeze: boolean };
  stop: boolean;
  source: 'parser' | 'llm';
}

export interface CompiledRuleset {
  version: string;
  default: { decision: Decision; reason: Reason };
  /** Enabled rules only, sorted by priority then id code point. */
  rules: CompiledRule[];
  /** Built-in facts and features read by enabled rules, in first-seen order (PS §8.2). */
  factsToEcho: string[];
}

export interface RulesetIn {
  version: string;
  default: { decision: Decision; reason: Reason };
  rules: Array<{ id: string; priority: number; enabled: boolean; text: string }>;
}

/** Sentinel for a missing fact (absent, not applicable, or not defined by the keyword table). */
export const MISSING: unique symbol = Symbol('MISSING');
export type MissingT = typeof MISSING;
export type FactValue = Scalar | object | MissingT;

/** A validated event with the columns the engine needs pre-extracted. */
export interface NormEvent {
  sessionId: string;
  seq: number;
  type: EventType;
  ts: string;
  epoch: number;
  dhakaDate: string;
  dhakaHour: number;
  customerId?: string;
  accountId?: string;
  cardId?: string;
  deviceId?: string;
  agentId?: string;
  cpAccountId?: string;
  /** undefined when the event has no counterparty; null when first_seen is null. */
  cpFirstSeen?: string | null;
  rail?: string;
  amount?: number;
  success?: boolean;
  memo?: string | null;
  method?: string;
  newDeviceId?: string;
  beneficiaryAccountId?: string;
  refSeq?: number;
  verdict?: 'FRAUD' | 'LEGIT';
  raw: Record<string, unknown>;
}

export interface HttpResult {
  status: number;
  /** Exact response bytes. */
  body: string;
}

export const ACK_BODY = '{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}';
