import { afterEach, describe, expect, it } from 'vitest';
import { login, salary, start, transfer } from './helpers/builders.js';
import { makeApp, type TestApp } from './helpers/testApp.js';

let t: TestApp;
afterEach(() => t?.close());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('M3 sequencer', () => {
  it('processes out-of-order arrivals in seq order', async () => {
    t = makeApp();
    await t.post(start('S-1'));
    const p4 = t.post(transfer('S-1', 4, 3, 1000));
    const p3 = t.post(transfer('S-1', 3, 2, 2000));
    await sleep(20);
    const p2 = t.post(salary('S-1', 2, 1, 500));
    const [r2, r3, r4] = await Promise.all([p2, p3, p4]);
    expect(r2.json.balance_after).toBe(80500);
    expect(r3.json.balance_after).toBe(78500);
    expect(r4.json.balance_after).toBe(77500);
  });

  it('replays duplicates byte-for-byte, joins in-flight duplicates, and rejects mismatches', async () => {
    t = makeApp();
    await t.post(start('S-1'));
    const later = t.post(transfer('S-1', 3, 2, 100));
    const dupWhileParked = t.post(transfer('S-1', 3, 2, 100));
    const mismatchWhileParked = await t.post(transfer('S-1', 3, 2, 101));
    expect(mismatchWhileParked).toMatchObject({ status: 409, text: '{"error":"PAYLOAD_MISMATCH"}' });
    await t.post(login('S-1', 2, 1, true));
    const [a, b] = await Promise.all([later, dupWhileParked]);
    expect(a.text).toBe(b.text);
    const c = await t.post(transfer('S-1', 3, 2, 100));
    expect(c.text).toBe(a.text);
    expect((await t.post(transfer('S-1', 3, 2, 999))).status).toBe(409);
    const startAgain = await t.post(start('S-1'));
    expect(startAgain.text).toBe('{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}');
  });

  it('gives up on a missing seq after gap_timeout_ms and answers it STALE_SEQ later', async () => {
    t = makeApp();
    await t.post(start('S-1', { gap: 150 }));
    const t0 = Date.now();
    const r3 = await t.post(transfer('S-1', 3, 2, 100));
    const waited = Date.now() - t0;
    expect(r3.status).toBe(200);
    expect(waited).toBeGreaterThanOrEqual(120);
    expect(waited).toBeLessThan(1500);
    const r2 = await t.post(login('S-1', 2, 1, true));
    expect(r2).toMatchObject({ status: 409, text: '{"error":"STALE_SEQ"}' });
  });

  it('consecutive missing seqs share one deadline (D7)', async () => {
    t = makeApp();
    await t.post(start('S-1', { gap: 200 }));
    const t0 = Date.now();
    const r5 = await t.post(transfer('S-1', 5, 4, 100));
    expect(r5.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(500); // 2, 3, 4 expire together, not 3 × 200 ms
  });

  it('sessions are independent', async () => {
    t = makeApp();
    await Promise.all([t.post(start('S-A')), t.post(start('S-B', { gap: 5000 }))]);
    const b3 = t.post(transfer('S-B', 3, 2, 100)); // parked
    const a2 = await t.post(transfer('S-A', 2, 1, 100));
    expect(a2.status).toBe(200);
    await t.post(salary('S-B', 2, 1, 1));
    expect((await b3).status).toBe(200);
  });
});
