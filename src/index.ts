#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GscService } from "./gsc-client.js";
import {
  SearchAnalyticsSchema,
  LowCtrOpportunitiesSchema,
  StrikingDistanceSchema,
  InspectUrlSchema,
  SitemapsSchema,
} from "./schemas.js";

const gscService = new GscService();

const server = new McpServer({
  name: "gsc-mcp-server",
  version: "1.0.0",
});

function formatOutput(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function formatError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `GSC API Error: ${message}`,
      },
    ],
  };
}

// 1. List Verified GSC Properties
server.tool(
  "gsc_list_sites",
  "List all Google Search Console properties the service account has access to.",
  {},
  async () => {
    try {
      const sites = await gscService.listSites();
      return formatOutput({ sites });
    } catch (err) {
      return formatError(err);
    }
  }
);

// 2. Custom Search Analytics Query
server.tool(
  "gsc_search_analytics",
  "Query Google Search Console search analytics (clicks, impressions, CTR %, average position) grouped by query, page, country, device, or date.",
  SearchAnalyticsSchema.shape,
  async (args) => {
    try {
      const result = await gscService.querySearchAnalytics(args);
      return formatOutput(result);
    } catch (err) {
      return formatError(err);
    }
  }
);

// 3. Find Low-CTR / High-Impression Pages & Queries
server.tool(
  "gsc_find_low_ctr_opportunities",
  "Find high-impression queries and pages with low CTR so you can rewrite <title>, meta descriptions, and OpenGraph tags to capture more clicks.",
  LowCtrOpportunitiesSchema.shape,
  async (args) => {
    try {
      const result = await gscService.findLowCtrOpportunities(args);
      return formatOutput(result);
    } catch (err) {
      return formatError(err);
    }
  }
);

// 4. Find Striking-Distance Keywords (Positions 4 to 20)
server.tool(
  "gsc_find_striking_distance_keywords",
  "Find queries ranking in striking distance (e.g., positions 4-20) mapped to their landing page URLs so you can add H2 sections, internal links, and FAQ schema to push them into the top 3.",
  StrikingDistanceSchema.shape,
  async (args) => {
    try {
      const result = await gscService.findStrikingDistanceKeywords(args);
      return formatOutput(result);
    } catch (err) {
      return formatError(err);
    }
  }
);

// 5. Inspect URL Index Status
server.tool(
  "gsc_inspect_url",
  "Inspect a specific URL's live Google index status, canonical selection, crawl verdict, and last crawl timestamp.",
  InspectUrlSchema.shape,
  async (args) => {
    try {
      const result = await gscService.inspectUrl(args.siteUrl, args.inspectionUrl);
      return formatOutput(result);
    } catch (err) {
      return formatError(err);
    }
  }
);

// 6. List or Submit Sitemaps
server.tool(
  "gsc_manage_sitemaps",
  "List existing sitemaps for a property, or submit a new sitemap URL if 'feedpath' is provided.",
  SitemapsSchema.shape,
  async (args) => {
    try {
      if (args.feedpath) {
        const res = await gscService.submitSitemap(args.siteUrl, args.feedpath);
        return formatOutput(res);
      }
      const sitemaps = await gscService.listSitemaps(args.siteUrl);
      return formatOutput({ sitemaps });
    } catch (err) {
      return formatError(err);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("GSC MCP Server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error starting GSC MCP server:", err);
  process.exit(1);
});
