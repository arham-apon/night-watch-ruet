// Feature-signature matcher (PLAN §7.8): pull agg/types/filter/field/window/key/inc cues out of a
// subject and pick the one FEATURE_DEFS keyword with that signature.

import type { FeatureKey } from '../../db/repo.js';
import { FEATURE_DEFS, OUT4, type Agg, type Field, type Filter } from '../features.js';
import type { EventType } from '../types.js';

export interface Signature {
  agg?: Agg;
  types: Set<EventType>;
  filter?: Filter;
  field?: Field;
  window?: number;
  keys: Set<FeatureKey>;
  inc?: boolean;
}

export interface MatchResult {
  fact: string;
  /** A guess the LLM may confirm (several candidates, or an unexplained zero). */
  soft: boolean;
}

const has = (s: string, re: RegExp) => re.test(s);

export const FEATURE_CUE =
  /\b(?:number of|how many|count|counted|total|sum|added up|add up|adds up|combined|largest|biggest|highest|maximum|max|different|distinct|separate|minutes since|minutes have passed|minutes ago|latest|last|most recent|most recently|previous|earlier|times)\b|«win:|«inc»|«exc»/;

export function extractSignature(s: string, cmp?: { unit: string; ago: boolean; nounAfter: boolean }): Signature {
  const sig: Signature = { types: new Set(), keys: new Set() };

  // types
  if (has(s, /«out4»|\boutgoing (?:payments?|transactions?)\b|\bpayments? out\b/)) OUT4.forEach((t) => sig.types.add(t));
  else if (has(s, /«tl»/)) ['TRANSFER', 'LOGIN'].forEach((t) => sig.types.add(t as EventType));
  else if (has(s, /«tm»/)) ['TRANSFER', 'MFS_CASHOUT'].forEach((t) => sig.types.add(t as EventType));
  else {
    if (has(s, /\btransfers?\b|\bsent money\b|\btransferred\b/)) sig.types.add('TRANSFER');
    if (has(s, /\bcash-outs?\b|\bcashed out\b/)) sig.types.add('MFS_CASHOUT');
    if (has(s, /\bcard (?:payments?|transactions?|txns?|purchases?)\b|\bused (?:the|this|that|their) card\b|\bcard (?:has been|had been|was|is|got) used\b|\bcard was used\b|\bcharges? on\b/)) sig.types.add('CARD_TXN');
    if (has(s, /\bbill payments?\b|\bpaid (?:a )?bills?\b|\bbills?\b/)) sig.types.add('BILL_PAY');
    if (has(s, /\blogins?\b|\blog in\b|\blogged in\b|\blogging in\b|\blogin attempts?\b/)) sig.types.add('LOGIN');
    if (has(s, /\bsim swaps?\b|\bsim (?:card )?was swapped\b|\bswapped\b/)) sig.types.add('SIM_SWAP');
    if (has(s, /\bdevice changes?\b|\bchanged (?:their |the |a |her |his )?devices?\b|\bchanged to\b|\bmoved (?:.* )?to a new device\b|\bswitched (?:to a new |their )?devices?\b|\bchanged to a new device\b|\bdevice .* last changed to\b|\blast changed to\b/)) sig.types.add('DEVICE_CHANGE');
    if (has(s, /\bpassword resets?\b|\breset (?:their |the )?password\b|\bpassword was (?:last |most recently )?reset\b/)) sig.types.add('PASSWORD_RESET');
  }

  // field (distinct and last_value)
  if (has(s, /\bagents?\b/)) sig.field = 'agent_id';
  else if (has(s, /\b(?:senders?|payers?|sending accounts?|accounts? (?:that|which) (?:sent|paid)|(?:account|sender|payer|sending account) (?:values|ids?|identifiers|numbers))\b/)) sig.field = 'account_id';
  else if (has(s, /\b(?:different|distinct|separate) (?:people|customers|persons|users)\b|\bpeople\b|\b(?:customer|person|user) (?:values|ids?|identifiers)\b/)) sig.field = 'customer_id';
  else if (has(s, /\b(?:different|distinct|separate) devices\b|\bdevices\b|\bdevice (?:values|ids?|identifiers)\b/)) sig.field = 'device_id';
  else if (has(s, /\bmemo\b|\bnote\b/)) sig.field = 'memo';
  else if (has(s, /\bmethod\b|\bhow .* reset\b/)) sig.field = 'method';
  else if (has(s, /\bnew device\b|\blast changed to\b|\bchanged to\b/)) sig.field = 'new_device_id';

  // filter
  if (has(s, /«filter:big»|«cmp:gte:10000:[a-z]*:» each\b/)) sig.filter = 'big10000';
  else if (has(s, /«filter:small»|«cmp:lte:100:[a-z]*:» each\b/)) sig.filter = 'small100';
  else if (has(s, /\b(?:failed|unsuccessful|wrong password|failing|fail)\b/)) sig.filter = 'fail';
  else if (has(s, /\b(?:successful|succeeded|successfully|worked)\b/)) sig.filter = 'success';
  else if (has(s, /\bnever (?:paid|sent money to) .*before\b|\bnew payees?\b|\bfirst-time payees?\b|\bnever-before-paid\b|\bnever-paid\b|\bnever paid before\b|\bpreviously unpaid\b|\bnot paid before\b|\bpayees? (?:they|the customer|this customer|the account) (?:had |has )?never paid\b/)) sig.filter = 'newPayee';

  // agg
  const minsCue = (cmp?.unit === 'minutes' && cmp.ago) || has(s, /\bminutes (?:since|have passed|ago)\b/);
  if (minsCue) sig.agg = 'mins_since';
  else if ((sig.field === 'memo' || sig.field === 'method' || sig.field === 'new_device_id') && has(s, /\b(?:latest|last|most recent|most recently|previous|earlier)\b|\bchanged to\b/))
    sig.agg = 'last_value';
  else if (has(s, /\b(?:different|distinct|separate|unique)\b/)) sig.agg = 'distinct';
  else if (has(s, /\b(?:largest|biggest|highest|maximum|max|single largest)\b/)) sig.agg = 'max';
  else if (has(s, /\b(?:total|sum|added up|add up|adds up|combined|in all|altogether)\b/)) sig.agg = 'sum';
  else if (has(s, /\b(?:number of|how many|count|counted|times)\b/) || cmp?.unit === 'times' || cmp?.nounAfter) sig.agg = 'count';
  if (sig.agg && sig.agg !== 'distinct' && sig.agg !== 'last_value') sig.field = undefined;
  if (!sig.types.size && sig.filter === 'newPayee') sig.types.add('TRANSFER');
  if (!sig.types.size && (sig.agg === 'sum' || sig.agg === 'count' || sig.agg === 'max') && /\bsent to\b|\bpaid to\b|\bto (?:this|the) payee\b/.test(s))
    sig.types.add('TRANSFER');
  if (sig.agg === 'distinct' && !sig.types.size) {
    if (sig.field === 'agent_id') sig.types.add('MFS_CASHOUT');
    else if (sig.field === 'account_id') sig.types.add('TRANSFER');
  }

  // window and inclusion
  const w = s.match(/«win:(\d+)»/);
  if (w) sig.window = Number(w[1]);
  if (s.includes('«inc»')) sig.inc = true;
  else if (s.includes('«exc»')) sig.inc = false;

  // key
  if (has(s, /\b(?:card)\b/)) sig.keys.add('card');
  if (has(s, /\b(?:this|the|same|that) device\b|\bon (?:this|the|one) device\b|\bfrom (?:this|the) device\b/)) sig.keys.add('device');
  if (has(s, /\b(?:to|this|that|the same) payee\b|\bpayee\b|\breceiv/)) sig.keys.add('payee');
  if (has(s, /\b(?:customer|they|their|he|she|them|person)\b/)) sig.keys.add('customer');
  if (has(s, /\baccount\b/)) sig.keys.add('account');
  return sig;
}

