import type { Repo } from '../db/repo.js';
import { dayDiff } from '../validation/time.js';
import { FEATURE_DEFS, computeFeature } from './features.js';
import { MISSING, MONEY_OUT, type FactValue, type NormEvent } from './types.js';

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

/** event.<path>: own properties of plain objects only; arrays are never indexed (RL §1.5). */
export function resolveEventPath(raw: Record<string, unknown>, path: string): FactValue {
  let cur: unknown = raw;
  for (const seg of path.split('.')) {
    if (FORBIDDEN.has(seg)) return MISSING;
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return MISSING;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return MISSING;
    cur = (cur as Record<string, unknown>)[seg];
  }
  if (cur === undefined || cur === null) return MISSING;
  return cur as FactValue;
}

/** Computes facts for one event that reached the rule engine; each fact is computed once. */
export class FactContext {
  private memo = new Map<string, FactValue>();
  constructor(
    readonly event: NormEvent,
    private readonly repo: Repo,
    /** Available balance of account_id just before this event. */
    private readonly balanceBefore: number,
  ) {}

  get(name: string): FactValue {
    if (this.memo.has(name)) return this.memo.get(name)!;
    const v = this.compute(name);
    this.memo.set(name, v);
    return v;
  }

  private compute(name: string): FactValue {
    const e = this.event;
    if (name.startsWith('event.')) return resolveEventPath(e.raw, name.slice(6));
    if (name.startsWith('f.')) {
      const def = FEATURE_DEFS[name];
      return def ? computeFeature(def, e, this.repo) : MISSING;
    }
    const isOut = MONEY_OUT.has(e.type);
    const isTransfer = e.type === 'TRANSFER';
    const customer = e.raw.customer as { home_geo?: string; avg_monthly_out?: number } | undefined;
    switch (name) {
      case 'account.balance':
        return isOut ? this.balanceBefore : MISSING;
      case 'txn.hour':
        return isOut ? e.dhakaHour : MISSING;
      case 'txn.geo_is_home': {
        if (e.type !== 'TRANSFER' && e.type !== 'MFS_CASHOUT') return MISSING;
        const geo = e.raw.geo;
        if (typeof geo !== 'string' || typeof customer?.home_geo !== 'string') return MISSING;
        return geo === customer.home_geo;
      }
      case 'txn.amount_pct_of_monthly_avg': {
        if (!isOut || e.amount === undefined || typeof customer?.avg_monthly_out !== 'number') return MISSING;
        return Math.floor((e.amount * 100) / Math.max(1, customer.avg_monthly_out));
      }
      case 'counterparty.is_new':
        return isTransfer ? e.cpFirstSeen === null : MISSING;
      case 'counterparty.first_seen_days':
        return isTransfer && typeof e.cpFirstSeen === 'string' ? dayDiff(e.dhakaDate, e.cpFirstSeen) : MISSING;
      case 'counterparty.confirmed_fraud':
        return isTransfer && e.cpAccountId !== undefined ? this.repo.isFraudPayee(e.sessionId, e.cpAccountId) : MISSING;
      case 'counterparty.mins_since_beneficiary_add': {
        if (!isTransfer || e.cpAccountId === undefined || e.customerId === undefined) return MISSING;
        const tb = this.repo.lastBeneficiaryAdd(e.sessionId, e.customerId, e.cpAccountId, e.seq);
        return tb === undefined ? MISSING : Math.floor((e.epoch - tb) / 60);
      }
      default:
        return MISSING; // unknown:* and anything not in the keyword table
    }
  }
}

/** JSON value for the response `facts` object: missing → null. */
export const toJsonValue = (v: FactValue): unknown => (v === MISSING ? null : v);
