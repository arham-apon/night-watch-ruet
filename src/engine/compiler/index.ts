import { createHash } from 'node:crypto';
import type { CompileFailureMode } from '../../config.js';
import { log } from '../../log.js';
import { compareRules } from '../evaluator.js';
import { isEchoable } from '../features.js';
import type { CompiledRule, CompiledRuleset, Condition, RulesetIn } from '../types.js';
import { walkLeaves } from './ast.js';
import { parseCondition } from './grammar.js';
import { llmCompile, type LlmClient } from './llmFallback.js';
import { ParseError, normalizeText } from './normalize.js';
import { extractOutcome, type Outcome } from './outcome.js';

export type { LlmClient } from './llmFallback.js';

export interface CompileFailure {
  ruleId: string;
  stage: string;
  message: string;
}

export interface CompileResult {
  /** false only in strict mode with at least one failing rule. */
  ok: boolean;
  ruleset: CompiledRuleset;
  failures: CompileFailure[];
}

interface Compiled {
  when: Condition;
  outcome: Outcome;
  source: 'parser' | 'llm';
}

/** Deterministic parse of one rule text. */
export function parseRuleText(text: string): { when: Condition; outcome: Outcome; soft: string[]; literals: string[] } {
  const n = normalizeText(text);
  const { outcome, condition } = extractOutcome(n.tokens);
  const g = parseCondition(condition, n);
  return { when: g.when, outcome, soft: g.soft, literals: n.literals };
}

export function factsToEcho(rules: CompiledRule[]): string[] {
  const seen: string[] = [];
  for (const r of rules)
    walkLeaves(r.when, (l) => {
      if (isEchoable(l.fact) && !seen.includes(l.fact)) seen.push(l.fact);
    });
  return seen;
}

export function createCompiler(opts: { mode: CompileFailureMode; llm: LlmClient | null }) {
  const cache = new Map<string, Compiled>();

  async function compileText(text: string): Promise<Compiled> {
    const key = createHash('sha256').update(text).digest('hex');
    const hit = cache.get(key);
    if (hit) return hit;

    let parsed: ReturnType<typeof parseRuleText> | undefined;
    let parseErr: unknown;
    let outcome: Outcome | undefined;
    let literals: string[] = [];
    try {
      parsed = parseRuleText(text);
    } catch (e) {
      parseErr = e;
      try {
        const n = normalizeText(text);
        literals = n.literals;
        outcome = extractOutcome(n.tokens).outcome;
      } catch {
        /* outcome unknown */
      }
    }

    let result: Compiled | undefined;
    if (parsed && parsed.soft.length === 0) {
      result = { when: parsed.when, outcome: parsed.outcome, source: 'parser' };
    } else if (opts.llm) {
      try {
        const r = await llmCompile(opts.llm, text, parsed?.literals ?? literals, parsed?.outcome ?? outcome);
        result = { ...r, source: 'llm' };
      } catch (e) {
        log.warn('LLM fallback failed', { error: String((e as Error)?.message ?? e) });
      }
    }
    if (!result && parsed) {
      log.warn('using parser result with soft guesses', { soft: parsed.soft });
      result = { when: parsed.when, outcome: parsed.outcome, source: 'parser' };
    }
    if (!result) throw parseErr instanceof Error ? parseErr : new ParseError('rule could not be compiled');
    cache.set(key, result);
    return result;
  }

  async function compileRuleset(rs: RulesetIn): Promise<CompileResult> {
    const failures: CompileFailure[] = [];
    const enabled = rs.rules.filter((r) => r.enabled);
    const compiled = await Promise.all(
      enabled.map(async (r): Promise<CompiledRule | null> => {
        try {
          const c = await compileText(r.text);
          return {
            id: r.id,
            priority: r.priority,
            when: c.when,
            then: { decision: c.outcome.decision, reason: c.outcome.reason, freeze: c.outcome.freeze },
            stop: c.outcome.stop,
            source: c.source,
          };
        } catch (e) {
          failures.push({ ruleId: r.id, stage: 'parse', message: String((e as Error)?.message ?? e) });
          log.warn('rule failed to compile', { ruleId: r.id, error: String((e as Error)?.message ?? e) });
          return null;
        }
      }),
    );
    const rules = compiled.filter((r): r is CompiledRule => r !== null).sort(compareRules);
    const ok = opts.mode === 'partial' || failures.length === 0;
    return {
      ok,
      ruleset: { version: rs.version, default: { ...rs.default }, rules, factsToEcho: factsToEcho(rules) },
      failures,
    };
  }

  return { compileRuleset, compileText, cache };
}
