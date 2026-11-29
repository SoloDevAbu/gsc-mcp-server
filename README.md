# Google Search Console MCP Server (`gsc-mcp-server`)

A local TypeScript Model Context Protocol (MCP) server that connects your coding agent (Antigravity, Cursor, Claude Code, Codex) directly to Google Search Console so it can analyze impressions, CTR, average position, and indexing status and directly optimize your codebase.

## Included Tools
1. `gsc_list_sites` — Lists all verified properties accessible by your service account.
2. `gsc_search_analytics` — Full Search Analytics querying with dimension grouping (`query`, `page`, `country`, `device`, `date`) and regex/substring filters.
3. `gsc_find_low_ctr_opportunities` — Automatically surfaces high-impression, low-CTR query+page pairs with estimated click gains at 5% CTR so your agent can rewrite `<title>` and meta descriptions.
4. `gsc_find_striking_distance_keywords` — Finds keywords ranking in positions 4–20 mapped to their landing pages so your agent can add H2 sections, FAQ JSON-LD schema, and internal links.
5. `gsc_inspect_url` — Live URL Inspection API check (index coverage verdict, canonical selection, last crawl timestamp, robots.txt status).
6. `gsc_manage_sitemaps` — Lists existing sitemaps or submits a new sitemap URL.

## Quick Setup

### 1. Build the Server
```bash
npm install
npm run build
```

### 2. Configure Google Cloud Service Account
1. Enable the **Google Search Console API** in Google Cloud Console.
2. Go to **IAM & Admin -> Service Accounts**, create a service account, and download the JSON key file.
3. Open **Google Search Console -> Settings -> Users and permissions**, click **Add user**, and add the service account's `client_email` with **Full** (or **Restricted**) permission.

### 3. Add to Your Coding Agent's MCP Configuration
Add the following entry to your MCP config (`mcp_config.json`, `.cursor/mcp.json`, or `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "gsc": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/gsc-mcp-server/dist/index.js"],
      "env": {
        "GOOGLE_APPLICATION_CREDENTIALS": "/ABSOLUTE/PATH/TO/service-account.json",
        "GSC_DEFAULT_SITE_URL": "sc-domain:outrankbid.com"
      }
    }
  }
}
```
