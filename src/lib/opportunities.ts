import type { GscService } from "../gsc-client.js";
import {
  AnalyticsRow,
  DataState,
  Dimension,
  defaultBrandRegex,
  fetchAllRows,
  fetchTotals,
  round,
  sumRows,
} from "./analytics.js";
import { addDays, daysAgo } from "./dates.js";
import { expectedCtrPercent } from "./ctr-curve.js";
import { AutomationLookup, describeLeftOut, findLikelyAutomated } from "./query-report.js";
import { getInspections } from "./store.js";
import { VARIANT_FIX, VariantIssue, normalizeKey, originOf, preferredOrigin, variantIssues } from "./urls.js";

interface Base {
  siteUrl?: string;
  days: number;
  searchType?: string;
  dataState?: DataState;
}

function brandFilter(site: string, rows: AnalyticsRow[], excludeBrand?: boolean, brandRegex?: string) {
  if (!excludeBrand) return rows;
  const re = brandRegex ? new RegExp(brandRegex, "i") : defaultBrandRegex(site);
  return rows.filter((r) => !re.test(r.query ?? ""));
}

async function queryPageRows(svc: GscService, p: Base) {
  return fetchAllRows(svc, {
    siteUrl: p.siteUrl,
    days: p.days,
    dimensions: ["query", "page"],
    searchType: p.searchType,
    dataState: p.dataState,
  });
}

interface ExcludeAutomated {
  /** Leave out likely automated searches (default true). Only web search can be judged. */
  excludeLikelyAutomated?: boolean;
  /** Already found for the same site, days and dataState (the full audit shares one lookup). */
  automated?: Promise<AutomationLookup>;
}

/** Query+page rows plus the likely automated searches to leave out. */
async function rowsAndAutomated(svc: GscService, p: Base & ExcludeAutomated) {
  const judge = p.excludeLikelyAutomated !== false && (p.searchType ?? "web") === "web";
  await svc.site(p.siteUrl);
  const scope = { siteUrl: p.siteUrl, days: p.days, dataState: p.dataState };
  const [data, lookup] = await Promise.all([
    queryPageRows(svc, p),
    judge ? (p.automated ?? findLikelyAutomated(svc, scope)) : undefined,
  ]);
  const names = new Set(lookup?.searches.map((a) => a.query));
  return {
    data,
    isAutomated: (r: AnalyticsRow) => names.has(r.query ?? ""),
    /** Describes the automated searches among rows that would otherwise be in the report. */
    leftOut: (rows: AnalyticsRow[]) => {
      if (!lookup) return undefined;
      const hit = new Set(rows.map((r) => r.query));
      return describeLeftOut(lookup, lookup.searches.filter((a) => hit.has(a.query)));
    },
  };
}

// ---------- Low CTR (position-aware) ----------
export async function findLowCtr(
  svc: GscService,
  p: Base & ExcludeAutomated & {
    minImpressions: number;
    maxPosition: number;
    maxCtrPercent?: number;
    excludeBrand?: boolean;
    brandRegex?: string;
    limit: number;
  }
) {
  const { data, isAutomated, leftOut } = await rowsAndAutomated(svc, p);
  const candidates = brandFilter(data.siteUrl, data.rows, p.excludeBrand, p.brandRegex)
    .filter((r) => r.impressions >= p.minImpressions && r.position <= p.maxPosition)
    .map((r) => {
      const expected = expectedCtrPercent(r.position);
      const missedClicks = Math.max(0, Math.round((r.impressions * (expected - r.ctrPercent)) / 100));
      return {
        ...r,
        expectedCtrPercent: round(expected),
        ctrGapPercent: round(expected - r.ctrPercent),
        missedClicks,
      };
    })
    .filter((r) => (p.maxCtrPercent !== undefined ? r.ctrPercent <= p.maxCtrPercent : r.ctrGapPercent > 0));
  const rows = candidates
    .filter((r) => !isAutomated(r))
    .sort((a, b) => b.missedClicks - a.missedClicks || b.impressions - a.impressions)
    .slice(0, p.limit)
    .map((r) => ({
      ...r,
      recommendedAction:
        "Ranking is fine, the snippet underperforms: rewrite <title> and meta description to match the query intent, add the query's key terms, and check rich-result eligibility.",
    }));

  return {
    siteUrl: data.siteUrl,
    dateRange: { startDate: data.startDate, endDate: data.endDate },
    criteria: {
      minImpressions: p.minImpressions,
      maxPosition: p.maxPosition,
      mode: p.maxCtrPercent !== undefined ? `flat CTR <= ${p.maxCtrPercent}%` : "below expected CTR for position",
    },
    count: rows.length,
    totalMissedClicks: rows.reduce((a, r) => a + r.missedClicks, 0),
    likelyAutomatedLeftOut: leftOut(candidates.filter(isAutomated)),
    opportunities: rows,
  };
}

