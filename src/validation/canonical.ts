// Canonical payload used to decide "same payload" for duplicates (D10).
// Keys sorted recursively, arrays kept in order, no whitespace. Top-level received_at is
// excluded: it is network metadata that no rule or pipeline step uses (PS §7.2).

export function canonicalJson(body: Record<string, unknown>): string {
  const { received_at: _ignored, ...rest } = body;
  return stable(rest);
}

export function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return (
      '{' +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable(o[k]))
        .join(',') +
      '}'
    );
  }
  if (typeof v === 'number' && Object.is(v, -0)) return '0';
  return JSON.stringify(v) ?? 'null';
}
