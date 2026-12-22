/**
 * The only place that loads Google client code at runtime.
 *
 * `import { google } from "googleapis"` loads every Google API (about 340) and can take
 * longer than an MCP client's startup limit on a cold disk. These functions load just
 * the API that is needed, on first use, so nothing is loaded before the server connects.
 */
import type { searchconsole_v1 } from "googleapis/build/src/apis/searchconsole/index.js";
import type { analyticsdata_v1beta } from "googleapis/build/src/apis/analyticsdata/index.js";

export type { searchconsole_v1, analyticsdata_v1beta };

export interface ServiceAccount {
  client_email?: string;
  private_key?: string;
}

export async function createSearchConsole(c: ServiceAccount, scopes: string[]): Promise<searchconsole_v1.Searchconsole> {
  const { auth, searchconsole } = await import("googleapis/build/src/apis/searchconsole/index.js");
  return searchconsole({ version: "v1", auth: new auth.JWT({ email: c.client_email, key: c.private_key, scopes }) });
}

export async function createAnalyticsData(c: ServiceAccount, scopes: string[]): Promise<analyticsdata_v1beta.Analyticsdata> {
  const { auth, analyticsdata } = await import("googleapis/build/src/apis/analyticsdata/index.js");
  return analyticsdata({ version: "v1beta", auth: new auth.JWT({ email: c.client_email, key: c.private_key, scopes }) });
}
