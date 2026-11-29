import { google } from "googleapis";
import type { GscService } from "../../gsc-client.js";
import { fetchAllRows, round } from "../analytics.js";
import { daysAgo } from "../dates.js";
import { pathOf } from "../urls.js";

/** GA4 landing-page engagement + key events, joined with GSC clicks by path. */
export async function ga4LandingPages(
  svc: GscService,
  p: { siteUrl?: string; days: number; organicOnly: boolean; limit: number }
) {
  const property = process.env.GA4_PROPERTY_ID;
  if (!property) throw new Error("Set GA4_PROPERTY_ID (numeric GA4 property id) to use GA4 tools.");
  const auth = svc.getAuth(["https://www.googleapis.com/auth/analytics.readonly"]);
  const ga = google.analyticsdata({ version: "v1beta", auth });
  const startDate = daysAgo(p.days);
  const endDate = daysAgo(1);

  let res;
  try {
    res = await ga.properties.runReport({
      property: `properties/${property}`,
      requestBody: {
        dateRanges: [{ startDate, endDate }],
        dimensions: [{ name: "landingPage" }],
        metrics: [
          { name: "sessions" },
          { name: "engagedSessions" },
          { name: "engagementRate" },
          { name: "averageSessionDuration" },
          { name: "keyEvents" },
          { name: "totalUsers" },
        ],
        dimensionFilter: p.organicOnly
          ? {
              filter: {
                fieldName: "sessionDefaultChannelGroup",
                stringFilter: { matchType: "EXACT", value: "Organic Search" },
              },
            }
          : undefined,
        orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
        limit: "10000",
      },
    });
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 403) {
      throw new Error(
        `GA4 denied access. In GA4 Admin -> Property access management, add ${svc.getCredentials().client_email} as Viewer, and enable the "Google Analytics Data API" in Google Cloud.`
      );
    }
    throw err;
  }

  const gsc = await fetchAllRows(svc, { siteUrl: p.siteUrl, startDate, endDate, dimensions: ["page"] });
  const gscByPath = new Map<string, { clicks: number; impressions: number }>();
  for (const r of gsc.rows) {
    const k = pathOf(r.page ?? "");
    const cur = gscByPath.get(k) ?? { clicks: 0, impressions: 0 };
    cur.clicks += r.clicks;
    cur.impressions += r.impressions;
    gscByPath.set(k, cur);
  }

  const rows = (res.data.rows ?? []).map((r) => {
    const v = (i: number) => Number(r.metricValues?.[i]?.value ?? 0);
    const landing = r.dimensionValues?.[0]?.value ?? "";
    const path = landing.split("?")[0].replace(/\/+$/, "") || "/";
    const g = gscByPath.get(path);
    const sessions = v(0);
    return {
      landingPage: landing,
      sessions,
      engagedSessions: v(1),
      engagementRate: round(v(2), 3),
      avgSessionSeconds: Math.round(v(3)),
      keyEvents: v(4),
      keyEventRatePerSession: sessions ? round(v(4) / sessions, 3) : 0,
      users: v(5),
      gscClicks: g?.clicks ?? 0,
      gscImpressions: g?.impressions ?? 0,
    };
  });

  const totals = rows.reduce(
    (a, r) => ({ sessions: a.sessions + r.sessions, keyEvents: a.keyEvents + r.keyEvents }),
    { sessions: 0, keyEvents: 0 }
  );
  return {
    property,
    dateRange: { startDate, endDate },
    channel: p.organicOnly ? "Organic Search" : "all",
    totals,
    convertingPages: rows.filter((r) => r.keyEvents > 0).slice(0, p.limit),
    trafficNoConversions: rows.filter((r) => r.keyEvents === 0 && r.sessions >= 5).slice(0, p.limit),
    rows: rows.slice(0, p.limit),
  };
}
