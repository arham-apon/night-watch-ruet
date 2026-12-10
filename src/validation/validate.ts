import { MAX_BODY_BYTES } from '../config.js';
import { EVENT_TYPE_SET, isMoney, type EventType, type NormEvent } from '../engine/types.js';
import { SCHEMAS, zodIssuesToCode } from './schemas.js';
import { parseTs } from './time.js';

export type ErrorCode =
  | 'MALFORMED_JSON'
  | 'MISSING_FIELD'
  | 'INVALID_FIELD'
  | 'UNKNOWN_TYPE'
  | 'UNKNOWN_SESSION'
  | 'UNKNOWN_ACCOUNT'
  | 'PAYLOAD_MISMATCH'
  | 'STALE_SEQ'
  | 'COMPILATION_FAILED';

export class ApiError {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
  ) {}
  get body(): string {
    return JSON.stringify({ error: this.code });
  }
}
const bad = (code: ErrorCode) => new ApiError(400, code);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Step A: raw text → plain JSON object. */
export function parseBody(text: string): Record<string, unknown> | ApiError {
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return bad('MALFORMED_JSON');
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (t.trim() === '') return bad('MALFORMED_JSON');
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    return bad('MALFORMED_JSON');
  }
  return isPlainObject(v) ? v : bad('MALFORMED_JSON');
}

export interface Envelope {
  sessionId: string;
  seq: number;
  type: EventType;
}

const ENVELOPE = ['session_id', 'seq', 'type', 'ts', 'received_at'] as const;

/** Step B: envelope presence, types and the event-type name. */
export function validateEnvelope(b: Record<string, unknown>): Envelope | ApiError {
  for (const f of ENVELOPE) if (b[f] === undefined || b[f] === null) return bad('MISSING_FIELD');
  if (typeof b.session_id !== 'string' || b.session_id === '') return bad('INVALID_FIELD');
  if (typeof b.seq !== 'number' || !Number.isSafeInteger(b.seq) || b.seq < 1) return bad('INVALID_FIELD');
  if (typeof b.type !== 'string') return bad('INVALID_FIELD'); // D9
  if (parseTs(b.ts) === null || parseTs(b.received_at) === null) return bad('INVALID_FIELD');
  if (!EVENT_TYPE_SET.has(b.type)) return bad('UNKNOWN_TYPE');
  return { sessionId: b.session_id, seq: b.seq, type: b.type as EventType };
}

/**
 * Step D: the type's own fields, then account membership.
 * `accounts` is the session's account set (undefined for SESSION_START).
 */
export function validatePayload(
  b: Record<string, unknown>,
  type: EventType,
  accounts: ReadonlySet<string> | undefined,
): ApiError | null {
  const r = SCHEMAS[type].safeParse(b);
  if (!r.success) return bad(zodIssuesToCode(r.error.issues));
  if (type === 'SESSION_START') {
    const accs = (b.config as { accounts: Array<{ account_id: string }> }).accounts;
    const ids = new Set(accs.map((a) => a.account_id));
    if (ids.size !== accs.length) return bad('INVALID_FIELD');
    return null;
  }
  if (isMoney(type)) {
    if (!accounts?.has(b.account_id as string)) return bad('UNKNOWN_ACCOUNT');
    if (type === 'TRANSFER' && b.rail === 'INTERNAL') {
      const cp = (b.counterparty as { account_id: string }).account_id;
      if (!accounts.has(cp)) return bad('UNKNOWN_ACCOUNT');
    }
  }
  return null;
}

/** Pull the engine's columns out of a fully validated body. */
export function normalizeEvent(b: Record<string, unknown>, env: Envelope): NormEvent {
  const ts = b.ts as string;
  const p = parseTs(ts)!;
  const customer = b.customer as { id?: string } | undefined;
  const cp = b.counterparty as { account_id: string; first_seen: string | null } | undefined;
  const ben = b.beneficiary as { account_id: string } | undefined;
  const e: NormEvent = {
    sessionId: env.sessionId,
    seq: env.seq,
    type: env.type,
    ts,
    epoch: p.epoch,
    dhakaDate: p.dhakaDate,
    dhakaHour: p.dhakaHour,
    raw: b,
  };
  if (customer?.id !== undefined) e.customerId = customer.id;
  if (typeof b.account_id === 'string') e.accountId = b.account_id;
  if (typeof b.card_id === 'string') e.cardId = b.card_id;
  // Only event.device_id is a device key (LOGIN, TRANSFER, PASSWORD_RESET). DEVICE_CHANGE has none.
  if (typeof b.device_id === 'string') e.deviceId = b.device_id;
  if (typeof b.agent_id === 'string') e.agentId = b.agent_id;
  if (cp) {
    e.cpAccountId = cp.account_id;
    e.cpFirstSeen = cp.first_seen;
  }
  if (typeof b.rail === 'string') e.rail = b.rail;
  if (typeof b.amount === 'number') e.amount = b.amount;
  if (typeof b.success === 'boolean') e.success = b.success;
  if ('memo' in b) e.memo = (b.memo as string | null | undefined) ?? null;
  if (typeof b.method === 'string') e.method = b.method;
  if (typeof b.new_device_id === 'string') e.newDeviceId = b.new_device_id;
  if (ben) e.beneficiaryAccountId = ben.account_id;
  if (typeof b.ref_seq === 'number') e.refSeq = b.ref_seq;
  if (b.verdict === 'FRAUD' || b.verdict === 'LEGIT') e.verdict = b.verdict;
  return e;
}
