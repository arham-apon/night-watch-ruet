import { readFileSync } from 'node:fs';
import { parseRuleText } from '../src/engine/compiler/index.js';
import { normalizeText } from '../src/engine/compiler/normalize.js';
const texts: string[] = process.argv.length > 2 ? process.argv.slice(2) : (() => {
  const j = JSON.parse(readFileSync('tests/fixtures/Night_Watch_Night_0.json', 'utf8'));
  const out: string[] = [];
  for (const d of j.deliveries) {
    const rs = d.event.config?.rules ?? d.event.rules;
    if (rs) for (const r of rs.rules) out.push(r.text);
  }
  return out;
})();
for (const t of texts) {
  console.log('TEXT:', t);
  console.log('TOKENS:', normalizeText(t).tokens.join(' '));
  try { const r = parseRuleText(t); console.log(JSON.stringify({ when: r.when, outcome: r.outcome, soft: r.soft })); }
  catch (e) { console.log('ERROR', (e as Error).message); }
  console.log();
}
