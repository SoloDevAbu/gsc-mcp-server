// Synthetic data only: no real property numbers belong in this repository.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GscService } from "../src/gsc-client.js";
import type { AnalyticsRow } from "../src/lib/analytics.js";
import { addDays, daysAgo } from "../src/lib/dates.js";
import { automationVerdict, buildQueryReport, classifyIntent, queryReport, siteMix, type Intent } from "../src/lib/query-report.js";

delete process.env.GSC_CTR_CURVE;
delete process.env.GSC_BRAND_REGEX;

const BRAND = /acme/i;
const row = (r: Partial<AnalyticsRow>): AnalyticsRow => ({ clicks: 0, impressions: 0, ctrPercent: 0, position: 5, ...r });
const daily = (volumes: number[], query = "q", start = "2025-01-01") =>
  volumes.map((impressions, i) => row({ query, date: addDays(start, i), impressions }));
const places = (list: Array<[string, string, number]>, query = "q") =>
  list.map(([country, device, impressions]) => row({ query, country, device, impressions }));

const STEADY = [100, 104, 98, 101, 99, 103, 95];
const UNEVEN = [10, 300, 20, 250, 15, 90, 15];
const ONE_PLACE = places([["aaa", "DESKTOP", 500], ["bbb", "DESKTOP", 200]]);
const SPREAD = places([["aaa", "DESKTOP", 200], ["bbb", "MOBILE", 200], ["ccc", "DESKTOP", 150], ["ddd", "MOBILE", 150]]);
/** A site with a broad mix: no device or country pair dominates. */
const BROAD = places([["aaa", "DESKTOP", 3000], ["bbb", "MOBILE", 3000], ["ccc", "DESKTOP", 2000], ["ddd", "MOBILE", 2000]]);
const judge = (over: Partial<AnalyticsRow>, where = ONE_PLACE, when = daily(STEADY), min = 100, site = BROAD) =>
  automationVerdict(row({ impressions: 700, position: 7, ...over }), where, when, siteMix(site), min);

test("classifyIntent puts each search in one group", () => {
  const cases: Array<[string, Intent]> = [
    ["acme alternatives", "brand"],
    ["acme product hunt", "brand"],
    ["product hunt alternatives", "competitor_alternatives"],
    ["sites like BetaList", "competitor_alternatives"],
    ["uneed vs fazier", "competitor_alternatives"],
    ["what are the alternatives to product hunt", "competitor_alternatives"],
    ["how to launch on product hunt", "launch_directory"],
    ["betalist", "launch_directory"],
    ["submit your startup", "launch_directory"],
    ["free saas directory list", "launch_directory"],
    ["show hn", "launch_directory"],
    ["what is a cdn", "glossary"],
    ["what is a product launch", "glossary"],
    ["mvp meaning", "glossary"],
    ["alternatives to docker", "dev_tool_research"],
    ["what are the alternatives to docker", "dev_tool_research"],
    ["launchdarkly alternatives", "dev_tool_research"],
    ["express vs fastify", "dev_tool_research"],
    ["software like postman", "dev_tool_research"],
    ["best database tools", "dev_tool_research"],
    ["change directory linux", "other"],
    ["is redis free", "other"],
  ];
  for (const [query, intent] of cases) assert.equal(classifyIntent(query, BRAND), intent, query);
});

test("a custom competitor regex replaces the built-in list", () => {
  assert.equal(classifyIntent("rivalsite alternatives", BRAND, /rivalsite/i), "competitor_alternatives");
  assert.equal(classifyIntent("product hunt alternatives", BRAND, /rivalsite/i), "dev_tool_research");
});

test("flags a search with zero clicks and at least two signals", () => {
  const v = judge({});
  assert.equal(v.likelyAutomated, true);
  assert.equal(v.signalCount, 3);
  assert.equal(judge({}, ONE_PLACE, daily(UNEVEN)).signalCount, 2);
  assert.equal(judge({}, ONE_PLACE, daily(UNEVEN)).likelyAutomated, true);
});

test("one signal is not enough", () => {
  const v = judge({}, SPREAD);
  assert.equal(v.signals.steadyDaily.hit, true);
  assert.equal(v.passedGate, true);
  assert.equal(v.likelyAutomated, false);
});

test("the gate needs zero clicks, enough impressions and enough expected clicks", () => {
  assert.equal(judge({ clicks: 1 }).likelyAutomated, false);
  assert.equal(judge({}, ONE_PLACE, daily(STEADY), 701).likelyAutomated, false);
  const deep = judge({ position: 40 });
  assert.equal(deep.likelyAutomated, false);
  assert.equal(deep.signalCount, 3, "signals are still reported");
});

