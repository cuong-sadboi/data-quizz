import fs from "node:fs";
import path from "node:path";

/**
 * Crawl BuzzFeed sitemaps and extract user profile URLs.
 *
 * Usage:
 *   node tools/crawl-buzzfeed-users.mjs --out buzzfeed_users.jsonl
 *
 * Options:
 *   --sitemap <url>         Sitemap index URL (default: https://www.buzzfeed.com/sitemap.xml)
 *   --out <path>            Output file (default: buzzfeed_users.jsonl)
 *   --txt <path>            Also write newline-delimited profile URLs (default: buzzfeed_users.txt)
 *   --concurrency <n>       Concurrent sitemap fetches (default: 4)
 *   --max-sitemaps <n>      Safety cap on number of sitemap files to fetch (default: 200)
 *   --max-urls <n>          Safety cap on number of <loc> URLs to process total (default: 500000)
 *   --timeout-ms <n>        Fetch timeout (default: 30000)
 */

function parseArgs(argv) {
  const args = {
    sitemap: "https://www.buzzfeed.com/sitemap.xml",
    out: "buzzfeed_users.jsonl",
    txt: "buzzfeed_users.txt",
    concurrency: 4,
    maxSitemaps: 2000,
    maxUrls: 500_000,
    timeoutMs: 30_000,
  };

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === "--sitemap" && next) { args.sitemap = next; i++; continue; }
    if (a === "--out" && next) { args.out = next; i++; continue; }
    if (a === "--txt" && next) { args.txt = next; i++; continue; }
    if (a === "--concurrency" && next) { args.concurrency = Math.max(1, Number(next) || 1); i++; continue; }
    if (a === "--max-sitemaps" && next) { args.maxSitemaps = Math.max(1, Number(next) || 1); i++; continue; }
    if (a === "--max-urls" && next) { args.maxUrls = Math.max(1, Number(next) || 1); i++; continue; }
    if (a === "--timeout-ms" && next) { args.timeoutMs = Math.max(1000, Number(next) || 30_000); i++; continue; }
  }
  return args;
}

function withTimeout(ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, cancel: () => clearTimeout(t) };
}

async function fetchText(url, timeoutMs) {
  const { signal, cancel } = withTimeout(timeoutMs);
  try {
    const res = await fetch(url, {
      signal,
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; buzzfeed-users-crawler/1.0)",
        "accept": "application/xml,text/xml,text/plain,*/*",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    cancel();
  }
}

function extractLocs(xmlText) {
  const out = [];
  const re = /<loc>([^<]+)<\/loc>/g;
  let m;
  while ((m = re.exec(xmlText))) {
    out.push(m[1]);
  }
  return out;
}

const RESERVED_TOP_LEVEL = new Set([
  // site sections / non-user routes
  "quizzes", "quiz", "shopping", "trending", "news", "celebrity", "buzz-chat", "arcade",
  "tasty", "video", "community", "help", "about", "contact", "privacy", "terms", "accessibility",
  "sitemap.xml", "sitemap_index.xml", "sitemaps", "sitemap",
  "search", "tag", "tags", "topic", "topics", "series", "archive", "in",
  // locales / editions
  "uk", "au", "ca", "de", "fr", "es", "br", "mx", "india", "japan", "latam",
]);

function normalizeProfileUrl(url) {
  // Extract username from:
  // - profile URL: https://www.buzzfeed.com/<username>
  // - community post URL: https://www.buzzfeed.com/<username>/<slug>
  try {
    const u = new URL(url);
    if (u.hostname !== "www.buzzfeed.com") return null;
    const pathname = u.pathname.replace(/\/+$/, "");
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 1) return null;
    const username = parts[0];
    if (!username) return null;
    if (RESERVED_TOP_LEVEL.has(username.toLowerCase())) return null;
    // Avoid obvious non-user slugs
    if (username.includes(".")) return null;
    if (username.startsWith("@")) return null;
    return { username, url: `https://www.buzzfeed.com/${username}` };
  } catch {
    return null;
  }
}

async function run() {
  const args = parseArgs(process.argv);

  const outPath = path.resolve(process.cwd(), args.out);
  const txtPath = path.resolve(process.cwd(), args.txt);

  // Reset outputs
  fs.writeFileSync(outPath, "");
  fs.writeFileSync(txtPath, "");

  const seenProfiles = new Set();
  const seenSitemaps = new Set();
  let totalLocsProcessed = 0;

  const queue = [args.sitemap];
  seenSitemaps.add(args.sitemap);
  let inFlight = 0;
  let done = 0;

  function isBuzzfeedSitemapUrl(url) {
    try {
      const u = new URL(url);
      return (
        u.hostname === "www.buzzfeed.com" &&
        u.pathname.startsWith("/sitemap/") &&
        u.pathname.endsWith(".xml")
      );
    } catch {
      return false;
    }
  }

  async function worker() {
    while (queue.length > 0) {
      const sitemapUrl = queue.shift();
      if (!sitemapUrl) break;

      const xml = await fetchText(sitemapUrl, args.timeoutMs).catch((_e) => "");
      if (!xml) { done++; continue; }

      const locs = extractLocs(xml);
      for (const loc of locs) {
        totalLocsProcessed++;
        if (totalLocsProcessed > args.maxUrls) break;

        // Nested sitemap index support
        if (isBuzzfeedSitemapUrl(loc)) {
          if (seenSitemaps.size < args.maxSitemaps && !seenSitemaps.has(loc)) {
            seenSitemaps.add(loc);
            queue.push(loc);
          }
          continue;
        }

        // Extract usernames from profile URLs or /username/slug post URLs
        const p = normalizeProfileUrl(loc);
        if (!p) continue;
        if (seenProfiles.has(p.url)) continue;
        seenProfiles.add(p.url);

        fs.appendFileSync(outPath, JSON.stringify(p) + "\n");
        fs.appendFileSync(txtPath, p.url + "\n");
      }

      done++;
      if (totalLocsProcessed > args.maxUrls) break;
    }
  }

  const workers = [];
  const n = Math.max(1, Math.min(16, args.concurrency));
  for (let i = 0; i < n; i++) workers.push(worker());
  inFlight = n;

  await Promise.all(workers);
  inFlight = 0;

  const summary = {
    sitemap_index: args.sitemap,
    fetched_sitemaps: seenSitemaps.size,
    total_locs_processed: Math.min(totalLocsProcessed, args.maxUrls),
    unique_profiles: seenProfiles.size,
    out: outPath,
    txt: txtPath,
  };

  fs.writeFileSync(
    path.resolve(process.cwd(), "buzzfeed_users.summary.json"),
    JSON.stringify(summary, null, 2)
  );

  console.log(JSON.stringify(summary, null, 2));
}

run().catch((e) => {
  console.error("FAILED:", e?.stack || String(e));
  process.exitCode = 1;
});

