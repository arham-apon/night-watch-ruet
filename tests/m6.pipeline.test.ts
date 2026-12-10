import { afterEach, describe, expect, it } from 'vitest';
import { salary, start, transfer, verdict } from './helpers/builders.js';
import { makeApp, type TestApp } from './helpers/testApp.js';

let t: TestApp;
afterEach(() => t?.close());

const HOLD_BIG = { id: 'R-H', priority: 5, text: 'If the amount is at least 10000 Taka, hold it as mule activity, and keep checking the rest.' };
const DECLINE_FREEZE = { id: 'R-D', priority: 1, text: 'If the amount is at least 50000 Taka, decline it as an account takeover, freeze the account, and don\'t check any further rules.' };
const FRAUD_PAYEE = { id: 'R-F', priority: 2, text: 'If the payee has been confirmed as a fraudster, decline it as mule activity and don\'t check any further rules.' };

describe('M6 money pipeline', () => {
  it('step 1: money in is credited, even into a frozen account', async () => {
    t = makeApp();
    await t.post(start('S-1', { rules: [DECLINE_FREEZE] }));
    const d = await t.post(transfer('S-1', 2, 1, 60000));
    expect(d.json).toMatchObject({ decision: 'DECLINE', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['R-D'], actions: [{ type: 'FREEZE', account_id: 'A-1' }], balance_after: 80000 });
    const f = await t.post(transfer('S-1', 3, 2, 10));
    expect(f.text).toBe('{"decision":"DECLINE","reason_codes":["ACCOUNT_FROZEN"],"matched_rules":[],"actions":[],"balance_after":80000,"explanation":"DECLINE: account A-1 is frozen (ACCOUNT_FROZEN)."}');
    const s = await t.post(salary('S-1', 4, 3, 5000));
    expect(s.text).toBe('{"decision":"APPROVE","reason_codes":["NONE"],"matched_rules":[],"actions":[],"balance_after":85000,"explanation":"APPROVE: credited 5000 to A-1."}');
  });

  it('step 3: insufficient funds (equal balance passes)', async () => {
    t = makeApp();
    await t.post(start('S-1', { accounts: [['A-1', 'C-1', 500]] }));
    const r = await t.post(transfer('S-1', 2, 1, 501));
    expect(r.json).toEqual({ decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [], balance_after: 500, explanation: 'DECLINE: available balance 500 is lower than amount 501 (INSUFFICIENT_FUNDS).' });
    expect((await t.post(transfer('S-1', 3, 2, 500))).json.balance_after).toBe(0);
  });

  it('step 5: hold capacity per Dhaka clock hour', async () => {
    t = makeApp();
    await t.post(start('S-1', { rules: [HOLD_BIG], cap: 1 }));
    const a = await t.post(transfer('S-1', 2, 1, 10000));
    expect(a.json.decision).toBe('HOLD');
    expect(a.json.balance_after).toBe(70000);
    const b = await t.post(transfer('S-1', 3, 2, 10000));
    expect(b.json).toMatchObject({ decision: 'APPROVE', reason_codes: ['HOLD_CAPACITY_EXCEEDED'], matched_rules: ['R-H'], balance_after: 60000 });
    const c = await t.post(transfer('S-1', 4, 31, 10000)); // 23:01: a new hour bucket
    expect(c.json.decision).toBe('HOLD');
  });

  it('verdicts: FRAUD releases a hold and marks the payee; later transfers to it match', async () => {
    t = makeApp();
    await t.post(start('S-1', { rules: [HOLD_BIG, FRAUD_PAYEE] }));
    expect((await t.post(transfer('S-1', 2, 1, 10000))).json.balance_after).toBe(70000);
    const v = await t.post(verdict('S-1', 3, 2, 2, 'FRAUD'));
    expect(v.json.decision).toBe('ACK');
    const r = await t.post(transfer('S-1', 4, 3, 10));
    expect(r.json).toMatchObject({ decision: 'DECLINE', reason_codes: ['MULE_ACTIVITY'], matched_rules: ['R-F'], balance_after: 80000 });
    expect(r.json.facts['counterparty.confirmed_fraud']).toBe(true);
  });

  it('INTERNAL approve credits the receiver; LEGIT on an INTERNAL hold credits it then', async () => {
    t = makeApp();
    await t.post(start('S-1', { rules: [HOLD_BIG] }));
    const cp = { account_id: 'A-2', bank: 'Byte City Bank', name: 'Friend', first_seen: '2026-01-01' };
    await t.post(transfer('S-1', 2, 1, 100, { rail: 'INTERNAL', counterparty: cp }));
    expect(t.repo.getAccount('S-1', 'A-2')!.balance).toBe(1100);
    await t.post(transfer('S-1', 3, 2, 20000, { rail: 'INTERNAL', counterparty: cp }));
    expect(t.repo.getAccount('S-1', 'A-2')!.balance).toBe(1100);
    await t.post(verdict('S-1', 4, 3, 3, 'LEGIT'));
    expect(t.repo.getAccount('S-1', 'A-2')!.balance).toBe(21100);
    expect(t.repo.getAccount('S-1', 'A-1')!.balance).toBe(59900);
  });

  it('strict mode: an uncompilable SESSION_START answers 422 and replays it', async () => {
    t = makeApp({ compileFailureMode: 'strict' });
    const s = start('S-1', { rules: [{ id: 'R-X', priority: 1, text: 'Be careful out there.' }] });
    const r = await t.post(s);
    expect(r).toMatchObject({ status: 422, text: '{"error":"COMPILATION_FAILED"}' });
    expect((await t.post(s)).status).toBe(422);
    const tr = await t.post(transfer('S-1', 2, 1, 10));
    expect(tr.json.decision).toBe('APPROVE');
  });

  it('partial mode: drops the failing rule and ACKs', async () => {
    t = makeApp();
    const r = await t.post(start('S-1', { rules: [{ id: 'R-X', priority: 1, text: 'Be careful out there.' }, HOLD_BIG] }));
    expect(r.json.decision).toBe('ACK');
    expect((await t.post(transfer('S-1', 2, 1, 20000))).json.matched_rules).toEqual(['R-H']);
  });
});
