import { readFileSync } from "node:fs";
import { google, searchconsole_v1 } from "googleapis";

const SCOPES = ["https://www.googleapis.com/auth/webmasters"];

type Credentials = Record<string, unknown> & { client_email?: string };

/** Thin wrapper around the Search Console API: auth, site resolution, raw calls. */
export class GscService {
  private client: searchconsole_v1.Searchconsole | null = null;
  private sitesCache: searchconsole_v1.Schema$WmxSite[] | null = null;
  private credentials: Credentials | null = null;

  /** Service-account credentials, shared with other Google APIs (GA4, etc.). */
  public getCredentials(): Credentials {
    if (this.credentials) return this.credentials;
    const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!keyFile) {
      throw new Error(
        "Missing GOOGLE_APPLICATION_CREDENTIALS environment variable pointing to your service account JSON key."
      );
    }
    this.credentials = JSON.parse(readFileSync(keyFile, "utf8")) as Credentials;
    return this.credentials;
  }

  public getAuth(scopes: string[]) {
    const c = this.getCredentials() as { client_email?: string; private_key?: string };
    return new google.auth.JWT({ email: c.client_email, key: c.private_key, scopes });
  }

  public api(): searchconsole_v1.Searchconsole {
    if (this.client) return this.client;
    this.client = google.searchconsole({ version: "v1", auth: this.getAuth(SCOPES) });
    return this.client;
  }

  public resolveSiteUrl(siteUrl?: string): string {
    const resolved = siteUrl || process.env.GSC_DEFAULT_SITE_URL;
    if (!resolved) {
      throw new Error(
        'No siteUrl provided and GSC_DEFAULT_SITE_URL is not set. Specify e.g. "sc-domain:example.com" or "https://example.com/".'
      );
    }
    return resolved;
  }

  /** Resolves the site and checks the service account can access it (cached per process). */
  public async site(siteUrl?: string): Promise<string> {
    const resolved = this.resolveSiteUrl(siteUrl);
    const sites = await this.listSites();
    const match = sites.find((s) => s.siteUrl === resolved);
    if (!match) {
      const available = sites.map((s) => `${s.siteUrl} (${s.permissionLevel})`).join(", ") || "none";
      throw new Error(
        `Service account ${this.getCredentials().client_email ?? ""} has no access to "${resolved}". Accessible properties: ${available}.`
      );
    }
    return resolved;
  }

  public async permissionLevel(siteUrl?: string): Promise<string | undefined> {
    const resolved = this.resolveSiteUrl(siteUrl);
    return (await this.listSites()).find((s) => s.siteUrl === resolved)?.permissionLevel ?? undefined;
  }

  public async listSites() {
    if (this.sitesCache) return this.sitesCache;
    const res = await this.api().sites.list();
    this.sitesCache = res.data.siteEntry || [];
    return this.sitesCache;
  }

  public async rawQuery(siteUrl: string, requestBody: searchconsole_v1.Schema$SearchAnalyticsQueryRequest) {
    const res = await this.api().searchanalytics.query({ siteUrl, requestBody });
    return res.data;
  }

  public async rawInspect(siteUrl: string, inspectionUrl: string, languageCode = "en-US") {
    const res = await this.api().urlInspection.index.inspect({
      requestBody: { siteUrl, inspectionUrl, languageCode },
    });
    return res.data.inspectionResult ?? {};
  }

  public async listSitemaps(siteUrl?: string) {
    const site = await this.site(siteUrl);
    const res = await this.api().sitemaps.list({ siteUrl: site });
    return res.data.sitemap || [];
  }

  public async submitSitemap(siteUrl: string | undefined, feedpath: string) {
    const site = await this.site(siteUrl);
    await this.withPermissionHint(site, () => this.api().sitemaps.submit({ siteUrl: site, feedpath }));
    return { status: "submitted", siteUrl: site, feedpath };
  }

  public async deleteSitemap(siteUrl: string | undefined, feedpath: string) {
    const site = await this.site(siteUrl);
    await this.withPermissionHint(site, () => this.api().sitemaps.delete({ siteUrl: site, feedpath }));
    return { status: "deleted", siteUrl: site, feedpath };
  }

  private async withPermissionHint<T>(site: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 403) {
        const level = await this.permissionLevel(site);
        throw new Error(
          `Permission denied (${level ?? "unknown"} access). Submitting/deleting sitemaps needs Full or Owner permission: ` +
            `GSC -> Settings -> Users and permissions -> set ${this.getCredentials().client_email ?? "the service account"} to Full.`
        );
      }
      throw err;
    }
  }
}
