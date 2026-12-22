// Synthetic data only: no real property numbers belong in this repository.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { GscService } from "../src/gsc-client.js";
import { fullSiteAudit } from "../src/lib/audit.js";
import { addDays, daysAgo } from "../src/lib/dates.js";
import { findLowCtr, findStrikingDistance } from "../src/lib/opportunities.js";

delete process.env.GSC_CTR_CURVE;
delete process.env.GSC_BRAND_REGEX;
delete process.env.GA4_PROPERTY_ID;
process.env.GSC_DATA_DIR = mkdtempSync(join(tmpdir(), "gsc-test-"));

const BOT = "alternatives to widgetdb";
const HUMAN = "widget hosting";
const PAGE = "https://example.com/a";
type Raw = { keys: string[]; impressions: number; position?: number; clicks?: number };

/** One automated and one ordinary search, both on the same page at position 7. */
function fakeService(over: Record<string, Raw[]> = {}) {
  const asked: string[] = [];
  const rows: Record<string, Raw[]> = {
    "": [{ keys: [], impressions: 2000 }],
    query: [{ keys: [BOT], impressions: 900 }, { keys: [HUMAN], impressions: 300, clicks: 1 }],
    "query,page": [{ keys: [BOT, PAGE], impressions: 950 }, { keys: [HUMAN, PAGE], impressions: 300, clicks: 1 }],
    "query,country,device": [
      { keys: [BOT, "aaa", "DESKTOP"], impressions: 900 },
      { keys: [HUMAN, "aaa", "DESKTOP"], impressions: 300 },
    ],
    "query,date": Array.from({ length: 10 }, (_, i) => ({ keys: [BOT, addDays(daysAgo(14), i)], impressions: 90 })),
    page: [{ keys: [PAGE], impressions: 1250 }],
    ...over,
  };
  const svc = {
    site: async () => "sc-domain:example.com",
    permissionLevel: async () => "siteFullUser",
    listSitemaps: async () => [],
    rawQuery: async (_: string, body: { dimensions: string[]; type: string }) => {
      const key = body.dimensions.join(",");
      asked.push(key);
      return { rows: (rows[key] ?? []).map((r) => ({ position: 7, clicks: 0, ...r, ctr: (r.clicks ?? 0) / r.impressions })) };
    },
  } as unknown as GscService;
  return { svc, asked };
}

const LOW = { days: 28, minImpressions: 30, maxPosition: 10, limit: 50 };
const STRIKING = { days: 28, minPosition: 4, maxPosition: 20, minImpressions: 10, limit: 50 };

test("low CTR leaves automated searches out and lists them with query-only impressions", async () => {
  const r = await findLowCtr(fakeService().svc, LOW);
  assert.deepEqual(r.opportunities.map((o) => o.query), [HUMAN]);
  assert.equal(r.totalMissedClicks, r.opportunities[0].missedClicks);
  assert.equal(r.likelyAutomatedLeftOut?.count, 1);
  assert.equal(r.likelyAutomatedLeftOut?.impressions, 900);
  assert.equal(r.likelyAutomatedLeftOut?.searches[0].query, BOT);
  assert.equal(r.likelyAutomatedLeftOut?.searches[0].signals.oneDevice.hit, true);
});

test("excludeLikelyAutomated: false keeps everything and skips the extra requests", async () => {
  const { svc, asked } = fakeService();
  const r = await findLowCtr(svc, { ...LOW, excludeLikelyAutomated: false });
  assert.deepEqual(r.opportunities.map((o) => o.query), [BOT, HUMAN]);
  assert.equal(r.likelyAutomatedLeftOut, undefined);
  assert.deepEqual(asked, ["query,page"]);
});

test("striking distance leaves them out of the list, the page summary and other queries", async () => {
  const r = await findStrikingDistance(fakeService().svc, STRIKING);
  assert.deepEqual(r.opportunities.map((o) => o.query), [HUMAN]);
  assert.deepEqual(r.opportunities[0].otherQueriesForPage, []);
  assert.equal(r.pageSummary[0].strikingImpressions, 300);
  assert.equal(r.likelyAutomatedLeftOut?.count, 1);
});

test("only searches that would have been in the report are listed as left out", async () => {
  const r = await findLowCtr(fakeService().svc, { ...LOW, maxPosition: 5 });
  assert.equal(r.likelyAutomatedLeftOut?.count, 0);
});

test("judged on the query-only row: a click there means it is not automated", async () => {
  const { svc, asked } = fakeService({ query: [{ keys: [BOT], impressions: 900, clicks: 1 }] });
  const r = await findLowCtr(svc, LOW);
  assert.ok(r.opportunities.some((o) => o.query === BOT));
  assert.ok(!asked.includes("query,date"), "no suspects, so no breakdowns are fetched");
});

test("other search types are not judged", async () => {
  const r = await findLowCtr(fakeService().svc, { ...LOW, searchType: "image" });
  assert.equal(r.opportunities.length, 2);
  assert.equal(r.likelyAutomatedLeftOut, undefined);
});

test("the full audit looks the signals up once and says what it left out", async () => {
  const { svc, asked } = fakeService();
  const base = { days: 28, includeCrawl: false, includeCwv: false, listLimit: 10 };
  const r = await fullSiteAudit(svc, base);
  for (const key of ["query", "query,country,device", "query,date"]) assert.equal(asked.filter((a) => a === key).length, 1, key);
  assert.equal((r.overview.likelyAutomatedLeftOut as { count: number }).count, 1);
  assert.deepEqual((r.details.lowCtr as Array<{ query?: string }>).map((o) => o.query), [HUMAN]);
  assert.match(r.actions.find((a) => a.area === "CTR")!.finding, /1 likely automated searches left out/);

  const all = await fullSiteAudit(fakeService().svc, { ...base, excludeLikelyAutomated: false });
  assert.equal((all.details.lowCtr as unknown[]).length, 2);
  assert.doesNotMatch(all.actions.find((a) => a.area === "CTR")!.finding, /left out/);
});
