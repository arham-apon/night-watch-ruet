import { z } from 'zod';
import { isValidDate, parseTs } from './time.js';

// Every object uses .passthrough(): unknown fields are ignored but kept for the canonical comparison.

const Str = z.string();
const NonNegInt = z.number().int().nonnegative().refine(Number.isSafeInteger);
const PosInt = z.number().int().positive().refine(Number.isSafeInteger);
const Ts = z.string().refine((s) => parseTs(s) !== null);
const DateStr = z.string().refine(isValidDate);
const Segment = z.enum(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
const AgeBand = z.enum(['18-25', '26-35', '36-45', '46-59', '60+']);
const Rail = z.enum(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const EntryMode = z.enum(['ONLINE', 'POS']);
const Verdict = z.enum(['FRAUD', 'LEGIT']);
const DecisionE = z.enum(['APPROVE', 'HOLD', 'DECLINE']);
const ReasonE = z.enum([
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
]);

const Customer = z
  .object({
    id: Str,
    segment: Segment,
    age_band: AgeBand,
    account_age_days: NonNegInt,
    last_active_days: NonNegInt,
    avg_monthly_out: NonNegInt,
    home_geo: Str,
  })
  .passthrough();
const Counterparty = z
  .object({ account_id: Str, bank: Str, name: Str, first_seen: DateStr.nullable() })
  .passthrough();
const Beneficiary = z.object({ account_id: Str, bank: Str, name: Str }).passthrough();
const Merchant = z.object({ id: Str, category: Str, country: Str }).passthrough();
const RuleIn = z
  .object({ id: Str, priority: z.number().int().refine(Number.isSafeInteger), enabled: z.boolean(), text: Str })
  .passthrough();
export const RulesetSchema = z
  .object({
    version: Str,
    default: z.object({ decision: DecisionE, reason: ReasonE }).passthrough(),
    rules: z.array(RuleIn),
  })
  .passthrough();
const Memo = Str.nullish();

const AccountIn = z.object({ account_id: Str, customer_id: Str, balance: NonNegInt }).passthrough();

export const SCHEMAS = {
  SESSION_START: z
    .object({
      config: z
        .object({
          night_start: Ts,
          night_end: Ts,
          hold_capacity_per_hour: NonNegInt,
          gap_timeout_ms: PosInt,
          accounts: z.array(AccountIn),
          rules: RulesetSchema,
        })
        .passthrough(),
    })
    .passthrough(),
  SESSION_END: z.object({}).passthrough(),
  RULES_UPDATE: z.object({ rules: RulesetSchema }).passthrough(),
  LOGIN: z.object({ customer: Customer, device_id: Str, geo: Str, success: z.boolean() }).passthrough(),
  DEVICE_CHANGE: z.object({ customer: Customer, old_device_id: Str, new_device_id: Str }).passthrough(),
  SIM_SWAP: z.object({ customer: Customer }).passthrough(),
  PASSWORD_RESET: z.object({ customer: Customer, device_id: Str, method: Str }).passthrough(),
  BENEFICIARY_ADD: z.object({ customer: Customer, beneficiary: Beneficiary }).passthrough(),
  ANALYST_VERDICT: z.object({ ref_seq: PosInt, verdict: Verdict }).passthrough(),
  TRANSFER: z
    .object({
      customer: Customer,
      account_id: Str,
      amount: PosInt,
      rail: Rail,
      device_id: Str,
      geo: Str,
      counterparty: Counterparty,
      memo: Memo,
    })
    .passthrough(),
  MFS_CASHOUT: z
    .object({ customer: Customer, account_id: Str, amount: PosInt, agent_id: Str, geo: Str, memo: Memo })
    .passthrough(),
  CARD_TXN: z
    .object({
      customer: Customer,
      account_id: Str,
      amount: PosInt,
      card_id: Str,
      merchant: Merchant,
      entry_mode: EntryMode,
    })
    .passthrough(),
  BILL_PAY: z.object({ customer: Customer, account_id: Str, amount: PosInt, biller_category: Str }).passthrough(),
  SALARY_CREDIT: z.object({ customer: Customer, account_id: Str, amount: PosInt, source: Str }).passthrough(),
  REMITTANCE_IN: z
    .object({ customer: Customer, account_id: Str, amount: PosInt, source_country: Str })
    .passthrough(),
} as const;

/** MISSING_FIELD if any issue is a missing/null required field; otherwise INVALID_FIELD. */
export function zodIssuesToCode(issues: z.ZodIssue[]): 'MISSING_FIELD' | 'INVALID_FIELD' {
  const missing = issues.some(
    (i) => i.code === 'invalid_type' && (i.received === 'undefined' || i.received === 'null'),
  );
  return missing ? 'MISSING_FIELD' : 'INVALID_FIELD';
}
