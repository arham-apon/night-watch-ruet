import { createApp } from '../../src/app.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import { openDb } from '../../src/db/client.js';
import type { LlmClient } from '../../src/engine/compiler/index.js';
import { setLogLevel } from '../../src/log.js';

setLogLevel('error');

export interface Reply {
  status: number;
  text: string;
  json: any;
}

export function makeApp(over: Partial<AppConfig> = {}, llm: LlmClient | null = null) {
  const cfg: AppConfig = { ...loadConfig({}), dbPath: ':memory:', ...over };
  const db = openDb(':memory:');
  const { app, sequencer, repo, compiler } = createApp({ db, cfg, llm });
  const post = async (body: unknown): Promise<Reply> => {
    const res = await app.request('/decide', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, text, json };
  };
  return {
    app,
    db,
    repo,
    sequencer,
    compiler,
    cfg,
    post,
    close() {
      sequencer.stop();
      db.close();
    },
  };
}
export type TestApp = ReturnType<typeof makeApp>;
