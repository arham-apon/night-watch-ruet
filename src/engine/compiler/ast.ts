import { z } from 'zod';
import { BUILTIN_FACTS, FEATURE_DEFS } from '../features.js';
import { OPS, REASONS, type Condition, type Op } from '../types.js';

export const FACT_RE =
  /^(event\.[a-z_]+(\.[a-z_]+)*|account\.balance|txn\.[a-z_]+|counterparty\.[a-z_]+|f\.[a-z0-9_]+|unknown:.+)$/;

const FORBIDDEN_SEGMENTS = /(^|\.)(__proto__|prototype|constructor)(\.|$)/;

export function isAllowedFact(f: string): boolean {
  if (!FACT_RE.test(f)) return false;
  if (f.startsWith('unknown:')) return true;
  if (f.startsWith('event.')) return !FORBIDDEN_SEGMENTS.test(f);
  return BUILTIN_FACTS.includes(f) || f in FEATURE_DEFS;
}

const ScalarS = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ fact: z.string().refine(isAllowedFact), op: z.enum(OPS as [Op, ...Op[]]), value: z.union([ScalarS, z.array(ScalarS)]) }).strict(),
    z.object({ all: z.array(ConditionSchema) }).strict(),
    z.object({ any: z.array(ConditionSchema) }).strict(),
    z.object({ not: ConditionSchema }).strict(),
  ]),
);

/** Flat, non-recursive shape the LLM must answer with (PLAN §7.9). */
export const LlmOutputSchema = z.object({
  decision: z.enum(['APPROVE', 'HOLD', 'DECLINE']),
  reason: z.enum(REASONS as unknown as [string, ...string[]]),
  freeze: z.boolean(),
  stop: z.boolean(),
  root: z.number().int(),
  nodes: z
    .array(
      z.object({
        id: z.number().int(),
        kind: z.enum(['leaf', 'all', 'any', 'not']),
        fact: z.string().nullable().optional(),
        op: z.enum(OPS as [Op, ...Op[]]).nullable().optional(),
        value_json: z.string().nullable().optional(),
        children: z.array(z.number().int()).optional().default([]),
      }),
    )
    .min(1)
    .max(200),
});
export type LlmOutput = z.infer<typeof LlmOutputSchema>;

export function depthOf(c: Condition): number {
  if ('all' in c) return 1 + Math.max(0, ...c.all.map(depthOf));
  if ('any' in c) return 1 + Math.max(0, ...c.any.map(depthOf));
  if ('not' in c) return 1 + depthOf(c.not);
  return 1;
}

export function walkLeaves(c: Condition, fn: (l: { fact: string; op: Op; value: unknown }) => void): void {
  if ('all' in c) c.all.forEach((x) => walkLeaves(x, fn));
  else if ('any' in c) c.any.forEach((x) => walkLeaves(x, fn));
  else if ('not' in c) walkLeaves(c.not, fn);
  else fn(c);
}
