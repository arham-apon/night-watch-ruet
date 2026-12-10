import type { Context } from 'hono';
import type { Repo } from '../db/repo.js';
import type { Sequencer } from '../engine/sequencer.js';
import { canonicalJson } from '../validation/canonical.js';
import { ApiError, normalizeEvent, parseBody, validateEnvelope, validatePayload } from '../validation/validate.js';

const send = (c: Context, status: number, body: string) =>
  c.body(body, status as 200, { 'content-type': 'application/json; charset=utf-8' });

/** POST /decide: steps A–D here, step E and ordering in the sequencer. No 400/409 touches state. */
export function decideHandler(repo: Repo, sequencer: Sequencer) {
  return async (c: Context) => {
    const text = await c.req.text();

    const body = parseBody(text); // A
    if (body instanceof ApiError) return send(c, body.status, body.body);

    const env = validateEnvelope(body); // B
    if (env instanceof ApiError) return send(c, env.status, env.body);

    // C
    let accounts: Set<string> | undefined;
    if (env.type === 'SESSION_START') {
      if (env.seq !== 1) return send(c, 400, new ApiError(400, 'INVALID_FIELD').body);
    } else {
      const session = repo.getSession(env.sessionId);
      if (session) accounts = accountSet(repo, env.sessionId, body);
      else {
        // SESSION_START may still be compiling its rules: its accounts already count.
        const start = sequencer.pendingStart(env.sessionId);
        if (!start) return send(c, 400, new ApiError(400, 'UNKNOWN_SESSION').body);
        const conf = start.raw.config as { accounts: Array<{ account_id: string }> };
        accounts = new Set(conf.accounts.map((a) => a.account_id));
      }
    }

    // D
    const invalid = validatePayload(body, env.type, accounts);
    if (invalid) return send(c, invalid.status, invalid.body);

    // E
    const event = normalizeEvent(body, env);
    const result = await sequencer.submit(event, canonicalJson(body));
    return send(c, result.status, result.body);
  };
}

/** The accounts this event refers to that exist in the session (only what step D needs). */
function accountSet(repo: Repo, sid: string, body: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  const check = (id: unknown) => {
    if (typeof id === 'string' && repo.getAccount(sid, id)) out.add(id);
  };
  check(body.account_id);
  const cp = body.counterparty as { account_id?: unknown } | undefined;
  if (cp && typeof cp === 'object') check(cp.account_id);
  return out;
}
