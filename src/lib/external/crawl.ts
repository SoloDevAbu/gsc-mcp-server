import type { GscService } from "../../gsc-client.js";
import { mapConcurrent } from "../inspection.js";
import { readSitemaps } from "../sitemap.js";
import { getDb, getInspections } from "../store.js";
import { normalizeKey, variantIssues } from "../urls.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) gsc-mcp-server-audit/2.0";

interface PageInfo {
  url: string;
  status: number;
  finalUrl: string;
  redirected: boolean;
  title?: string;
  titleLength?: number;
  metaDescriptionLength?: number;
  h1Count: number;
  canonical?: string;
  robotsMeta?: string;
  xRobotsTag?: string;
  jsonLdTypes: string[];
  wordCount: number;
  outLinks: string[];
  error?: string;
}

const attr = (tag: string, name: string) =>
  tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(2).find((x) => x !== undefined);

const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();

function parse(html: string, base: string, sameSite: (u: URL) => boolean): Omit<PageInfo, "url" | "status" | "finalUrl" | "redirected"> {
  const head = html.slice(0, 200000);
  const title = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const metas = head.match(/<meta\b[^>]*>/gi) ?? [];
  const links = head.match(/<link\b[^>]*>/gi) ?? [];
  const desc = metas.find((m) => /name\s*=\s*["']?description/i.test(m));
  const robots = metas.find((m) => /name\s*=\s*["']?(robots|googlebot)["'\s]/i.test(m));
  const canonical = links.find((l) => /rel\s*=\s*["']?canonical/i.test(l));

  const jsonLdTypes = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].flatMap((m) => {
    try {
      const j = JSON.parse(m[1]);
      const nodes = Array.isArray(j) ? j : j["@graph"] ?? [j];
      return nodes.map((n: { "@type"?: string | string[] }) => [n["@type"]].flat().join("+")).filter(Boolean);
    } catch {
      return ["(invalid JSON-LD)"];
    }
  });

  const outLinks = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const href = decode(m[2] ?? m[3] ?? m[4] ?? "");
    if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) continue;
    try {
      const u = new URL(href, base);
      u.hash = "";
      if (sameSite(u)) outLinks.add(u.toString());
    } catch {
      /* ignore */
    }
  }
  const text = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  return {
    title: title ? decode(title) : undefined,
    titleLength: title ? decode(title).length : undefined,
    metaDescriptionLength: desc ? decode(attr(desc, "content") ?? "").length : undefined,
    h1Count: (html.match(/<h1\b/gi) ?? []).length,
    canonical: canonical ? attr(canonical, "href") : undefined,
    robotsMeta: robots ? attr(robots, "content") : undefined,
    jsonLdTypes,
    wordCount: text.split(/\s+/).filter(Boolean).length,
    outLinks: [...outLinks],
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fetch with retry/backoff on 429/503 (CDN rate limiting), honoring Retry-After. */
async function politeFetch(url: string): Promise<Response> {
  const ua = process.env.CRAWL_USER_AGENT || UA;
  let res: Response | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetch(url, { headers: { "User-Agent": ua, Accept: "text/html" }, redirect: "follow" });
    if (res.status !== 429 && res.status !== 503) return res;
    const retryAfter = Number(res.headers.get("retry-after"));
    await res.arrayBuffer().catch(() => undefined);
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt);
  }
  return res!;
}

async function fetchPage(url: string, sameSite: (u: URL) => boolean): Promise<PageInfo> {
  try {
    const res = await politeFetch(url);
    const base = { url, status: res.status, finalUrl: res.url, redirected: res.redirected, xRobotsTag: res.headers.get("x-robots-tag") ?? undefined };
    if (!(res.headers.get("content-type") ?? "").includes("html")) return { ...base, h1Count: 0, jsonLdTypes: [], wordCount: 0, outLinks: [] };
    return { ...base, ...parse(await res.text(), res.url, sameSite) };
  } catch (e) {
    return { url, status: 0, finalUrl: url, redirected: false, h1Count: 0, jsonLdTypes: [], wordCount: 0, outLinks: [], error: (e as Error).message };
  }
}

/** Crawls sitemap pages: internal link graph, orphans, on-page SEO basics, links to non-preferred URL variants. */
export async function crawlSite(
  svc: GscService,
  p: { siteUrl?: string; sitemapUrls?: string[]; maxPages: number; concurrency: number; listLimit: number }
) {
  const site = await svc.site(p.siteUrl);
  const sources = p.sitemapUrls?.length
    ? p.sitemapUrls
    : (await svc.listSitemaps(site)).map((s) => s.path).filter((x): x is string => !!x);
  const sm = await readSitemaps(sources);
  const pages = sm.urls.slice(0, p.maxPages).map((u) => u.loc);
  if (!pages.length) throw new Error(`No URLs found in sitemaps: ${sources.join(", ") || "none submitted"}`);

  const preferred = new URL(pages[0]).origin;
  const baseHost = new URL(preferred).hostname.replace(/^www\./, "");
  const sameSite = (u: URL) => u.hostname === baseHost || u.hostname.endsWith(`.${baseHost}`);

  const results = await mapConcurrent(pages, p.concurrency, (u) => fetchPage(u, sameSite));
  const db = getDb();
  const ins = db.prepare(`INSERT OR REPLACE INTO crawl_pages (site, url, crawled_at, json) VALUES (?, ?, ?, ?)`);
  const now = new Date().toISOString();
  for (const r of results) ins.run(site, r.url, now, JSON.stringify(r));

  // Inbound link graph keyed by normalized URL
  const inbound = new Map<string, Set<string>>();
  const badVariantLinks: Array<{ from: string; to: string; issues: string[] }> = [];
  for (const r of results) {
    for (const l of r.outLinks) {
      const k = normalizeKey(l);
      if (k === normalizeKey(r.url)) continue;
      (inbound.get(k) ?? inbound.set(k, new Set()).get(k)!).add(r.url);
      const issues = variantIssues(l, preferred).filter((i) => i !== "query");
      if (issues.length) badVariantLinks.push({ from: r.url, to: l, issues });
    }
  }

  const inCount = (u: string) => inbound.get(normalizeKey(u))?.size ?? 0;
  const notIndexed = new Set(getInspections(site).filter((i) => i.verdict && i.verdict !== "PASS").map((i) => i.url));
  const lim = <T>(a: T[]) => a.slice(0, p.listLimit);

  const rateLimited = (r: PageInfo) => r.status === 429 || r.status === 503;
  const issues = {
    rateLimitedByCdn: results.filter(rateLimited).map((r) => ({ url: r.url, status: r.status })),
    httpErrors: results
      .filter((r) => !rateLimited(r) && (r.status >= 400 || r.status === 0))
      .map((r) => ({ url: r.url, status: r.status, error: r.error })),
    redirectedSitemapUrls: results.filter((r) => r.redirected).map((r) => ({ url: r.url, finalUrl: r.finalUrl })),
    noindex: results
      .filter((r) => r.status === 200 && /noindex/i.test(`${r.robotsMeta ?? ""} ${r.xRobotsTag ?? ""}`))
      .map((r) => r.url),
    canonicalElsewhere: results
      .filter((r) => r.canonical && normalizeKey(new URL(r.canonical, r.finalUrl).toString()) !== normalizeKey(r.url))
      .map((r) => ({ url: r.url, canonical: r.canonical })),
    canonicalNotPreferredOrigin: results
      .filter((r) => r.canonical && variantIssues(new URL(r.canonical, r.finalUrl).toString(), preferred).some((i) => i === "http" || i === "apex"))
      .map((r) => ({ url: r.url, canonical: r.canonical })),
    missingCanonical: results.filter((r) => r.status === 200 && !r.canonical).map((r) => r.url),
    missingTitle: results.filter((r) => r.status === 200 && !r.title).map((r) => r.url),
    titleTooLong: results.filter((r) => (r.titleLength ?? 0) > 60).map((r) => ({ url: r.url, length: r.titleLength, title: r.title })),
    missingMetaDescription: results.filter((r) => r.status === 200 && !r.metaDescriptionLength).map((r) => r.url),
    h1NotExactlyOne: results.filter((r) => r.status === 200 && r.h1Count !== 1).map((r) => ({ url: r.url, h1Count: r.h1Count })),
    thinContent: results.filter((r) => r.status === 200 && r.wordCount < 300).map((r) => ({ url: r.url, words: r.wordCount })),
    invalidJsonLd: results.filter((r) => r.jsonLdTypes.includes("(invalid JSON-LD)")).map((r) => r.url),
    duplicateTitles: Object.entries(
      results.reduce<Record<string, string[]>>((a, r) => {
        if (r.title) (a[r.title] ??= []).push(r.url);
        return a;
      }, {})
    )
      .filter(([, v]) => v.length > 1)
      .map(([title, urls]) => ({ title, urls })),
    orphanPages: pages.filter((u) => inCount(u) === 0),
    weaklyLinked: pages.filter((u) => inCount(u) > 0 && inCount(u) <= 2).map((u) => ({ url: u, inboundLinks: inCount(u) })),
    internalLinksToNonPreferredVariants: badVariantLinks,
    notIndexedWithInboundLinks: [...notIndexed].map((u) => ({ url: u, inboundLinks: inCount(u) })),
  };

  return {
    siteUrl: site,
    preferredOrigin: preferred,
    crawled: results.length,
    sitemapUrls: sm.urls.length,
    note: [
      results.length < sm.urls.length ? `Crawled first ${results.length} of ${sm.urls.length} sitemap URLs (raise maxPages).` : "",
      issues.rateLimitedByCdn.length
        ? `${issues.rateLimitedByCdn.length} pages were rate-limited by the CDN (429/503) for this crawler, so their on-page/link data is missing. Lower concurrency or allowlist CRAWL_USER_AGENT. This is not what Googlebot sees; check gsc_inspect_url pageFetchState.`
        : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined,
    counts: Object.fromEntries(Object.entries(issues).map(([k, v]) => [k, v.length])),
    mostLinkedPages: [...inbound.entries()]
      .map(([k, s]) => ({ page: k, inboundLinks: s.size }))
      .sort((a, b) => b.inboundLinks - a.inboundLinks)
      .slice(0, 15),
    issues: Object.fromEntries(Object.entries(issues).map(([k, v]) => [k, lim(v as unknown[])])),
  };
}
