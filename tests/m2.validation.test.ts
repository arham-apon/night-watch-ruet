import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { start, transfer } from './helpers/builders.js';
import { makeApp, type TestApp } from './helpers/testApp.js';

let t: TestApp;
beforeEach(() => (t = makeApp()));
afterEach(() => t.close());

const err = (code: string) => JSON.stringify({ error: code });

describe('M1 health', () => {
  it('GET /health', async () => {
    const r = await t.app.request('/health');
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
  });
});

describe('M2 validation order', () => {
  it('malformed JSON and non-object roots', async () => {
    for (const body of ['{', '', '[1,2]', '"x"', 'null', '42']) {
      const r = await t.post(body);
      expect(r.status).toBe(400);
      expect(r.text).toBe(err('MALFORMED_JSON'));
    }
  });
  it('envelope: missing, then invalid, then unknown type', async () => {
    const ok = start('S-1');
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...ok, seq: undefined }, 'MISSING_FIELD'],
      [{ ...ok, session_id: null }, 'MISSING_FIELD'],
      [{ ...ok, received_at: undefined }, 'MISSING_FIELD'],
      [{ ...ok, seq: '1' }, 'INVALID_FIELD'],
      [{ ...ok, seq: 0 }, 'INVALID_FIELD'],
      [{ ...ok, seq: 1.5 }, 'INVALID_FIELD'],
      [{ ...ok, session_id: '' }, 'INVALID_FIELD'],
      [{ ...ok, type: 7 }, 'INVALID_FIELD'],
      [{ ...ok, ts: '2026-12-10T22:30:00Z' }, 'INVALID_FIELD'],
      [{ ...ok, type: 'WIRE' }, 'UNKNOWN_TYPE'],
      [{ ...ok, seq: 2 }, 'INVALID_FIELD'],
    ];
    for (const [body, code] of cases) {
      const r = await t.post(JSON.parse(JSON.stringify(body)));
      expect({ body, status: r.status, text: r.text }).toEqual({ body, status: 400, text: err(code) });
    }
  });
  it('unknown session, then payload, then unknown account', async () => {
    expect((await t.post(transfer('S-404', 2, 1, 10))).text).toBe(err('UNKNOWN_SESSION'));
    expect((await t.post(start('S-1'))).status).toBe(200);
    expect((await t.post({ ...transfer('S-1', 2, 1, 10), amount: undefined })).text).toBe(err('MISSING_FIELD'));
    expect((await t.post({ ...transfer('S-1', 2, 1, 10), amount: -5 })).text).toBe(err('INVALID_FIELD'));
    expect((await t.post({ ...transfer('S-1', 2, 1, 10), rail: 'SWIFT' })).text).toBe(err('INVALID_FIELD'));
    expect((await t.post(transfer('S-1', 2, 1, 10, { account_id: 'A-999' }))).text).toBe(err('UNKNOWN_ACCOUNT'));
    const internal = transfer('S-1', 2, 1, 10, {
      rail: 'INTERNAL',
      counterparty: { account_id: 'A-777', bank: 'Byte City Bank', name: 'X', first_seen: null },
    });
    expect((await t.post(internal)).text).toBe(err('UNKNOWN_ACCOUNT'));
    // None of those 400s used up seq 2.
    const r = await t.post(transfer('S-1', 2, 1, 10));
    expect(r.status).toBe(200);
    expect(r.json.decision).toBe('APPROVE');
  });
  it('duplicate account ids in SESSION_START are invalid', async () => {
    const s = start('S-2', { accounts: [['A-1', 'C-1', 5], ['A-1', 'C-1', 5]] });
    expect((await t.post(s)).text).toBe(err('INVALID_FIELD'));
  });
});