test("steadiness is judged in the busiest week, so an abrupt start and stop doesn't hide it", () => {
  const s = judge({}, SPREAD, daily([1, 2, 1, ...STEADY, 3, 0, 1])).signals.steadyDaily;
  assert.equal(s.hit, true);
  assert.equal(s.from, "2025-01-04");
  assert.equal(s.to, "2025-01-10");
});

test("a normal working week is not unusually steady, and missing days count as zero", () => {
  assert.equal(judge({}, SPREAD, daily([100, 100, 100, 100, 100, 50, 50])).signals.steadyDaily.hit, false);
  assert.equal(judge({}, SPREAD, daily([100, 100, 0, 100, 100, 100, 100])).signals.steadyDaily.hit, false);
});

test("a single-country, mostly mobile site doesn't get its ordinary searches flagged", () => {
  const local = places([["aaa", "MOBILE", 9400], ["aaa", "DESKTOP", 400], ["bbb", "MOBILE", 200]]);
  const search = places([["aaa", "MOBILE", 384], ["aaa", "DESKTOP", 16]]);
  const v = judge({ impressions: 400, position: 4 }, search, [], 100, local);
  assert.equal(v.passedGate, true);
  assert.deepEqual([v.signals.oneDevice.hit, v.signals.twoCountries.hit], [null, null]);
  assert.equal(v.signals.oneDevice.share, 0.96);
  assert.equal(v.signals.twoCountries.siteShare, 0.98);
  assert.equal(v.likelyAutomated, false);
});

test("on that same site, a search from elsewhere still stands out", () => {
  const local = places([["aaa", "MOBILE", 9400], ["aaa", "DESKTOP", 400], ["bbb", "MOBILE", 200]]);
  const v = judge({}, places([["yyy", "DESKTOP", 500], ["zzz", "DESKTOP", 200]]), daily(UNEVEN), 100, local);
  assert.deepEqual([v.signals.oneDevice.hit, v.signals.twoCountries.hit], [true, true]);
  assert.equal(v.likelyAutomated, true);
});

test("a share must be clearly above the site's own", () => {
  const site = places([["aaa", "DESKTOP", 8800], ["bbb", "MOBILE", 1200]]);
  const v = judge({}, places([["aaa", "DESKTOP", 670], ["ccc", "MOBILE", 30]]), [], 100, site);
  assert.equal(v.signals.oneDevice.hit, false, "96% against 87% is not clear enough");
});

test("a big search is compared with the rest of the site, not with itself", () => {
  const site = [...ONE_PLACE, ...places([["ccc", "MOBILE", 300]])];
  assert.equal(judge({}, ONE_PLACE, [], 100, site).signals.oneDevice.siteShare, 0);
  assert.equal(judge({}, ONE_PLACE, [], 100, ONE_PLACE).signals.oneDevice.hit, null, "nothing else to compare with");
});

test("signals without enough data are null and never count", () => {
  const none = judge({}, [], []);
  assert.deepEqual([none.signals.oneDevice.hit, none.signals.twoCountries.hit, none.signals.steadyDaily.hit], [null, null, null]);
  assert.equal(none.likelyAutomated, false);
  assert.equal(judge({}, places([["aaa", "DESKTOP", 300]])).signals.oneDevice.hit, null, "covers under half the search");
  assert.equal(judge({}, SPREAD, daily([100, 100, 100])).signals.steadyDaily.hit, null);
});

const queryRows = [
  row({ query: "alternatives to widgetdb", impressions: 700, position: 7 }),
  row({ query: "product hunt alternatives", impressions: 50, clicks: 5, position: 3 }),
  row({ query: "what is a widget", impressions: 40, clicks: 1, position: 9 }),
];
const input = {
  totals: { clicks: 10, impressions: 1000, ctrPercent: 1, position: 8 },
  queryRows,
  // Deliberately different sums: only the query rows may feed the totals.
  countryDeviceRows: places([["aaa", "DESKTOP", 650], ["bbb", "DESKTOP", 5]], "alternatives to widgetdb"),
  dateRows: daily(STEADY, "alternatives to widgetdb"),
  siteRows: BROAD,
  pageRows: [
    row({ query: "alternatives to widgetdb", page: "https://example.com/a", impressions: 900 }),
    row({ query: "alternatives to widgetdb", page: "https://example.com/b", impressions: 20 }),
  ],
};

