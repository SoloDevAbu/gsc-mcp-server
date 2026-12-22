import { z } from "zod";
import { DEFAULT_MIN_IMPRESSIONS } from "./lib/query-report.js";

export const SiteUrlSchema = z
  .string()
  .optional()
  .describe(
    'GSC property URL (e.g., "sc-domain:example.com" or "https://example.com/"). Falls back to GSC_DEFAULT_SITE_URL if omitted.'
  );

export const EmptySchema = z.object({});

const DateStr =z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const DimensionEnum = z.enum(["query", "page", "country", "device", "searchAppearance", "date", "hour"]);

export const FilterOperatorEnum = z.enum([
  "equals",
  "notEquals",
  "contains",
  "notContains",
  "includingRegex",
  "excludingRegex",
]);

export const SearchTypeEnum = z
  .enum(["web", "image", "video", "news", "discover", "googleNews"])
  .default("web")
  .describe("Search type. 'discover' and 'googleNews' don't support the query dimension.");

export const DataStateEnum = z
  .enum(["all", "final", "hourly_all"])
  .default("all")
  .describe("'all' includes fresh (not yet finalized) data, 'final' only finalized data, 'hourly_all' is needed for the hour dimension.");

const Days = (d: number) => z.number().int().min(1).max(486).default(d).describe("Lookback window in days");
const Limit = (d: number) => z.number().int().min(1).max(1000).default(d);
const BrandRegex = z
  .string()
  .optional()
  .describe("Case-insensitive regex for brand queries (default: GSC_BRAND_REGEX, else derived from the property domain).");
const ExcludeAutomated = z
  .boolean()
  .default(true)
  .describe("Leave out searches that look automated (web search only, see gsc_query_report). What was left out is always listed.");
const ExcludeBrand = z.boolean().default(false).describe("Exclude brand queries");

export const FilterSchema = z.object({
  dimension: DimensionEnum,
  operator: FilterOperatorEnum,
  expression: z.string(),
});

export const SearchAnalyticsSchema = z.object({
  siteUrl: SiteUrlSchema,
  startDate: DateStr.optional().describe("YYYY-MM-DD (default: `days` before endDate)"),
  endDate: DateStr.optional().describe("YYYY-MM-DD (default: today)"),
  days: Days(28),
  dimensions: z.array(DimensionEnum).default(["query", "page"]).describe("Dimensions to group by"),
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  aggregationType: z
    .enum(["auto", "byPage", "byProperty"])
    .optional()
    .describe("byProperty dedupes impressions per property; byPage counts each URL (default auto)."),
  filters: z
    .array(FilterSchema)
    .optional()
    .describe("Dimension filters, combined with AND (GSC API has no OR; use includingRegex with a|b instead)."),
  rowLimit: z.number().int().min(1).max(25000).default(1000).describe("Rows returned in this response"),
  startRow: z.number().int().min(0).default(0).describe("Offset into the full (paginated) result set"),
  maxRows: z.number().int().min(1).max(1000000).default(100000).describe("Max rows pulled from the API via pagination"),
  brandRegex: BrandRegex,
});

export function validateAnalyticsArgs(a: { dimensions: string[]; searchType: string; dataState: string }) {
  if (["discover", "googleNews"].includes(a.searchType) && a.dimensions.includes("query")) {
    throw new Error(`searchType "${a.searchType}" does not support the "query" dimension.`);
  }
  if (a.dimensions.includes("hour") && a.dataState !== "hourly_all") {
    throw new Error('The "hour" dimension requires dataState "hourly_all".');
  }
}

export const LowCtrOpportunitiesSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(28),
  minImpressions: z.number().int().min(1).default(30).describe("Minimum impressions per query+page"),
  maxPosition: z.number().min(1).max(100).default(10).describe("Only rows ranking at or above this average position"),
  maxCtrPercent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe("Optional flat CTR cutoff. If omitted, rows are compared to the expected CTR for their position."),
  excludeLikelyAutomated: ExcludeAutomated,
  excludeBrand: ExcludeBrand,
  brandRegex: BrandRegex,
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  limit: Limit(50),
});

export const StrikingDistanceSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(28),
  minPosition: z.number().min(1).default(4).describe("Minimum average position"),
  maxPosition: z.number().max(100).default(20).describe("Maximum average position"),
  minImpressions: z.number().int().min(1).default(10).describe("Minimum impressions over the period"),
  excludeLikelyAutomated: ExcludeAutomated,
  excludeBrand: ExcludeBrand,
  brandRegex: BrandRegex,
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  limit: Limit(50),
});

export const InspectUrlSchema = z.object({
  siteUrl: SiteUrlSchema,
  inspectionUrl: z.string().url().describe("Full URL of the page to inspect (must belong to the property)"),
});

export const SitemapsSchema = z.object({
  siteUrl: SiteUrlSchema,
  action: z.enum(["list", "submit", "delete"]).default("list"),
  feedpath: z.string().url().optional().describe("Full sitemap URL (required for submit/delete)"),
});

export const CoverageAuditSchema = z.object({
  siteUrl: SiteUrlSchema,
  source: z
    .enum(["sitemap", "analytics", "both"])
    .default("both")
    .describe("Which URLs to inspect: sitemap URLs, pages with impressions, or both"),
  sitemapUrls: z.array(z.string().url()).optional().describe("Override sitemaps to read (default: all submitted)"),
  urls: z.array(z.string().url()).optional().describe("Inspect exactly these URLs instead"),
  maxUrls: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .default(150)
    .describe("Max URLs to inspect in this run (~1s each at concurrency 8). Re-run to continue; results are cached."),
  staleAfterDays: z.number().int().min(0).default(7).describe("Re-inspect cached results older than this"),
  concurrency: z.number().int().min(1).max(10).default(8),
  analyticsDays: Days(90),
  listLimit: Limit(100).describe("Max URLs per list in the report"),
});

