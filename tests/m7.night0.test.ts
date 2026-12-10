import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp, type TestApp } from './helpers/testApp.js';

interface Delivery {
  event: Record<string, unknown> & { seq: number };
  wave: string;
  block?: number;
  status: number;
  body: unknown;
}
const night = JSON.parse(readFileSync('tests/fixtures/Night_Watch_Night_0.json', 'utf8')) as {
  waves: Array<{ kind: string; order: number[] }>;
  deliveries: Delivery[];
};

/** Delivers the night in wave order. Out-of-order blocks are fired together in their wave's order. */
export async function replay(post: TestApp['post'], deliveries: Delivery[], waves = night.waves) {
  const results = new Map<number, { status: number; text: string }>();
  for (let i = 0; i < deliveries.length; ) {
    const d = deliveries[i]!;
    if (d.wave === 'seq') {
      results.set(d.event.seq, await post(d.event));
      i++;
      continue;
    }
    const block = deliveries.filter((x) => x.wave === d.wave && x.block === d.block);
    const order = waves[d.block ?? 0]?.order ?? block.map((b) => b.event.seq);
    const pending = order.map((seq) => {
      const ev = block.find((b) => b.event.seq === seq)!.event;
      return post(ev).then((r) => results.set(seq, r));
    });
    await Promise.all(pending);
    i += block.length;
    while (i < deliveries.length && deliveries[i]!.wave === d.wave && deliveries[i]!.block === d.block) i++;
  }
  return results;
}

describe('M7 Night 0 replay', () => {
  let t: TestApp;
  afterEach(() => t?.close());

  it('matches every status and body byte-for-byte', async () => {
    t = makeApp();
    const res = await replay(t.post, night.deliveries);
    for (const d of night.deliveries) {
      const r = res.get(d.event.seq)!;
      expect({ seq: d.event.seq, status: r.status }).toEqual({ seq: d.event.seq, status: d.status });
      expect(r.text).toBe(JSON.stringify(d.body));
    }
  });

  it('replays every delivery again with identical bytes (idempotency)', async () => {
    t = makeApp();
    const first = await replay(t.post, night.deliveries);
    for (const d of night.deliveries) {
      const again = await t.post(d.event);
      expect(again.status).toBe(first.get(d.event.seq)!.status);
      expect(again.text).toBe(first.get(d.event.seq)!.text);
    }
  });

  it('gives the same answers when received_at differs on a retry', async () => {
    t = makeApp();
    await replay(t.post, night.deliveries);
    const d = night.deliveries.find((x) => x.event.type === 'TRANSFER')!;
    const retry = await t.post({ ...d.event, received_at: '2026-12-10T23:59:59+06:00' });
    expect(retry.text).toBe(JSON.stringify(d.body));
  });
});
