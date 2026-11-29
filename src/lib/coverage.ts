import type { GscService } from "../gsc-client.js";
import { fetchAllRows } from "./analytics.js";
import { MappedInspection, RateLimiter, mapConcurrent, mapInspection } from "./inspection.js";
import { readSitemaps } from "./sitemap.js";
import {
  bumpQuota,
  dailyInspectionLimit,
  getInspections,
  quotaUsed,
  saveInspection,
  saveInspectionError,
} from "./store.js";

const limiter = new RateLimiter(Number(process.env.GSC_INSPECTION_PER_MINUTE || 550));

export async function inspectOne(svc: GscService, siteUrl: string | undefined, url: string): Promise<MappedInspection> {
  const site = await svc.site(siteUrl);
  await limiter.wait();
  const raw = await svc.rawInspect(site, url);
  bumpQuota(site);
  const mapped = mapInspection(url, raw);
  saveInspection(site, mapped);
  return mapped;
}

async function sitemapUrlList(svc: GscService, site: string, explicit?: string[]) {
  const sources = explicit?.length
    ? explicit
    : (await svc.listSitemaps(site)).map((s) => s.path).filter((p): p is string => !!p);
  return readSitemaps(sources);
}

async function pagesWithImpressions(svc: GscService, site: string, days: number) {
  const res = await fetchAllRows(svc, { siteUrl: site, days, dimensions: ["page"] });
  return new Map(res.rows.map((r) => [r.page ?? "", r]));
}

export async function auditIndexCoverage(
  svc: GscService,
  p: {
    siteUrl?: string;
    source: "sitemap" | "analytics" | "both";
    sitemapUrls?: string[];
    urls?: string[];
    maxUrls: number;
    staleAfterDays: number;
    concurrency: number;
    analyticsDays: number;
    listLimit: number;
  }
) {
  const site = await svc.site(p.siteUrl);
  const sm = p.source !== "analytics" ? await sitemapUrlList(svc, site, p.sitemapUrls) : null;
  const pages = await pagesWithImpressions(svc, site, p.analyticsDays);

  const targets = new Set<string>(p.urls ?? []);
  if (!p.urls?.length) {
    for (const u of sm?.urls ?? []) targets.add(u.loc);
    if (p.source !== "sitemap") for (const u of pages.keys()) targets.add(u);
  }

  const cached = new Map(getInspections(site).map((i) => [i.url, i]));
  const staleBefore = Date.now() - p.staleAfterDays * 86400000;
  const due = [...targets]
    .filter((u) => {
      const c = cached.get(u);
      return !c || Date.parse(c.inspected_at) < staleBefore || !!c.error;
    })
    // never-inspected first, then oldest; within those, most impressions first
    .sort((a, b) => {
      const ca = cached.get(a);
      const cb = cached.get(b);
      if (!!ca !== !!cb) return ca ? 1 : -1;
      if (ca && cb) return Date.parse(ca.inspected_at) - Date.parse(cb.inspected_at);
      return (pages.get(b)?.impressions ?? 0) - (pages.get(a)?.impressions ?? 0);
    });

  const remaining = Math.max(0, dailyInspectionLimit() - quotaUsed(site));
  const batch = due.slice(0, Math.min(p.maxUrls, remaining));
  const errors: Array<{ url: string; error: string }> = [];

  await mapConcurrent(batch, p.concurrency, async (url) => {
    try {
      await inspectOne(svc, site, url);
    } catch (e) {
      const msg = (e as Error).message;
      saveInspectionError(site, url, msg);
      errors.push({ url, error: msg });
    }
  });

  const report = buildCoverageReport(site, {
    targets: [...targets],
    sitemapUrls: sm ? new Set(sm.urls.map((u) => u.loc)) : undefined,
    pages,
    listLimit: p.listLimit,
  });

  return {
    run: {
      targets: targets.size,
      dueForInspection: due.length,
      inspectedThisRun: batch.length - errors.length,
      errors: errors.slice(0, 20),
      errorCount: errors.length,
      leftForNextRun: due.length - batch.length,
      quota: { usedToday: quotaUsed(site), dailyLimit: dailyInspectionLimit() },
      sitemaps: sm ? { read: sm.sitemapsRead, urls: sm.urls.length, errors: sm.errors } : undefined,
      hint:
        due.length > batch.length
          ? "Not every URL was inspected yet (maxUrls or daily quota). Run again (tomorrow if quota is used up); cached results are kept."
          : undefined,
    },
    ...report,
  };
}

