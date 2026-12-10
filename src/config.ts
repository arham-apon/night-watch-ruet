// Runtime configuration and the decision registry (PLAN Appendix B, D1–D10).

export type DecisionCombiner = 'SEVERITY' | 'FIRST_MATCH' | 'LAST_MATCH';
export type CompileFailureMode = 'partial' | 'strict';

export interface AppConfig {
  port: number;
  dbPath: string;
  /** D8: drop only failing rules (partial) or answer 422 for the whole ruleset (strict). */
  compileFailureMode: CompileFailureMode;
  /** D1: how several matched rules combine their decisions. */
  decisionCombiner: DecisionCombiner;
  deepseekApiKey: string | undefined;
  deepseekBaseUrl: string;
  llmModel: string;
  llmTimeoutMs: number;
  /** D7: hard cap on how long any parked request may wait. */
  watchdogMs: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const combiner = env.DECISION_COMBINER;
  return {
    port: Number(env.PORT ?? 3000),
    dbPath: env.DB_PATH ?? './data/nightwatch.db',
    compileFailureMode: env.COMPILE_FAILURE_MODE === 'strict' ? 'strict' : 'partial',
    decisionCombiner:
      combiner === 'FIRST_MATCH' || combiner === 'LAST_MATCH' ? combiner : 'SEVERITY',
    deepseekApiKey: env.DEEPSEEK_API_KEY || undefined,
    deepseekBaseUrl: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, ''),
    llmModel: env.LLM_MODEL || 'deepseek-flash',
    llmTimeoutMs: Number(env.LLM_TIMEOUT_MS ?? 5000),
    watchdogMs: Number(env.WATCHDOG_MS ?? 6500),
    logLevel: (['debug', 'info', 'warn', 'error'].includes(env.LOG_LEVEL ?? '')
      ? env.LOG_LEVEL
      : 'info') as AppConfig['logLevel'],
  };
}

/** Decision registry (documented constants; see README). */
export const DECISIONS = {
  D2_REASON_MERGE: 'ordered-dedupe-drop-none',
  D3_MATCHED_RULES: 'all-matched-up-to-first-stop',
  D4_UNKNOWN_FACTS_IN_RESPONSE: 'omit',
  D5_FREEZE_ONLY_FROM_DECLINE_RULES: true,
  D6_TS_STRICT_PLUS_0600: true,
  D7_GAP_DEADLINE_MODE: 'SHARED_DETECTION',
  D9_NON_STRING_TYPE_CODE: 'INVALID_FIELD',
  D10_CANONICAL_EXCLUDES: ['received_at'],
} as const;

export const MAX_BODY_BYTES = 1024 * 1024;
