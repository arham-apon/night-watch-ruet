import { afterEach, describe, expect, it } from 'vitest';
import { salary, start, transfer } from './helpers/builders.js';
import { makeApp, type TestApp } from './helpers/testApp.js';

let t: TestApp;
afterEach(() => t?.close());

function shuffle<T>(a: T[], seed = 7): T[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

describe('M8 rush hour', () => {
  it('600 shuffled concurrent events across 3 sessions all answer and keep balances exact', async () => {
    t = makeApp();
    const sessions = ['S-L1', 'S-L2', 'S-L3'];
    await Promise.all(sessions.map((s) => t.post(start(s, { accounts: [['A-1', 'C-1', 1_000_000]] }))));
    const events: object[] = [];
    for (const s of sessions)
      for (let seq = 2; seq <= 201; seq++)
        events.push(seq % 3 === 0 ? salary(s, seq, Math.floor(seq / 10), 100) : transfer(s, seq, Math.floor(seq / 10), 50));
    const t0 = Date.now();
    const res = await Promise.all(shuffle(events).map((e) => t.post(e)));
    const ms = Date.now() - t0;
    expect(res.every((r) => r.status === 200)).toBe(true);
    for (const s of sessions) {
      const credits = [...Array(200)].map((_, i) => i + 2).filter((q) => q % 3 === 0).length;
      const debits = 200 - credits;
      expect(t.repo.getAccount(s, 'A-1')!.balance).toBe(1_000_000 + credits * 100 - debits * 50);
      expect(t.repo.getSession(s)!.next_expected_seq).toBe(202);
    }
    expect(ms).toBeLessThan(10000);
  });
});
