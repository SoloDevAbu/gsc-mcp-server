import type { searchconsole_v1 } from "../google-apis.js";
import type { GscService } from "../gsc-client.js";
import { getDefaultDateRange } from "./dates.js";

export type Dimension = "query" | "page" | "country" | "device" | "searchAppearance" | "date" | "hour";
export type DataState = "all" | "final" | "hourly_all";

export interface Filter {
  dimension: Dimension;
  operator: string;
  expression: string;
}

export interface AnalyticsRow {
  query?: string;
  page?: string;
  country?: string;
  device?: string;
  searchAppearance?: string;
  date?: string;
  hour?: string;
  clicks: number;
  impressions: number;
  ctrPercent: number;
  position: number;
}

export interface Metrics {
  clicks: number;
  impressions: number;
  ctrPercent: number;
  position: number;
}

export interface QueryParams {
  siteUrl?: string;
  startDate?: string;
  endDate?: string;
  /** Used only when startDate/endDate are not given. */
  days?: number;
  dimensions: Dimension[];
  searchType?: string;
  dataState?: DataState;
  aggregationType?: "auto" | "byPage" | "byProperty";
  filters?: Filter[];
  /** Hard cap on rows pulled through pagination. */
  maxRows?: number;
}

export interface QueryResult {
  siteUrl: string;
  startDate: string;
  endDate: string;
  searchType: string;
  dataState: DataState;
  dimensions: Dimension[];
  rows: AnalyticsRow[];
  /** True when maxRows stopped pagination before the API ran out of rows. */
  truncated: boolean;
}

const PAGE_SIZE = 25000;

export const round = (n: number, d = 2) => Number(n.toFixed(d));

function toRow(dimensions: Dimension[], row: searchconsole_v1.Schema$ApiDataRow): AnalyticsRow {
  const out: AnalyticsRow = {
    clicks: row.clicks ?? 0,
    impressions: row.impressions ?? 0,
    ctrPercent: round((row.ctr ?? 0) * 100),
    position: round(row.position ?? 0, 1),
  };
  dimensions.forEach((dim, i) => {
    out[dim] = row.keys?.[i] ?? "";
  });
  return out;
}

export function resolveRange(p: { startDate?: string; endDate?: string; days?: number }) {
  const def = getDefaultDateRange(p.days ?? 28, 0);
  return { startDate: p.startDate || def.startDate, endDate: p.endDate || def.endDate };
}

function buildBody(p: QueryParams, startDate: string, endDate: string, dimensions: Dimension[]) {
  const body: searchconsole_v1.Schema$SearchAnalyticsQueryRequest = {
    startDate,
    endDate,
    dimensions,
    type: p.searchType ?? "web",
    dataState: p.dataState ?? "all",
  };
  if (p.aggregationType) body.aggregationType = p.aggregationType;
  if (p.filters?.length) body.dimensionFilterGroups = [{ groupType: "and", filters: p.filters }];
  return body;
}

/** Pulls every row (25k per page) until the API runs dry or maxRows is reached. */
export async function fetchAllRows(svc: GscService, p: QueryParams): Promise<QueryResult> {
  const siteUrl = await svc.site(p.siteUrl);
  const { startDate, endDate } = resolveRange(p);
  const maxRows = p.maxRows ?? 100000;
  const rows: AnalyticsRow[] = [];
  let startRow = 0;
  let truncated = false;

  while (true) {
    const rowLimit = Math.min(PAGE_SIZE, maxRows - rows.length);
    const data = await svc.rawQuery(siteUrl, {
      ...buildBody(p, startDate, endDate, p.dimensions),
      rowLimit,
      startRow,
    });
    const page = (data.rows ?? []).map((r) => toRow(p.dimensions, r));
    rows.push(...page);
    if (page.length < rowLimit) break;
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    startRow += page.length;
  }

  return {
    siteUrl,
    startDate,
    endDate,
    searchType: p.searchType ?? "web",
    dataState: p.dataState ?? "all",
    dimensions: p.dimensions,
    rows,
    truncated,
  };
}

