import type { AppConfig } from '../config.js';
import type { DB } from '../db/client.js';
import type { Repo } from '../db/repo.js';
import type { CompileResult } from './compiler/index.js';
import { applyVerdict, processMoney } from './pipeline.js';
import { ACK_BODY, isMoney, type CompiledRuleset, type HttpResult, type NormEvent, type RulesetIn } from './types.js';

const COMPILATION_FAILED = '{"error":"COMPILATION_FAILED"}';

export function emptyRuleset(rs: RulesetIn): CompiledRuleset {
  return { version: rs.version, default: { ...rs.default }, rules: [], factsToEcho: [] };
}

/**
 * Applies one event in its seq turn: state change, events row, deliveries row and
 * next_expected_seq, all in one IMMEDIATE transaction (no awaits inside).
 */
export function processEventTxn(
  db: DB,
  repo: Repo,
  cfg: AppConfig,
  e: NormEvent,
  canon: string,
  compiled: CompileResult | undefined,
): HttpResult {
  const run = db.transaction((): HttpResult => {
    const sid = e.sessionId;
    let status = 200;
    let body = ACK_BODY;
    let decision = 'ACK';

    switch (e.type) {
      case 'SESSION_START': {
        const conf = e.raw.config as {
          night_start: string;
          night_end: string;
          hold_capacity_per_hour: number;
          gap_timeout_ms: number;
          accounts: Array<{ account_id: string; customer_id: string; balance: number }>;
          rules: RulesetIn;
        };
        const ok = compiled?.ok ?? false;
        const ruleset = ok && compiled ? compiled.ruleset : emptyRuleset(conf.rules);
        repo.insertSession({
          session_id: sid,
          night_start: conf.night_start,
          night_end: conf.night_end,
          hold_capacity_per_hour: conf.hold_capacity_per_hour,
          gap_timeout_ms: conf.gap_timeout_ms,
          next_expected_seq: 1,
          ruleset_version: conf.rules.version,
          active_ruleset_json: JSON.stringify(ruleset),
          created_at: Date.now(),
        });
        for (const a of conf.accounts) repo.insertAccount(sid, a.account_id, a.customer_id, a.balance);
        if (!ok) {
          status = 422;
          body = COMPILATION_FAILED;
        }
        break;
      }
      case 'RULES_UPDATE': {
        const rs = e.raw.rules as RulesetIn;
        if (compiled?.ok) repo.setRuleset(sid, JSON.stringify(compiled.ruleset), rs.version);
        else {
          status = 422; // the previous ruleset stays in force
          body = COMPILATION_FAILED;
        }
        break;
      }
      case 'ANALYST_VERDICT':
        applyVerdict(repo, sid, e);
        break;
      case 'SESSION_END':
        repo.setEnded(sid);
        break;
      default:
        if (isMoney(e.type)) {
          const s = repo.getSession(sid)!;
          const r = processMoney(
            repo,
            {
              id: sid,
              holdCapacityPerHour: s.hold_capacity_per_hour,
              ruleset: JSON.parse(s.active_ruleset_json) as CompiledRuleset,
            },
            e,
            cfg.decisionCombiner,
          );
          body = r.body;
          decision = r.decision;
        }
    }

    repo.insertEvent(e, decision);
    repo.insertDelivery(sid, e.seq, canon, status, body, e.type, e.ts);
    repo.setNextSeq(sid, e.seq + 1);
    return { status, body };
  });
  return run.immediate();
}
