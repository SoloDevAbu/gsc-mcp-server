import assert from "node:assert/strict";
import { test } from "node:test";
import type { GscService } from "../src/gsc-client.js";
import { eventsRequest, ga4Events, ga4LandingPages, shapeEvents } from "../src/lib/external/ga4.js";

const range = { startDate: "2025-01-01", endDate: "2025-01-28", organicOnly: false, limit: 50 };
const data = {
  rows: [
    { dimensionValues: [{ value: "sign_up" }], metricValues: [{ value: "12" }, { value: "15" }] },
    { dimensionValues: [{ value: "purchase" }], metricValues: [{ value: "3" }, { value: "4" }] },
  ],
};

test("named events keep their order, with zero for missing ones", () => {
  const r = shapeEvents(data, ["purchase", "begin_checkout", "sign_up", "purchase"]);
  assert.deepEqual(r.rows, [
    { event: "purchase", people: 3, count: 4 },
    { event: "begin_checkout", people: 0, count: 0 },
    { event: "sign_up", people: 12, count: 15 },
  ]);
  assert.deepEqual(r.notSeen, ["begin_checkout"]);
});

test("without names every returned event is listed", () => {
  assert.deepEqual(shapeEvents(data).rows.map((r) => r.event), ["sign_up", "purchase"]);
  assert.deepEqual(shapeEvents({}).rows, []);
});

test("the request filters by name and channel only when asked", () => {
  assert.equal(eventsRequest(range).dimensionFilter, undefined);
  assert.equal(eventsRequest(range).limit, "50");
  const named = eventsRequest({ ...range, events: ["a", "b", "a"] });
  assert.deepEqual(named.dimensionFilter?.filter?.inListFilter?.values, ["a", "b"]);
  assert.equal(named.limit, "2");
  assert.equal(eventsRequest({ ...range, events: ["a"], organicOnly: true }).dimensionFilter?.andGroup?.expressions?.length, 2);
});

test("both GA4 tools ask for the property id when it is not set", async () => {
  delete process.env.GA4_PROPERTY_ID;
  const svc = {} as GscService;
  await assert.rejects(ga4Events(svc, { days: 28, organicOnly: false, limit: 5 }), /GA4_PROPERTY_ID/);
  await assert.rejects(ga4LandingPages(svc, { days: 28, organicOnly: true, limit: 5 }), /GA4_PROPERTY_ID/);
});
