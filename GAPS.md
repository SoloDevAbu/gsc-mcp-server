# GSC MCP Server — Data Gaps for launchnests.com

Probe date: 2026-11-29 (read-only, `sc-domain:launchnests.com`)

**Snapshot:** data starts 2026-09-22 · 10 clicks / 8,901 impressions all-time · CTR 0.11% · avg pos 23.5
· 299 pages with impressions vs 414 URLs in sitemap · service account = `siteRestrictedUser`

Status: `[ ]` todo · `[x]` done

---

## A. Gaps in this server (fixable in code)

### [ ] 1. No bulk index-coverage view (the most crucial gap)
- **Problem:** Only one URL at a time can be inspected. The sitemap reports `indexed: 0` (Google deprecated that field), so we can't tell which of the 414 URLs are indexed, "Crawled – currently not indexed", or "Discovered – not indexed". 115+ sitemap URLs have no impressions at all.
- **Fix:** Add a `gsc_audit_index_coverage` tool: fetch and parse the sitemap (including sitemap indexes), inspect every URL (stay under 2,000/day and 600/min per property), cache results in a local JSON or SQLite file so re-runs only inspect stale URLs, and return results grouped by `coverageState`.

### [ ] 2. Canonical mismatches aren't detected
- **Problem (confirmed live):** For `/alternatives/redis`, the user canonical is `https://www…`, but **Google picked `http://www.launchnests.com/alternatives/redis`**. That http URL has 754 impressions, 0 clicks, and position 7.2, so the top-impression page is ranking under the wrong URL. Pages also show up under 4 host variants: `https://www`, `http://www`, `https://launchnests.com` (apex) and `ship.` (a subdomain), plus 22 `?query` URLs.
- **Fix:** In the coverage audit, flag rows where `googleCanonical !== userCanonical`. Add a `gsc_find_duplicate_urls` tool that normalizes page URLs from analytics (protocol, www, trailing slash, query string) and lists clusters that split impressions. (The fix on the site itself is a 301 from http to https and from apex to www, plus noindex or a canonical on `?category=` pages.)

### [ ] 3. URL inspection drops most of the response
- **Problem (confirmed live):** Rich results return `Breadcrumbs → "Unnamed item"` (the BreadcrumbList JSON-LD is missing `name`), but the tool only returns `richResultsVerdict: PASS`, so the issue stays hidden. `sitemap`, `detectedItems`, `issues` and `inspectionResultLink` are also dropped.
- **Fix:** Return the full `richResultsResult` (detected items and issues), `sitemap`, and `inspectionResultLink`. Add a `warnings[]` field derived from the response: canonical mismatch, "Unnamed item", crawl older than 30 days, not in sitemap.

### [ ] 4. Low-CTR tool uses a flat 3% threshold
- **Problem:** At position 25, a 0.1% CTR is normal. The tool flags ranking problems as title problems, and on this site almost everything is under 3%.
- **Fix:** Compare actual CTR to the expected CTR for that position (for example pos 1 ≈ 28%, 3 ≈ 11%, 5 ≈ 6%, 10 ≈ 2.5%, 20+ ≈ 0.5%). Rank by `impressions × (expectedCtr − actualCtr)` and only consider position ≤ 10.

### [ ] 5. Row cap, no pagination, no fresh data
- **Problem:** The opportunity tools fetch 5,000 rows once. `dataState` is never set, so the last 2–3 days are missing, and with the -3-day end date a new site loses about 4% of its history on every call. `aggregationType` is also never set.
- **Fix:** Paginate with `startRow` up to 25k rows per page. Add a `dataState: "all" | "final"` param (default `all`). Expose `aggregationType`.

### [ ] 6. Anonymized queries are invisible
- **Problem (confirmed live):** In the last 90 days, 8,044 impressions came in but query rows add up to only 5,845, so **27% of impressions are hidden**, and the tools don't say so.
- **Fix:** Return `totals` (a call with no dimensions) next to the rows, plus `anonymizedImpressionShare`.

### [ ] 7. No trend or period comparison
- **Problem:** There's no way to ask "what gained or lost since last week". Impressions jumped to about 1k/day on Nov 26 while average position dropped to about 39, and no tool surfaces that.
- **Fix:** Add a `gsc_compare_periods` tool that runs the same query over 2 date ranges and returns the change in clicks, impressions, CTR and position per query or page, with new and lost queries split out.

### [ ] 8. No cannibalization or section rollup
- **Problem:** Can't see when several pages compete for the same query, or which section performs (`/alternatives` 3,820 impressions/0 clicks, `/tools` 1,008/0, `/glossary` 898/0, `/blog` 909/1).
- **Fix:** Add a `gsc_find_cannibalization` tool (queries with 2+ pages that each get at least 10% of the query's impressions) and a `gsc_section_report` tool (group pages by first path segment or a custom regex).

### [ ] 9. Brand vs non-brand split
- **Fix:** Add a `brandRegex` param (default `launch\s?nests?`) to the analytics and opportunity tools and return separate brand and non-brand totals.

### [ ] 10. Smaller API coverage gaps
- `searchType` is missing `googleNews`. `discover` and `googleNews` reject the `query` dimension, so validate that up front.
- Filters only combine with AND. Add OR groups.
- No `hour` dimension (hourly data from `dataState: "hourly_all"`), which is useful on launch days.
- No sitemap delete. No `siteUrl` validation against the sites list.
- **Permission:** the service account is **Restricted**. Submitting a sitemap needs **Full** access, so upgrade it in GSC → Settings → Users.

### [ ] 11. No history beyond 16 months
- **Fix:** Add a `gsc_snapshot` tool that stores daily `query × page × date` rows in SQLite so trends survive the GSC retention window.

---

## B. Not available from the GSC API at all (needs another source)

| Missing data | Why it matters for LaunchNests | Fix / source |
|---|---|---|
| Page indexing report (aggregate "why not indexed") | Main blocker for a new 414-URL directory | Rebuild it with #1 (bulk URL Inspection) |
| Core Web Vitals / page experience | Ranking factor, heavy directory pages | **PageSpeed Insights API** + **CrUX API** (free key) → `psi_audit_url` tool |
| Links report (backlinks, internal links) | A launch site lives on backlinks | Not in the API. Crawl internal links ourselves; backlinks from Bing Webmaster API / Ahrefs / exported CSV |
| Manual actions, security issues | Penalty detection | Not in the API. Check the UI weekly (or alert on sudden impression drops via #7) |
| Crawl stats (crawl rate, response codes) | Whether Googlebot gets to new product pages | Not in the API. Use server/Vercel logs filtered for Googlebot |
| "Request indexing" button | Getting new launches indexed quickly | Not in the API (the Indexing API only covers JobPosting and live streams). Use the sitemap with `lastmod`, internal links, and **IndexNow** for Bing/Yandex |
| Conversions (signups, submissions, paid launches) | Clicks without conversions aren't the KPI | **GA4 Data API** joined on landing page → `ga4_landing_pages` tool |
| AI Overviews / AI Mode traffic | Increasingly where impressions come from | Merged into `web` with no split. Not solvable from GSC |
| Bing / ChatGPT search visibility | Dev audiences use Bing/Copilot/ChatGPT | **Bing Webmaster Tools API** |

---

## Suggested order
1. #5 + #6 (data correctness; everything else depends on it)
2. #3 (full inspection output)
3. #1 + #2 (coverage audit + canonical/duplicate detection), the biggest wins for this site
4. #4, #8, #7, #9
5. #10, #11
6. Section B integrations: PSI/CrUX → GA4 → Bing/IndexNow
