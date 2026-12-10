import type { EventRow, FeatureKey, Repo } from '../db/repo.js';
import { MISSING, type EventType, type MissingT, type NormEvent, type Scalar } from './types.js';

export type Agg = 'count' | 'sum' | 'max' | 'distinct' | 'mins_since' | 'last_value';
export type Filter = 'fail' | 'success' | 'big10000' | 'small100' | 'newPayee';
export type Field = 'agent_id' | 'account_id' | 'customer_id' | 'device_id' | 'memo' | 'method' | 'new_device_id';

export interface FeatureDef {
  agg: Agg;
  types: readonly EventType[];
  key: FeatureKey;
  window?: number;
  /** Whether the current event also counts when it qualifies. */
  inc: boolean;
  filter?: Filter;
  field?: Field;
  empty: 0 | 'MISSING';
}

export const OUT4: readonly EventType[] = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];

// Every feature keyword of RL §2, with {N} windows expanded (49 keywords; 6 include the current event).
export const FEATURE_DEFS: Record<string, FeatureDef> = {
  'f.agents_90m': { agg: 'distinct', types: ['MFS_CASHOUT'], key: 'account', window: 90, inc: true, field: 'agent_id', empty: 0 },
  'f.bills_20m': { agg: 'count', types: ['BILL_PAY'], key: 'account', window: 20, inc: false, empty: 0 },
  'f.card_30m': { agg: 'count', types: ['CARD_TXN'], key: 'card', window: 30, inc: false, empty: 0 },
  'f.card_cnt_5m': { agg: 'count', types: ['CARD_TXN'], key: 'card', window: 5, inc: false, empty: 0 },
  'f.card_count_10m': { agg: 'count', types: ['CARD_TXN'], key: 'card', window: 10, inc: false, empty: 0 },
  'f.card_max_120m': { agg: 'max', types: ['CARD_TXN'], key: 'card', window: 120, inc: true, empty: 'MISSING' },
  'f.card_max_30m': { agg: 'max', types: ['CARD_TXN'], key: 'card', window: 30, inc: false, empty: 'MISSING' },
  'f.card_txn_15m': { agg: 'count', types: ['CARD_TXN'], key: 'card', window: 15, inc: false, empty: 0 },
  'f.cash_count_60m': { agg: 'count', types: ['MFS_CASHOUT'], key: 'customer', window: 60, inc: false, empty: 0 },
  'f.cash_max_45m': { agg: 'max', types: ['MFS_CASHOUT'], key: 'account', window: 45, inc: false, empty: 'MISSING' },
  'f.cashouts_10m': { agg: 'count', types: ['MFS_CASHOUT'], key: 'account', window: 10, inc: false, empty: 0 },
  'f.cp_senders_30m': { agg: 'distinct', types: ['TRANSFER'], key: 'payee', window: 30, inc: true, field: 'account_id', empty: 0 },
  'f.cust_amt_60m': { agg: 'sum', types: ['TRANSFER', 'LOGIN'], key: 'customer', window: 60, inc: false, empty: 0 },
  'f.dev_big_60m': { agg: 'count', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device', window: 60, inc: false, filter: 'big10000', empty: 0 },
  'f.dev_fail_30m': { agg: 'count', types: ['LOGIN'], key: 'device', window: 30, inc: false, filter: 'fail', empty: 0 },
  'f.dev_people_60m': { agg: 'distinct', types: ['LOGIN', 'TRANSFER'], key: 'device', window: 60, inc: false, field: 'customer_id', empty: 0 },
  'f.devices_60m': { agg: 'distinct', types: ['LOGIN'], key: 'customer', window: 60, inc: false, field: 'device_id', empty: 0 },
  'f.failed_25m': { agg: 'count', types: ['LOGIN'], key: 'customer', window: 25, inc: false, filter: 'fail', empty: 0 },
  'f.failed_logins_20m': { agg: 'count', types: ['LOGIN'], key: 'customer', window: 20, inc: false, filter: 'fail', empty: 0 },
  'f.failed_logins_30m': { agg: 'count', types: ['LOGIN'], key: 'customer', window: 30, inc: false, filter: 'fail', empty: 0 },
  'f.failed_logins_45m': { agg: 'count', types: ['LOGIN'], key: 'customer', window: 45, inc: false, filter: 'fail', empty: 0 },
  'f.failed_logins_60m': { agg: 'count', types: ['LOGIN'], key: 'customer', window: 60, inc: false, filter: 'fail', empty: 0 },
  'f.last_memo': { agg: 'last_value', types: ['TRANSFER'], key: 'account', inc: false, field: 'memo', empty: 'MISSING' },
  'f.last_out_memo': { agg: 'last_value', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account', inc: false, field: 'memo', empty: 'MISSING' },
  'f.last_reset_method': { agg: 'last_value', types: ['PASSWORD_RESET'], key: 'customer', inc: false, field: 'method', empty: 'MISSING' },
  'f.mins_since_device_change': { agg: 'mins_since', types: ['DEVICE_CHANGE'], key: 'customer', inc: false, empty: 'MISSING' },
  'f.mins_since_fail': { agg: 'mins_since', types: ['LOGIN'], key: 'customer', inc: false, filter: 'fail', empty: 'MISSING' },
  'f.mins_since_login': { agg: 'mins_since', types: ['LOGIN'], key: 'customer', inc: false, filter: 'success', empty: 'MISSING' },
  'f.mins_since_out': { agg: 'mins_since', types: OUT4, key: 'account', inc: false, empty: 'MISSING' },
  'f.mins_since_reset': { agg: 'mins_since', types: ['PASSWORD_RESET'], key: 'customer', inc: false, empty: 'MISSING' },
  'f.mins_since_sim_swap': { agg: 'mins_since', types: ['SIM_SWAP'], key: 'customer', inc: false, empty: 'MISSING' },
  'f.new_device': { agg: 'last_value', types: ['DEVICE_CHANGE'], key: 'customer', inc: false, field: 'new_device_id', empty: 'MISSING' },
  'f.out_cnt_60m': { agg: 'count', types: OUT4, key: 'account', window: 60, inc: false, empty: 0 },
  'f.out_count_10m': { agg: 'count', types: OUT4, key: 'account', window: 10, inc: false, empty: 0 },
  'f.out_count_15m': { agg: 'count', types: OUT4, key: 'account', window: 15, inc: false, empty: 0 },
  'f.out_count_20m': { agg: 'count', types: OUT4, key: 'account', window: 20, inc: false, empty: 0 },
  'f.out_count_25m': { agg: 'count', types: OUT4, key: 'account', window: 25, inc: false, empty: 0 },
  'f.out_count_30m': { agg: 'count', types: OUT4, key: 'account', window: 30, inc: false, empty: 0 },
  'f.out_new_sum_90m': { agg: 'sum', types: ['TRANSFER'], key: 'account', window: 90, inc: false, filter: 'newPayee', empty: 0 },
  'f.out_sum_30m_inc': { agg: 'sum', types: OUT4, key: 'account', window: 30, inc: true, empty: 0 },
  'f.out_sum_15m': { agg: 'sum', types: OUT4, key: 'account', window: 15, inc: false, empty: 0 },
  'f.out_sum_30m': { agg: 'sum', types: OUT4, key: 'account', window: 30, inc: false, empty: 0 },
  'f.out_sum_60m': { agg: 'sum', types: OUT4, key: 'account', window: 60, inc: false, empty: 0 },
  'f.out_sum_90m': { agg: 'sum', types: OUT4, key: 'account', window: 90, inc: false, empty: 0 },
  'f.payers_60m': { agg: 'distinct', types: ['TRANSFER'], key: 'payee', window: 60, inc: false, field: 'account_id', empty: 0 },
  'f.senders_15m': { agg: 'distinct', types: ['TRANSFER'], key: 'payee', window: 15, inc: true, field: 'account_id', empty: 0 },
  'f.senders_to_cp_60m': { agg: 'distinct', types: ['TRANSFER'], key: 'payee', window: 60, inc: true, field: 'account_id', empty: 0 },
  'f.small_card_10m': { agg: 'count', types: ['CARD_TXN'], key: 'card', window: 10, inc: false, filter: 'small100', empty: 0 },
  'f.tr_max_60m': { agg: 'max', types: ['TRANSFER'], key: 'account', window: 60, inc: false, empty: 'MISSING' },
};

export const BUILTIN_FACTS: readonly string[] = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];
const BUILTIN_SET = new Set(BUILTIN_FACTS);

/** Built-in facts and features: the names that are echoed in `facts` (PS §8.2). */
export const isEchoable = (name: string): boolean => BUILTIN_SET.has(name) || name in FEATURE_DEFS;

function keyOf(e: NormEvent, key: FeatureKey): string | undefined {
  switch (key) {
    case 'account':
      return e.accountId;
    case 'customer':
      return e.customerId;
    case 'card':
      return e.cardId;
    case 'device':
      return e.deviceId;
    case 'payee':
      return e.cpAccountId;
  }
}

function passes(filter: Filter | undefined, r: EventRow): boolean {
  switch (filter) {
    case undefined:
      return true;
    case 'fail':
      return r.success === 0;
    case 'success':
      return r.success === 1;
    case 'big10000':
      return r.amount !== null && r.amount >= 10000;
    case 'small100':
      return r.amount !== null && r.amount <= 100;
    case 'newPayee':
      return r.counterparty_first_seen === null;
  }
}

/** The current event shaped like a history row (for the 6 inclusive features). */
export function asRow(e: NormEvent): EventRow {
  return {
    seq: e.seq,
    type: e.type,
    ts_epoch: e.epoch,
    customer_id: e.customerId ?? null,
    account_id: e.accountId ?? null,
    card_id: e.cardId ?? null,
    device_id: e.deviceId ?? null,
    counterparty_account_id: e.cpAccountId ?? null,
    counterparty_first_seen: e.cpFirstSeen ?? null,
    agent_id: e.agentId ?? null,
    amount: e.amount ?? null,
    success: e.success === undefined ? null : e.success ? 1 : 0,
    memo: typeof e.memo === 'string' ? e.memo : null,
    method: e.method ?? null,
    new_device_id: e.newDeviceId ?? null,
    beneficiary_account_id: e.beneficiaryAccountId ?? null,
    rail: e.rail ?? null,
    decision: null,
  };
}

export function computeFeature(def: FeatureDef, e: NormEvent, repo: Repo): Scalar | MissingT {
  const keyVal = keyOf(e, def.key);
  if (keyVal === undefined || keyVal === null) return MISSING; // RL §1.6 item 3
  const t = e.epoch;
  const lo = def.window !== undefined ? t - def.window * 60 : Number.MIN_SAFE_INTEGER;
  let rows = repo
    .candidates(e.sessionId, def.key, keyVal, lo, e.seq)
    .filter((r) => (def.types as readonly string[]).includes(r.type) && passes(def.filter, r) && r.ts_epoch <= t);
  if (def.inc && (def.types as readonly string[]).includes(e.type)) {
    const cur = asRow(e);
    if (passes(def.filter, cur)) rows = [...rows, cur];
  }
  switch (def.agg) {
    case 'count':
      return rows.length;
    case 'sum':
      return rows.reduce((s, r) => (r.amount === null ? s : s + r.amount), 0);
    case 'max': {
      const a = rows.map((r) => r.amount).filter((x): x is number => x !== null);
      return a.length ? Math.max(...a) : MISSING;
    }
    case 'distinct': {
      const vals = rows.map((r) => r[def.field as keyof EventRow]).filter((v) => v !== null && v !== undefined);
      return new Set(vals.map((v) => typeof v + ':' + String(v))).size;
    }
    case 'mins_since': {
      const last = rows.at(-1);
      return last ? Math.floor((t - last.ts_epoch) / 60) : MISSING;
    }
    case 'last_value': {
      const last = rows.at(-1);
      if (!last) return MISSING;
      const v = last[def.field as keyof EventRow];
      return v === null || v === undefined ? MISSING : (v as Scalar);
    }
  }
}
