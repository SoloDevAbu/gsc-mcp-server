import type { GscService } from "../gsc-client.js";
import {
  AnalyticsRow,
  DataState,
  Metrics,
  QueryResult,
  defaultBrandRegex,
  fetchAllRows,
  fetchTotals,
  round,
  sumRows,
} from "./analytics.js";
import { expectedCtrPercent } from "./ctr-curve.js";
import { addDays, daysAgo } from "./dates.js";

// ---------- Intent ----------
export const INTENTS = [
  "brand",
  "competitor_alternatives",
  "launch_directory",
  "glossary",
  "dev_tool_research",
  "other",
] as const;
export type Intent = (typeof INTENTS)[number];

export const INTENT_MEANING: Record<Intent, string> = {
  brand: "Names this site.",
  competitor_alternatives: "Compares or replaces a rival launch platform (Product Hunt, BetaList, Uneed and similar).",
  launch_directory: "Launching, submitting or listing a product, including searches that just name a launch platform.",
  glossary: "Asks what a term means.",
  dev_tool_research: "Compares or replaces other software, e.g. 'alternatives to docker'.",
  other: "None of the above.",
};

/** Launch platforms that compete with a launch directory. */
export const RIVAL_PLATFORMS =
  /\b(product\s?hunt|beta\s?list|uneed|fazier|dev\s?hunt|micro\s?launch|tiny\s?launch|peer\s?list|peer\s?push|launching\s?next|indie\s?hackers|beta\s?page|startup\s?stash|side\s?projectors|smol\s?launch|open[\s-]launch|launch\s?igniter|saas\s?hub|alternative\s?to\.net)\b/i;

const COMPARISON =
  /\b(alternati(ves?|vas?|vos?|fs?)|competitors?|vs|versus|replacements?|equivalents?|instead of|(sites?|apps?|applications?|tools?|software|platforms?|something|websites?) (like|similar)|similar (to|sites?|apps?|tools?|software)|compar(e|ed|ing|ison))\b/i;

const GLOSSARY =
  /^(what('?s| is| are| does)( \S+){1,7}$|define\b|meaning of\b|definition of\b)|\b(meaning|definition|glossary|explained)$/i;

const LAUNCH =
  /\blaunch(es|ed|ing)?\b(?!\s?darkly)|\bshow hn\b|\bdirector(y|ies)\s+(submissions?|list|sites?|websites?)\b|\b(startup|start-up|saas|ai|tools?|apps?|products?|software|web|website|business|indie|maker|submission|submit)\s+(\w+\s+)?director(y|ies)\b|\b(submit|list|promote|post|share)\s+(your\s+|my\s+|a\s+|an\s+)?(new\s+)?(\w+\s+)?(startup|saas|app|product|tool|side project|project|website)\b/i;

const DEV_TOOL = /\b(best|top)\b.*\b(tools?|librar(y|ies)|frameworks?|databases?|software|orms?|apis?|sdks?|cli)\b/i;

/**
 * One intent per search, first match wins. A rival platform counts as
 * competitor_alternatives only with comparison wording; "product hunt launch tips" is
 * launch_directory.
 */
export function classifyIntent(query: string, brand: RegExp, rivals: RegExp = RIVAL_PLATFORMS): Intent {
  const q = query.toLowerCase().trim().replace(/\s+/g, " ");
  const compares = COMPARISON.test(q);
  const rival = rivals.test(q);
  if (brand.test(q)) return "brand";
  if (rival && compares) return "competitor_alternatives";
  if (!compares && GLOSSARY.test(q)) return "glossary";
  if (rival || LAUNCH.test(q)) return "launch_directory";
  if (compares || DEV_TOOL.test(q)) return "dev_tool_research";
  return "other";
}

// ---------- Likely automated ----------
export const AUTOMATION_RULES = {
  /** The zero clicks must be surprising: at least this many clicks expected for the position. */
  minExpectedClicks: 10,
  deviceShare: 0.95,
  topTwoCountryShare: 0.7,
  /**
   * A share also has to be this far above the rest of the site's share for the same device
   * or countries, so a local or mostly mobile site doesn't get its real searches flagged.
   * Countries get more room because they differ more between ordinary searches.
   */
  deviceShareAboveSite: 0.1,
  countryShareAboveSite: 0.25,
  /**
   * Daily volume is judged in the busiest run of this many days, because automated
   * searches tend to start and stop abruptly and quiet days around them hide the pattern.
   */
  steadyWindowDays: 7,
  /**
   * Standard deviation / mean at or below this is unusually steady. A normal working week
   * with half the volume at weekends is already about 0.26.
   */
  maxDailyVariation: 0.25,
  /** Shares are not judged when the breakdown rows cover less of the search than this. */
  minBreakdownCoverage: 0.5,
  minSignals: 2,
} as const;

/**
 * null = can't tell: too little data, or the site itself is already so concentrated that no
 * search could stand out. Never counts towards the verdict. `siteShare` is the rest of the
 * site's share for the same device or countries.
 */
export interface AutomationSignals {
  expectedClicks: number;
  oneDevice: { hit: boolean | null; device?: string; share?: number; siteShare?: number };
  twoCountries: { hit: boolean | null; countries?: string[]; share?: number; siteShare?: number };
  steadyDaily: { hit: boolean | null; from?: string; to?: string; meanPerDay?: number; variation?: number; shareOfVolume?: number };
}

export interface AutomationVerdict {
  /** Zero clicks, enough impressions and enough expected clicks. */
  passedGate: boolean;
  signalCount: number;
  likelyAutomated: boolean;
  signals: AutomationSignals;
}

function shares(rows: AnalyticsRow[], key: "device" | "country") {
  const by = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    const k = r[key] ?? "";
    by.set(k, (by.get(k) ?? 0) + r.impressions);
    total += r.impressions;
  }
  return [...by.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, impressions]) => ({ name, share: total ? impressions / total : 0 }));
}