export const CoverageReportSchema = z.object({
  siteUrl: SiteUrlSchema,
  withAnalytics: z.boolean().default(true).describe("Join with sitemap + impressions data"),
  analyticsDays: Days(90),
  listLimit: Limit(100),
});

export const DuplicateUrlsSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(90),
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  limit: Limit(50),
});

export const ComparePeriodsSchema = z.object({
  siteUrl: SiteUrlSchema,
  dimension: DimensionEnum.default("query"),
  days: z.number().int().min(1).max(240).default(28).describe("Period length when dates aren't given"),
  currentStart: DateStr.optional(),
  currentEnd: DateStr.optional().describe("Default: yesterday"),
  previousStart: DateStr.optional(),
  previousEnd: DateStr.optional().describe("Default: the day before currentStart"),
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  minImpressions: z.number().int().min(0).default(10).describe("Noise floor for position/impression movers"),
  limit: Limit(25),
});

export const CannibalizationSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(90),
  minQueryImpressions: z.number().int().min(1).default(20),
  minShare: z.number().min(0.01).max(0.5).default(0.1).describe("Min share of the query's impressions per page"),
  excludeBrand: ExcludeBrand,
  brandRegex: BrandRegex,
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  limit: Limit(50),
});

export const SectionReportSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(90),
  groups: z
    .array(z.object({ name: z.string(), pattern: z.string().describe("Regex matched against the full URL") }))
    .optional()
    .describe("Custom sections; default groups by first path segment (and subdomain)"),
  searchType: SearchTypeEnum,
  dataState: DataStateEnum,
  limit: Limit(100),
});

export const QueryReportSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(28),
  minImpressions: z
    .number()
    .int()
    .min(1)
    .default(DEFAULT_MIN_IMPRESSIONS)
    .describe("A search needs at least this many impressions before it can be flagged as likely automated"),
  brandRegex: BrandRegex,
  competitorRegex: z
    .string()
    .optional()
    .describe("Case-insensitive regex naming rival launch platforms (replaces the built-in list: Product Hunt, BetaList, Uneed, ...)"),
  dataState: z.enum(["all", "final"]).default("all").describe("'all' includes fresh (not yet finalized) data, 'final' only finalized data."),
  limit: Limit(20).describe("Max searches per list"),
});

export const SnapshotSchema = z.object({
  siteUrl: SiteUrlSchema,
  searchType: SearchTypeEnum,
  backfillDays: z.number().int().min(1).max(486).optional().describe("First run backfill (default: full 16 months)"),
});

export const HistoryQuerySchema = z.object({
  siteUrl: SiteUrlSchema,
  searchType: SearchTypeEnum,
  groupBy: z.enum(["date", "week", "month", "query", "page"]).default("week"),
  startDate: DateStr.optional(),
  endDate: DateStr.optional(),
  queryContains: z.string().optional(),
  pageContains: z.string().optional(),
  limit: Limit(200),
});

export const PsiSchema = z.object({
  url: z.string().url(),
  strategy: z.enum(["mobile", "desktop", "both"]).default("mobile"),
});

export const CwvTopPagesSchema = z.object({
  siteUrl: SiteUrlSchema,
  topN: z.number().int().min(1).max(50).default(10),
  days: Days(28),
  strategy: z.enum(["mobile", "desktop"]).default("mobile"),
});

export const Ga4Schema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(28),
  organicOnly: z.boolean().default(true),
  limit: Limit(50),
});

export const Ga4EventsSchema = z.object({
  days: Days(28),
  organicOnly: z.boolean().default(false).describe("Only sessions from organic search"),
  events: z
    .array(z.string().min(1))
    .max(100)
    .optional()
    .describe("Event names to report, in this order; names with no data are returned as zero. Default: all events by people."),
  limit: Limit(50).describe("Max events when `events` is not given"),
});

export const BingSchema = z.object({
  siteUrl: z.string().optional().describe("Bing site URL (default BING_SITE_URL)"),
  limit: Limit(100),
});

export const BingBacklinksSchema = z.object({
  siteUrl: z.string().optional(),
  page: z.number().int().min(0).default(0),
});

export const IndexNowSchema = z.object({
  siteUrl: SiteUrlSchema,
  urls: z.array(z.string().url()).optional(),
  fromCoverage: z
    .boolean()
    .default(false)
    .describe("Submit every cached URL Google hasn't indexed (from gsc_audit_index_coverage)"),
});

export const CrawlSchema = z.object({
  siteUrl: SiteUrlSchema,
  sitemapUrls: z.array(z.string().url()).optional(),
  maxPages: z.number().int().min(1).max(5000).default(500),
  concurrency: z.number().int().min(1).max(10).default(2).describe("Keep low: CDNs (Cloudflare) rate-limit fast crawlers"),
  listLimit: Limit(100),
});

export const FullAuditSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: Days(28),
  includeCrawl: z.boolean().default(false).describe("Also crawl the site (slower)"),
  includeCwv: z.boolean().default(false).describe("Also run PageSpeed on the top 5 pages (slower)"),
  excludeLikelyAutomated: ExcludeAutomated,
  listLimit: Limit(10),
});
