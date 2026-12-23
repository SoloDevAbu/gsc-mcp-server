import type { GscService } from "../gsc-client.js";
import { fetchAllRows, fetchTotals, round, splitBrand, defaultBrandRegex, sumRows } from "./analytics.js";
import { coverageReportFromCache } from "./coverage.js";
import { crawlSite } from "./external/crawl.js";
import { ga4LandingPages } from "./external/ga4.js";
import { runPsi } from "./external/psi.js";
import {
  comparePeriods,
  findCannibalization,
  findDuplicateUrls,
  findLowCtr,
  findStrikingDistance,
  sectionReport,
} from "./opportunities.js";
import { describeLeftOut, findLikelyAutomated } from "./query-report.js";

type Severity = "critical" | "high" | "medium" | "low";
interface Action {
  severity: Severity;
  area: string;
  finding: string;
  fix: string;
}

async function safe<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
}
const ok = <T>(v: T | { error: string }): v is T => !(v && typeof v === "object" && "error" in v);

function leftOutText({ likelyAutomatedLeftOut: l }: { likelyAutomatedLeftOut?: ReturnType<typeof describeLeftOut> }) {
  if (!l) return "";
  if (!l.checked) return " (not checked for automated searches: the lookup failed)";
  const parts = [
    ...(l.count ? [`${l.count} likely automated searches left out`] : []),
    ...(l.allJudged ? [] : ["some searches could not be judged for automation"]),
  ];
  return parts.length ? ` (${parts.join("; ")})` : "";
}

