// Timestamps are always YYYY-MM-DDTHH:MM:SS+06:00 (PS §7.2). Anything else is INVALID_FIELD (D6).

export const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
export const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

export interface ParsedTs {
  /** Unix seconds (UTC). */
  epoch: number;
  /** Calendar date shown by a clock in Dhaka. */
  dhakaDate: string;
  /** Hour shown by a clock in Dhaka, 0..23. */
  dhakaHour: number;
}

export function parseTs(s: unknown): ParsedTs | null {
  if (typeof s !== 'string') return null;
  const m = TS_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || se > 59) return null;
  return {
    epoch: Date.UTC(y, mo - 1, d, h, mi, se) / 1000 - 6 * 3600,
    dhakaDate: s.slice(0, 10),
    dhakaHour: h,
  };
}

export function isValidDate(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = m.slice(1).map(Number) as [number, number, number];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/** Signed whole-day difference between two YYYY-MM-DD calendar dates: later − earlier. */
export function dayDiff(later: string, earlier: string): number {
  const a = DATE_RE.exec(later);
  const b = DATE_RE.exec(earlier);
  if (!a || !b) return NaN;
  const ua = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const ub = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((ua - ub) / 86400000);
}

/** Hold-capacity bucket: the Dhaka clock hour of the event, e.g. 2026-12-10T23. */
export function hourBucket(ts: string): string {
  return ts.slice(0, 13);
}
