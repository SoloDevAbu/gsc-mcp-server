/** PageSpeed Insights v5: Lighthouse lab data + CrUX field data (Core Web Vitals). */

interface PsiMetric {
  percentile?: number;
  category?: string;
}

const FIELD_METRICS: Record<string, string> = {
  LARGEST_CONTENTFUL_PAINT_MS: "lcpMs",
  INTERACTION_TO_NEXT_PAINT: "inpMs",
  CUMULATIVE_LAYOUT_SHIFT_SCORE: "cls",
  FIRST_CONTENTFUL_PAINT_MS: "fcpMs",
  EXPERIMENTAL_TIME_TO_FIRST_BYTE: "ttfbMs",
};

function field(exp?: { metrics?: Record<string, PsiMetric>; overall_category?: string; id?: string }) {
  if (!exp?.metrics) return null;
  const out: Record<string, unknown> = { overall: exp.overall_category, scope: exp.id };
  for (const [k, name] of Object.entries(FIELD_METRICS)) {
    const m = exp.metrics[k];
    if (!m) continue;
    const value = k === "CUMULATIVE_LAYOUT_SHIFT_SCORE" && m.percentile !== undefined ? m.percentile / 100 : m.percentile;
    out[name] = { p75: value, rating: m.category };
  }
  return out;
}

export async function runPsi(url: string, strategy: "mobile" | "desktop") {
  const qs = new URLSearchParams({ url, strategy, category: "performance" });
  if (process.env.PSI_API_KEY) qs.set("key", process.env.PSI_API_KEY);
  const res = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${qs}`);
  const json = (await res.json()) as any;
  if (!res.ok) {
    const msg = json?.error?.message ?? `HTTP ${res.status}`;
    throw new Error(
      res.status === 429
        ? `PageSpeed quota exceeded (${msg}). Set PSI_API_KEY for a higher quota.`
        : `PageSpeed error for ${url}: ${msg}`
    );
  }
  const audits = json.lighthouseResult?.audits ?? {};
  const num = (id: string) => audits[id]?.numericValue as number | undefined;
  const opportunities = Object.values(audits as Record<string, any>)
    .filter((a) => a?.details?.type === "opportunity" && (a.numericValue ?? 0) > 100)
    .sort((a, b) => (b.numericValue ?? 0) - (a.numericValue ?? 0))
    .slice(0, 6)
    .map((a) => ({ id: a.id, title: a.title, savingsMs: Math.round(a.numericValue) }));

  return {
    url,
    strategy,
    performanceScore:
      json.lighthouseResult?.categories?.performance?.score !== undefined
        ? Math.round(json.lighthouseResult.categories.performance.score * 100)
        : null,
    lab: {
      lcpMs: num("largest-contentful-paint"),
      cls: num("cumulative-layout-shift"),
      tbtMs: num("total-blocking-time"),
      fcpMs: num("first-contentful-paint"),
      speedIndexMs: num("speed-index"),
      ttfbMs: num("server-response-time"),
    },
    fieldUrl: field(json.loadingExperience),
    fieldOrigin: field(json.originLoadingExperience),
    topOpportunities: opportunities,
  };
}
