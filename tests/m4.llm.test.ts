import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createCompiler } from '../src/engine/compiler/index.js';
import { deepseekClient } from '../src/engine/compiler/llmFallback.js';

let server: Server;
let seen: any[] = [];
let reply: (body: any) => { status: number; json: unknown } = () => ({ status: 500, json: {} });

beforeAll(async () => {
  server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const body = JSON.parse(data);
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      const r = reply(body);
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(() => server.close());

const cfg = () => {
  const port = (server.address() as AddressInfo).port;
  return { ...loadConfig({}), deepseekApiKey: 'test-key', deepseekBaseUrl: `http://127.0.0.1:${port}`, llmTimeoutMs: 1000 };
};

const TEXT = 'Should the amount exceed 5 Taka, hold it as mule activity, and keep checking the rest.';

describe('DeepSeek V4.1 Flash fallback client', () => {
  it('sends only the rule text, non-thinking JSON mode, to /chat/completions', async () => {
    seen = [];
    const answer = {
      decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false, stop: false, root: 0,
      nodes: [{ id: 0, kind: 'leaf', fact: 'event.amount', op: 'gt', value_json: '5', children: [] }],
    };
    reply = () => ({ status: 200, json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] } });
    const c = createCompiler({ mode: 'partial', llm: deepseekClient(cfg()) });
    const r = await c.compileText(TEXT);
    expect(r.source).toBe('llm');
    expect(r.when).toEqual({ fact: 'event.amount', op: 'gt', value: 5 });
    const req = seen[0];
    expect(req.url).toBe('/chat/completions');
    expect(req.auth).toBe('Bearer test-key');
    expect(req.body.model).toBe('deepseek-flash');
    expect(req.body.thinking).toEqual({ type: 'disabled' });
    expect(req.body.response_format).toEqual({ type: 'json_object' });
    expect(req.body.stream).toBe(false);
    expect(req.body.messages[1]).toEqual({ role: 'user', content: `<rule_text>${TEXT}</rule_text>` });
    expect(req.body.messages[0].content).toContain('JSON');
  });

  it('a 503 or a truncated answer fails the rule (partial mode drops it)', async () => {
    reply = () => ({ status: 503, json: {} });
    const c = createCompiler({ mode: 'partial', llm: deepseekClient(cfg()) });
    const r = await c.compileRuleset({ version: 'v', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R-1', priority: 1, enabled: true, text: TEXT }] });
    expect(r.ruleset.rules).toEqual([]);
    reply = () => ({ status: 200, json: { choices: [{ finish_reason: 'length', message: { content: '{' } }] } });
    const c2 = createCompiler({ mode: 'strict', llm: deepseekClient(cfg()) });
    const r2 = await c2.compileRuleset({ version: 'v', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R-1', priority: 1, enabled: true, text: TEXT }] });
    expect(r2.ok).toBe(false);
  });
});
