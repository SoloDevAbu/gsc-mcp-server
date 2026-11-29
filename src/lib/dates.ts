export const fmtDate = (d: Date) => d.toISOString().split("T")[0];

export function daysAgo(n: number, from = new Date()): string {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() - n);
  return fmtDate(d);
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate(d);
}

/**
 * Date range of `days` days ending `endOffset` days ago.
 * With dataState "all" (fresh data) endOffset 0 is fine; for "final" data use ~3.
 */
export function getDefaultDateRange(days = 28, endOffset = 0): { startDate: string; endDate: string } {
  const endDate = daysAgo(endOffset);
  const startDate = addDays(endDate, -(days - 1));
  return { startDate, endDate };
}

/** GSC keeps 16 months of data. */
export const GSC_RETENTION_DAYS = 486;
