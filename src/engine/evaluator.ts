import type { DecisionCombiner } from '../config.js';
import type { FactContext } from './facts.js';
import {
  MISSING,
  type CompiledRule,
  type CompiledRuleset,
  type Condition,
  type Decision,
  type Op,
  type Reason,
} from './types.js';

const isScalarNonNull = (x: unknown) => x !== null && typeof x !== 'object' && typeof x !== 'symbol';
const sameType = (a: unknown, b: unknown) => isScalarNonNull(b) && typeof a === typeof b;

/** One leaf, with the exact RL §1.3–§1.4 semantics: never throws, never a third value. */
export function evalLeaf(f: unknown, op: Op, v: unknown): boolean {
  if (op === 'is_missing') return f === MISSING || f === null;
  if (f === MISSING || f === null || typeof f === 'object') return false;
  switch (op) {
    case 'eq':
      return sameType(f, v) && f === v;
    case 'neq':
      return sameType(f, v) && f !== v;
    case 'gt':
      return typeof f === 'number' && typeof v === 'number' && f > v;
    case 'gte':
      return typeof f === 'number' && typeof v === 'number' && f >= v;
    case 'lt':
      return typeof f === 'number' && typeof v === 'number' && f < v;
    case 'lte':
      return typeof f === 'number' && typeof v === 'number' && f <= v;
    case 'in':
      return Array.isArray(v) && v.some((x) => sameType(f, x) && x === f);
    case 'not_in':
      return Array.isArray(v) && !v.some((x) => sameType(f, x) && x === f);
    case 'contains_any': {
      if (typeof f !== 'string' || !Array.isArray(v)) return false;
      const h = f.normalize('NFC').toLowerCase();
      return v.some((x) => typeof x === 'string' && h.includes(x.normalize('NFC').toLowerCase()));
    }
  }
  return false;
}

export function evalCondition(c: Condition, ctx: FactContext): boolean {
  if ('all' in c) return c.all.every((x) => evalCondition(x, ctx));
  if ('any' in c) return c.any.some((x) => evalCondition(x, ctx));
  if ('not' in c) return !evalCondition(c.not, ctx);
  return evalLeaf(ctx.get(c.fact), c.op, c.value);
}

const SEVERITY: Record<Decision, number> = { APPROVE: 1, HOLD: 2, DECLINE: 3 };

export interface RuleOutcome {
  decision: Decision;
  reasons: string[];
  matched: CompiledRule[];
}

/** D1–D3: combine every matched rule into one decision and reason list. */
export function combineOutcomes(
  matched: CompiledRule[],
  def: { decision: Decision; reason: Reason },
  mode: DecisionCombiner,
): RuleOutcome {
  if (matched.length === 0) return { decision: def.decision, reasons: [def.reason], matched };
  let decision: Decision;
  if (mode === 'FIRST_MATCH') decision = matched[0]!.then.decision;
  else if (mode === 'LAST_MATCH') decision = matched[matched.length - 1]!.then.decision;
  else
    decision = matched.reduce<Decision>(
      (d, r) => (SEVERITY[r.then.decision] > SEVERITY[d] ? r.then.decision : d),
      'APPROVE',
    );
  const seen: string[] = [];
  for (const r of matched) if (!seen.includes(r.then.reason)) seen.push(r.then.reason);
  const nonNone = seen.filter((r) => r !== 'NONE');
  return { decision, reasons: nonNone.length ? nonNone : ['NONE'], matched };
}

export function evaluateRuleset(rs: CompiledRuleset, ctx: FactContext, mode: DecisionCombiner): RuleOutcome {
  const matched: CompiledRule[] = [];
  for (const r of rs.rules) {
    if (evalCondition(r.when, ctx)) {
      matched.push(r);
      if (r.stop) break;
    }
  }
  return combineOutcomes(matched, rs.default, mode);
}

/** RL §1.2: priority ascending, ties by id in ascending code-point order. */
export function compareRules(a: { priority: number; id: string }, b: { priority: number; id: string }): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  return compareCodePoints(a.id, b.id);
}

export function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}
