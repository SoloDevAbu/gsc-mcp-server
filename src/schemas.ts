import { z } from "zod";

export function getDefaultDateRange(days = 28): { startDate: string; endDate: string } {
  const end = new Date();
  end.setDate(end.getDate() - 3); // Account for GSC 48-72h processing delay
  const start = new Date(end);
  start.setDate(start.getDate() - days);

  const fmt = (d: Date) => d.toISOString().split("T")[0];
  return { startDate: fmt(start), endDate: fmt(end) };
}

export const SiteUrlSchema = z
  .string()
  .optional()
  .describe(
    'GSC property URL (e.g., "sc-domain:example.com" or "https://example.com/"). Falls back to GSC_DEFAULT_SITE_URL if omitted.'
  );

export const DimensionEnum = z.enum([
  "query",
  "page",
  "country",
  "device",
  "searchAppearance",
  "date",
]);

export const FilterOperatorEnum = z.enum([
  "equals",
  "notEquals",
  "contains",
  "notContains",
  "includingRegex",
  "excludingRegex",
]);

export const SearchAnalyticsSchema = z.object({
  siteUrl: SiteUrlSchema,
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Start date in YYYY-MM-DD format (defaults to 31 days ago)"),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("End date in YYYY-MM-DD format (defaults to 3 days ago)"),
  dimensions: z
    .array(DimensionEnum)
    .default(["query", "page"])
    .describe("Dimensions to group results by"),
  rowLimit: z
    .number()
    .int()
    .min(1)
    .max(25000)
    .default(100)
    .describe("Max rows to return (1-25000)"),
  startRow: z.number().int().min(0).default(0).describe("Pagination offset"),
  searchType: z
    .enum(["web", "image", "video", "news", "discover"])
    .default("web"),
  filters: z
    .array(
      z.object({
        dimension: DimensionEnum,
        operator: FilterOperatorEnum,
        expression: z.string(),
      })
    )
    .optional()
    .describe("Optional dimension filters (combined with AND)"),
});

export const LowCtrOpportunitiesSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: z.number().int().min(1).max(365).default(28).describe("Lookback window in days"),
  minImpressions: z
    .number()
    .int()
    .min(1)
    .default(100)
    .describe("Minimum impressions threshold to filter out noise"),
  maxCtrPercent: z
    .number()
    .min(0)
    .max(100)
    .default(3.0)
    .describe("Maximum CTR percentage (e.g., 3.0 means <= 3% CTR)"),
  limit: z.number().int().min(1).max(500).default(50),
});

export const StrikingDistanceSchema = z.object({
  siteUrl: SiteUrlSchema,
  days: z.number().int().min(1).max(365).default(28).describe("Lookback window in days"),
  minPosition: z.number().min(1).default(4.0).describe("Minimum average position (e.g. 4.0)"),
  maxPosition: z.number().max(100).default(20.0).describe("Maximum average position (e.g. 20.0)"),
  minImpressions: z
    .number()
    .int()
    .min(1)
    .default(20)
    .describe("Minimum impressions over the period"),
  limit: z.number().int().min(1).max(500).default(50),
});

export const InspectUrlSchema = z.object({
  siteUrl: SiteUrlSchema,
  inspectionUrl: z
    .string()
    .url()
    .describe("Full URL of the page to inspect (must belong to the property)"),
});

export const SitemapsSchema = z.object({
  siteUrl: SiteUrlSchema,
  feedpath: z
    .string()
    .url()
    .optional()
    .describe("Full URL of the sitemap (e.g., https://example.com/sitemap.xml) when submitting"),
});
