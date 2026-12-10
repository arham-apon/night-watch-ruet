// Stage 4: one leaf span → { fact, op, value } (PLAN §7.6).

import type { Leaf, Op, Scalar } from '../types.js';
import { FEATURE_CUE, extractSignature, matchFeature } from './featureMatcher.js';
import { BUILTIN_NUMERIC, EVENT_FIELDS, TYPE_PHRASES, readValue } from './lexicon.js';
import { ParseError, isCmp, parseCmp, type Normalized } from './normalize.js';

export interface LeafOut {
  leaf: Leaf;
  soft: boolean;
}

const LIST_OPS: Record<string, Op> = { '«in»': 'in', '«notin»': 'not_in', '«contains»': 'contains_any' };
const EMPTY_OPS: Record<string, [Op, Scalar[]]> = {
  '«inempty»': ['in', []],
  '«notinempty»': ['not_in', []],
  '«caempty»': ['contains_any', []],
};
const EQ_WORDS = new Set(['is', 'equals', 'was', 'are', 'were', '=', 'equal', 'matches']);
const NOUN_AFTER_CMP =
  /^(?:outgoing|transfers?|cash-outs?|card|bill|payments?|logins?|failed|unsuccessful|successful|«out4»|«tl»|«tm»|times|different|distinct|separate|sim|device|devices|password|attempts?|mfs|senders?|payers?|agents?|people|customers|bills|accounts?|big|small|large|different)$/;
const NEG = /\b(?:not|isn't|wasn't|aren't|weren't|doesn't|didn't)\b/;

/** Parse a separated value list; must consume every token. */
export function parseList(tokens: string[], literals: string[]): Scalar[] {
  const out: Scalar[] = [];
  let j = 0;
  while (j < tokens.length) {
    if (tokens[j] === ',' && tokens[j + 1] === 'ignoring' && tokens[j + 2] === 'case' && j + 3 === tokens.length) break;
    if (tokens[j] === 'ignoring' && tokens[j + 1] === 'case' && j + 2 === tokens.length) break;
    const v = readValue(tokens, j, literals);
    if (!v) throw new ParseError(`not a value: ${tokens[j]}`);
    out.push(v[0]);
    j += v[1];
    while (tokens[j] === ',' || tokens[j] === 'and' || tokens[j] === 'or') {
      if (tokens[j] === ',' && tokens[j + 1] === 'ignoring') break;
      j++;
    }
  }
  if (out.length === 0) throw new ParseError('empty value list');
  return out;
}

