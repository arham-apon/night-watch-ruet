// Stage 2: outcome extraction. The outcome words are fixed (RL §1.7): decision, reason, optional
// freeze and an always-present stop/continue clause. Everything else is the condition.

import type { Decision, Reason } from '../types.js';
import { ParseError } from './normalize.js';

export interface Outcome {
  decision: Decision;
  reason: Reason;
  freeze: boolean;
  stop: boolean;
}

type Span = [number, number]; // token indices [start, end)

/** Find every match of a regex over the token stream, as token spans. */
export function findSpans(tokens: string[], re: RegExp): Span[] {
  const starts: number[] = [];
  let s = '';
  for (const t of tokens) {
    starts.push(s.length + 1);
    s += ' ' + t;
  }
  s += ' ';
  const g = new RegExp(`(?<= )(?:${re.source})(?= )`, 'g');
  const out: Span[] = [];
  for (const m of s.matchAll(g)) {
    const a = m.index!;
    const b = a + m[0].length;
    const i = starts.indexOf(a);
    let j = i;
    while (j < tokens.length && starts[j]! < b) j++;
    if (i >= 0) out.push([i, j]);
  }
  return out;
}

const REASONS: Array<[RegExp, Reason]> = [
  [/as (?:an? )?account take-?over/, 'ACCOUNT_TAKEOVER'],
  [/as (?:a )?mule activity|as (?:a )?mule/, 'MULE_ACTIVITY'],
  [/as (?:a )?social engineering scam|as social engineering/, 'SOCIAL_ENGINEERING_SCAM'],
  [/as (?:a )?card testing|as card-testing/, 'CARD_TESTING'],
  [/as (?:a )?dormant (?:account )?reactivation/, 'DORMANT_REACTIVATION'],
  [/with no fraud reason|with no reason|without (?:a|any) fraud reason|for no fraud reason/, 'NONE'],
];

const DECISION_WORD = /^(approve|approves|approved|approving|hold|holds|held|holding|decline|declines|declined|declining)$/;
const decisionOf = (w: string): Decision =>
  w.startsWith('appro') ? 'APPROVE' : w.startsWith('decl') ? 'DECLINE' : 'HOLD';