export interface SiteMix {
  total: number;
  device: Map<string, number>;
  country: Map<string, number>;
}

/** The property's own impressions by device and country, from rows without a query. */
export function siteMix(rows: AnalyticsRow[]): SiteMix {
  const mix: SiteMix = { total: 0, device: new Map(), country: new Map() };
  for (const r of rows) {
    mix.total += r.impressions;
    for (const key of ["device", "country"] as const)
      mix[key].set(r[key] ?? "", (mix[key].get(r[key] ?? "") ?? 0) + r.impressions);
  }
  return mix;
}

/** Is the search concentrated on its top values, and clearly more so than the rest of the site? */
function concentration(
  rows: AnalyticsRow[],
  key: "device" | "country",
  top: number,
  site: SiteMix,
  minShare: number,
  minAboveSite: number
) {
  const names = shares(rows, key).slice(0, top);
  const share = names.reduce((n, x) => n + x.share, 0);
  const own = rows.reduce((n, r) => n + r.impressions, 0);
  // The search itself is taken out, so a big one isn't compared with its own traffic.
  const rest = site.total - own;
  const inSite = names.reduce((n, x) => n + (site[key].get(x.name) ?? 0), 0) - share * own;
  const siteShare = rest > 0 ? Math.min(1, Math.max(0, inSite / rest)) : undefined;
  const canStandOut = siteShare !== undefined && siteShare <= 1 - minAboveSite;
  return {
    names: names.map((x) => x.name),
    hit: canStandOut ? share >= minShare && share - siteShare >= minAboveSite : null,
    share: round(share),
    siteShare: siteShare === undefined ? undefined : round(siteShare),
  };
}

/** Steadiness over the busiest window. Days without a row count as zero. */
function dailySteadiness(rows: AnalyticsRow[]): AutomationSignals["steadyDaily"] {
  const R = AUTOMATION_RULES;
  const byDate = new Map<string, number>();
  for (const r of rows) if (r.date && r.impressions) byDate.set(r.date, (byDate.get(r.date) ?? 0) + r.impressions);
  const seen = [...byDate.keys()].sort();
  if (!seen.length) return { hit: null };
  const days: Array<{ date: string; impressions: number }> = [];
  for (let d = seen[0]; d <= seen[seen.length - 1]; d = addDays(d, 1)) days.push({ date: d, impressions: byDate.get(d) ?? 0 });
  if (days.length < R.steadyWindowDays) return { hit: null };

  const volume = (list: typeof days) => list.reduce((n, d) => n + d.impressions, 0);
  let window = days.slice(0, R.steadyWindowDays);
  for (let i = 1; i + R.steadyWindowDays <= days.length; i++) {
    const next = days.slice(i, i + R.steadyWindowDays);
    if (volume(next) > volume(window)) window = next;
  }
  const mean = volume(window) / window.length;
  const variation = Math.sqrt(window.reduce((n, d) => n + (d.impressions - mean) ** 2, 0) / window.length) / mean;
  return {
    hit: variation <= R.maxDailyVariation,
    from: window[0].date,
    to: window[window.length - 1].date,
    meanPerDay: round(mean, 1),
    variation: round(variation),
    shareOfVolume: round(volume(window) / volume(days)),
  };
}