function subjectText(tokens: string[], n: Normalized): string {
  return tokens
    .map((t) => (/^«par\d+»$/.test(t) ? n.parens[Number(t.slice(4, -1))] ?? '' : t))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function booleanPhrase(s: string): { fact: string; value: Scalar; op?: Op } | null {
  if (/\bnever (?:paid|sent money to|sent anything to|transferred (?:money )?to)\b|\bnew payee\b|\bfirst-time payee\b|\bpayee is new\b|\bunknown payee\b/.test(s))
    return { fact: 'counterparty.is_new', value: !/\bpayee is not new\b|\bisn't a new payee\b/.test(s) };
  if (/\b(?:already|previously|has|have|had) paid (?:this payee |them )?before\b|\bknown payee\b|\bexisting payee\b|\bpayee is not new\b/.test(s))
    return { fact: 'counterparty.is_new', value: false };
  if (/\bconfirmed\b/.test(s) && /\bfraud/.test(s))
    return { fact: 'counterparty.confirmed_fraud', value: !/\b(?:not|isn't|hasn't|never|wasn't)\b/.test(s) };
  if (/\b(?:home|usual) (?:city|district|place|area|town|geo|location)\b/.test(s))
    return { fact: 'txn.geo_is_home', value: !/\b(?:away|outside|not|isn't|wasn't|other than|elsewhere)\b/.test(s) };
  if (/\blogin (?:succeeded|worked|was successful)\b|\blogged in successfully\b|\bsuccessful login\b/.test(s))
    return { fact: 'event.success', value: !NEG.test(s) };
  if (/\blogin (?:failed|was unsuccessful)\b|\bfailed login\b|\bunsuccessful login\b/.test(s))
    return { fact: 'event.success', value: NEG.test(s) };
  const typeStmt = s.match(/^(?:it's|it|this|this event|the event|the payment|this payment) (?:is|isn't|is not|was|wasn't|was not)?(?: not)? ?(?:a|an) (.+)$/) ??
    s.match(/^(?:it's|it isn't|it's not) (?:a|an) (.+)$/);
  if (typeStmt) {
    const phrase = typeStmt[1]!.trim();
    const t = TYPE_PHRASES.find(([p]) => phrase === p);
    if (t) return { fact: 'event.type', value: t[1], op: NEG.test(s) ? 'neq' : 'eq' };
  }
  const age = s.match(/\baged (18-25|26-35|36-45|46-59|60\+)/);
  if (age) return { fact: 'event.customer.age_band', value: age[1]!, op: NEG.test(s) ? 'neq' : 'eq' };
  const seg = s.match(/\b(students?|salaried|business|elderly|expat famil(?:y|ies)|general)\b/);
  if (seg && /\bcustomers?\b|\bsegment\b/.test(s)) {
    const v = seg[1]!.startsWith('student') ? 'STUDENT' : seg[1]!.startsWith('expat') ? 'EXPAT_FAMILY' : seg[1]!.toUpperCase();
    return { fact: 'event.customer.segment', value: v, op: NEG.test(s) ? 'neq' : 'eq' };
  }
  const rail = s.match(/\b(npsb|beftn|rtgs)\b/);
  if (rail) return { fact: 'event.rail', value: rail[1]!.toUpperCase(), op: NEG.test(s) ? 'neq' : 'eq' };
  if (/\binternal transfer\b|\binside the bank\b|\bsent internally\b|\bover the internal rail\b/.test(s))
    return { fact: 'event.rail', value: 'INTERNAL', op: NEG.test(s) ? 'neq' : 'eq' };
  if (/\bcard\b/.test(s) && /\bonline\b/.test(s)) return { fact: 'event.entry_mode', value: 'ONLINE', op: NEG.test(s) ? 'neq' : 'eq' };
  if (/\bcard\b/.test(s) && /\b(?:pos|point of sale|in a shop|in person)\b/.test(s))
    return { fact: 'event.entry_mode', value: 'POS', op: NEG.test(s) ? 'neq' : 'eq' };
  return null;
}

/** Event fields whose wording would otherwise look like a feature ("number of days since …", "last active"). */
const PRECISE_FIELDS: Array<[RegExp, string]> = [
  [/\b(?:days since (?:the )?(?:customer's )?account was opened|account was opened|account's age in days|age of the account)\b/, 'event.customer.account_age_days'],
  [/\b(?:days since (?:the customer|they) (?:was|were) last active|was last active|were last active|last active before tonight|days of inactivity|inactive for|last activity|most recent activity|latest activity|previous activity|last (?:been )?active)\b/, 'event.customer.last_active_days'],
  [/\b(?:usual|home) (?:city|district|place|town)/, 'event.customer.home_geo'],
];

const EQ_CONNECTORS = new Set([...EQ_WORDS, 'from', 'for', 'by', 'via', 'through', 'using']);

/** "SUBJECT VERB VALUE" with the value running to the end of the leaf. */
function trailingEquality(tokens: string[], literals: string[]): { k: number; value: Scalar; connector: string } | null {
  for (let k = 0; k < tokens.length; k++) {
    if (!EQ_CONNECTORS.has(tokens[k]!)) continue;
    let j = k + 1;
    if (/^(?:done|made|carried|reset)$/.test(tokens[j] ?? '') && /^(?:by|via|through|using|out)$/.test(tokens[j + 1] ?? '')) j += 2;
    if (tokens[j - 1] === 'out' && tokens[j] === 'by') j++;
    while (/^(?:equal|to|exactly|set|the value|for)$/.test(tokens[j] ?? '') && !(tokens[j] === 'the' && tokens[j + 1] === 'number')) j++;
    const v = readValue(tokens, j, literals);
    if (v && j + v[1] === tokens.length) {
      const connector = j > k + 1 && /^(?:by|via|through|using|for)$/.test(tokens[j - 1] ?? '') ? tokens[j - 1]! : tokens[k]!;
      return { k, value: v[0], connector };
    }
  }
  return null;
}

/**
 * A subject that names one of the yes/no built-ins ("whether the payee is new", "whether it is made from the
 * customer's usual city"), used when an explicit operator follows (is missing, is not equal to, is one of).
 * A bare profile field ("the customer's usual city") is not one.
 */
export function booleanSubject(subjIn: string): string | null {
  const whether = /^(?:whether|if) /.test(subjIn);
  const s = subjIn.replace(/^(?:whether|if) /, '');
  if (FEATURE_CUE.test(s) && !whether) return null;
  if (/\bconfirmed\b/.test(s) && /\bfraud/.test(s)) return 'counterparty.confirmed_fraud';
  if (/\bpayee (?:is|being|was) (?:new|a new one|first-time)\b|\bnew payee\b|\bfirst-time payee\b|\bnever-before-paid\b|\bnever (?:paid|sent money to)\b|\bpayee is not new\b|\bis_new\b/.test(s))
    return 'counterparty.is_new';
  if (/\b(?:home|usual) (?:city|district|place|area|town|geo|location|city-or-district|town-or-district|place-or-district)\b/.test(s)) {
    const locative = /\b(?:made|happened|done|sent|placed|initiated|came|comes|is|was|it's|takes place|took place) (?:from|in|at|inside|within)\b|\bgeo_is_home\b|\bat home\b/.test(s);
    if (whether || locative) return 'txn.geo_is_home';
  }
  if (/\bgeo_is_home\b/.test(s)) return 'txn.geo_is_home';
  return null;
}

/** Subject words → fact keyword. */
export function resolveFact(
  subject: string,
  cmp: { unit: string; ago: boolean; nounAfter: boolean } | undefined,
): { fact: string; soft: boolean } {
  const s = subject;
  const pct = cmp?.unit === 'percent' || /\b(?:percent|percentage)\b|%/.test(s);
  if (pct && /\b(?:average|monthly)\b/.test(s)) return { fact: 'txn.amount_pct_of_monthly_avg', soft: false };
  const minutes = cmp?.unit === 'minutes' || /\bminutes?\b/.test(s);
  const days = cmp?.unit === 'days' || /\bdays?\b/.test(s);
  for (const [re, fact] of BUILTIN_NUMERIC) {
    if (fact === 'txn.amount_pct_of_monthly_avg') continue;
    if (fact === 'counterparty.mins_since_beneficiary_add' && !minutes) continue;
    if (fact === 'counterparty.first_seen_days' && !days) continue;
    if (re.test(s)) return { fact, soft: false };
  }
  for (const [re, fact] of PRECISE_FIELDS) if (re.test(s)) return { fact, soft: false };
  // "the amount sent to a new payee": the head noun is the amount, whatever the rest describes.
  if (/^(?:the |this |its )?(?:payment |transfer |transaction |event )?amount\b/.test(s) && !FEATURE_CUE.test(s) && !cmp?.ago)
    return { fact: 'event.amount', soft: false };
  if (FEATURE_CUE.test(s) || cmp?.ago || cmp?.unit === 'times' || cmp?.nounAfter) {
    const m = matchFeature(extractSignature(s, cmp));
    if (m) return m;
  }
  for (const [re, fact] of EVENT_FIELDS) if (re.test(s)) return { fact, soft: false };
  const words = s
    .replace(/«[^»]*»/g, ' ')
    .replace(/\b(?:the|a|an|this|that|their|its|his|her|is|was|are|has|have|had)\b/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .join('_');
  return { fact: `unknown:${words || 'condition'}`, soft: true };
}

export function parseLeaf(tokensIn: string[], n: Normalized): LeafOut {
  let tokens = [...tokensIn];
  if (tokens.length === 0) throw new ParseError('empty leaf');
  const full = subjectText(tokens, n);
  const aggregate = FEATURE_CUE.test(full);

  // Filter comparators inside an aggregate ("3 or more card payments of 100 taka or less").
  // Only when the leaf has a second comparison: a lone "a total of 40000 or more" is the main one.
  if (aggregate) {
    const cmpIdx = tokens.map((t, i) => (isCmp(t) ? i : -1)).filter((i) => i >= 0);
    const isFilter = (i: number) => /^(?:of|worth|each)$/.test(tokens[i - 1] ?? '') || tokens[i + 1] === 'each';
    // A lone comparison is a filter only when another operator states the outer test
    // ("the number of card payments of no more than 100 taka … is missing").
    const otherOp =
      tokens.some((t) => t === '«ismissing»' || t === '«neq»' || t in LIST_OPS || t in EMPTY_OPS) ||
      (cmpIdx.length === 1 && trailingEquality(tokens, n.literals) !== null);
    if (cmpIdx.length >= 2 || (cmpIdx.length === 1 && otherOp && isFilter(cmpIdx[0]!))) {
      let filters = cmpIdx.filter(isFilter);
      if (filters.length === cmpIdx.length && !(cmpIdx.length === 1 && otherOp)) filters = filters.slice(1);
      const fset = new Set(filters);
      tokens = tokens.flatMap((t, i): string[] => {
        if (!fset.has(i)) return [t];
        const c = parseCmp(t);
        if (c.op === 'gte' && c.n === 10000) return ['«filter:big»'];
        if (c.op === 'lte' && c.n === 100) return ['«filter:small»'];
        return [`«filter:${c.op}${c.n}»`];
      });
      tokens = tokens.filter((t, i) => !(/^(?:of|worth)$/.test(t) && tokens[i + 1]?.startsWith('«filter:')) && t !== 'each');
    }
  }

  // Explicit operators.
  const listAt = tokens.findIndex((t) => t in LIST_OPS);
  const emptyAt = tokens.findIndex((t) => t in EMPTY_OPS);
  const missAt = tokens.indexOf('«ismissing»');
  const neqAt = tokens.indexOf('«neq»');
  const cmpAt = tokens.map((t, i) => (isCmp(t) ? i : -1)).filter((i) => i >= 0);
  if (cmpAt.length > 1) throw new ParseError('two comparisons in one condition');

  let op: Op | undefined;
  let value: Scalar | Scalar[] = null;
  let subjectTokens: string[] = tokens;
  let cmpInfo: { unit: string; ago: boolean; nounAfter: boolean } | undefined;
  let eqConnector = '';

  if (missAt >= 0) {
    op = 'is_missing';
    subjectTokens = tokens.slice(0, missAt);
    if (missAt !== tokens.length - 1) throw new ParseError('tokens after "is missing"');
  } else if (emptyAt >= 0) {
    [op, value] = EMPTY_OPS[tokens[emptyAt]!]!;
    value = [...(value as Scalar[])];
    subjectTokens = tokens.slice(0, emptyAt);
  } else if (listAt >= 0) {
    op = LIST_OPS[tokens[listAt]!]!;
    value = parseList(tokens.slice(listAt + 1), n.literals);
    subjectTokens = tokens.slice(0, listAt);
  } else if (neqAt >= 0) {
    const v = readValue(tokens, neqAt + 1, n.literals);
    if (!v || neqAt + 1 + v[1] !== tokens.length) throw new ParseError('bad value after "is not equal to"');
    op = 'neq';
    value = v[0];
    subjectTokens = tokens.slice(0, neqAt);
  } else if (cmpAt.length === 1 && !/\baged\b/.test(full)) {
    const i = cmpAt[0]!;
    const c = parseCmp(tokens[i]!);
    op = c.op;
    value = c.n;
    cmpInfo = { unit: c.unit, ago: c.ago, nounAfter: NOUN_AFTER_CMP.test(tokens[i + 1] ?? '') };
    subjectTokens = [...tokens.slice(0, i), ...tokens.slice(i + 1)];
  } else {
    const b = booleanPhrase(full);
    const eqHit = trailingEquality(tokens, n.literals);
    if (eqHit && !aggregate && typeof eqHit.value !== 'string') {
      // "whether the payee is new is false", "whether the payee is new equals the number 1":
      // the subject names a boolean fact and the value is said explicitly (types are strict).
      const sb = booleanPhrase(subjectText(tokens.slice(0, eqHit.k), n).replace(/^whether /, ''));
      if (sb && typeof sb.value === 'boolean') {
        const v = typeof eqHit.value === 'boolean' ? (sb.value ? eqHit.value : !eqHit.value) : eqHit.value;
        return { leaf: { fact: sb.fact, op: 'eq', value: v }, soft: false };
      }
    }
    if (b && !aggregate && !(eqHit && typeof eqHit.value === 'string' && b.fact === 'txn.geo_is_home')) {
      return { leaf: { fact: b.fact, op: b.op ?? 'eq', value: b.value }, soft: false };
    }
    // Equality: VERB VALUE at the end of the leaf.
    if (eqHit) {
      op = 'eq';
      value = eqHit.value;
      subjectTokens = tokens.slice(0, eqHit.k);
      eqConnector = eqHit.connector;
    }
    if (!op) {
      if (b) return { leaf: { fact: b.fact, op: b.op ?? 'eq', value: b.value }, soft: true };
      throw new ParseError(`no operator in "${full}"`);
    }
  }

  let subj = subjectText(subjectTokens, n);
  const cmpOp = op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte';
  const fieldNoun = /\b(?:amount|memo|note|name|bank|balance|number|total|count|sum|ids?|account|card|device|agent|merchant|category|rail|seq|time|hour|minutes|days)\b/;
  const whetherSubj = /^(?:whether|if) /.test(subj);
  if ((op !== 'eq' || typeof value !== 'string') && (whetherSubj || (!cmpOp && !fieldNoun.test(subj.replace(/\bpayee's account\b/, ''))))) {
    const bf = booleanSubject(subj);
    if (bf) return { leaf: { fact: bf, op: op!, value: op === 'is_missing' ? null : value }, soft: false };
  }
  // Connector words that carry the field: "made from "Dhaka"", "the bill is for "GAS"", "reset was done by "CALL_CENTER"".
  if (/^(?:from|in)$/.test(eqConnector) && /\b(?:made|sent|happened|done|initiated|came|comes|placed)\b/.test(subj) && !/\bremittance\b/.test(subj))
    return { leaf: { fact: 'event.geo', op: op!, value }, soft: false };
  if (eqConnector === 'for' && /\bbill\b/.test(subj)) return { leaf: { fact: 'event.biller_category', op: op!, value }, soft: false };
  if (/^(?:by|via|through|using|with)$/.test(eqConnector) && /\breset\b/.test(subj)) subj += ' method';
  // Enum-valued subjects stated as a sentence (e.g. "the segment is one of students, elderly").
  const r = resolveFact(subj, cmpInfo);
  return { leaf: { fact: r.fact, op, value: op === 'is_missing' ? null : value }, soft: r.soft };
}
