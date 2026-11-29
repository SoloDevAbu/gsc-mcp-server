import type { GscService } from "../gsc-client.js";
import { fetchAllRows } from "./analytics.js";
import { GSC_RETENTION_DAYS, addDays, daysAgo } from "./dates.js";
import { getDb } from "./store.js";

const CHUNK_DAYS = 30;
/** Re-fetch the last few days each run because fresh GSC data is still being finalized. */
const REFRESH_DAYS = 4;

export async function snapshot(svc: GscService, p: { siteUrl?: string; searchType: string; backfillDays?: number }) {
  const site = await svc.site(p.siteUrl);
  const db = getDb();
  const last = db
    .prepare(`SELECT MAX(date) AS d FROM analytics_totals WHERE site = ? AND search_type = ?`)
    .get(site, p.searchType) as { d: string | null };

  const end = daysAgo(0);
  const earliest = daysAgo(Math.min(p.backfillDays ?? GSC_RETENTION_DAYS, GSC_RETENTION_DAYS));
  let start = last.d ? addDays(last.d, -REFRESH_DAYS) : earliest;
  if (start < earliest) start = earliest;

  const insRow = db.prepare(
    `INSERT OR REPLACE INTO analytics_daily (site, search_type, date, query, page, clicks, impressions, ctr, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insTot = db.prepare(
    `INSERT OR REPLACE INTO analytics_totals (site, search_type, date, clicks, impressions, ctr, position)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  let rowsSaved = 0;
  let daysSaved = 0;
  const truncatedChunks: string[] = [];
  for (let s = start; s <= end; s = addDays(s, CHUNK_DAYS)) {
    const e = addDays(s, CHUNK_DAYS - 1) > end ? end : addDays(s, CHUNK_DAYS - 1);
    const common = { siteUrl: site, startDate: s, endDate: e, searchType: p.searchType, dataState: "all" as const };
    const [detail, totals] = await Promise.all([
      fetchAllRows(svc, { ...common, dimensions: ["date", "query", "page"], maxRows: 500000 }),
      fetchAllRows(svc, { ...common, dimensions: ["date"] }),
    ]);
    if (detail.truncated) truncatedChunks.push(`${s}..${e}`);
    db.exec("BEGIN");
    try {
      for (const r of detail.rows) {
        insRow.run(site, p.searchType, r.date!, r.query!, r.page!, r.clicks, r.impressions, r.ctrPercent, r.position);
      }
      for (const r of totals.rows) {
        insTot.run(site, p.searchType, r.date!, r.clicks, r.impressions, r.ctrPercent, r.position);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    rowsSaved += detail.rows.length;
    daysSaved += totals.rows.length;
  }

  const span = db
    .prepare(
      `SELECT MIN(date) AS first, MAX(date) AS last, COUNT(*) AS days FROM analytics_totals WHERE site = ? AND search_type = ?`
    )
    .get(site, p.searchType);
  return {
    siteUrl: site,
    searchType: p.searchType,
    fetchedRange: { startDate: start, endDate: end },
    daysSaved,
    rowsSaved,
    truncatedChunks,
    storedHistory: span,
  };
}

export function historyQuery(
  site: string,
  p: {
    searchType: string;
    groupBy: "date" | "week" | "month" | "query" | "page";
    startDate?: string;
    endDate?: string;
    queryContains?: string;
    pageContains?: string;
    limit: number;
  }
) {
  const db = getDb();
  const where = ["site = ?", "search_type = ?"];
  const args: Array<string | number> = [site, p.searchType];
  if (p.startDate) {
    where.push("date >= ?");
    args.push(p.startDate);
  }
  if (p.endDate) {
    where.push("date <= ?");
    args.push(p.endDate);
  }
  const filtered = !!(p.queryContains || p.pageContains);
  if (p.queryContains) {
    where.push("query LIKE ?");
    args.push(`%${p.queryContains}%`);
  }
  if (p.pageContains) {
    where.push("page LIKE ?");
    args.push(`%${p.pageContains}%`);
  }

  const bucket: Record<string, string> = {
    date: "date",
    week: "strftime('%Y-W%W', date)",
    month: "substr(date, 1, 7)",
    query: "query",
    page: "page",
  };
  const isTime = ["date", "week", "month"].includes(p.groupBy);
  // Time series without query/page filters come from totals (they include anonymized queries).
  const table = isTime && !filtered ? "analytics_totals" : "analytics_daily";
  const sql = `
    SELECT ${bucket[p.groupBy]} AS bucket,
           SUM(clicks) AS clicks, SUM(impressions) AS impressions,
           ROUND(100.0 * SUM(clicks) / NULLIF(SUM(impressions), 0), 2) AS ctrPercent,
           ROUND(SUM(position * impressions) / NULLIF(SUM(impressions), 0), 1) AS position
    FROM ${table} WHERE ${where.join(" AND ")}
    GROUP BY bucket
    ORDER BY ${isTime ? "bucket ASC" : "impressions DESC"}
    LIMIT ?`;
  const rows = db.prepare(sql).all(...args, p.limit);
  return { siteUrl: site, source: table, groupBy: p.groupBy, rowCount: rows.length, rows };
}