const expectedClicksFor = (m: Metrics) => (m.impressions * expectedCtrPercent(m.position)) / 100;

const passesGate = (m: Metrics, minImpressions: number) =>
  m.clicks === 0 && m.impressions >= minImpressions && expectedClicksFor(m) >= AUTOMATION_RULES.minExpectedClicks;

/**
 * Judges one search. `metrics` must come from the query-only row; the country/device and
 * date rows are used only for shares and steadiness, because splitting by more
 * dimensions changes the counts.
 */
export function automationVerdict(
  metrics: Metrics,
  countryDeviceRows: AnalyticsRow[],
  dateRows: AnalyticsRow[],
  site: SiteMix,
  minImpressions: number
): AutomationVerdict {
  const R = AUTOMATION_RULES;
  const expectedClicks = expectedClicksFor(metrics);
  const covered = countryDeviceRows.reduce((a, r) => a + r.impressions, 0);
  const enough = covered > 0 && covered >= metrics.impressions * R.minBreakdownCoverage;
  const device = concentration(countryDeviceRows, "device", 1, site, R.deviceShare, R.deviceShareAboveSite);
  const country = concentration(countryDeviceRows, "country", 2, site, R.topTwoCountryShare, R.countryShareAboveSite);

  const signals: AutomationSignals = {
    expectedClicks: round(expectedClicks, 1),
    oneDevice: enough
      ? { hit: device.hit, device: device.names[0], share: device.share, siteShare: device.siteShare }
      : { hit: null },
    twoCountries: enough
      ? { hit: country.hit, countries: country.names, share: country.share, siteShare: country.siteShare }
      : { hit: null },
    steadyDaily: dailySteadiness(dateRows),
  };
  const passedGate = passesGate(metrics, minImpressions);
  const signalCount = [signals.oneDevice, signals.twoCountries, signals.steadyDaily].filter((s) => s.hit).length;
  return { passedGate, signalCount, likelyAutomated: passedGate && signalCount >= R.minSignals, signals };
}

// ---------- Report ----------
export interface QueryReportInput {
  /** Property totals, including anonymised searches. */
  totals: Metrics;
  /** One row per search. The only source of reported numbers. */
  queryRows: AnalyticsRow[];
  countryDeviceRows: AnalyticsRow[];
  dateRows: AnalyticsRow[];
  pageRows: AnalyticsRow[];
  /** Property rows by country and device, without a query: the site's own mix. */
  siteRows: AnalyticsRow[];
  /** The query rows hit the row limit, so what is missing isn't only anonymised searches. */
  queryRowsTruncated?: boolean;
}

function groupByQuery(rows: AnalyticsRow[]) {
  const m = new Map<string, AnalyticsRow[]>();
  for (const r of rows) {
    const list = m.get(r.query ?? "");
    if (list) list.push(r);
    else m.set(r.query ?? "", [r]);
  }
  return m;
}

const share = (part: number, whole: number) => (whole ? round(part / whole, 3) : 0);