test("totals come from query-only rows and always add up", () => {
  const r = buildQueryReport(input, { brand: BRAND, minImpressions: 100, limit: 10 });
  assert.equal(r.totals.visibleSearches.impressions, 790);
  assert.equal(r.totals.likelyAutomated.impressions, 700);
  assert.equal(r.totals.visibleWithoutLikelyAutomated.impressions, 90);
  assert.equal(r.totals.propertyWithoutLikelyAutomated.impressions, 300);
  assert.equal(r.totals.propertyWithoutLikelyAutomated.ctrPercent, 3.33);
  assert.deepEqual(r.totals.anonymised, { clicks: 4, impressions: 210, shareOfPropertyImpressions: 0.21 });
  const perIntent = r.intents.reduce((n, i) => n + i.withoutLikelyAutomated.impressions + i.likelyAutomated.impressions, 0);
  assert.equal(perIntent, 790);
});

test("flagged searches leave their intent group's list but keep their numbers and signals", () => {
  const r = buildQueryReport(input, { brand: BRAND, minImpressions: 100, limit: 10 });
  const dev = r.intents.find((i) => i.intent === "dev_tool_research")!;
  assert.equal(dev.likelyAutomated.impressions, 700);
  assert.deepEqual(dev.topSearches, []);
  assert.equal(r.likelyAutomatedSearches.searches[0].query, "alternatives to widgetdb");
  assert.equal(r.likelyAutomatedSearches.searches[0].topPage, "https://example.com/a");
  assert.equal(r.likelyAutomatedSearches.searches[0].signals.oneDevice.hit, true);
});

test("a cut-off list says how many are missing", () => {
  const names = ["alternatives to widgetdb", "alternatives to gadgetdb", "alternatives to gizmodb"];
  const many = {
    ...input,
    queryRows: names.map((query) => row({ query, impressions: 700, position: 7 })),
    countryDeviceRows: names.flatMap((n) => places([["aaa", "DESKTOP", 700]], n)),
    dateRows: names.flatMap((n) => daily(STEADY, n)),
  };
  const { likelyAutomatedSearches: l } = buildQueryReport(many, { brand: BRAND, minImpressions: 100, limit: 1 });
  assert.deepEqual([l.count, l.omitted, l.searches.length], [3, 2, 1]);
});

test("cut-off query rows are not passed off as anonymised searches", () => {
  const r = buildQueryReport({ ...input, queryRowsTruncated: true }, { brand: BRAND, minImpressions: 100, limit: 10 });
  assert.equal(r.totals.anonymised, undefined);
});

test("an empty property gives zeros, not errors", () => {
  const r = buildQueryReport(
    { totals: { clicks: 0, impressions: 0, ctrPercent: 0, position: 0 }, queryRows: [], countryDeviceRows: [], dateRows: [], pageRows: [], siteRows: [] },
    { brand: BRAND, minImpressions: 100, limit: 10 }
  );
  assert.equal(r.totals.propertyWithoutLikelyAutomated.ctrPercent, 0);
  assert.equal(r.totals.anonymised?.shareOfPropertyImpressions, 0);
});

test("queryReport fetches each breakdown and ignores unfinished days for steadiness", async () => {
  const asked: string[] = [];
  const steadyThenPartial = [...STEADY, 100, 100, 5, 1];
  const start = daysAgo(steadyThenPartial.length - 1);
  const rowsFor: Record<string, Array<{ keys: string[]; impressions: number }>> = {
    "": [{ keys: [], impressions: 1200 }],
    query: [{ keys: ["alternatives to widgetdb"], impressions: 900 }],
    "query,country,device": [{ keys: ["alternatives to widgetdb", "aaa", "DESKTOP"], impressions: 850 }],
    "query,date": steadyThenPartial.map((impressions, i) => ({ keys: ["alternatives to widgetdb", addDays(start, i)], impressions })),
    "query,page": [{ keys: ["alternatives to widgetdb", "https://example.com/a"], impressions: 900 }],
    "country,device": [{ keys: ["aaa", "DESKTOP"], impressions: 900 }, { keys: ["bbb", "MOBILE"], impressions: 300 }],
  };
  const svc = {
    site: async () => "sc-domain:example.com",
    rawQuery: async (_: string, body: { dimensions: string[] }) => {
      const key = body.dimensions.join(",");
      asked.push(key);
      return { rows: rowsFor[key].map((r) => ({ clicks: 0, ctr: 0, position: 7, ...r })) };
    },
  } as unknown as GscService;
  const r = await queryReport(svc, { days: 28, minImpressions: 100, limit: 10 });
  assert.deepEqual(asked.sort(), Object.keys(rowsFor).sort());
  assert.equal(r.likelyAutomatedSearches.count, 1);
  assert.ok(r.likelyAutomatedSearches.searches[0].signals.steadyDaily.to! <= daysAgo(3));
  assert.match(r.notes.join(" "), /never proof/);
  assert.match(r.notes.join(" "), /anonymised/);
});