const FREEZE = /freez(?:e|es|ing) (?:the |their |this |its |that |his |her )?(?:customer's |sender's |source )?account|freez(?:e|es|ing) it/;
const STOP = /(?:don't|never|do not|no need to) (?:check|evaluate|look at|consider) (?:any )?(?:further|more|other|later|remaining) rules?/;
const CONTINUE = /keep(?:s|ing)? (?:checking|evaluating|going through) (?:the rest|the other rules|the remaining rules)(?: of the rules)?|continue (?:checking|evaluating|with) (?:the rest|the other rules|the remaining rules|other rules)(?: of the rules)?/;

const OBJECT = /^(?:it|this|them|that)$/;

export interface OutcomeResult {
  outcome: Outcome;
  /** Condition tokens, outcome spans removed, introducer and glue stripped. */
  condition: string[];
}

export function extractOutcome(tokens: string[]): OutcomeResult {
  const removed = new Array<boolean>(tokens.length).fill(false);
  const mark = ([a, b]: Span) => {
    for (let i = a; i < b; i++) removed[i] = true;
  };

  // Reason: exactly once.
  const reasonHits: Array<{ span: Span; reason: Reason }> = [];
  for (const [re, reason] of REASONS) for (const span of findSpans(tokens, re)) reasonHits.push({ span, reason });
  const distinct = new Map<string, (typeof reasonHits)[number]>();
  for (const h of reasonHits) distinct.set(`${h.span[0]}`, h);
  if (distinct.size !== 1) throw new ParseError(`expected exactly one reason phrase, found ${distinct.size}`);
  const reasonHit = [...distinct.values()][0]!;
  mark(reasonHit.span);

  // Decision: the decision word nearest to the reason phrase (prefer before it).
  const cands: number[] = [];
  tokens.forEach((t, i) => {
    if (DECISION_WORD.test(t) && !removed[i] && tokens[i + 1] !== 'capacity') cands.push(i);
  });
  if (cands.length === 0) throw new ParseError('no decision word');
  const r0 = reasonHit.span[0];
  const before = cands.filter((i) => i < r0);
  const after = cands.filter((i) => i >= reasonHit.span[1]);
  const di = before.length && r0 - before[before.length - 1]! <= 8 ? before[before.length - 1]! : after.length ? after[0]! : before.at(-1);
  if (di === undefined) throw new ParseError('no decision word near the reason');
  const decision = decisionOf(tokens[di]!);
  let end = di + 1;
  if (OBJECT.test(tokens[end] ?? '')) end++;
  else if ((tokens[end] === 'the' || tokens[end] === 'this') && /^(payment|transfer|event|transaction|cash-out)$/.test(tokens[end + 1] ?? ''))
    end += 2;
  if (tokens[end] === 'for' && /^(the|analyst|review)$/.test(tokens[end + 1] ?? '')) {
    end++;
    while (end < tokens.length && /^(the|analysts?|to|review|team|desk)$/.test(tokens[end]!)) end++;
  }
  let start = di;
  if (tokens[start - 1] === 'be' && /^(should|must|to)$/.test(tokens[start - 2] ?? '')) start -= 2;
  mark([start, end]);

  // Freeze: at most once.
  const fr = findSpans(tokens, FREEZE).filter(([a]) => !removed[a]);
  if (fr.length > 1) throw new ParseError('freeze said twice');
  fr.forEach(mark);

  // Stop / continue: exactly one.
  const st = findSpans(tokens, STOP);
  const co = findSpans(tokens, CONTINUE);
  if (st.length + co.length !== 1) throw new ParseError('expected exactly one stop/continue clause');
  [...st, ...co].forEach(mark);

  const rest = tokens.filter((_t, i) => !removed[i]);
  return {
    outcome: { decision, reason: reasonHit.reason, freeze: fr.length === 1, stop: st.length === 1 },
    condition: extractCondition(rest),
  };
}

const INTRODUCERS = new Set(['if', 'when', 'whenever']);
const GLUE_PHRASES = [
  'once that matches',
  'once this matches',
  'once it matches',
  'if that matches',
  'if this matches',
  'if it matches',
  'when that matches',
  'when this matches',
  'when it matches',
  'after that',
  'after this',
  'from there',
  'otherwise',
  'and also',
  'in that case',
  'in this case',
  'if so',
  'for the analysts',
  'and then',
  'then',
  'and',
  'also',
  'so',
  'but',
  'it',
  ',',
  '.',
  ';',
  ':',
].map((p) => p.split(' '));

function stripGlue(t: string[]): string[] {
  let a = 0;
  let b = t.length;
  let changed = true;
  while (changed && a < b) {
    changed = false;
    for (const g of GLUE_PHRASES) {
      if (b - a >= g.length && g.every((w, k) => t[a + k] === w)) {
        a += g.length;
        changed = true;
        break;
      }
      if (b - a >= g.length && g.every((w, k) => t[b - g.length + k] === w)) {
        b -= g.length;
        changed = true;
        break;
      }
    }
  }
  return t.slice(a, b);
}

function extractCondition(rest: string[]): string[] {
  const i = rest.findIndex((t) => INTRODUCERS.has(t));
  let cond = i >= 0 ? rest.slice(i + 1) : rest;
  if (i >= 0 && cond[0] === 'that') cond = cond.slice(1);
  if (rest[i] === 'provided' && cond[0] === 'that') cond = cond.slice(1);
  cond = stripGlue(cond);
  // A sentence break left inside the condition after removing a trailing outcome sentence.
  const dot = cond.indexOf('.');
  if (dot >= 0) {
    const tail = stripGlue(cond.slice(dot + 1));
    if (tail.length === 0) cond = stripGlue(cond.slice(0, dot));
    else throw new ParseError('sentence break inside the condition');
  }
  if (cond.length === 0) throw new ParseError('empty condition');
  return cond;
}
