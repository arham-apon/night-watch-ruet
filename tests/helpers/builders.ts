// Event builders for tests. Timestamps are Dhaka (+06:00).

export const T0 = Date.UTC(2026, 11, 10, 16, 30, 0); // 22:30 Dhaka

export function ts(minutesAfter: number, seconds = 0): string {
  const d = new Date(T0 + minutesAfter * 60000 + seconds * 1000 + 6 * 3600000);
  return d.toISOString().replace(/\.\d{3}Z$/, '+06:00');
}

export const CUSTOMER = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1000,
  last_active_days: 1,
};

export interface RuleIn {
  id: string;
  priority: number;
  enabled?: boolean;
  text: string;
}

export function rules(list: RuleIn[], version = 'R-1', def = { decision: 'APPROVE', reason: 'NONE' }) {
  return { version, default: def, rules: list.map((r) => ({ enabled: true, ...r })) };
}

export function start(sid: string, opts: { rules?: RuleIn[]; accounts?: Array<[string, string, number]>; cap?: number; gap?: number } = {}) {
  return {
    session_id: sid,
    seq: 1,
    type: 'SESSION_START',
    ts: ts(0),
    received_at: ts(0),
    config: {
      night_start: ts(0),
      night_end: ts(330),
      hold_capacity_per_hour: opts.cap ?? 5,
      gap_timeout_ms: opts.gap ?? 1500,
      accounts: (opts.accounts ?? [['A-1', 'C-1', 80000], ['A-2', 'C-2', 1000]]).map(([a, c, b]) => ({
        account_id: a,
        customer_id: c,
        balance: b,
      })),
      rules: rules(opts.rules ?? []),
    },
  };
}

const base = (sid: string, seq: number, type: string, min: number) => ({
  session_id: sid,
  seq,
  type,
  ts: ts(min),
  received_at: ts(min, 1),
});

export function transfer(sid: string, seq: number, min: number, amount: number, extra: Record<string, unknown> = {}) {
  return {
    ...base(sid, seq, 'TRANSFER', min),
    customer: CUSTOMER,
    account_id: 'A-1',
    device_id: 'D-1',
    geo: 'Dhaka',
    amount,
    rail: 'NPSB',
    counterparty: { account_id: 'X-9', bank: 'Other Bank', name: 'Payee', first_seen: null },
    memo: null,
    ...extra,
  };
}

export function login(sid: string, seq: number, min: number, success: boolean) {
  return { ...base(sid, seq, 'LOGIN', min), customer: CUSTOMER, device_id: 'D-1', geo: 'Dhaka', success };
}

export function simSwap(sid: string, seq: number, min: number) {
  return { ...base(sid, seq, 'SIM_SWAP', min), customer: CUSTOMER };
}

export function salary(sid: string, seq: number, min: number, amount: number, account = 'A-1') {
  return { ...base(sid, seq, 'SALARY_CREDIT', min), customer: CUSTOMER, account_id: account, amount, source: 'Employer Ltd' };
}

export function verdict(sid: string, seq: number, min: number, refSeq: number, v: 'FRAUD' | 'LEGIT') {
  return { ...base(sid, seq, 'ANALYST_VERDICT', min), ref_seq: refSeq, verdict: v };
}

export function end(sid: string, seq: number, min: number) {
  return base(sid, seq, 'SESSION_END', min);
}
