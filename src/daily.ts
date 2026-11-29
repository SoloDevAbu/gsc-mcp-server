#!/usr/bin/env node
/**
 * Daily collection job (no data loss). Schedule once a day:
 *   node dist/daily.js
 * 1. Snapshot analytics into SQLite (web + image) so history survives GSC's 16-month window.
 * 2. Re-inspect URLs older than 7 days (index coverage stays current, well under quota).
 * 3. Save the full prioritized audit as JSON: <GSC_DATA_DIR>/reports/YYYY-MM-DD.json
 * Weekly (Mondays) it also crawls the site.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GscService } from "./gsc-client.js";
import { fullSiteAudit } from "./lib/audit.js";
import { auditIndexCoverage } from "./lib/coverage.js";
import { snapshot } from "./lib/history.js";
import { dataDir } from "./lib/store.js";

const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (existsSync(envFile)) {
  const preset = { ...process.env };
  process.loadEnvFile(envFile);
  Object.assign(process.env, preset);
}

const dir = dataDir();
mkdirSync(join(dir, "reports"), { recursive: true });
const log = (msg: string) => {
  const line = `${new Date().toISOString()} ${msg}\n`;
  appendFileSync(join(dir, "daily.log"), line);
  process.stderr.write(line);
};

async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    const r = await fn();
    log(`OK   ${name}`);
    return r;
  } catch (e) {
    log(`FAIL ${name}: ${(e as Error).message}`);
    process.exitCode = 1;
    return undefined;
  }
}

const svc = new GscService();
const today = new Date().toISOString().slice(0, 10);

for (const searchType of ["web", "image"]) {
  const s = await step(`snapshot ${searchType}`, () => snapshot(svc, { searchType }));
  if (s) log(`     ${searchType}: ${s.rowsSaved} rows, history ${JSON.stringify(s.storedHistory)}`);
}

const cov = await step("index coverage", () =>
  auditIndexCoverage(svc, {
    source: "both",
    maxUrls: 400,
    staleAfterDays: 7,
    concurrency: 8,
    analyticsDays: 90,
    listLimit: 1000,
  })
);
if (cov) log(`     inspected ${cov.run.inspectedThisRun}, states ${JSON.stringify(cov.summary.byCoverageState)}`);

const audit = await step("full audit", () =>
  fullSiteAudit(svc, { days: 28, includeCrawl: new Date().getDay() === 1, includeCwv: false, listLimit: 50 })
);
if (audit) {
  const file = join(dir, "reports", `${today}.json`);
  writeFileSync(file, JSON.stringify(audit, null, 1));
  log(`     report ${file} (${audit.actions.length} actions)`);
}