// ---------- Striking distance ----------
export async function findStrikingDistance(
  svc: GscService,
  p: Base & ExcludeAutomated & {
    minPosition: number;
    maxPosition: number;
    minImpressions: number;
    excludeBrand?: boolean;
    brandRegex?: string;
    limit: number;
  }
) {
  const { data, isAutomated, leftOut } = await rowsAndAutomated(svc, p);
  const inRange = (r: AnalyticsRow) =>
    r.position >= p.minPosition && r.position <= p.maxPosition && r.impressions >= p.minImpressions;
  const matching = brandFilter(data.siteUrl, data.rows, p.excludeBrand, p.brandRegex);
  const all = matching.filter((r) => !isAutomated(r));
  const byPage = new Map<string, AnalyticsRow[]>();
  for (const r of matching) {
    const list = byPage.get(r.page ?? "") ?? [];
    list.push(r);
    byPage.set(r.page ?? "", list);
  }

  const top3Ctr = expectedCtrPercent(3);
  const striking = all.filter(inRange).sort((a, b) => b.impressions - a.impressions);

  const opportunities = striking.slice(0, p.limit).map((r) => ({
    ...r,
    potentialClicksAtTop3: Math.max(0, Math.round((r.impressions * top3Ctr) / 100) - r.clicks),
    otherQueriesForPage: (byPage.get(r.page ?? "") ?? [])
      .filter((o) => o.query !== r.query)
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, 5)
      .map((o) => ({ query: o.query, impressions: o.impressions, position: o.position, ...(isAutomated(o) && { likelyAutomated: true }) })),
    recommendedAction:
      "Add a dedicated H2/H3 section for this query, deepen entity coverage, add FAQ JSON-LD, and add internal links with descriptive anchors from related pages.",
  }));

  const pageSummary = [...new Set(striking.map((r) => r.page ?? ""))]
    .map((page) => {
      const qs = striking.filter((r) => r.page === page);
      return {
        page,
        strikingQueries: qs.length,
        strikingImpressions: qs.reduce((a, r) => a + r.impressions, 0),
        potentialClicksAtTop3: qs.reduce(
          (a, r) => a + Math.max(0, Math.round((r.impressions * top3Ctr) / 100) - r.clicks),
          0
        ),
      };
    })
    .sort((a, b) => b.strikingImpressions - a.strikingImpressions)
    .slice(0, 20);

  return {
    siteUrl: data.siteUrl,
    dateRange: { startDate: data.startDate, endDate: data.endDate },
    criteria: { positionRange: `${p.minPosition} - ${p.maxPosition}`, minImpressions: p.minImpressions },
    count: opportunities.length,
    likelyAutomatedLeftOut: leftOut(matching.filter((r) => isAutomated(r) && inRange(r))),
    pageSummary,
    opportunities,
  };
}

