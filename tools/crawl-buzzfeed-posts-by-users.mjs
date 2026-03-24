import fs from "node:fs";
import path from "node:path";

/**
 * Given a list of BuzzFeed users, crawl sitemaps and extract all post URLs
 * for those users.
 *
 * Why sitemaps? It's far faster and more complete than scraping profile pages.
 *
 * Usage:
 *   node tools/crawl-buzzfeed-posts-by-users.mjs --users buzzfeed_users.jsonl --out buzzfeed_user_posts.jsonl
 *
 * Options:
 *   --users <path>           Input users file:
 *                            - .jsonl lines: {"username":"...","url":"https://www.buzzfeed.com/<username>"}
 *                            - .txt lines: https://www.buzzfeed.com/<username>
 *   --sitemap <url>          Sitemap index to crawl (default: https://www.buzzfeed.com/sitemap/buzzfeed-community.xml)
 *   --out <path>             Output JSONL {username, post_url} (default: buzzfeed_user_posts.jsonl)
 *   --by-user-dir <dir>      Also write per-user files "<dir>/<username>.txt" (optional)
 *   --concurrency <n>        Concurrent sitemap fetches (default: 4)
 *   --max-sitemaps <n>       Safety cap on number of sitemap files to fetch (default: 2000)
 *   --max-urls <n>           Safety cap on number of <loc> URLs to process total (default: 2000000)
 *   --timeout-ms <n>         Fetch timeout (default: 30000)
 */

function parseArgs(argv) {
  const args = {
    users: "buzzfeed_users.jsonl",
    sitemap: "https://www.buzzfeed.com/sitemap.xml",
    out: "buzzfeed_user_posts.jsonl",
    byUserDir: "",
    concurrency: 4,
    maxSitemaps: 2000,
    maxUrls: 2_000_000,
    timeoutMs: 30_000,
  };

  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === "--users" && next) { args.users = next; i++; continue; }
    if (a === "--sitemap" && next) { args.sitemap = next; i++; continue; }
    if (a === "--out" && next) { args.out = next; i++; continue; }
    if (a === "--by-user-dir" && next) { args.byUserDir = next; i++; continue; }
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
        "user-agent": "Mozilla/5.0 (compatible; buzzfeed-user-posts-crawler/1.0)",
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
  while ((m = re.exec(xmlText))) out.push(m[1]);
  return out;
}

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

function parseUsernameFromProfileLine(line) {
  const s = String(line || "").trim();
  if (!s) return null;
  try {
    if (s.startsWith("{")) {
      const obj = JSON.parse(s);
      const username = typeof obj.username === "string" ? obj.username.trim() : "";
      return username || null;
    }
  } catch {
    // ignore
  }
  try {
    const u = new URL(s);
    if (u.hostname !== "www.buzzfeed.com") return null;
    const parts = u.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts.length !== 1) return null;
    return parts[0] || null;
  } catch {
    return null;
  }
}

function parsePostOwner(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== "www.buzzfeed.com") return null;
    const parts = u.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts.length < 2) return null; // need /username/slug
    return parts[0] || null;
  } catch {
    return null;
  }
}

async function run() {
  const args = parseArgs(process.argv);

  const usersPath = path.resolve(process.cwd(), args.users);
  const outPath = path.resolve(process.cwd(), args.out);
  const byUserDir = args.byUserDir ? path.resolve(process.cwd(), args.byUserDir) : "";

  if (!fs.existsSync(usersPath)) {
    throw new Error(`Users file not found: ${usersPath}`);
  }

  const userLines = fs.readFileSync(usersPath, "utf8").split(/\r?\n/);
  const targetUsers = new Set();
  for (const line of userLines) {
    const u = parseUsernameFromProfileLine(line);
    if (u) targetUsers.add(u);
  }

  fs.writeFileSync(outPath, "");
  if (byUserDir) {
    fs.mkdirSync(byUserDir, { recursive: true });
    // create/clear per-user files
    for (const u of targetUsers) {
      fs.writeFileSync(path.join(byUserDir, `${u}.txt`), "");
    }
  }

  const seenSitemaps = new Set([args.sitemap]);
  const queue = [args.sitemap];
  const seenPostUrls = new Set();
  const countsByUser = new Map();
  let totalLocsProcessed = 0;

  const n = Math.max(1, Math.min(16, args.concurrency));

  async function worker() {
    while (queue.length > 0) {
      const sitemapUrl = queue.shift();
      if (!sitemapUrl) break;

      const xml = await fetchText(sitemapUrl, args.timeoutMs).catch(() => "");
      if (!xml) continue;

      const locs = extractLocs(xml);
      for (const loc of locs) {
        totalLocsProcessed++;
        if (totalLocsProcessed > args.maxUrls) break;

        if (isBuzzfeedSitemapUrl(loc)) {
          if (seenSitemaps.size < args.maxSitemaps && !seenSitemaps.has(loc)) {
            seenSitemaps.add(loc);
            queue.push(loc);
          }
          continue;
        }

        const owner = parsePostOwner(loc);
        if (!owner) continue;
        if (!targetUsers.has(owner)) continue;
        if (seenPostUrls.has(loc)) continue;
        seenPostUrls.add(loc);

        fs.appendFileSync(outPath, JSON.stringify({ username: owner, post_url: loc }) + "\n");
        if (byUserDir) {
          fs.appendFileSync(path.join(byUserDir, `${owner}.txt`), loc + "\n");
        }
        countsByUser.set(owner, (countsByUser.get(owner) || 0) + 1);
      }

      if (totalLocsProcessed > args.maxUrls) break;
    }
  }

  await Promise.all(Array.from({ length: n }, () => worker()));

  const summary = {
    users_input: usersPath,
    target_users: targetUsers.size,
    sitemap_index: args.sitemap,
    fetched_sitemaps: seenSitemaps.size,
    total_locs_processed: Math.min(totalLocsProcessed, args.maxUrls),
    total_posts_found: seenPostUrls.size,
    out: outPath,
    ...(byUserDir ? { by_user_dir: byUserDir } : {}),
  };

  fs.writeFileSync(
    path.resolve(process.cwd(), "buzzfeed_user_posts.summary.json"),
    JSON.stringify(summary, null, 2)
  );

  // Also write per-user counts for convenience
  const countsOut = Array.from(countsByUser.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([username, count]) => ({ username, count }));
  fs.writeFileSync(
    path.resolve(process.cwd(), "buzzfeed_user_posts.counts.json"),
    JSON.stringify(countsOut, null, 2)
  );

  console.log(JSON.stringify(summary, null, 2));
}

run().catch((e) => {
  console.error("FAILED:", e?.stack || String(e));
  process.exitCode = 1;
});

