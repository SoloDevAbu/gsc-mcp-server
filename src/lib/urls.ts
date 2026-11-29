export type VariantIssue = "http" | "apex" | "www" | "query" | "trailingSlash" | "uppercase";

/** Key that treats http/https, www/apex, trailing slash, query and hash as the same page. */
export function normalizeKey(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    let path = decodeURIComponent(u.pathname).toLowerCase();
    if (path.length > 1) path = path.replace(/\/+$/, "");
    return host + path;
  } catch {
    return raw.toLowerCase();
  }
}

export function pathOf(raw: string): string {
  try {
    const u = new URL(raw);
    const p = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
    return p || "/";
  } catch {
    return raw;
  }
}

export function originOf(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

/** Which ways a URL deviates from the preferred origin (e.g. https://www.example.com). */
export function variantIssues(raw: string, preferredOrigin: string): VariantIssue[] {
  const issues: VariantIssue[] = [];
  try {
    const u = new URL(raw);
    const pref = new URL(preferredOrigin);
    if (u.protocol === "http:" && pref.protocol === "https:") issues.push("http");
    const prefWww = pref.hostname.startsWith("www.");
    const uWww = u.hostname.startsWith("www.");
    const sameBase = u.hostname.replace(/^www\./, "") === pref.hostname.replace(/^www\./, "");
    if (sameBase && prefWww && !uWww) issues.push("apex");
    if (sameBase && !prefWww && uWww) issues.push("www");
    if (u.search) issues.push("query");
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) issues.push("trailingSlash");
    const decoded = (() => {
      try {
        return decodeURIComponent(u.pathname);
      } catch {
        return u.pathname;
      }
    })();
    if (decoded !== decoded.toLowerCase()) issues.push("uppercase");
  } catch {
    /* ignore */
  }
  return issues;
}

export const VARIANT_FIX: Record<VariantIssue, string> = {
  http: "301-redirect http:// to https:// (all paths) and only link to https:// internally.",
  apex: "301-redirect the bare domain to the www host.",
  www: "301-redirect www to the bare domain.",
  query:
    "Set <link rel=canonical> on parameter URLs to the clean URL, or noindex filter/sort pages (e.g. ?category=).",
  trailingSlash: "Pick one trailing-slash style and 301 the other.",
  uppercase: "301 uppercase paths to lowercase.",
};

/** Origin with the most impressions, or GSC_PREFERRED_ORIGIN. */
export function preferredOrigin(pages: Array<{ page?: string; impressions: number }>): string {
  if (process.env.GSC_PREFERRED_ORIGIN) return process.env.GSC_PREFERRED_ORIGIN.replace(/\/$/, "");
  const byOrigin = new Map<string, number>();
  for (const p of pages) {
    if (!p.page) continue;
    const o = originOf(p.page);
    if (o.startsWith("https://")) byOrigin.set(o, (byOrigin.get(o) ?? 0) + p.impressions);
  }
  return [...byOrigin.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}
