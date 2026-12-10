import type { DB } from './client.js';
import type { NormEvent } from '../engine/types.js';

export interface SessionRow {
  session_id: string;
  night_start: string;
  night_end: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  next_expected_seq: number;
  ruleset_version: string | null;
  active_ruleset_json: string;
  ended: number;
  created_at: number;
}

export interface AccountRow {
  session_id: string;
  account_id: string;
  customer_id: string;
  balance: number;
  frozen: number;
}

export interface DeliveryRow {
  payload_canonical: string;
  status_code: number;
  response_json: string;
}

export interface EventRow {
  seq: number;
  type: string;
  ts_epoch: number;
  customer_id: string | null;
  account_id: string | null;
  card_id: string | null;
  device_id: string | null;
  counterparty_account_id: string | null;
  counterparty_first_seen: string | null;
  agent_id: string | null;
  amount: number | null;
  success: number | null;
  memo: string | null;
  method: string | null;
  new_device_id: string | null;
  beneficiary_account_id: string | null;
  rail: string | null;
  decision: string | null;
}

export interface HoldRow {
  seq: number;
  account_id: string;
  counterparty_account_id: string | null;
  rail: string | null;
  amount: number;
  status: 'OPEN' | 'RELEASED' | 'CAPTURED';
}

export type FeatureKey = 'account' | 'customer' | 'card' | 'device' | 'payee';
/** Whitelisted key columns: input is never interpolated into SQL. */
const KEY_COL: Record<FeatureKey, string> = {
  account: 'account_id',
  customer: 'customer_id',
  card: 'card_id',
  device: 'device_id',
  payee: 'counterparty_account_id',
};

const EVENT_COLS =
  'seq, type, ts_epoch, customer_id, account_id, card_id, device_id, counterparty_account_id, ' +
  'counterparty_first_seen, agent_id, amount, success, memo, method, new_device_id, beneficiary_account_id, rail, decision';