// ---------- Duplicate URLs / canonical mismatches ----------
export async function findDuplicateUrls(svc: GscService, p: Base & { limit: number }) {
  const data = await fetchAllRows(svc, {
    siteUrl: p.siteUrl,
    days: p.days,
    dimensions: ["page"],
    searchType: p.searchType,
    dataState: p.dataState,
  });
  const pages = data.rows;
  const pref = preferredOrigin(pages);

  // Host / variant split
  const hostSplit = new Map<string, { pages: number; clicks: number; impressions: number }>();
  for (const r of pages) {
    const key = originOf(r.page ?? "") + (r.page?.includes("?") ? " (with ?query)" : "");
    const h = hostSplit.get(key) ?? { pages: 0, clicks: 0, impressions: 0 };
    h.pages++;
    h.clicks += r.clicks;
    h.impressions += r.impressions;
    hostSplit.set(key, h);
  }

  // Clusters of the same page under several URLs
  const groups = new Map<string, AnalyticsRow[]>();
  for (const r of pages) {
    const k = normalizeKey(r.page ?? "");
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const clusters = [...groups.entries()]
    .filter(([, v]) => v.length > 1)
    .map(([key, v]) => {
      const variants = v
        .map((r) => ({
          url: r.page,
          clicks: r.clicks,
          impressions: r.impressions,
          position: r.position,
          issues: variantIssues(r.page ?? "", pref),
        }))
        .sort((a, b) => b.impressions - a.impressions);
      const issues = [...new Set(variants.flatMap((x) => x.issues))] as VariantIssue[];
      return {
        key,
        totalImpressions: variants.reduce((a, x) => a + x.impressions, 0),
        rankingVariant: variants[0].url,
        rankingVariantIsPreferred: variants[0].issues.length === 0,
        variants,
        fixes: issues.map((i) => VARIANT_FIX[i]),
      };
    })
    .sort((a, b) => b.totalImpressions - a.totalImpressions);

  // Single non-preferred URLs (no preferred twin with impressions)
  const nonPreferred = pages
    .map((r) => ({ url: r.page, impressions: r.impressions, clicks: r.clicks, issues: variantIssues(r.page ?? "", pref) }))
    .filter((r) => r.issues.length > 0)
    .sort((a, b) => b.impressions - a.impressions);

  const site = data.siteUrl;
  const canonicalMismatches = getInspections(site)
    .filter((i) => i.google_canonical && i.user_canonical && i.google_canonical !== i.user_canonical)
    .map((i) => ({
      url: i.url,
      googleCanonical: i.google_canonical,
      userCanonical: i.user_canonical,
      inspectedAt: i.inspected_at,
    }));

  const issueCounts: Record<string, number> = {};
  for (const r of nonPreferred) for (const i of r.issues) issueCounts[i] = (issueCounts[i] ?? 0) + 1;

  return {
    siteUrl: site,
    dateRange: { startDate: data.startDate, endDate: data.endDate },
    preferredOrigin: pref,
    hostSplit: Object.fromEntries([...hostSplit.entries()].sort((a, b) => b[1].impressions - a[1].impressions)),
    nonPreferredUrlCounts: issueCounts,
    siteFixes: Object.keys(issueCounts).map((i) => VARIANT_FIX[i as VariantIssue]),
    clusterCount: clusters.length,
    clusters: clusters.slice(0, p.limit),
    nonPreferredUrls: nonPreferred.slice(0, p.limit),
    canonicalMismatches,
    note: canonicalMismatches.length
      ? undefined
      : "Run gsc_audit_index_coverage to also detect Google-chosen canonical mismatches.",
  };
}

// ---------- Period comparison ----------
export async function comparePeriods(
  svc: GscService,
  p: {
    siteUrl?: string;
    dimension: Dimension;
    days: number;
    currentStart?: string;
    currentEnd?: string;
    previousStart?: string;
    previousEnd?: string;
    searchType?: string;
    dataState?: DataState;
    minImpressions: number;
    limit: number;
  }
) {
  const curEnd = p.currentEnd ?? daysAgo(1);
  const curStart = p.currentStart ?? addDays(curEnd, -(p.days - 1));
  const span = Math.round((Date.parse(curEnd) - Date.parse(curStart)) / 86400000) + 1;
  const prevEnd = p.previousEnd ?? addDays(curStart, -1);
  const prevStart = p.previousStart ?? addDays(prevEnd, -(span - 1));

  const common = { siteUrl: p.siteUrl, dimensions: [p.dimension], searchType: p.searchType, dataState: p.dataState };
  const [cur, prev, curTot, prevTot] = await Promise.all([
    fetchAllRows(svc, { ...common, startDate: curStart, endDate: curEnd }),
    fetchAllRows(svc, { ...common, startDate: prevStart, endDate: prevEnd }),
    fetchTotals(svc, { ...common, dimensions: [], startDate: curStart, endDate: curEnd }),
    fetchTotals(svc, { ...common, dimensions: [], startDate: prevStart, endDate: prevEnd }),
  ]);

  const key = (r: AnalyticsRow) => String(r[p.dimension as keyof AnalyticsRow] ?? "");
  const prevMap = new Map(prev.rows.map((r) => [key(r), r]));
  const curMap = new Map(cur.rows.map((r) => [key(r), r]));
  const keys = new Set([...prevMap.keys(), ...curMap.keys()]);
  const zero = { clicks: 0, impressions: 0, ctrPercent: 0, position: 0 };

  const diffs = [...keys].map((k) => {
    const c = curMap.get(k) ?? zero;
    const o = prevMap.get(k) ?? zero;
    return {
      [p.dimension]: k,
      current: { clicks: c.clicks, impressions: c.impressions, ctrPercent: c.ctrPercent, position: c.position },
      previous: { clicks: o.clicks, impressions: o.impressions, ctrPercent: o.ctrPercent, position: o.position },
      deltaClicks: c.clicks - o.clicks,
      deltaImpressions: c.impressions - o.impressions,
      deltaPosition: c.position && o.position ? round(c.position - o.position, 1) : null,
      isNew: !prevMap.has(k),
      isLost: !curMap.has(k),
    };
  });

  const significant = diffs.filter(
    (d) => Math.max(d.current.impressions, d.previous.impressions) >= p.minImpressions
  );
  const top = <T>(arr: T[], f: (x: T) => number) => [...arr].sort((a, b) => f(b) - f(a)).slice(0, p.limit);
  const delta = (a: number, b: number) => ({ change: round(a - b, 2), pct: b ? round(((a - b) / b) * 100, 1) : null });

  return {
    siteUrl: cur.siteUrl,
    current: { startDate: curStart, endDate: curEnd, totals: curTot },
    previous: { startDate: prevStart, endDate: prevEnd, totals: prevTot },
    totalsDelta: {
      clicks: delta(curTot.clicks, prevTot.clicks),
      impressions: delta(curTot.impressions, prevTot.impressions),
      ctrPercent: delta(curTot.ctrPercent, prevTot.ctrPercent),
      position: delta(curTot.position, prevTot.position),
    },
    counts: {
      current: cur.rows.length,
      previous: prev.rows.length,
      new: diffs.filter((d) => d.isNew).length,
      lost: diffs.filter((d) => d.isLost).length,
    },
    topGainersByImpressions: top(significant.filter((d) => d.deltaImpressions > 0), (d) => d.deltaImpressions),
    topLosersByImpressions: top(significant.filter((d) => d.deltaImpressions < 0), (d) => -d.deltaImpressions),
    topClickGainers: top(diffs.filter((d) => d.deltaClicks > 0), (d) => d.deltaClicks),
    topClickLosers: top(diffs.filter((d) => d.deltaClicks < 0), (d) => -d.deltaClicks),
    positionImprovers: top(
      significant.filter((d) => d.deltaPosition !== null && d.deltaPosition < 0),
      (d) => -(d.deltaPosition ?? 0)
    ),
    positionDecliners: top(
      significant.filter((d) => d.deltaPosition !== null && d.deltaPosition > 0),
      (d) => d.deltaPosition ?? 0
    ),
    newItems: top(diffs.filter((d) => d.isNew), (d) => d.current.impressions),
    lostItems: top(diffs.filter((d) => d.isLost), (d) => d.previous.impressions),
  };
}

// ---------- Cannibalization ----------
export async function findCannibalization(
  svc: GscService,
  p: Base & { minQueryImpressions: number; minShare: number; excludeBrand?: boolean; brandRegex?: string; limit: number }
) {
  const data = await queryPageRows(svc, p);
  const pref = preferredOrigin(data.rows);
  const byQuery = new Map<string, AnalyticsRow[]>();
  for (const r of brandFilter(data.siteUrl, data.rows, p.excludeBrand, p.brandRegex)) {
    byQuery.set(r.query ?? "", [...(byQuery.get(r.query ?? "") ?? []), r]);
  }

  const clusters = [...byQuery.entries()]
    .map(([query, rows]) => {
      const total = rows.reduce((a, r) => a + r.impressions, 0);
      const competing = rows
        .filter((r) => total > 0 && r.impressions / total >= p.minShare)
        .sort((a, b) => b.impressions / Math.max(b.position, 1) - a.impressions / Math.max(a.position, 1));
      return { query, total, competing };
    })
    .filter((c) => c.total >= p.minQueryImpressions && c.competing.length >= 2)
    .map((c) => {
      const sameKey = new Set(c.competing.map((r) => normalizeKey(r.page ?? ""))).size === 1;
      // For URL variants the primary is the preferred-origin URL, not whichever variant Google ranks.
      const primary = sameKey
        ? [...c.competing].sort(
            (a, b) => variantIssues(a.page ?? "", pref).length - variantIssues(b.page ?? "", pref).length
          )[0]
        : c.competing[0];
      return {
        query: c.query,
        totalImpressions: c.total,
        type: sameKey ? "url-variants (duplicate, fix with redirects/canonicals)" : "different pages (cannibalization)",
        suggestedPrimaryPage: primary.page,
        pages: c.competing.map((r) => ({
          page: r.page,
          impressions: r.impressions,
          clicks: r.clicks,
          position: r.position,
          share: round(r.impressions / c.total, 2),
        })),
        recommendedAction: sameKey
          ? "Consolidate URL variants with 301s and consistent canonicals."
          : "Pick the primary page: merge or differentiate the others, point internal links with this query as anchor to the primary, and de-optimize secondary titles.",
      };
    })
    .sort((a, b) => b.totalImpressions - a.totalImpressions);

  return {
    siteUrl: data.siteUrl,
    dateRange: { startDate: data.startDate, endDate: data.endDate },
    criteria: { minQueryImpressions: p.minQueryImpressions, minShare: p.minShare },
    count: clusters.length,
    clusters: clusters.slice(0, p.limit),
  };
}

// ---------- Section report ----------
export async function sectionReport(
  svc: GscService,
  p: Base & { groups?: Array<{ name: string; pattern: string }>; limit: number }
) {
  const data = await fetchAllRows(svc, {
    siteUrl: p.siteUrl,
    days: p.days,
    dimensions: ["page"],
    searchType: p.searchType,
    dataState: p.dataState,
  });
  const pref = preferredOrigin(data.rows);
  const prefHost = pref ? new URL(pref).hostname.replace(/^www\./, "") : "";
  const compiled = p.groups?.map((g) => ({ name: g.name, re: new RegExp(g.pattern, "i") }));

  const sectionOf = (url: string) => {
    if (compiled) return compiled.find((g) => g.re.test(url))?.name ?? "(other)";
    try {
      const u = new URL(url);
      const seg = "/" + (u.pathname.split("/")[1] || "");
      const host = u.hostname.replace(/^www\./, "");
      return host === prefHost ? seg : `${u.hostname}${seg}`;
    } catch {
      return "(invalid)";
    }
  };

  const sections = new Map<string, AnalyticsRow[]>();
  for (const r of data.rows) {
    const s = sectionOf(r.page ?? "");
    sections.set(s, [...(sections.get(s) ?? []), r]);
  }
  const out = [...sections.entries()]
    .map(([section, rows]) => ({
      section,
      pages: rows.length,
      pagesWithClicks: rows.filter((r) => r.clicks > 0).length,
      ...sumRows(rows),
      topPages: rows
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 3)
        .map((r) => ({ page: r.page, impressions: r.impressions, clicks: r.clicks, position: r.position })),
    }))
    .sort((a, b) => b.impressions - a.impressions);

  return {
    siteUrl: data.siteUrl,
    dateRange: { startDate: data.startDate, endDate: data.endDate },
    sectionCount: out.length,
    zeroClickSections: out
      .filter((s) => s.clicks === 0 && s.impressions >= 50)
      .map((s) => ({ section: s.section, impressions: s.impressions, position: s.position, pages: s.pages })),
    sections: out.slice(0, p.limit),
  };
}
