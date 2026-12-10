// Stage 3: condition grammar (PLAN §7.5). Recursive descent over the normalised condition tokens.

import type { Condition } from '../types.js';
import { parseLeaf } from './leaf.js';
import { ParseError, type Normalized } from './normalize.js';
import { readValue } from './lexicon.js';

const MAX_DEPTH = 5;
const NUM_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ITEM_GLUE = [
  'on top of both of those',
  'on top of all of those',
  'on top of all that',
  'on top of that',
  'in addition to that',
  'in addition',
  'and also',
  'at the same time',
  'as well',
  'also',
  'then',
  'additionally',
  'furthermore',
  'moreover',
].map((g) => g.split(' '));

const ALL_INTROS = [
  'all of the following are true',
  'all of the following hold',
  'all of the following',
  'all of these are true',
  'all of these hold',
  'all of these things are true',
  'all of these',
  'all these things are true',
  'all these are true',
  'each of these is true',
  'each of these',
  'every one of these is true',
  'every one of these',
].map((g) => g.split(' '));
const ANY_INTROS = [
  'any one of the following is true',
  'any one of the following',
  'any of the following is true',
  'any of the following',
  'any one of these is true',
  'any one of these',
  'any of these is true',
  'any of these',
  'at least one of these is true',
  'at least one of these',
  'at least one of the following',
  'one or more of these',
  'one or more of the following',
].map((g) => g.split(' '));
const THINGS_TAIL = [
  'come together',
  'all come together',
  'are all true',
  'are true',
  'all hold',
  'hold',
  'all happen',
  'happen together',
  'happen',
  'must be true',
  'must all be true',
  'are all met',
  'are met',
].map((g) => g.split(' '));

const LEAF_STOPS = new Set([',', ';', 'and', 'or', '.']);

class Parser {
  i = 0;
  soft: string[] = [];
  constructor(
    readonly t: string[],
    readonly n: Normalized,
  ) {}
  peek(k = 0): string | undefined {
    return this.t[this.i + k];
  }
  matchSeq(seq: string[]): boolean {
    return seq.every((w, k) => this.t[this.i + k] === w);
  }
  eat(seq: string[]): boolean {
    if (!this.matchSeq(seq)) return false;
    this.i += seq.length;
    return true;
  }
  done(): boolean {
    return this.i >= this.t.length;
  }
}

function skipGlue(p: Parser): void {
  let again = true;
  while (again) {
    again = false;
    for (const g of ITEM_GLUE) if (p.eat(g)) again = true;
    if (p.peek() === ',' || p.peek() === ':') {
      p.i++;
      again = true;
    }
  }
}

/** A list connective between items: returns 'and' | 'or' | 'comma', or null (no connective here). */
function connective(p: Parser): 'and' | 'or' | 'comma' | null {
  const save = p.i;
  let kind: 'and' | 'or' | 'comma' | null = null;
  if (p.peek() === ',' || p.peek() === ';') {
    p.i++;
    kind = 'comma';
  }
  skipGlueNoComma(p);
  if (p.peek() === 'and' || p.peek() === 'or') {
    kind = p.peek() as 'and' | 'or';
    p.i++;
  }
  if (kind === null || p.done()) {
    p.i = save;
    return null;
  }
  return kind;
}

function skipGlueNoComma(p: Parser): void {
  let again = true;
  while (again) {
    again = false;
    for (const g of ITEM_GLUE) {
      if (g[0] === 'and' && g.length === 1) continue;
      if (p.matchSeq(g) && g.join(' ') !== 'and also') {
        p.i += g.length;
        again = true;
      }
    }
  }
}

function listIntro(p: Parser): { kind: 'all' | 'any'; count?: number } | null {
  for (const g of ALL_INTROS) if (p.eat(g)) return { kind: 'all' };
  for (const g of ANY_INTROS) if (p.eat(g)) return { kind: 'any' };
  const w = p.peek();
  const num = w === undefined ? undefined : NUM_WORDS[w] ?? (/^\d+$/.test(w) ? Number(w) : undefined);
  if (num !== undefined && (p.peek(1) === 'things' || p.peek(1) === 'conditions')) {
    const save = p.i;
    p.i += 2;
    let ok = false;
    for (const g of THINGS_TAIL) if (p.eat(g)) {
      ok = true;
      break;
    }
    if (ok || p.peek() === ':') return { kind: 'all', count: num };
    p.i = save;
  }
  return null;
}