/** Runs every analysis and returns one prioritized action list. */
export async function fullSiteAudit(
  svc: GscService,
  p: {
    siteUrl?: string;
    days: number;
    includeCrawl: boolean;
    includeCwv: boolean;
    listLimit: number;
    excludeLikelyAutomated?: boolean;
  }
) {
  const site = await svc.site(p.siteUrl);
  const L = p.listLimit;
  const base = { siteUrl: site, days: p.days };

  // One lookup, shared by the reports below.
  const queryRows = fetchAllRows(svc, { ...base, dimensions: ["query"] });
  const exclude = p.excludeLikelyAutomated !== false;
  const automatedSearches = exclude ? queryRows.then((r) => findLikelyAutomated(svc, base, r)) : undefined;
  const leaveOut = { excludeLikelyAutomated: exclude, automated: automatedSearches };

  const [overviewRows, automated, totals, compare, coverage, dupes, lowCtr, striking, cannibal, sections] = await Promise.all([
    queryRows,
    automatedSearches,
    fetchTotals(svc, { ...base, dimensions: [] }),
    safe(() => comparePeriods(svc, { siteUrl: site, dimension: "page", days: p.days, minImpressions: 10, limit: L })),
    safe(() => coverageReportFromCache(svc, { siteUrl: site, withAnalytics: true, analyticsDays: 90, listLimit: L })),
    safe(() => findDuplicateUrls(svc, { siteUrl: site, days: 90, limit: L })),
    safe(() => findLowCtr(svc, { ...base, ...leaveOut, minImpressions: 20, maxPosition: 10, limit: L })),
    safe(() =>
      findStrikingDistance(svc, {
        ...base,
        ...leaveOut,
        minPosition: 4,
        maxPosition: 20,
        minImpressions: 10,
        excludeBrand: true,
        limit: L,
      })
    ),
    safe(() => findCannibalization(svc, { siteUrl: site, days: 90, minQueryImpressions: 20, minShare: 0.1, excludeBrand: true, limit: L })),
    safe(() => sectionReport(svc, { siteUrl: site, days: 90, limit: 30 })),
  ]);

  const ga4 = process.env.GA4_PROPERTY_ID
    ? await safe(() => ga4LandingPages(svc, { siteUrl: site, days: p.days, organicOnly: true, limit: L }))
    : undefined;
  const crawl = p.includeCrawl
    ? await safe(() => crawlSite(svc, { siteUrl: site, maxPages: 500, concurrency: 2, listLimit: L }))
    : undefined;

  let cwv: unknown;
  if (p.includeCwv) {
    const pages = await fetchAllRows(svc, { ...base, dimensions: ["page"], maxRows: 50 });
    const top = pages.rows.sort((a, b) => b.impressions - a.impressions).slice(0, 5);
    cwv = [];
    for (const r of top) (cwv as unknown[]).push(await safe(() => runPsi(r.page!, "mobile")));
  }

  // ---- Prioritized actions ----
  const actions: Action[] = [];
  const rowSums = sumRows(overviewRows.rows);
  const anonShare = totals.impressions ? round(1 - rowSums.impressions / totals.impressions, 3) : 0;

  if (ok(coverage)) {
    const s = coverage.summary;
    if (s.inspected === 0) {
      actions.push({
        severity: "critical",
        area: "indexing",
        finding: "No URL inspection data cached, so index coverage is unknown.",
        fix: "Run gsc_audit_index_coverage (repeat daily until all URLs are inspected).",
      });
    } else {
      const notIdx = (s.byVerdict.NEUTRAL ?? 0) + (s.byVerdict.FAIL ?? 0) + (s.byVerdict.PARTIAL ?? 0);
      if (notIdx) {
        actions.push({
          severity: "critical",
          area: "indexing",
          finding: `${notIdx} of ${s.inspected} inspected URLs are not indexed (${Object.entries(s.byCoverageState)
            .filter(([k]) => !/indexed$/i.test(k) || /not indexed/i.test(k))
            .map(([k, v]) => `${k}: ${v}`)
            .join("; ")}).`,
          fix: "Improve internal links to these pages, enrich thin content, keep them in the sitemap with accurate lastmod, and submit them via IndexNow for Bing.",
        });
      }
      if (s.notYetInspected > 0) {
        actions.push({
          severity: "medium",
          area: "indexing",
          finding: `${s.notYetInspected} URLs not inspected yet.`,
          fix: "Run gsc_audit_index_coverage again (quota resets daily).",
        });
      }
      const cm = s.warningCounts.CANONICAL_MISMATCH ?? 0;
      if (cm) {
        actions.push({
          severity: "critical",
          area: "canonicals",
          finding: `${cm} URLs where Google chose a different canonical than declared.`,
          fix: "301 the non-preferred variants (http->https, apex->www), make canonicals absolute https://www URLs, and fix internal links that point to variants.",
        });
      }
      const ri = (s.warningCounts.UNNAMED_RICH_ITEM ?? 0) + (s.warningCounts.RICH_RESULT_ISSUES ?? 0);
      if (ri) {
        actions.push({
          severity: "medium",
          area: "structured data",
          finding: `${ri} structured-data problems (e.g. BreadcrumbList items without "name").`,
          fix: 'Add "name" (and "item") to every ListItem in BreadcrumbList JSON-LD; fix the listed rich-result issues.',
        });
      }
      if (s.pagesWithImpressionsNotInSitemap) {
        actions.push({
          severity: "medium",
          area: "sitemap",
          finding: `${s.pagesWithImpressionsNotInSitemap} URLs get impressions but aren't in the sitemap (often URL variants or ?query pages).`,
          fix: "Add the real pages to the sitemap; redirect or canonicalize the variants.",
        });
      }
    }
  }

  if (ok(dupes)) {
    for (const [issue, count] of Object.entries(dupes.nonPreferredUrlCounts)) {
      actions.push({
        severity: issue === "http" || issue === "apex" ? "critical" : "high",
        area: "duplicate URLs",
        finding: `${count} URLs with impressions use a non-preferred variant (${issue}).`,
        fix: dupes.siteFixes.find((f) => f.toLowerCase().includes(issue === "query" ? "canonical" : issue)) ?? "Consolidate variants.",
      });
    }
  }

  if (ok(lowCtr) && lowCtr.count) {
    actions.push({
      severity: "high",
      area: "CTR",
      finding: `${lowCtr.count} query/page pairs ranking top-10 get ~${lowCtr.totalMissedClicks} fewer clicks than expected${leftOutText(lowCtr)}.`,
      fix: "Rewrite titles/meta descriptions for the listed pages (see lowCtr.opportunities).",
    });
  }
  if (ok(striking) && striking.count) {
    actions.push({
      severity: "high",
      area: "rankings",
      finding: `${striking.count} non-brand queries rank 4-20${leftOutText(striking)}; top pages: ${striking.pageSummary
        .slice(0, 3)
        .map((x) => x.page)
        .join(", ")}.`,
      fix: "Add sections/FAQ for those queries on the mapped pages and internal links with descriptive anchors.",
    });
  }
  if (ok(cannibal) && cannibal.count) {
    actions.push({
      severity: "medium",
      area: "cannibalization",
      finding: `${cannibal.count} queries split across multiple pages.`,
      fix: "Pick one primary page per query; merge/differentiate the others.",
    });
  }
  if (ok(sections) && sections.zeroClickSections.length) {
    actions.push({
      severity: "high",
      area: "sections",
      finding: `Sections with impressions but 0 clicks: ${sections.zeroClickSections
        .slice(0, 6)
        .map((s) => `${s.section} (${s.impressions} impr, pos ${s.position})`)
        .join(", ")}.`,
      fix: "Review templates of these sections: titles, snippets, intent match and ranking depth.",
    });
  }
  if (anonShare > 0.2) {
    actions.push({
      severity: "low",
      area: "data",
      finding: `${Math.round(anonShare * 100)}% of impressions come from anonymized queries not visible per-query.`,
      fix: "Use page-level reports (sections, compare by page) to cover hidden demand.",
    });
  }
  if (ok(compare) && (compare.totalsDelta.clicks.pct ?? 0) < -20) {
    actions.push({
      severity: "high",
      area: "trend",
      finding: `Clicks down ${compare.totalsDelta.clicks.pct}% vs previous ${p.days} days.`,
      fix: "Check compare.topClickLosers and positionDecliners.",
    });
  }
  if (crawl && ok(crawl)) {
    const c = crawl.counts;
    const push = (n: number, severity: Severity, area: string, finding: string, fix: string) =>
      n && actions.push({ severity, area, finding: `${n} ${finding}`, fix });
    push(c.httpErrors, "critical", "crawl", "sitemap URLs return errors.", "Fix or remove them from the sitemap.");
    push(c.noindex, "critical", "crawl", "sitemap URLs are noindex.", "Remove noindex or drop them from the sitemap.");
    push(c.internalLinksToNonPreferredVariants, "high", "internal links", "internal links point to http/apex variants.", "Update links to the https://www URLs.");
    push(c.orphanPages, "high", "internal links", "sitemap pages have no internal links from crawled pages.", "Link them from hubs/category pages.");
    push(c.canonicalNotPreferredOrigin, "critical", "canonicals", "pages declare canonicals on http/apex.", "Make canonicals absolute https://www URLs.");
    push(c.missingMetaDescription, "medium", "on-page", "pages lack a meta description.", "Add unique descriptions.");
    push(c.duplicateTitles, "medium", "on-page", "titles are duplicated across pages.", "Make titles unique.");
    push(c.thinContent, "medium", "content", "pages have under 300 words.", "Expand or consolidate thin pages.");
  }

  const order: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  actions.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    siteUrl: site,
    period: { startDate: overviewRows.startDate, endDate: overviewRows.endDate },
    permissionLevel: await svc.permissionLevel(site),
    overview: {
      totals,
      anonymizedImpressionShare: anonShare,
      likelyAutomatedLeftOut: automated && describeLeftOut(automated),
      brandSplit: splitBrand(overviewRows.rows, defaultBrandRegex(site)),
      vsPrevious: ok(compare) ? compare.totalsDelta : compare,
    },
    actions,
    details: {
      coverage: ok(coverage) ? coverage.summary : coverage,
      duplicates: ok(dupes)
        ? { hostSplit: dupes.hostSplit, clusters: dupes.clusters, canonicalMismatches: dupes.canonicalMismatches }
        : dupes,
      lowCtr: ok(lowCtr) ? lowCtr.opportunities : lowCtr,
      striking: ok(striking) ? { pageSummary: striking.pageSummary, top: striking.opportunities } : striking,
      cannibalization: ok(cannibal) ? cannibal.clusters : cannibal,
      sections: ok(sections) ? sections.sections.map(({ topPages, ...s }) => s) : sections,
      topMovers: ok(compare)
        ? { gainers: compare.topGainersByImpressions, losers: compare.topLosersByImpressions }
        : undefined,
      ga4: ga4 && ok(ga4) ? { totals: ga4.totals, convertingPages: ga4.convertingPages } : ga4,
      crawl: crawl && ok(crawl) ? crawl.counts : crawl,
      cwv,
    },
    notAvailableViaApi: [
      "Manual actions & security issues: check GSC UI -> Security & Manual Actions.",
      "Crawl stats: GSC UI -> Settings -> Crawl stats, or server logs filtered for Googlebot.",
      "AI Overviews / AI Mode traffic is merged into web search and can't be separated.",
      "Google backlinks (Links report): use bing_backlinks or a third-party tool.",
    ],
  };
}
