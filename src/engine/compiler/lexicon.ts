// Lexicons (PLAN §7.7). Matching runs over the space-joined, lower-cased subject string.

import type { EventType, Scalar } from '../types.js';

/** A. Event fields, most specific first (a bare "amount" is the last resort). */
export const EVENT_FIELDS: Array<[RegExp, string]> = [
  [/\b(?:account (?:was |has been )?opened|opened the account|days since (?:the )?(?:customer's )?account was opened|account's age|account age|age of the account|account (?:is|was opened) .*days)\b/, 'event.customer.account_age_days'],
  [/\b(?:last active|days of inactivity|inactive for|days since (?:the customer|they) (?:was|were) (?:last )?active|last activity|most recent activity|latest activity)\b/, 'event.customer.last_active_days'],
  [/\b(?:average monthly outgoing|monthly average|average monthly|avg monthly|monthly outgoing average)\b/, 'event.customer.avg_monthly_out'],
  [/\b(?:home (?:city|district|place|geo|town)|usual (?:city|district|place))\b/, 'event.customer.home_geo'],
  [/\b(?:age band|age group)\b/, 'event.customer.age_band'],
  [/\bsegment\b/, 'event.customer.segment'],
  [/\b(?:customer id|customer's identifier|customer identifier|which customer)\b/, 'event.customer.id'],
  [/\b(?:payee's bank|bank of the payee|counterparty's bank)\b/, 'event.counterparty.bank'],
  [/\b(?:payee's name|name of the payee|counterparty's name|payee name)\b/, 'event.counterparty.name'],
  [/\b(?:first paid this payee|date .*first paid|first-seen date|first seen)\b/, 'event.counterparty.first_seen'],
  [/\b(?:payee's account|payee account|counterparty's account|account of the payee|payee)\b/, 'event.counterparty.account_id'],
  [/\b(?:beneficiary's bank|saved payee's bank|beneficiary bank)\b/, 'event.beneficiary.bank'],
  [/\b(?:beneficiary's name|saved payee's name|beneficiary name|name of the beneficiary)\b/, 'event.beneficiary.name'],
  [/\b(?:beneficiary|saved payee)\b/, 'event.beneficiary.account_id'],
  [/\b(?:merchant's country|country of the merchant|merchant country)\b/, 'event.merchant.country'],
  [/\b(?:merchant's category|merchant category|what the merchant sells|kind of merchant|category of the merchant)\b/, 'event.merchant.category'],
  [/\bmerchant\b/, 'event.merchant.id'],
  [/\b(?:entry mode|how the card was used)\b/, 'event.entry_mode'],
  [/\b(?:biller category|kind of bill|what kind of bill|type of bill|bill category)\b/, 'event.biller_category'],
  [/\b(?:who paid the salary|salary source|source of the salary|employer)\b/, 'event.source'],
  [/\b(?:where the remittance came from|remittance's country|source country|country the remittance)\b/, 'event.source_country'],
  [/\b(?:whether the login worked|login success)\b/, 'event.success'],
  [/\b(?:device before the change|old device|previous device)\b/, 'event.old_device_id'],
  [/\b(?:device after the change|new device)\b/, 'event.new_device_id'],
  [/\b(?:how the password was reset|reset method|method)\b/, 'event.method'],
  [/\b(?:seq the verdict is about|referenced seq|ref seq)\b/, 'event.ref_seq'],
  [/\bverdict\b/, 'event.verdict'],
  [/\b(?:event type|kind of event|type of event|type of the event)\b/, 'event.type'],
  [/\b(?:memo|what the customer wrote|note the customer wrote|note)\b/, 'event.memo'],
  [/\b(?:transfer rail|rail|payment network)\b/, 'event.rail'],
  [/\bagent\b/, 'event.agent_id'],
  [/\b(?:city|district|place|location|geo)\b/, 'event.geo'],
  [/\bcard\b/, 'event.card_id'],
  [/\bdevice\b/, 'event.device_id'],
  [/\b(?:account id|account number|customer's own account|account)\b/, 'event.account_id'],
  [/\bamount\b/, 'event.amount'],
];

/** B. Numeric built-ins (the boolean ones are handled as phrases in leaf.ts). */
export const BUILTIN_NUMERIC: Array<[RegExp, string]> = [
  [/\b(?:percent|percentage|%)\b.*\b(?:average|monthly)\b|\b(?:average|monthly)\b.*\b(?:percent|percentage)\b/, 'txn.amount_pct_of_monthly_avg'],
  [/\b(?:beneficiary|added this payee|saved this payee|added the payee|saved the payee)\b/, 'counterparty.mins_since_beneficiary_add'],
  [/\b(?:first paid|days since .*paid this payee|first sent money)\b/, 'counterparty.first_seen_days'],
  [/\b(?:balance|could still spend|available funds)\b/, 'account.balance'],
  [/\b(?:hour|clock)\b/, 'txn.hour'],
];

/** D. Enum words in value position. */
const ENUM_WORDS: Array<[string, string]> = [
  ['npsb', 'NPSB'],
  ['beftn', 'BEFTN'],
  ['rtgs', 'RTGS'],
  ['internal', 'INTERNAL'],
  ['students', 'STUDENT'],
  ['student', 'STUDENT'],
  ['salaried', 'SALARIED'],
  ['business', 'BUSINESS'],
  ['elderly', 'ELDERLY'],
  ['expat families', 'EXPAT_FAMILY'],
  ['expat family', 'EXPAT_FAMILY'],
  ['expat_family', 'EXPAT_FAMILY'],
  ['general', 'GENERAL'],
  ['online', 'ONLINE'],
  ['point of sale', 'POS'],
  ['pos', 'POS'],
  ['in a shop', 'POS'],
  ['in person', 'POS'],
  ['fraud', 'FRAUD'],
  ['legit', 'LEGIT'],
  ['legitimate', 'LEGIT'],
];

export const TYPE_PHRASES: Array<[string, EventType]> = [
  ['incoming remittance', 'REMITTANCE_IN'],
  ['remittance', 'REMITTANCE_IN'],
  ['salary credit', 'SALARY_CREDIT'],
  ['salary', 'SALARY_CREDIT'],
  ['analyst verdict', 'ANALYST_VERDICT'],
  ['beneficiary add', 'BENEFICIARY_ADD'],
  ['password reset', 'PASSWORD_RESET'],
  ['device change', 'DEVICE_CHANGE'],
  ['sim swap', 'SIM_SWAP'],
  ['mfs cash-out', 'MFS_CASHOUT'],
  ['cash-out', 'MFS_CASHOUT'],
  ['card payment', 'CARD_TXN'],
  ['card transaction', 'CARD_TXN'],
  ['bill payment', 'BILL_PAY'],
  ['transfer', 'TRANSFER'],
  ['login', 'LOGIN'],
  ['session start', 'SESSION_START'],
  ['session end', 'SESSION_END'],
  ['rules update', 'RULES_UPDATE'],
];

const AGE_RE = /^(?:18-25|26-35|36-45|46-59|60\+)$/;
const UPPER_ENUM_RE = /^[a-z_]+$/;
const ALL_ENUMS = new Set([
  'NPSB', 'BEFTN', 'RTGS', 'INTERNAL', 'STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL',
  'ONLINE', 'POS', 'FRAUD', 'LEGIT', '18-25', '26-35', '36-45', '46-59', '60+',
  'ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE', 'LOGIN', 'MFS_CASHOUT',
  'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT', 'SESSION_END', 'SESSION_START', 'SIM_SWAP', 'TRANSFER',
]);
export const isCanonicalEnum = (s: string): boolean => ALL_ENUMS.has(s);

/**
 * Reads one value at tokens[j]. Returns [value, tokenCount] or null.
 * Open (unquoted) text is never a value.
 */
export function readValue(tokens: string[], j: number, literals: string[]): [Scalar, number] | null {
  const t = tokens[j];
  if (t === undefined) return null;
  let skip = 0;
  if (t === 'the' && tokens[j + 1] === 'string' && /^«lit\d+»$/.test(tokens[j + 2] ?? ''))
    return [literals[Number(tokens[j + 2]!.slice(4, -1))]!, 3];
  if (t === 'the' && tokens[j + 1] === 'number' && /^-?\d+$/.test(tokens[j + 2] ?? '')) return [Number(tokens[j + 2]), 3];
  if (/^«lit\d+»$/.test(t)) return [literals[Number(t.slice(4, -1))]!, 1];
  if (/^-?\d+$/.test(t)) {
    // "5000 taka" — a unit after a bare number is part of the value.
    if (/^(?:taka|tk|minutes?|days?|times|hours?)$/.test(tokens[j + 1] ?? '')) skip = 1;
    return [Number(t), 1 + skip];
  }
  if (t === 'true' || t === 'false') return [t === 'true', 1];
  if (t === 'null') return [null, 1];
  if (AGE_RE.test(t)) return [t, 1];
  let k = j;
  if (tokens[k] === 'a' || tokens[k] === 'an' || tokens[k] === 'the') k++;
  for (const [phrase, val] of ENUM_WORDS) {
    const w = phrase.split(' ');
    if (w.every((x, i) => tokens[k + i] === x)) return [val, k - j + w.length];
  }
  for (const [phrase, type] of TYPE_PHRASES) {
    const w = phrase.split(' ');
    const hit = w.every((x, i) => tokens[k + i] === x || (i === w.length - 1 && tokens[k + i] === x + 's'));
    if (hit) return [type, k - j + w.length];
  }
  if (/^[a-z]+(?:_[a-z]+)+$/.test(t) && UPPER_ENUM_RE.test(t) && ALL_ENUMS.has(t.toUpperCase())) return [t.toUpperCase(), 1];
  return null;
}
