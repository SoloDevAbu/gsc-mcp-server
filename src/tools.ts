import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import type { GscService } from "./gsc-client.js";
import { querySearchAnalytics, fetchAllRows } from "./lib/analytics.js";
import { fullSiteAudit } from "./lib/audit.js";
import { auditIndexCoverage, coverageReportFromCache, inspectOne } from "./lib/coverage.js";
import { bingBacklinks, bingCrawlIssues, bingPageStats, bingQueryStats } from "./lib/external/bing.js";
import { crawlSite } from "./lib/external/crawl.js";
import { ga4Events, ga4LandingPages } from "./lib/external/ga4.js";
import { indexNowSubmit } from "./lib/external/indexnow.js";
import { runPsi } from "./lib/external/psi.js";
import { historyQuery, snapshot } from "./lib/history.js";
import {
  comparePeriods,
  findCannibalization,
  findDuplicateUrls,
  findLowCtr,
  findStrikingDistance,
  sectionReport,
} from "./lib/opportunities.js";
import { queryReport } from "./lib/query-report.js";
import { getInspections } from "./lib/store.js";
import * as S from "./schemas.js";

function formatOutput(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 1) }] };
}

function formatError(err: unknown) {
  const e = err as { message?: string; errors?: Array<{ message?: string }> };
  const detail = e?.errors?.map((x) => x.message).filter(Boolean).join("; ");
  const message = detail || e?.message || String(err);
  return { isError: true, content: [{ type: "text" as const, text: `Error: ${message}` }] };
}

