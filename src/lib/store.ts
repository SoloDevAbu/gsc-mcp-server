import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MappedInspection } from "./inspection.js";

let db: DatabaseSync | null = null;

export function dataDir(): string {
  return process.env.GSC_DATA_DIR || join(homedir(), ".gsc-mcp");
}

/** Local SQLite cache: inspections, quota counters, analytics history, crawl results. */
export function getDb(): DatabaseSync {
  if (db) return db;
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  db = new DatabaseSync(join(dir, "gsc.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS inspections (
      site TEXT NOT NULL, url TEXT NOT NULL, inspected_at TEXT NOT NULL,
      verdict TEXT, coverage_state TEXT, google_canonical TEXT, user_canonical TEXT,
      last_crawl TEXT, warnings TEXT, error TEXT, json TEXT,
      PRIMARY KEY (site, url)
    );
    CREATE TABLE IF NOT EXISTS inspection_quota (
      site TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (site, day)
    );
    CREATE TABLE IF NOT EXISTS analytics_daily (
      site TEXT NOT NULL, search_type TEXT NOT NULL, date TEXT NOT NULL,
      query TEXT NOT NULL, page TEXT NOT NULL,
      clicks INTEGER, impressions INTEGER, ctr REAL, position REAL,
      PRIMARY KEY (site, search_type, date, query, page)
    );
    CREATE TABLE IF NOT EXISTS analytics_totals (
      site TEXT NOT NULL, search_type TEXT NOT NULL, date TEXT NOT NULL,
      clicks INTEGER, impressions INTEGER, ctr REAL, position REAL,
      PRIMARY KEY (site, search_type, date)
    );
    CREATE TABLE IF NOT EXISTS crawl_pages (
      site TEXT NOT NULL, url TEXT NOT NULL, crawled_at TEXT NOT NULL, json TEXT,
      PRIMARY KEY (site, url)
    );
  `);
  return db;
}

export interface CachedInspection {
  url: string;
  inspected_at: string;
  verdict: string | null;
  coverage_state: string | null;
  google_canonical: string | null;
  user_canonical: string | null;
  last_crawl: string | null;
  warnings: string | null;
  error: string | null;
  json: string | null;
}

export function saveInspection(site: string, m: MappedInspection) {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO inspections
       (site, url, inspected_at, verdict, coverage_state, google_canonical, user_canonical, last_crawl, warnings, error, json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
    )
    .run(
      site,
      m.inspectionUrl,
      new Date().toISOString(),
      m.verdict ?? null,
      m.coverageState ?? null,
      m.googleCanonical ?? null,
      m.userCanonical ?? null,
      m.lastCrawlTime ?? null,
      JSON.stringify(m.warnings),
      JSON.stringify(m)
    );
}

export function saveInspectionError(site: string, url: string, error: string) {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO inspections (site, url, inspected_at, error) VALUES (?, ?, ?, ?)`
    )
    .run(site, url, new Date().toISOString(), error);
}

export function getInspections(site: string): CachedInspection[] {
  return getDb()
    .prepare(`SELECT url, inspected_at, verdict, coverage_state, google_canonical, user_canonical,
              last_crawl, warnings, error, json FROM inspections WHERE site = ?`)
    .all(site) as unknown as CachedInspection[];
}

const today = () => new Date().toISOString().slice(0, 10);

export function quotaUsed(site: string): number {
  const row = getDb()
    .prepare(`SELECT count FROM inspection_quota WHERE site = ? AND day = ?`)
    .get(site, today()) as { count: number } | undefined;
  return row?.count ?? 0;
}

export function bumpQuota(site: string) {
  getDb()
    .prepare(
      `INSERT INTO inspection_quota (site, day, count) VALUES (?, ?, 1)
       ON CONFLICT(site, day) DO UPDATE SET count = count + 1`
    )
    .run(site, today());
}

export function dailyInspectionLimit(): number {
  return Number(process.env.GSC_INSPECTION_DAILY_LIMIT || 1900);
}
