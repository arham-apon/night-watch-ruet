import type { DecisionCombiner } from '../config.js';
import type { Repo } from '../db/repo.js';
import { hourBucket } from '../validation/time.js';
import { explain } from './explanation.js';
import { FactContext, toJsonValue } from './facts.js';
import { evaluateRuleset } from './evaluator.js';
import { MONEY_IN, type CompiledRuleset, type Decision, type NormEvent } from './types.js';

export interface SessionInfo {
  id: string;
  holdCapacityPerHour: number;
  ruleset: CompiledRuleset;
}

export interface MoneyResult {
  decision: Decision;
  body: string;
}

function respond(
  decision: Decision,
  reasons: string[],
  matched: string[],
  actions: Array<{ type: 'FREEZE'; account_id: string }>,
  balanceAfter: number,
  facts: Record<string, unknown> | undefined,
  explanation: string,
): MoneyResult {
  // Key order is fixed: decision, reason_codes, matched_rules, actions, balance_after, facts?, explanation.
  const out: Record<string, unknown> = {
    decision,
    reason_codes: reasons,
    matched_rules: matched,
    actions,
    balance_after: balanceAfter,
  };
  if (facts !== undefined) out.facts = facts;
  out.explanation = explanation;
  return { decision, body: JSON.stringify(out) };
}

/** PS §10.2: the 7-step pipeline. Runs inside the event's IMMEDIATE transaction. */
export function processMoney(repo: Repo, s: SessionInfo, e: NormEvent, combiner: DecisionCombiner): MoneyResult {
  const accountId = e.accountId!;
  const amount = e.amount!;
  const acct = repo.getAccount(s.id, accountId)!;

  // Step 1: money coming in, credited even into a frozen account.
  if (MONEY_IN.has(e.type)) {
    acct.balance += amount;
    repo.saveAccount(acct);
    return respond('APPROVE', ['NONE'], [], [], acct.balance, undefined, explain.credit(amount, accountId));
  }
  // Step 2: frozen account.
  if (acct.frozen) return respond('DECLINE', ['ACCOUNT_FROZEN'], [], [], acct.balance, undefined, explain.frozen(accountId));
  // Step 3: funds (balance equal to amount passes).
  if (acct.balance < amount)
    return respond('DECLINE', ['INSUFFICIENT_FUNDS'], [], [], acct.balance, undefined, explain.funds(acct.balance, amount));

  // Step 4: rule engine.
  const ctx = new FactContext(e, repo, acct.balance);
  const outcome = evaluateRuleset(s.ruleset, ctx, combiner);
  const facts: Record<string, unknown> = {};
  for (const name of s.ruleset.factsToEcho) facts[name] = toJsonValue(ctx.get(name));
  let decision = outcome.decision;
  let reasons = outcome.reasons;
  let capacityHit = false;
  const bucket = hourBucket(e.ts);

  // Step 5: hold capacity. Only final HOLDs consume capacity.
  if (decision === 'HOLD') {
    if (repo.capacityUsed(s.id, bucket) >= s.holdCapacityPerHour) {
      decision = 'APPROVE';
      reasons = ['HOLD_CAPACITY_EXCEEDED'];
      capacityHit = true;
    } else repo.incCapacity(s.id, bucket);
  }

  // Step 6: freeze, only from a matched DECLINE rule that says so, on a final DECLINE.
  const freeze = decision === 'DECLINE' && outcome.matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze);
  const actions = freeze ? [{ type: 'FREEZE' as const, account_id: accountId }] : [];
  if (freeze) acct.frozen = 1;

  // Step 7: apply the money effect.
  if (decision === 'APPROVE' || decision === 'HOLD') acct.balance -= amount;
  repo.saveAccount(acct);
  if (decision === 'APPROVE' && e.type === 'TRANSFER' && e.rail === 'INTERNAL' && e.cpAccountId)
    repo.credit(s.id, e.cpAccountId, amount);
  if (decision === 'HOLD') repo.insertHold(s.id, e.seq, accountId, e.cpAccountId ?? null, e.rail ?? null, amount);

  const balanceAfter = repo.getAccount(s.id, accountId)!.balance; // re-read: self-transfer safe
  const ids = outcome.matched.map((r) => r.id);
  return respond(
    decision,
    reasons,
    ids,
    actions,
    balanceAfter,
    facts,
    explain.rules(decision, reasons, ids, facts, capacityHit, bucket),
  );
}

/** PS §10.4: analyst verdicts. Always answered with the plain ACK. */
export function applyVerdict(repo: Repo, sessionId: string, e: NormEvent): void {
  const refSeq = e.refSeq!;
  if (refSeq >= e.seq) return; // a future (or own) seq has no effect
  const ref = repo.getEvent(sessionId, refSeq);
  if (!ref) return; // never processed, given up or invalid
  const hold = repo.getHold(sessionId, refSeq);
  if (hold && hold.status === 'OPEN') {
    if (e.verdict === 'FRAUD') {
      repo.credit(sessionId, hold.account_id, hold.amount);
      repo.setHoldStatus(sessionId, refSeq, 'RELEASED');
    } else {
      repo.setHoldStatus(sessionId, refSeq, 'CAPTURED');
      if (hold.rail === 'INTERNAL' && hold.counterparty_account_id)
        repo.credit(sessionId, hold.counterparty_account_id, hold.amount);
    }
  }
  if (e.verdict === 'FRAUD' && ref.type === 'TRANSFER' && ref.counterparty_account_id)
    repo.addFraudPayee(sessionId, ref.counterparty_account_id, e.seq);
}
