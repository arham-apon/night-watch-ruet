import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db/client.js';
import { log, setLogLevel } from './log.js';

const cfg = loadConfig();
setLogLevel(cfg.logLevel);
const db = openDb(cfg.dbPath);
const { app, sequencer } = createApp({ db, cfg });
sequencer.startWatchdog();

serve({ fetch: app.fetch, port: cfg.port }, (info) => {
  log.info('night watch listening', {
    port: info.port,
    db: cfg.dbPath,
    compileFailureMode: cfg.compileFailureMode,
    decisionCombiner: cfg.decisionCombiner,
    llmFallback: cfg.deepseekApiKey ? cfg.llmModel : 'off',
  });
});

const shutdown = () => {
  sequencer.stop();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
