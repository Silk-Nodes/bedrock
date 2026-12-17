/* Guard for the site's own page feeds (/api/staking/feed, /api/flows/feed and
 * the rest below). These are the endpoints the pages poll; the keyed public
 * API is /api/v1, and anyone wanting the data in bulk should get a key there.
 *
 * Two checks:
 * 1. the request comes from Bedrock's own pages: a browser fetch carries
 *    Sec-Fetch-Site: same-origin, or an Origin / Referer of this host.
 *    Everything else gets 403 pointing at /api.
 * 2. a per-IP rate limit, because a script can fake those browser headers.
 *
 * The client address is Cloudflare's cf-connecting-ip. That header is only
 * trustworthy while the origin answers Cloudflare alone; without it we use the
 * LAST x-forwarded-for entry (added by our own proxy), never the first, which
 * the caller can write. */
import { NextResponse, type NextRequest } from "next/server";

export const config = {
  matcher: [
    "/api/staking/feed",
    "/api/flows/feed",
    "/api/today/feed",
    "/api/indexer-status",
    "/api/incidents/keplr",
    "/api/burn",
    "/api/icf",
    "/api/community",
  ],
};

const WINDOW_MS = 60_000;
/* the delegation and exchange feeds poll every few seconds per open tab, so
 * this is a handful of tabs; a bulk pull hits it within the first minute */
const LIMIT = 120;
const hits = new Map<string, { n: number; at: number }>();

function host(req: NextRequest) {
  return (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
}

function fromOurPages(req: NextRequest) {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const h = host(req);
  for (const name of ["origin", "referer"]) {
    const v = req.headers.get(name);
    if (!v) continue;
    try { return new URL(v).host.toLowerCase() === h; } catch { return false; }
  }
  return false;
}

function clientIp(req: NextRequest) {
  return (
    req.headers.get("cf-connecting-ip")?.trim() ||
    (req.headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "shared"
  );
}

function limited(ip: string) {
  const now = Date.now();
  if (hits.size > 50_000) for (const [k, v] of hits) if (now - v.at > WINDOW_MS) hits.delete(k);
  const e = hits.get(ip);
  if (!e || now - e.at > WINDOW_MS) { hits.set(ip, { n: 1, at: now }); return 0; }
  e.n++;
  const cap = ip === "shared" ? LIMIT * 20 : LIMIT;
  return e.n > cap ? Math.ceil((e.at + WINDOW_MS - now) / 1000) : 0;
}

const deny = (status: number, error: string, extra: Record<string, string> = {}) =>
  NextResponse.json({ error }, { status, headers: { "cache-control": "no-store", ...extra } });

export function proxy(req: NextRequest) {
  if (!fromOurPages(req)) {
    return deny(403, "this feed is for Bedrock's own pages. for the data, request a key at https://bedrock.silknodes.io/api");
  }
  const wait = limited(clientIp(req));
  if (wait) return deny(429, "too many requests", { "retry-after": String(wait) });
  return NextResponse.next();
}
