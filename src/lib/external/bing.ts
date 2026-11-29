/** Bing Webmaster Tools JSON API (https://ssl.bing.com/webmaster/api.svc/json/). */

const BASE = "https://ssl.bing.com/webmaster/api.svc/json";

function siteUrl(explicit?: string) {
  const s = explicit || process.env.BING_SITE_URL;
  if (!s) throw new Error('Set BING_SITE_URL (e.g. "https://www.example.com/") or pass siteUrl.');
  return s;
}

/** Converts "/Date(1700000000000-0700)/" to ISO date. */
function fixDates<T>(v: T): T {
  if (typeof v === "string") {
    const m = v.match(/^\/Date\((-?\d+)([+-]\d{4})?\)\/$/);
    return (m ? new Date(Number(m[1])).toISOString().slice(0, 10) : v) as T;
  }
  if (Array.isArray(v)) return v.map(fixDates) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixDates(x)])) as T;
  }
  return v;
}

async function call(method: string, params: Record<string, string>) {
  const key = process.env.BING_WEBMASTER_API_KEY;
  if (!key) throw new Error("Set BING_WEBMASTER_API_KEY to use Bing tools.");
  const qs = new URLSearchParams({ ...params, apikey: key });
  const res = await fetch(`${BASE}/${method}?${qs}`);
  const text = await res.text();
  if (!res.ok) throw new Error(`Bing ${method} HTTP ${res.status}: ${text.slice(0, 300)}`);
  const json = JSON.parse(text) as { d?: unknown };
  return fixDates(json.d);
}

type Stat = { Query?: string; Clicks?: number; Impressions?: number; AvgImpressionPosition?: number; Date?: string };

function aggregate(rows: Stat[], keyName: "Query") {
  const map = new Map<string, { clicks: number; impressions: number; posW: number }>();
  for (const r of rows) {
    const k = String(r[keyName] ?? "");
    const m = map.get(k) ?? { clicks: 0, impressions: 0, posW: 0 };
    m.clicks += r.Clicks ?? 0;
    m.impressions += r.Impressions ?? 0;
    m.posW += (r.AvgImpressionPosition ?? 0) * (r.Impressions ?? 0);
    map.set(k, m);
  }
  return [...map.entries()]
    .map(([k, m]) => ({
      key: k,
      clicks: m.clicks,
      impressions: m.impressions,
      ctrPercent: m.impressions ? Number(((m.clicks / m.impressions) * 100).toFixed(2)) : 0,
      position: m.impressions ? Number((m.posW / m.impressions).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.impressions - a.impressions);
}

export async function bingQueryStats(p: { siteUrl?: string; limit: number }) {
  const rows = (await call("GetQueryStats", { siteUrl: siteUrl(p.siteUrl) })) as Stat[];
  return { source: "Bing Webmaster (last ~6 months, weekly buckets)", queries: aggregate(rows ?? [], "Query").slice(0, p.limit) };
}

export async function bingPageStats(p: { siteUrl?: string; limit: number }) {
  const rows = (await call("GetPageStats", { siteUrl: siteUrl(p.siteUrl) })) as Stat[];
  return { source: "Bing Webmaster (last ~6 months, weekly buckets)", pages: aggregate(rows ?? [], "Query").slice(0, p.limit) };
}

export async function bingBacklinks(p: { siteUrl?: string; page: number }) {
  const data = (await call("GetLinkCounts", { siteUrl: siteUrl(p.siteUrl), page: String(p.page) })) as {
    Links?: Array<{ Url?: string; Count?: number }>;
    TotalPages?: number;
  };
  return {
    source: "Bing Webmaster inbound link counts per target URL",
    totalPages: data?.TotalPages,
    links: (data?.Links ?? []).sort((a, b) => (b.Count ?? 0) - (a.Count ?? 0)),
  };
}

export async function bingCrawlIssues(p: { siteUrl?: string }) {
  const data = await call("GetCrawlIssues", { siteUrl: siteUrl(p.siteUrl) });
  return { source: "Bing Webmaster crawl issues", issues: data };
}
