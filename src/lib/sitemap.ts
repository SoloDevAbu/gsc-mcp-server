import { gunzipSync } from "node:zlib";

export interface SitemapUrl {
  loc: string;
  lastmod?: string;
  sitemap: string;
}

const UA = "gsc-mcp-server/2.0 (+sitemap reader)";

function decodeXml(s: string) {
  return s
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

async function fetchXml(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Sitemap ${url} returned HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const isGz = buf[0] === 0x1f && buf[1] === 0x8b;
  return (isGz ? gunzipSync(buf) : buf).toString("utf8");
}

function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:\\w+:)?${tag}[\\s>][\\s\\S]*?</(?:\\w+:)?${tag}>`, "gi");
  return xml.match(re) ?? [];
}

function field(block: string, tag: string): string | undefined {
  const m = block.match(new RegExp(`<(?:\\w+:)?${tag}>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "i"));
  return m ? decodeXml(m[1]) : undefined;
}

/** Reads sitemaps (and nested sitemap indexes, .gz included) into a de-duplicated URL list. */
export async function readSitemaps(
  sitemapUrls: string[],
  opts: { maxDepth?: number; maxUrls?: number } = {}
): Promise<{ urls: SitemapUrl[]; errors: string[]; sitemapsRead: string[] }> {
  const maxDepth = opts.maxDepth ?? 3;
  const maxUrls = opts.maxUrls ?? 50000;
  const seen = new Set<string>();
  const urls = new Map<string, SitemapUrl>();
  const errors: string[] = [];
  const sitemapsRead: string[] = [];

  async function visit(url: string, depth: number) {
    if (seen.has(url) || depth > maxDepth || urls.size >= maxUrls) return;
    seen.add(url);
    let xml: string;
    try {
      xml = await fetchXml(url);
    } catch (e) {
      errors.push((e as Error).message);
      return;
    }
    sitemapsRead.push(url);
    if (/<(?:\w+:)?sitemapindex[\s>]/i.test(xml)) {
      for (const b of blocks(xml, "sitemap")) {
        const loc = field(b, "loc");
        if (loc) await visit(loc, depth + 1);
      }
      return;
    }
    for (const b of blocks(xml, "url")) {
      const loc = field(b, "loc");
      if (!loc || urls.has(loc)) continue;
      urls.set(loc, { loc, lastmod: field(b, "lastmod"), sitemap: url });
      if (urls.size >= maxUrls) break;
    }
  }

  for (const s of sitemapUrls) await visit(s, 0);
  return { urls: [...urls.values()], errors, sitemapsRead };
}