const sameSet = (a: readonly string[], b: Set<string>) => a.length === b.size && a.every((x) => b.has(x));

export function matchFeature(sig: Signature): MatchResult | null {
  if (!sig.agg) return null;
  const all = Object.entries(FEATURE_DEFS);
  const family = all.filter(
    ([, d]) => d.agg === sig.agg && sameSet(d.types, sig.types as Set<string>) && d.filter === sig.filter && (d.field ?? undefined) === sig.field,
  );
  let cands = family.filter(([, d]) => d.window === sig.window);
  if (cands.length === 0) {
    if (family.length > 0 && sig.window !== undefined) return { fact: `unknown:${familyName(family.map(([k]) => k))}_${sig.window}m`, soft: false };
    return { fact: `unknown:${sig.agg}_${[...sig.types].join('_').toLowerCase() || 'events'}${sig.window ? `_${sig.window}m` : ''}`, soft: true };
  }
  if (cands.length > 1 && sig.keys.size) {
    const k = cands.filter(([, d]) => sig.keys.has(d.key));
    if (k.length) cands = k;
  }
  if (sig.inc !== undefined) {
    const k = cands.filter(([, d]) => d.inc === sig.inc);
    if (k.length === 0) return { fact: `unknown:${familyName(cands.map(([c]) => c))}${sig.inc ? '_inc' : ''}`, soft: true };
    cands = k;
  } else if (cands.length > 1) {
    const k = cands.filter(([, d]) => !d.inc);
    if (k.length) cands = k;
  }
  return { fact: cands[0]![0], soft: cands.length > 1 };
}

function familyName(keys: string[]): string {
  const counts = new Map<string, number>();
  for (const k of keys) {
    const base = k.slice(2).replace(/_\d+m(?:_inc)?$/, '');
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0]![0];
}
