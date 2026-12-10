import { Hono } from 'hono';
import type { AppConfig } from './config.js';
import type { DB } from './db/client.js';
import { createRepo } from './db/repo.js';
import { createCompiler, type LlmClient } from './engine/compiler/index.js';
import { deepseekClient } from './engine/compiler/llmFallback.js';
import { Sequencer, realClock, type Clock } from './engine/sequencer.js';
import { decideHandler } from './http/decide.js';
import { log } from './log.js';

export interface AppDeps {
  db: DB;
  cfg: AppConfig;
  clock?: Clock;
  /** Override the LLM client (tests). `null` disables the fallback. */
  llm?: LlmClient | null;
}

export function createApp(deps: AppDeps) {
  const repo = createRepo(deps.db);
  const llm = deps.llm !== undefined ? deps.llm : deps.cfg.deepseekApiKey ? deepseekClient(deps.cfg) : null;
  const compiler = createCompiler({ mode: deps.cfg.compileFailureMode, llm });
  const sequencer = new Sequencer({
    db: deps.db,
    repo,
    cfg: deps.cfg,
    clock: deps.clock ?? realClock,
    compile: compiler.compileRuleset,
  });

  const app = new Hono();
  app.get('/health', (c) => c.json({ status: 'ok' }));
  app.post('/decide', decideHandler(repo, sequencer));
  app.notFound((c) => c.json({ error: 'NOT_FOUND' }, 404));
  app.onError((e, c) => {
    log.error('unhandled error', { error: String(e?.stack ?? e) });
    return c.json({ error: 'INTERNAL' }, 500);
  });

  return { app, repo, sequencer, compiler };
}