/** Property totals for the same range/filters (includes anonymized queries). */
export async function fetchTotals(svc: GscService, p: QueryParams): Promise<Metrics> {
  const siteUrl = await svc.site(p.siteUrl);
  const { startDate, endDate } = resolveRange(p);
  // hourly_all is only valid when grouping by hour
  const q = { ...p, dataState: p.dataState === "hourly_all" ? ("all" as const) : p.dataState };
  const data = await svc.rawQuery(siteUrl, { ...buildBody(q, startDate, endDate, []), rowLimit: 1 });
  const r = data.rows?.[0];
  return {
    clicks: r?.clicks ?? 0,
    impressions: r?.impressions ?? 0,
    ctrPercent: round((r?.ctr ?? 0) * 100),
    position: round(r?.position ?? 0, 1),
  };
}

/** Sums rows; position is impression-weighted. */
export function sumRows(rows: AnalyticsRow[]): Metrics {
  let clicks = 0;
  let impressions = 0;
  let posWeighted = 0;
  for (const r of rows) {
    clicks += r.clicks;
    impressions += r.impressions;
    posWeighted += r.position * r.impressions;
  }
  return {
    clicks,
    impressions,
    ctrPercent: impressions ? round((clicks / impressions) * 100) : 0,
    position: impressions ? round(posWeighted / impressions, 1) : 0,
  };
}

/**
 * Brand query regex: GSC_BRAND_REGEX, else derived from the property's domain
 * (e.g. "sc-domain:my-site.com" -> /my[\s.-]?site/i).
 */
export function defaultBrandRegex(siteUrl: string): RegExp {
  if (process.env.GSC_BRAND_REGEX) return new RegExp(process.env.GSC_BRAND_REGEX, "i");
  const host = siteUrl.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const label = host.replace(/^www\./, "").split(".")[0] || host;
  const pattern = label
    .split(/[-_]/)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s.-]?");
  return new RegExp(pattern, "i");
}

export function splitBrand(rows: AnalyticsRow[], brand: RegExp) {
  const brandRows = rows.filter((r) => r.query !== undefined && brand.test(r.query));
  const nonBrandRows = rows.filter((r) => r.query !== undefined && !brand.test(r.query));
  return { brandRegex: brand.source, brand: sumRows(brandRows), nonBrand: sumRows(nonBrandRows) };
}

/** Full analytics answer: rows + totals + anonymized share (+ brand split). */
export async function querySearchAnalytics(
  svc: GscService,
  p: QueryParams & { rowLimit?: number; startRow?: number; brandRegex?: string }
) {
  const [result, totals] = await Promise.all([fetchAllRows(svc, p), fetchTotals(svc, p)]);
  const rowSums = sumRows(result.rows);
  const hasQuery = p.dimensions.includes("query");
  const startRow = p.startRow ?? 0;
  const rowLimit = p.rowLimit ?? 1000;
  const timeDim = p.dimensions.includes("date") || p.dimensions.includes("hour");
  const sorted = timeDim
    ? result.rows
    : [...result.rows].sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  const outRows = sorted.slice(startRow, startRow + rowLimit);

  return {
    siteUrl: result.siteUrl,
    startDate: result.startDate,
    endDate: result.endDate,
    searchType: result.searchType,
    dataState: result.dataState,
    totals,
    rowSums,
    anonymizedImpressionShare:
      hasQuery && totals.impressions && !result.truncated
        ? round(Math.max(0, 1 - rowSums.impressions / totals.impressions), 3)
        : undefined,
    note: hasQuery
      ? "Google hides rare/anonymized queries; totals include them, rows don't."
      : undefined,
    brandSplit: hasQuery
      ? splitBrand(result.rows, p.brandRegex ? new RegExp(p.brandRegex, "i") : defaultBrandRegex(result.siteUrl))
      : undefined,
    totalRowsAvailable: result.rows.length,
    truncated: result.truncated,
    returnedRows: outRows.length,
    startRow,
    rows: outRows,
  };
}
