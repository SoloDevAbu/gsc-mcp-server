import type { searchconsole_v1 } from "../google-apis.js";

export interface InspectionWarning {
  code:
    | "NOT_INDEXED"
    | "CANONICAL_MISMATCH"
    | "NOT_IN_SITEMAP"
    | "NEVER_CRAWLED"
    | "STALE_CRAWL"
    | "ROBOTS_BLOCKED"
    | "NOINDEX"
    | "FETCH_ERROR"
    | "UNNAMED_RICH_ITEM"
    | "RICH_RESULT_ISSUES"
    | "MOBILE_USABILITY_ISSUES";
  detail: string;
}

export interface MappedInspection {
  inspectionUrl: string;
  verdict?: string | null;
  coverageState?: string | null;
  indexingState?: string | null;
  robotsTxtState?: string | null;
  pageFetchState?: string | null;
  lastCrawlTime?: string | null;
  crawledAs?: string | null;
  googleCanonical?: string | null;
  userCanonical?: string | null;
  sitemap?: string[] | null;
  referringUrls?: string[] | null;
  richResults?: searchconsole_v1.Schema$RichResultsInspectionResult | null;
  mobileUsability?: searchconsole_v1.Schema$MobileUsabilityInspectionResult | null;
  amp?: searchconsole_v1.Schema$AmpInspectionResult | null;
  inspectionResultLink?: string | null;
  warnings: InspectionWarning[];
}

const STALE_DAYS = 30;

export function mapInspection(
  inspectionUrl: string,
  r: searchconsole_v1.Schema$UrlInspectionResult
): MappedInspection {
  const s = r.indexStatusResult ?? {};
  const warnings: InspectionWarning[] = [];

  if (s.verdict && s.verdict !== "PASS") {
    warnings.push({ code: "NOT_INDEXED", detail: `${s.verdict}: ${s.coverageState ?? "unknown"}` });
  }
  if (s.googleCanonical && s.userCanonical && s.googleCanonical !== s.userCanonical) {
    warnings.push({
      code: "CANONICAL_MISMATCH",
      detail: `Google chose ${s.googleCanonical}, page declares ${s.userCanonical}`,
    });
  }
  if (!s.sitemap?.length) warnings.push({ code: "NOT_IN_SITEMAP", detail: "URL not found in any submitted sitemap" });
  if (!s.lastCrawlTime) {
    warnings.push({ code: "NEVER_CRAWLED", detail: "Google has no crawl record for this URL" });
  } else {
    const ageDays = (Date.now() - Date.parse(s.lastCrawlTime)) / 86400000;
    if (ageDays > STALE_DAYS) {
      warnings.push({ code: "STALE_CRAWL", detail: `Last crawled ${Math.round(ageDays)} days ago` });
    }
  }
  if (s.robotsTxtState === "DISALLOWED") warnings.push({ code: "ROBOTS_BLOCKED", detail: "Blocked by robots.txt" });
  if (s.indexingState && s.indexingState.startsWith("BLOCKED")) {
    warnings.push({ code: "NOINDEX", detail: s.indexingState });
  }
  if (s.pageFetchState && !["SUCCESSFUL", "PAGE_FETCH_STATE_UNSPECIFIED"].includes(s.pageFetchState)) {
    warnings.push({ code: "FETCH_ERROR", detail: s.pageFetchState });
  }

  const rich = r.richResultsResult;
  for (const d of rich?.detectedItems ?? []) {
    for (const item of d.items ?? []) {
      if (!item.name || item.name === "Unnamed item") {
        warnings.push({
          code: "UNNAMED_RICH_ITEM",
          detail: `${d.richResultType}: item has no name (add "name" to each item in the JSON-LD)`,
        });
      }
      for (const issue of item.issues ?? []) {
        warnings.push({
          code: "RICH_RESULT_ISSUES",
          detail: `${d.richResultType} [${issue.severity}]: ${issue.issueMessage}`,
        });
      }
    }
  }
  for (const issue of r.mobileUsabilityResult?.issues ?? []) {
    warnings.push({ code: "MOBILE_USABILITY_ISSUES", detail: issue.message ?? issue.issueType ?? "issue" });
  }

  return {
    inspectionUrl,
    verdict: s.verdict,
    coverageState: s.coverageState,
    indexingState: s.indexingState,
    robotsTxtState: s.robotsTxtState,
    pageFetchState: s.pageFetchState,
    lastCrawlTime: s.lastCrawlTime,
    crawledAs: s.crawledAs,
    googleCanonical: s.googleCanonical,
    userCanonical: s.userCanonical,
    sitemap: s.sitemap,
    referringUrls: s.referringUrls,
    richResults: rich,
    mobileUsability: r.mobileUsabilityResult,
    amp: r.ampResult,
    inspectionResultLink: r.inspectionResultLink,
    warnings,
  };
}

/** Spaces calls to stay under a per-minute quota, with limited concurrency. */
export class RateLimiter {
  private next = 0;
  constructor(private perMinute: number) {}
  async wait() {
    const gap = 60000 / this.perMinute;
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + gap;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }
}

export async function mapConcurrent<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}