function parseUnit(p: Parser, depth: number): Condition {
  if (depth > MAX_DEPTH) throw new ParseError('nesting deeper than 5');
  skipGlue(p);
  const w = p.peek();
  if (w === undefined) throw new ParseError('expected a condition');
  if (w === '«not»') {
    p.i++;
    return { not: parseUnit(p, depth + 1) };
  }
  if (w === '«allempty»') {
    p.i++;
    return { all: [] };
  }
  if (w === '«anyempty»') {
    p.i++;
    return { any: [] };
  }
  if (w === 'both') {
    p.i++;
    const a = parseUnit(p, depth + 1);
    if (p.peek() === ',') p.i++;
    if (!p.eat(['and'])) throw new ParseError('"both" without "and"');
    const b = parseUnit(p, depth + 1);
    return { all: [a, b] };
  }
  if (w === 'either') {
    p.i++;
    const items = [parseUnit(p, depth + 1)];
    for (;;) {
      const save = p.i;
      if (p.peek() === ',') p.i++;
      if (!p.eat(['or'])) {
        p.i = save;
        break;
      }
      items.push(parseUnit(p, depth + 1));
    }
    if (items.length < 2) throw new ParseError('"either" without "or"');
    return { any: items };
  }
  const intro = listIntro(p);
  if (intro) {
    if (p.peek() === ':') p.i++;
    const { items, kind } = parseItems(p, depth + 1);
    if (intro.count !== undefined && items.length !== intro.count)
      throw new ParseError(`said ${intro.count} things but listed ${items.length}`);
    if ((intro.kind === 'all' && kind === 'or') || (intro.kind === 'any' && kind === 'and'))
      throw new ParseError('list connective does not match its introduction');
    return intro.kind === 'all' ? { all: items } : { any: items };
  }
  return parseLeafSpan(p);
}

function parseLeafSpan(p: Parser): Condition {
  const start = p.i;
  while (!p.done()) {
    const t = p.peek()!;
    if (t === '«in»' || t === '«notin»' || t === '«contains»') {
      p.i++;
      if (p.peek() === ':') p.i++;
      // Greedy value list.
      for (;;) {
        const v = readValue(p.t, p.i, p.n.literals);
        if (!v) break;
        p.i += v[1];
        const save = p.i;
        let sep = false;
        while (p.peek() === ',' || p.peek() === 'and' || p.peek() === 'or') {
          p.i++;
          sep = true;
        }
        if (!sep || !readValue(p.t, p.i, p.n.literals)) {
          p.i = save;
          break;
        }
      }
      if (p.matchSeq([',', 'ignoring', 'case'])) p.i += 3;
      else if (p.matchSeq(['ignoring', 'case'])) p.i += 2;
      continue;
    }
    if (LEAF_STOPS.has(t)) break;
    p.i++;
  }
  const span = p.t.slice(start, p.i);
  if (span.length === 0) throw new ParseError('empty condition');
  const r = parseLeaf(span, p.n);
  if (r.soft) p.soft.push(r.leaf.fact);
  return r.leaf;
}

function parseItems(p: Parser, depth: number): { items: Condition[]; kind: 'and' | 'or' | 'comma' } {
  const items = [parseUnit(p, depth)];
  let kind: 'and' | 'or' | 'comma' = 'comma';
  for (;;) {
    const c = connective(p);
    if (c === null) break;
    if (c !== 'comma') {
      if (kind !== 'comma' && kind !== c) throw new ParseError('"and" and "or" mixed at one level');
      kind = c;
    }
    items.push(parseUnit(p, depth));
  }
  return { items, kind };
}

export interface GrammarResult {
  when: Condition;
  /** Facts resolved by a soft guess (the LLM may confirm them). */
  soft: string[];
}

export function parseCondition(tokens: string[], n: Normalized): GrammarResult {
  const p = new Parser(tokens, n);
  const { items, kind } = parseItems(p, 1);
  skipGlue(p);
  while (p.peek() === '.') p.i++;
  if (!p.done()) throw new ParseError(`unparsed text: ${p.t.slice(p.i).join(' ')}`);
  const when = items.length === 1 ? items[0]! : kind === 'or' ? { any: items } : { all: items };
  return { when, soft: p.soft };
}
