// Human-readable explanations (required on money events, not scored, deterministic).
// Built from decision, reasons, rule ids and fact values only: event free text is never quoted.

function entries(facts: Record<string, unknown>): string {
  const parts = Object.entries(facts).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : String(v)}`);
  return parts.length ? parts.join(', ') : 'none';
}

export const explain = {
  credit: (amount: number, accountId: string) => `APPROVE: credited ${amount} to ${accountId}.`,
  frozen: (accountId: string) => `DECLINE: account ${accountId} is frozen (ACCOUNT_FROZEN).`,
  funds: (balance: number, amount: number) =>
    `DECLINE: available balance ${balance} is lower than amount ${amount} (INSUFFICIENT_FUNDS).`,
  rules(
    decision: string,
    reasons: string[],
    ids: string[],
    facts: Record<string, unknown>,
    capacityHit: boolean,
    bucket: string,
  ): string {
    const by = ids.length ? ids.join(', ') : 'default';
    if (capacityHit)
      return `APPROVE by ${by} (HOLD_CAPACITY_EXCEEDED): hold capacity for ${bucket} used up; facts: ${entries(facts)}.`;
    return `${decision} by ${by} (${reasons.join(', ')}); facts: ${entries(facts)}.`;
  },
};
