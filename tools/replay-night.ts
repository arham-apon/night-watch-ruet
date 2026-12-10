// Replays a night fixture against a running server and diffs every status and body byte-for-byte.
// Usage: tsx tools/replay-night.ts <fixture.json> [--base-url http://localhost:3000] [--fresh-session]
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--')) ?? 'tests/fixtures/Night_Watch_Night_0.json';
const bi = args.indexOf('--base-url');
const baseUrl = (bi >= 0 ? args[bi + 1]! : 'http://localhost:3000').replace(/\/+$/, '');
const suffix = args.includes('--fresh-session') ? `-${Date.now().toString(36)}` : '';

interface Delivery {
  event: Record<string, unknown> & { seq: number; session_id: string };
  wave: string;
  block?: number;
  status: number;
  body: unknown;
}
const night = JSON.parse(readFileSync(file, 'utf8')) as { waves: Array<{ order: number[] }>; deliveries: Delivery[] };

async function post(ev: Delivery['event']) {
  const body = JSON.stringify({ ...ev, session_id: ev.session_id + suffix });
  const t0 = performance.now();
  const res = await fetch(`${baseUrl}/decide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  return { status: res.status, text: await res.text(), ms: performance.now() - t0 };
}

const results = new Map<number, { status: number; text: string; ms: number }>();
const ds = night.deliveries;
for (let i = 0; i < ds.length; ) {
  const d = ds[i]!;
  if (d.wave === 'seq') {
    results.set(d.event.seq, await post(d.event));
    i++;
    continue;
  }
  const block = ds.filter((x) => x.wave === d.wave && x.block === d.block);
  const order = night.waves[d.block ?? 0]?.order ?? block.map((b) => b.event.seq);
  await Promise.all(order.map((seq) => post(block.find((b) => b.event.seq === seq)!.event).then((r) => results.set(seq, r))));
  while (i < ds.length && ds[i]!.wave === d.wave && ds[i]!.block === d.block) i++;
}

let fails = 0;
for (const d of ds) {
  const r = results.get(d.event.seq)!;
  const want = JSON.stringify(d.body);
  const ok = r.status === d.status && r.text === want;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} seq ${d.event.seq} ${d.event.type} ${r.status} ${r.ms.toFixed(1)}ms`);
  if (!ok) console.log(`  want ${d.status} ${want}\n  got  ${r.status} ${r.text}`);
}
console.log(fails ? `${fails} mismatches` : `all ${ds.length} deliveries match`);
process.exit(fails ? 1 : 0);
