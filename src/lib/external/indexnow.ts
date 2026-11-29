/** IndexNow (Bing, Yandex, Seznam, Naver...). Google does not support it. */
export async function indexNowSubmit(urls: string[]) {
  const key = process.env.INDEXNOW_KEY;
  if (!key) throw new Error("Set INDEXNOW_KEY (and host https://<host>/<key>.txt containing the key).");
  if (!urls.length) return { status: "nothing to submit", submitted: 0 };
  const host = process.env.INDEXNOW_HOST || new URL(urls[0]).host;
  const sameHost = urls.filter((u) => new URL(u).host === host);
  const body = {
    host,
    key,
    keyLocation: process.env.INDEXNOW_KEY_LOCATION || `https://${host}/${key}.txt`,
    urlList: sameHost.slice(0, 10000),
  };
  const res = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const meaning: Record<number, string> = {
    200: "OK, URLs submitted",
    202: "Accepted, key validation pending",
    400: "Bad request",
    403: "Key not valid (key file missing or mismatched)",
    422: "URLs don't belong to host or key mismatch",
    429: "Too many requests",
  };
  return {
    status: res.status,
    meaning: meaning[res.status] ?? "Unknown",
    host,
    submitted: body.urlList.length,
    skippedOtherHosts: urls.length - sameHost.length,
    response: text.slice(0, 300) || undefined,
  };
}