/** Builds the report from already fetched rows (no API calls). */
export function buildQueryReport(
  input: QueryReportInput,
  p: { brand: RegExp; rivals?: RegExp; minImpressions: number; limit: number }
) {
  const countryDevice = groupByQuery(input.countryDeviceRows);
  const dates = groupByQuery(input.dateRows);
  const pages = groupByQuery(input.pageRows);
  const site = siteMix(input.siteRows);

  const items = input.queryRows.map((row) => {
    const query = row.query ?? "";
    const top = (pages.get(query) ?? []).reduce<AnalyticsRow | undefined>(
      (best, r) => (!best || r.impressions > best.impressions ? r : best),
      undefined
    );
    return {
      row,
      topPage: top?.page,
      intent: classifyIntent(query, p.brand, p.rivals),
      verdict: automationVerdict(row, countryDevice.get(query) ?? [], dates.get(query) ?? [], site, p.minImpressions),
    };
  });
  type Item = (typeof items)[number];

  const byVolume = (a: Item, b: Item) => b.row.impressions - a.row.impressions;
  const sum = (list: Item[]) => ({ searches: list.length, ...sumRows(list.map((i) => i.row)) });
  const brief = (i: Item) => ({
    query: i.row.query,
    clicks: i.row.clicks,
    impressions: i.row.impressions,
    ctrPercent: i.row.ctrPercent,
    position: i.row.position,
    topPage: i.topPage,
  });
  const withSignals = (i: Item) => ({
    ...brief(i),
    intent: i.intent,
    signalCount: i.verdict.signalCount,
    signals: i.verdict.signals,
  });

  /** The biggest `limit` searches, and how many more there are. */
  const capped = (list: Item[]) => ({
    count: list.length,
    omitted: Math.max(0, list.length - p.limit),
    searches: list.slice(0, p.limit).map(withSignals),
  });

  const flagged = items.filter((i) => i.verdict.likelyAutomated).sort(byVolume);
  const rest = items.filter((i) => !i.verdict.likelyAutomated);
  const suspectsNotFlagged = rest.filter((i) => i.verdict.passedGate).sort(byVolume);
  const all = sum(items);
  const auto = sum(flagged);
  const impressionsLeft = input.totals.impressions - auto.impressions;

  return {
    totals: {
      property: input.totals,
      propertyWithoutLikelyAutomated: {
        clicks: input.totals.clicks,
        impressions: impressionsLeft,
        ctrPercent: impressionsLeft > 0 ? round((input.totals.clicks / impressionsLeft) * 100) : 0,
      },
      visibleSearches: all,
      visibleWithoutLikelyAutomated: sum(rest),
      likelyAutomated: { ...auto, shareOfPropertyImpressions: share(auto.impressions, input.totals.impressions) },
      anonymised: input.queryRowsTruncated
        ? undefined
        : {
            clicks: Math.max(0, input.totals.clicks - all.clicks),
            impressions: Math.max(0, input.totals.impressions - all.impressions),
            shareOfPropertyImpressions: share(
              Math.max(0, input.totals.impressions - all.impressions),
              input.totals.impressions
            ),
          },
    },
    intents: INTENTS.map((intent) => {
      const mine = items.filter((i) => i.intent === intent);
      const real = mine.filter((i) => !i.verdict.likelyAutomated);
      return {
        intent,
        meaning: INTENT_MEANING[intent],
        withoutLikelyAutomated: sum(real),
        likelyAutomated: sum(mine.filter((i) => i.verdict.likelyAutomated)),
        topSearches: real
          .sort((a, b) => b.row.clicks - a.row.clicks || byVolume(a, b))
          .slice(0, p.limit)
          .map(brief),
      };
    }),
    likelyAutomatedSearches: capped(flagged),
    zeroClickNotFlagged: capped(suspectsNotFlagged),
  };
}

/** Days Google may still be filling in; left out when judging daily steadiness. */
const FRESH_DAYS = 3;

interface SignalScope {
  siteUrl?: string;
  days: number;
  dataState?: DataState;
}

/** The breakdowns behind the signals. Web search only: the expected clicks are for web results. */
async function fetchSignalRows(svc: GscService, scope: SignalScope) {
  const [countryDevice, date, site] = await Promise.all([
    fetchAllRows(svc, { ...scope, dimensions: ["query", "country", "device"] }),
    fetchAllRows(svc, { ...scope, dimensions: ["query", "date"] }),
    fetchAllRows(svc, { ...scope, dimensions: ["country", "device"] }),
  ]);
  const settled = daysAgo(FRESH_DAYS);
  return {
    countryDeviceRows: countryDevice.rows,
    dateRows: date.rows.filter((r) => (r.date ?? "") <= settled),
    siteRows: site.rows,
    truncated: countryDevice.truncated || date.truncated || site.truncated,
  };
}

export interface AutomatedSearch {
  query: string;
  impressions: number;
  position: number;
  signals: AutomationSignals;
}

export interface AutomationLookup {
  searches: AutomatedSearch[];
  /** Set when the lookup failed; nothing was judged. */
  error?: string;
  /** The row limit was reached, so some searches or signals are missing. */
  incomplete: boolean;
}

/** gsc_query_report's default for minImpressions, used when other reports leave searches out. */
export const DEFAULT_MIN_IMPRESSIONS = 100;

/**
 * Likely automated searches for the period, biggest first. Pass `queryResult` when the
 * query-only rows for the same scope are already loaded. Never rejects: this is an optional
 * filter, so a failure must not take down the report that uses it.
 */
export async function findLikelyAutomated(
  svc: GscService,
  scope: SignalScope,
  queryResult?: QueryResult
): Promise<AutomationLookup> {
  try {
    return await lookUpAutomated(svc, scope, queryResult);
  } catch (e) {
    return { searches: [], error: (e as Error)?.message || String(e), incomplete: false };
  }
}

