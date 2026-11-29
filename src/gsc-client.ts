import { google, searchconsole_v1 } from "googleapis";
import { getDefaultDateRange } from "./schemas.js";

export class GscService {
  private client: searchconsole_v1.Searchconsole | null = null;

  private async getClient(): Promise<searchconsole_v1.Searchconsole> {
    if (this.client) return this.client;

    const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!keyFile) {
      throw new Error(
        "Missing GOOGLE_APPLICATION_CREDENTIALS environment variable pointing to your service account JSON key."
      );
    }

    const auth = new google.auth.GoogleAuth({
      keyFile,
      scopes: ["https://www.googleapis.com/auth/webmasters"],
    });

    this.client = google.searchconsole({
      version: "v1",
      auth,
    });

    return this.client;
  }

  public resolveSiteUrl(siteUrl?: string): string {
    const resolved = siteUrl || process.env.GSC_DEFAULT_SITE_URL;
    if (!resolved) {
      throw new Error(
        'No siteUrl provided and GSC_DEFAULT_SITE_URL is not set. Specify e.g. "sc-domain:example.com" or "https://example.com/".'
      );
    }
    return resolved;
  }

  public async listSites() {
    const gsc = await this.getClient();
    const res = await gsc.sites.list();
    return res.data.siteEntry || [];
  }

  public async querySearchAnalytics(params: {
    siteUrl?: string;
    startDate?: string;
    endDate?: string;
    dimensions: string[];
    rowLimit: number;
    startRow: number;
    searchType: string;
    filters?: Array<{ dimension: string; operator: string; expression: string }>;
  }) {
    const gsc = await this.getClient();
    const siteUrl = this.resolveSiteUrl(params.siteUrl);
    const defaults = getDefaultDateRange(28);

    const requestBody: searchconsole_v1.Schema$SearchAnalyticsQueryRequest = {
      startDate: params.startDate || defaults.startDate,
      endDate: params.endDate || defaults.endDate,
      dimensions: params.dimensions,
      rowLimit: params.rowLimit,
      startRow: params.startRow,
      type: params.searchType,
    };

    if (params.filters && params.filters.length > 0) {
      requestBody.dimensionFilterGroups = [
        {
          groupType: "and",
          filters: params.filters,
        },
      ];
    }

    const res = await gsc.searchanalytics.query({
      siteUrl,
      requestBody,
    });

    const rows = (res.data.rows || []).map((row) => {
      const dimMap: Record<string, string> = {};
      params.dimensions.forEach((dim, idx) => {
        dimMap[dim] = row.keys?.[idx] ?? "";
      });

      return {
        ...dimMap,
        clicks: row.clicks ?? 0,
        impressions: row.impressions ?? 0,
        ctrPercent: Number(((row.ctr ?? 0) * 100).toFixed(2)),
        position: Number((row.position ?? 0).toFixed(1)),
      };
    });

    return {
      siteUrl,
      startDate: requestBody.startDate,
      endDate: requestBody.endDate,
      totalRowsReturned: rows.length,
      rows,
    };
  }

  public async findLowCtrOpportunities(params: {
    siteUrl?: string;
    days: number;
    minImpressions: number;
    maxCtrPercent: number;
    limit: number;
  }) {
    const { startDate, endDate } = getDefaultDateRange(params.days);
    const data = await this.querySearchAnalytics({
      siteUrl: params.siteUrl,
      startDate,
      endDate,
      dimensions: ["query", "page"],
      rowLimit: 5000,
      startRow: 0,
      searchType: "web",
    });

    const opportunities = data.rows
      .filter(
        (r) =>
          r.impressions >= params.minImpressions &&
          r.ctrPercent <= params.maxCtrPercent
      )
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, params.limit)
      .map((r) => ({
        ...r,
        potentialClicksAt5PctCtr: Math.max(
          0,
          Math.round(r.impressions * 0.05) - r.clicks
        ),
        recommendedAction:
          "Rewrite <title>, meta description, and H1 on this page to directly match the query intent and boost click-through rate.",
      }));

    return {
      siteUrl: data.siteUrl,
      dateRange: { startDate, endDate },
      criteria: {
        minImpressions: params.minImpressions,
        maxCtrPercent: params.maxCtrPercent,
      },
      count: opportunities.length,
      opportunities,
    };
  }

  public async findStrikingDistanceKeywords(params: {
    siteUrl?: string;
    days: number;
    minPosition: number;
    maxPosition: number;
    minImpressions: number;
    limit: number;
  }) {
    const { startDate, endDate } = getDefaultDateRange(params.days);
    const data = await this.querySearchAnalytics({
      siteUrl: params.siteUrl,
      startDate,
      endDate,
      dimensions: ["query", "page"],
      rowLimit: 5000,
      startRow: 0,
      searchType: "web",
    });

    const opportunities = data.rows
      .filter(
        (r) =>
          r.position >= params.minPosition &&
          r.position <= params.maxPosition &&
          r.impressions >= params.minImpressions
      )
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, params.limit)
      .map((r) => ({
        ...r,
        recommendedAction:
          "Add dedicated H2/H3 section covering this query, enrich entity depth, add FAQ JSON-LD schema, or add internal links with exact/partial anchor text.",
      }));

    return {
      siteUrl: data.siteUrl,
      dateRange: { startDate, endDate },
      criteria: {
        positionRange: `${params.minPosition} - ${params.maxPosition}`,
        minImpressions: params.minImpressions,
      },
      count: opportunities.length,
      opportunities,
    };
  }

  public async inspectUrl(siteUrl: string | undefined, inspectionUrl: string) {
    const gsc = await this.getClient();
    const resolvedSiteUrl = this.resolveSiteUrl(siteUrl);

    const res = await gsc.urlInspection.index.inspect({
      requestBody: {
        siteUrl: resolvedSiteUrl,
        inspectionUrl,
      },
    });

    const result = res.data.inspectionResult;
    return {
      inspectionUrl,
      verdict: result?.indexStatusResult?.verdict,
      coverageState: result?.indexStatusResult?.coverageState,
      robotsTxtState: result?.indexStatusResult?.robotsTxtState,
      indexingState: result?.indexStatusResult?.indexingState,
      lastCrawlTime: result?.indexStatusResult?.lastCrawlTime,
      pageFetchState: result?.indexStatusResult?.pageFetchState,
      googleCanonical: result?.indexStatusResult?.googleCanonical,
      userCanonical: result?.indexStatusResult?.userCanonical,
      crawledAs: result?.indexStatusResult?.crawledAs,
      referringUrls: result?.indexStatusResult?.referringUrls,
      richResultsVerdict: result?.richResultsResult?.verdict,
    };
  }

  public async listSitemaps(siteUrl?: string) {
    const gsc = await this.getClient();
    const resolvedSiteUrl = this.resolveSiteUrl(siteUrl);
    const res = await gsc.sitemaps.list({ siteUrl: resolvedSiteUrl });
    return res.data.sitemap || [];
  }

  public async submitSitemap(siteUrl: string | undefined, feedpath: string) {
    const gsc = await this.getClient();
    const resolvedSiteUrl = this.resolveSiteUrl(siteUrl);
    await gsc.sitemaps.submit({
      siteUrl: resolvedSiteUrl,
      feedpath,
    });
    return {
      status: "submitted",
      siteUrl: resolvedSiteUrl,
      feedpath,
    };
  }
}