export function createRepo(db: DB) {
  const st = {
    getSession: db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE session_id = ?'),
    insertSession: db.prepare(
      `INSERT INTO sessions (session_id, night_start, night_end, hold_capacity_per_hour, gap_timeout_ms,
         next_expected_seq, ruleset_version, active_ruleset_json, ended, created_at)
       VALUES (@session_id, @night_start, @night_end, @hold_capacity_per_hour, @gap_timeout_ms,
         @next_expected_seq, @ruleset_version, @active_ruleset_json, 0, @created_at)`,
    ),
    setRuleset: db.prepare('UPDATE sessions SET active_ruleset_json = ?, ruleset_version = ? WHERE session_id = ?'),
    setNextSeq: db.prepare('UPDATE sessions SET next_expected_seq = ? WHERE session_id = ?'),
    setEnded: db.prepare('UPDATE sessions SET ended = 1 WHERE session_id = ?'),
    insertAccount: db.prepare(
      'INSERT INTO accounts (session_id, account_id, customer_id, balance, frozen) VALUES (?, ?, ?, ?, 0)',
    ),
    getAccount: db.prepare<[string, string], AccountRow>(
      'SELECT * FROM accounts WHERE session_id = ? AND account_id = ?',
    ),
    saveAccount: db.prepare('UPDATE accounts SET balance = ?, frozen = ? WHERE session_id = ? AND account_id = ?'),
    credit: db.prepare('UPDATE accounts SET balance = balance + ? WHERE session_id = ? AND account_id = ?'),
    getDelivery: db.prepare<[string, number], DeliveryRow>(
      'SELECT payload_canonical, status_code, response_json FROM deliveries WHERE session_id = ? AND seq = ?',
    ),
    insertDelivery: db.prepare(
      `INSERT INTO deliveries (session_id, seq, payload_canonical, status_code, response_json, event_type, event_ts, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    insertEvent: db.prepare(
      `INSERT INTO events (session_id, seq, type, ts_epoch, ts_iso, customer_id, account_id, card_id, device_id,
         counterparty_account_id, counterparty_first_seen, rail, agent_id, amount, success, memo, method,
         new_device_id, beneficiary_account_id, decision, raw_json)
       VALUES (@session_id, @seq, @type, @ts_epoch, @ts_iso, @customer_id, @account_id, @card_id, @device_id,
         @counterparty_account_id, @counterparty_first_seen, @rail, @agent_id, @amount, @success, @memo, @method,
         @new_device_id, @beneficiary_account_id, @decision, @raw_json)`,
    ),
    getEvent: db.prepare<[string, number], EventRow>(
      `SELECT ${EVENT_COLS} FROM events WHERE session_id = ? AND seq = ?`,
    ),
    insertHold: db.prepare(
      `INSERT INTO holds (session_id, seq, account_id, counterparty_account_id, rail, amount, status)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN')`,
    ),
    getHold: db.prepare<[string, number], HoldRow>(
      'SELECT seq, account_id, counterparty_account_id, rail, amount, status FROM holds WHERE session_id = ? AND seq = ?',
    ),
    setHoldStatus: db.prepare('UPDATE holds SET status = ? WHERE session_id = ? AND seq = ?'),
    capacityUsed: db.prepare<[string, string], { used_count: number }>(
      'SELECT used_count FROM hold_capacity_usage WHERE session_id = ? AND dhaka_hour_bucket = ?',
    ),
    incCapacity: db.prepare(
      `INSERT INTO hold_capacity_usage (session_id, dhaka_hour_bucket, used_count) VALUES (?, ?, 1)
       ON CONFLICT(session_id, dhaka_hour_bucket) DO UPDATE SET used_count = used_count + 1`,
    ),
    addFraudPayee: db.prepare(
      'INSERT OR IGNORE INTO confirmed_fraud_payees (session_id, counterparty_account_id, confirmed_by_seq) VALUES (?, ?, ?)',
    ),
    isFraudPayee: db.prepare<[string, string], { one: number }>(
      'SELECT 1 AS one FROM confirmed_fraud_payees WHERE session_id = ? AND counterparty_account_id = ?',
    ),
    insertSkipped: db.prepare('INSERT OR IGNORE INTO skipped_seqs (session_id, seq, gave_up_at) VALUES (?, ?, ?)'),
    lastBeneficiaryAdd: db.prepare<[string, string, string, number], { ts_epoch: number }>(
      `SELECT ts_epoch FROM events WHERE session_id = ? AND type = 'BENEFICIARY_ADD' AND customer_id = ?
         AND beneficiary_account_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1`,
    ),
  };

  const candidateStmts = Object.fromEntries(
    (Object.keys(KEY_COL) as FeatureKey[]).map((k) => [
      k,
      db.prepare<[string, string, number, number], EventRow>(
        `SELECT ${EVENT_COLS} FROM events WHERE session_id = ? AND ${KEY_COL[k]} = ? AND ts_epoch >= ? AND seq < ?
         ORDER BY seq ASC`,
      ),
    ]),
  ) as Record<FeatureKey, ReturnType<typeof db.prepare<[string, string, number, number], EventRow>>>;

  return {
    getSession: (sid: string) => st.getSession.get(sid),
    insertSession: (row: Omit<SessionRow, 'ended'>) => st.insertSession.run(row),
    setRuleset: (sid: string, json: string, version: string) => st.setRuleset.run(json, version, sid),
    setNextSeq: (sid: string, next: number) => st.setNextSeq.run(next, sid),
    setEnded: (sid: string) => st.setEnded.run(sid),
    insertAccount: (sid: string, accountId: string, customerId: string, balance: number) =>
      st.insertAccount.run(sid, accountId, customerId, balance),
    getAccount: (sid: string, accountId: string) => st.getAccount.get(sid, accountId),
    saveAccount: (a: AccountRow) => st.saveAccount.run(a.balance, a.frozen, a.session_id, a.account_id),
    credit: (sid: string, accountId: string, amount: number) => st.credit.run(amount, sid, accountId),
    getDelivery: (sid: string, seq: number) => st.getDelivery.get(sid, seq),
    insertDelivery: (sid: string, seq: number, canon: string, status: number, body: string, type: string, ts: string) =>
      st.insertDelivery.run(sid, seq, canon, status, body, type, ts, Date.now()),
    insertEvent: (e: NormEvent, decision: string) =>
      st.insertEvent.run({
        session_id: e.sessionId,
        seq: e.seq,
        type: e.type,
        ts_epoch: e.epoch,
        ts_iso: e.ts,
        customer_id: e.customerId ?? null,
        account_id: e.accountId ?? null,
        card_id: e.cardId ?? null,
        device_id: e.deviceId ?? null,
        counterparty_account_id: e.cpAccountId ?? null,
        counterparty_first_seen: e.cpFirstSeen ?? null,
        rail: e.rail ?? null,
        agent_id: e.agentId ?? null,
        amount: e.amount ?? null,
        success: e.success === undefined ? null : e.success ? 1 : 0,
        memo: typeof e.memo === 'string' ? e.memo : null,
        method: e.method ?? null,
        new_device_id: e.newDeviceId ?? null,
        beneficiary_account_id: e.beneficiaryAccountId ?? null,
        decision,
        raw_json: JSON.stringify(e.raw),
      }),
    getEvent: (sid: string, seq: number) => st.getEvent.get(sid, seq),
    insertHold: (sid: string, seq: number, accountId: string, cp: string | null, rail: string | null, amount: number) =>
      st.insertHold.run(sid, seq, accountId, cp, rail, amount),
    getHold: (sid: string, seq: number) => st.getHold.get(sid, seq),
    setHoldStatus: (sid: string, seq: number, status: 'RELEASED' | 'CAPTURED') => st.setHoldStatus.run(status, sid, seq),
    capacityUsed: (sid: string, bucket: string) => st.capacityUsed.get(sid, bucket)?.used_count ?? 0,
    incCapacity: (sid: string, bucket: string) => st.incCapacity.run(sid, bucket),
    addFraudPayee: (sid: string, cp: string, bySeq: number) => st.addFraudPayee.run(sid, cp, bySeq),
    isFraudPayee: (sid: string, cp: string) => st.isFraudPayee.get(sid, cp) !== undefined,
    insertSkipped: (sid: string, seq: number) => st.insertSkipped.run(sid, seq, Date.now()),
    lastBeneficiaryAdd: (sid: string, customerId: string, payee: string, beforeSeq: number) =>
      st.lastBeneficiaryAdd.get(sid, customerId, payee, beforeSeq)?.ts_epoch,
    /** History rows sharing the feature key, with ts >= lo, strictly before `beforeSeq`, in seq order. */
    candidates: (sid: string, key: FeatureKey, keyVal: string, lo: number, beforeSeq: number) =>
      candidateStmts[key].all(sid, keyVal, lo, beforeSeq),
  };
}

export type Repo = ReturnType<typeof createRepo>;
