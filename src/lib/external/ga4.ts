import { createAnalyticsData, type analyticsdata_v1beta } from "../../google-apis.js";
import type { GscService } from "../../gsc-client.js";
import { fetchAllRows, round } from "../analytics.js";
import { daysAgo } from "../dates.js";
import { pathOf } from "../urls.js";

const SCOPES = ["https://www.googleapis.com/auth/analytics.readonly"];

type ReportRequest = analyticsdata_v1beta.Schema$RunReportRequest;
type ReportResponse = analyticsdata_v1beta.Schema$RunReportResponse;

/** Runs one report on GA4_PROPERTY_ID, with setup hints when access is missing. */
async function runGa4Report(svc: GscService, requestBody: ReportRequest) {
  const property = process.env.GA4_PROPERTY_ID;
  if (!property) throw new Error("Set GA4_PROPERTY_ID (numeric GA4 property id) to use GA4 tools.");
  const ga = await createAnalyticsData(svc.getCredentials(), SCOPES);
  try {
    const res = await ga.properties.runReport({ property: `properties/${property}`, requestBody });
    return { property, data: res.data };
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 403) {
      throw new Error(
        `GA4 denied access. In GA4 Admin -> Property access management, add ${svc.getCredentials().client_email} as Viewer, and enable the "Google Analytics Data API" in Google Cloud.`
      );
    }
    throw err;
  }
}

const ORGANIC_ONLY = {
  filter: {
    fieldName: "sessionDefaultChannelGroup",
    stringFilter: { matchType: "EXACT", value: "Organic Search" },
  },
};

/** GA4 landing-page engagement + key events, joined with GSC clicks by path. */
export async function ga4LandingPages(
  svc: GscService,
  p: { siteUrl?: string; days: number; organicOnly: boolean; limit: number }
) {
  const startDate = daysAgo(p.days);
  const endDate = daysAgo(1);
  const { property, data } = await runGa4Report(svc, {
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
    dimensionFilter: p.organicOnly ? ORGANIC_ONLY : undefined,
    orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
    limit: "10000",
  });

  const gsc = await fetchAllRows(svc, { siteUrl: p.siteUrl, startDate, endDate, dimensions: ["page"] });
  const gscByPath = new Map<string, { clicks: number; impressions: number }>();
  for (const r of gsc.rows) {
    const k = pathOf(r.page ?? "");
    const cur = gscByPath.get(k) ?? { clicks: 0, impressions: 0 };
    cur.clicks += r.clicks;
    cur.impressions += r.impressions;
    gscByPath.set(k, cur);
  }

  const rows = (data.rows ?? []).map((r) => {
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

export interface EventCount {
  event: string;
  people: number;
  count: number;
}

/** The report request for ga4Events (exported for tests). */
export function eventsRequest(p: { startDate: string; endDate: string; organicOnly: boolean; events?: string[]; limit: number }): ReportRequest {
  const filters = [
    ...(p.organicOnly ? [ORGANIC_ONLY] : []),
    ...(p.events?.length
      ? [{ filter: { fieldName: "eventName", inListFilter: { values: [...new Set(p.events)], caseSensitive: true } } }]
      : []),
  ];
  return {
    dateRanges: [{ startDate: p.startDate, endDate: p.endDate }],
    dimensions: [{ name: "eventName" }],
    metrics: [{ name: "totalUsers" }, { name: "eventCount" }],
    dimensionFilter: filters.length > 1 ? { andGroup: { expressions: filters } } : filters[0],
    orderBys: [{ metric: { metricName: "totalUsers" }, desc: true }],
    limit: String(p.events?.length ? new Set(p.events).size : p.limit),
  };
}

/** Rows as returned by GA4, or in the order of `events` with zero for the missing ones. */
export function shapeEvents(data: ReportResponse, events?: string[]): { rows: EventCount[]; notSeen: string[] } {
  const rows = (data.rows ?? []).map((r) => ({
    event: r.dimensionValues?.[0]?.value ?? "",
    people: Number(r.metricValues?.[0]?.value ?? 0),
    count: Number(r.metricValues?.[1]?.value ?? 0),
  }));
  if (!events?.length) return { rows, notSeen: [] };
  const byName = new Map(rows.map((r) => [r.event, r]));
  const wanted = [...new Set(events)];
  return {
    rows: wanted.map((event) => byName.get(event) ?? { event, people: 0, count: 0 }),
    notSeen: wanted.filter((event) => !byName.has(event)),
  };
}

/** People and event counts per event name. Independent counts, not a funnel. */
export async function ga4Events(
  svc: GscService,
  p: { days: number; organicOnly: boolean; events?: string[]; limit: number }
) {
  const startDate = daysAgo(p.days);
  const endDate = daysAgo(1);
  const { property, data } = await runGa4Report(svc, eventsRequest({ ...p, startDate, endDate }));
  const { rows, notSeen } = shapeEvents(data, p.events);
  return {
    property,
    dateRange: { startDate, endDate },
    channel: p.organicOnly ? "Organic Search" : "all",
    events: rows,
    eventsNotSeen: p.events?.length ? notSeen : undefined,
    eventNamesAvailable: p.events?.length ? undefined : (data.rowCount ?? rows.length),
    dataWithheldByGoogle: data.metadata?.subjectToThresholding || undefined,
    notes: [
      "Independent counts per event, NOT an ordered funnel: the people behind one event are not necessarily the people behind the next, and nothing here shows the order things happened in.",
      "The same person can appear under several events, so don't add people up. 'People' is GA4's totalUsers, an estimate based on browsers and devices.",
      ...(notSeen.length ? ["Zero means GA4 returned no data for that exact name in this period: check the spelling (case matters) and that the event is sent."] : []),
    ],
  };
}