export function buildCoverageReport(
  site: string,
  opts: {
    targets?: string[];
    sitemapUrls?: Set<string>;
    pages?: Map<string, { impressions: number; clicks: number }>;
    listLimit: number;
  }
) {
  const all = getInspections(site);
  const targetSet = opts.targets ? new Set(opts.targets) : null;
  const rows = targetSet ? all.filter((i) => targetSet.has(i.url)) : all;
  const ok = rows.filter((i) => !i.error);

  const byState: Record<string, string[]> = {};
  for (const i of ok) {
    const s = i.coverage_state ?? "Unknown";
    (byState[s] ??= []).push(i.url);
  }
  const byVerdict: Record<string, number> = {};
  for (const i of ok) byVerdict[i.verdict ?? "UNKNOWN"] = (byVerdict[i.verdict ?? "UNKNOWN"] ?? 0) + 1;

  const warnings: Record<string, Array<{ url: string; detail: string }>> = {};
  for (const i of ok) {
    for (const w of JSON.parse(i.warnings ?? "[]") as Array<{ code: string; detail: string }>) {
      (warnings[w.code] ??= []).push({ url: i.url, detail: w.detail });
    }
  }
  const imp = (u: string) => opts.pages?.get(u)?.impressions ?? 0;
  for (const code of Object.keys(warnings)) warnings[code].sort((a, b) => imp(b.url) - imp(a.url));

  const notIndexed = ok
    .filter((i) => i.verdict && i.verdict !== "PASS")
    .map((i) => ({ url: i.url, coverageState: i.coverage_state, lastCrawl: i.last_crawl, impressions: imp(i.url) }));

  const sitemapWithoutImpressions =
    opts.sitemapUrls && opts.pages ? [...opts.sitemapUrls].filter((u) => !opts.pages!.has(u)) : undefined;
  const impressionsNotInSitemap =
    opts.sitemapUrls && opts.pages
      ? [...opts.pages.entries()]
          .filter(([u]) => !opts.sitemapUrls!.has(u))
          .map(([url, r]) => ({ url, impressions: r.impressions, clicks: r.clicks }))
          .sort((a, b) => b.impressions - a.impressions)
      : undefined;

  const lim = <T>(a: T[]) => a.slice(0, opts.listLimit);
  return {
    siteUrl: site,
    summary: {
      urlsInScope: targetSet ? targetSet.size : rows.length,
      inspected: ok.length,
      notYetInspected: targetSet ? targetSet.size - rows.length : 0,
      inspectionErrors: rows.length - ok.length,
      byVerdict,
      byCoverageState: Object.fromEntries(
        Object.entries(byState)
          .map(([k, v]) => [k, v.length] as const)
          .sort((a, b) => b[1] - a[1])
      ),
      warningCounts: Object.fromEntries(Object.entries(warnings).map(([k, v]) => [k, v.length])),
      sitemapUrlsWithoutImpressions: sitemapWithoutImpressions?.length,
      pagesWithImpressionsNotInSitemap: impressionsNotInSitemap?.length,
      oldestInspection: ok.map((i) => i.inspected_at).sort()[0],
    },
    notIndexed: lim(notIndexed.sort((a, b) => b.impressions - a.impressions)),
    urlsByCoverageState: Object.fromEntries(Object.entries(byState).map(([k, v]) => [k, lim(v)])),
    warnings: Object.fromEntries(Object.entries(warnings).map(([k, v]) => [k, lim(v)])),
    sitemapUrlsWithoutImpressions: sitemapWithoutImpressions ? lim(sitemapWithoutImpressions) : undefined,
    pagesWithImpressionsNotInSitemap: impressionsNotInSitemap ? lim(impressionsNotInSitemap) : undefined,
  };
}

export async function coverageReportFromCache(
  svc: GscService,
  p: { siteUrl?: string; withAnalytics: boolean; analyticsDays: number; listLimit: number }
) {
  const site = await svc.site(p.siteUrl);
  let pages: Map<string, { impressions: number; clicks: number }> | undefined;
  let sitemapUrls: Set<string> | undefined;
  if (p.withAnalytics) {
    pages = await pagesWithImpressions(svc, site, p.analyticsDays);
    const sm = await sitemapUrlList(svc, site);
    sitemapUrls = new Set(sm.urls.map((u) => u.loc));
  }
  const report = buildCoverageReport(site, {
    targets: sitemapUrls ? [...new Set([...sitemapUrls, ...(pages?.keys() ?? [])])] : undefined,
    sitemapUrls,
    pages,
    listLimit: p.listLimit,
  });
  return { ...report, quota: { usedToday: quotaUsed(site), dailyLimit: dailyInspectionLimit() } };
}