export function registerTools(server: McpServer, svc: GscService) {
  function tool<T extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: z.ZodObject<T>,
    fn: (args: z.infer<z.ZodObject<T>>) => Promise<unknown>
  ) {
    server.tool(name, description, schema.shape, (async (args: unknown) => {
      try {
        return formatOutput(await fn(schema.parse(args)));
      } catch (err) {
        return formatError(err);
      }
    }) as never);
  }

  // ---------- Core GSC ----------
  tool(
    "gsc_list_sites",
    "List all Search Console properties the service account can access, with permission level.",
    S.EmptySchema,
    async () => ({ sites: await svc.listSites() })
  );

  tool(
    "gsc_search_analytics",
    "Query Search Analytics with full pagination (all rows, not just 5k), fresh data (dataState=all), property totals, anonymized-query share and brand/non-brand split. Group by query, page, country, device, searchAppearance, date or hour.",
    S.SearchAnalyticsSchema,
    async (a) => {
      S.validateAnalyticsArgs(a);
      return querySearchAnalytics(svc, a);
    }
  );

  tool(
    "gsc_find_low_ctr_opportunities",
    "Find top-10 query+page pairs whose CTR is below the expected CTR for their position, ranked by missed clicks. Likely automated searches are left out and listed. Fix with better titles/meta descriptions.",
    S.LowCtrOpportunitiesSchema,
    (a) => findLowCtr(svc, a)
  );

  tool(
    "gsc_find_striking_distance_keywords",
    "Find queries ranking 4-20 mapped to landing pages, with clicks gained at top-3, other queries on the same page, and a per-page summary. Likely automated searches are left out and listed.",
    S.StrikingDistanceSchema,
    (a) => findStrikingDistance(svc, a)
  );

  tool(
    "gsc_inspect_url",
    "Inspect one URL: full index status, Google vs declared canonical, sitemap membership, crawl info, rich results (items + issues), plus derived warnings. Uses 1 of ~2000 daily inspections; result is cached.",
    S.InspectUrlSchema,
    (a) => inspectOne(svc, a.siteUrl, a.inspectionUrl)
  );

  tool(
    "gsc_manage_sitemaps",
    "List sitemaps (with errors, warnings, submitted counts), or submit/delete one. Submit/delete need Full permission.",
    S.SitemapsSchema,
    async (a) => {
      if (a.action === "list") return { sitemaps: await svc.listSitemaps(a.siteUrl) };
      if (!a.feedpath) throw new Error(`feedpath is required for action "${a.action}".`);
      return a.action === "submit" ? svc.submitSitemap(a.siteUrl, a.feedpath) : svc.deleteSitemap(a.siteUrl, a.feedpath);
    }
  );

  // ---------- Index coverage ----------
  tool(
    "gsc_audit_index_coverage",
    "Rebuild the Page Indexing report: inspect every sitemap URL and/or page with impressions (cached, quota-aware, resumable), then report counts and URLs by coverage state, not-indexed URLs, canonical mismatches, rich-result issues, sitemap URLs without impressions, and pages missing from the sitemap.",
    S.CoverageAuditSchema,
    (a) => auditIndexCoverage(svc, a)
  );

  tool(
    "gsc_get_coverage_report",
    "Index coverage report from cached inspections only (no inspection quota used).",
    S.CoverageReportSchema,
    (a) => coverageReportFromCache(svc, a)
  );

  // ---------- Analysis ----------
  tool(
    "gsc_find_duplicate_urls",
    "Find the same page ranking under several URLs (http/https, www/apex, ?query, trailing slash), host split of impressions, and Google-chosen canonical mismatches from cached inspections, with site fixes.",
    S.DuplicateUrlsSchema,
    (a) => findDuplicateUrls(svc, a)
  );

  tool(
    "gsc_compare_periods",
    "Compare two periods by query/page/country/device: totals delta, gainers/losers, position movers, new and lost items.",
    S.ComparePeriodsSchema,
    (a) => {
      S.validateAnalyticsArgs({ dimensions: [a.dimension], searchType: a.searchType, dataState: a.dataState });
      return comparePeriods(svc, a);
    }
  );

  tool(
    "gsc_find_cannibalization",
    "Find queries where multiple pages split impressions; separates URL-variant duplicates from real cannibalization and suggests a primary page.",
    S.CannibalizationSchema,
    (a) => findCannibalization(svc, a)
  );

  tool(
    "gsc_section_report",
    "Roll up performance by site section (first path segment / subdomain, or custom regex groups) and list sections with impressions but zero clicks.",
    S.SectionReportSchema,
    (a) => sectionReport(svc, a)
  );

  tool(
    "gsc_query_report",
    "What people really search for: groups searches by intent (brand, competitor alternatives, launch/directory, glossary, developer-tool research, other) and separates searches that are likely automated (zero clicks where clicks were expected, plus one-device, two-country or steady-volume signals). Totals with and without them, and the signals behind each verdict.",
    S.QueryReportSchema,
    (a) => queryReport(svc, a)
  );

  // ---------- History ----------
  tool(
    "gsc_snapshot",
    "Store daily query x page x date rows and daily totals in local SQLite (first run backfills 16 months, later runs are incremental) so history outlives GSC's 16-month window.",
    S.SnapshotSchema,
    (a) => snapshot(svc, a)
  );

  tool(
    "gsc_history_query",
    "Query stored history (run gsc_snapshot first) grouped by date, week, month, query or page, with optional query/page filters.",
    S.HistoryQuerySchema,
    async (a) => historyQuery(await svc.site(a.siteUrl), a)
  );

  // ---------- Beyond the GSC API ----------
  tool(
    "psi_audit_url",
    "PageSpeed Insights for a URL: performance score, lab metrics, real-user Core Web Vitals (CrUX field data for URL and origin), top opportunities. PSI_API_KEY raises the quota.",
    S.PsiSchema,
    async (a) =>
      a.strategy === "both"
        ? { mobile: await runPsi(a.url, "mobile"), desktop: await runPsi(a.url, "desktop") }
        : runPsi(a.url, a.strategy)
  );

  tool(
    "cwv_audit_top_pages",
    "Run PageSpeed Insights on the top N pages by GSC impressions and rank them by performance.",
    S.CwvTopPagesSchema,
    async (a) => {
      const pages = await fetchAllRows(svc, { siteUrl: a.siteUrl, days: a.days, dimensions: ["page"] });
      const top = pages.rows.sort((x, y) => y.impressions - x.impressions).slice(0, a.topN);
      const results = [];
      for (const r of top) {
        try {
          results.push({ impressions: r.impressions, clicks: r.clicks, ...(await runPsi(r.page!, a.strategy)) });
        } catch (e) {
          results.push({ url: r.page, error: (e as Error).message });
        }
      }
      return {
        strategy: a.strategy,
        results: results.sort(
          (x, y) => ((x as { performanceScore?: number }).performanceScore ?? 999) - ((y as { performanceScore?: number }).performanceScore ?? 999)
        ),
      };
    }
  );

  tool(
    "site_crawl_audit",
    "Crawl sitemap pages: internal link graph (orphans, weak pages, links to http/apex variants), status codes, redirects, noindex, canonicals, titles, meta descriptions, H1s, thin content, JSON-LD types.",
    S.CrawlSchema,
    (a) => crawlSite(svc, a)
  );

  tool(
    "gsc_full_site_audit",
    "One-shot audit: totals, anonymized share, brand split, trend, index coverage (cached), duplicates, CTR gaps, striking distance, cannibalization, sections, plus GA4/crawl/CWV when enabled, merged into one prioritized action list.",
    S.FullAuditSchema,
    (a) => fullSiteAudit(svc, a)
  );

  if (process.env.GA4_PROPERTY_ID) {
    tool(
      "ga4_landing_pages",
      "GA4 landing pages (sessions, engagement, key events/conversions), organic by default, joined with GSC clicks/impressions by path.",
      S.Ga4Schema,
      (a) => ga4LandingPages(svc, a)
    );
    tool(
      "ga4_events",
      "GA4 people and event counts per event name; pass `events` for an ordered list with zero for missing ones. Independent counts, not an ordered funnel.",
      S.Ga4EventsSchema,
      (a) => ga4Events(svc, a)
    );
  }

  if (process.env.BING_WEBMASTER_API_KEY) {
    tool("bing_query_stats", "Bing search queries: clicks, impressions, CTR, position.", S.BingSchema, (a) => bingQueryStats(a));
    tool("bing_page_stats", "Bing per-page clicks and impressions.", S.BingSchema, (a) => bingPageStats(a));
    tool("bing_backlinks", "Bing inbound link counts per URL (backlinks).", S.BingBacklinksSchema, (a) => bingBacklinks(a));
    tool("bing_crawl_issues", "Bing crawl issues for the site.", S.BingSchema, (a) => bingCrawlIssues(a));
  }

  if (process.env.INDEXNOW_KEY) {
    tool(
      "indexnow_submit",
      "Submit URLs to IndexNow (Bing, Yandex, etc.; not Google). fromCoverage=true submits cached not-indexed URLs.",
      S.IndexNowSchema,
      async (a) => {
        let urls = a.urls ?? [];
        if (a.fromCoverage) {
          const site = await svc.site(a.siteUrl);
          urls = [...urls, ...getInspections(site).filter((i) => i.verdict && i.verdict !== "PASS").map((i) => i.url)];
        }
        return indexNowSubmit([...new Set(urls)]);
      }
    );
  }
}