async function lookUpAutomated(svc: GscService, scope: SignalScope, queryResult?: QueryResult): Promise<AutomationLookup> {
  const { rows, truncated } = queryResult ?? (await fetchAllRows(svc, { ...scope, dimensions: ["query"] }));
  const suspects = rows.filter((r) => passesGate(r, DEFAULT_MIN_IMPRESSIONS));
  if (!suspects.length) return { searches: [], incomplete: truncated };
  const signalRows = await fetchSignalRows(svc, scope);
  const countryDevice = groupByQuery(signalRows.countryDeviceRows);
  const dates = groupByQuery(signalRows.dateRows);
  const site = siteMix(signalRows.siteRows);
  const searches = suspects
    .map((r) => {
      const query = r.query ?? "";
      const verdict = automationVerdict(r, countryDevice.get(query) ?? [], dates.get(query) ?? [], site, DEFAULT_MIN_IMPRESSIONS);
      return { query, impressions: r.impressions, position: r.position, verdict };
    })
    .filter((s) => s.verdict.likelyAutomated)
    .sort((a, b) => b.impressions - a.impressions)
    .map(({ verdict, ...s }) => ({ ...s, signals: verdict.signals }));
  return { searches, incomplete: truncated || signalRows.truncated };
}

/** What a report left out, so nothing disappears silently. Impressions are per search, not per page. */
export function describeLeftOut(lookup: AutomationLookup, searches = lookup.searches) {
  const notes = lookup.error
    ? ["NOT CHECKED: looking for automated searches failed, so nothing was left out and some rows here may be automated."]
    : [
        searches.length
          ? "Left out because they look automated: a judgement from the listed signals, never proof. Set excludeLikelyAutomated to false to include them."
          : "No search that belongs in this report was judged likely automated.",
        ...(lookup.incomplete
          ? ["Row limit reached: some searches could not be judged, so automated ones may still be included. Use fewer days."]
          : []),
      ];
  return {
    checked: !lookup.error,
    allJudged: !lookup.error && !lookup.incomplete,
    count: searches.length,
    impressions: searches.reduce((n, s) => n + s.impressions, 0),
    searches,
    error: lookup.error,
    note: notes.join(" "),
  };
}

export async function queryReport(
  svc: GscService,
  p: {
    siteUrl?: string;
    days: number;
    minImpressions: number;
    brandRegex?: string;
    competitorRegex?: string;
    dataState?: DataState;
    limit: number;
  }
) {
  const siteUrl = await svc.site(p.siteUrl);
  const brand = p.brandRegex ? new RegExp(p.brandRegex, "i") : defaultBrandRegex(siteUrl);
  const rivals = p.competitorRegex ? new RegExp(p.competitorRegex, "i") : RIVAL_PLATFORMS;
  const base = { siteUrl, days: p.days, dataState: p.dataState };
  const [totals, byQuery, signalRows, byPage] = await Promise.all([
    fetchTotals(svc, { ...base, dimensions: [] }),
    fetchAllRows(svc, { ...base, dimensions: ["query"] }),
    fetchSignalRows(svc, base),
    fetchAllRows(svc, { ...base, dimensions: ["query", "page"] }),
  ]);
  const truncated = [byQuery, signalRows, byPage].some((r) => r.truncated);

  return {
    siteUrl,
    dateRange: { startDate: byQuery.startDate, endDate: byQuery.endDate },
    searchType: "web",
    brandRegex: brand.source,
    ...buildQueryReport(
      {
        totals,
        queryRows: byQuery.rows,
        countryDeviceRows: signalRows.countryDeviceRows,
        dateRows: signalRows.dateRows,
        pageRows: byPage.rows,
        siteRows: signalRows.siteRows,
        queryRowsTruncated: byQuery.truncated,
      },
      { brand, rivals, minImpressions: p.minImpressions, limit: p.limit }
    ),
    rules: { minImpressions: p.minImpressions, ...AUTOMATION_RULES },
    truncated,
    notes: [
      "'Likely automated' is a judgement from the listed signals, never proof. Zero clicks can also come from a weak title or an answer shown on the results page.",
      "Google hides rare (anonymised) searches. They are in the property totals but cannot be classified or checked for automation.",
      "Counts, CTR and position come from query-only rows. Device, country and date rows are used only for the signals, because extra dimensions change the numbers.",
      "Intent comes from wording alone; each search gets the first matching intent.",
      ...(truncated ? ["Row limit reached: some searches or signals are missing. Use fewer days."] : []),
    ],
  };
}
