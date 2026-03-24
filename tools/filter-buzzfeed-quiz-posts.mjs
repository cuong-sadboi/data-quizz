import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

/**
 * Filter BuzzFeed posts to only quiz pages.
 *
 * Input: JSONL lines like {"username":"...","post_url":"https://www.buzzfeed.com/<user>/<slug>"}
 * Output:
 *  - JSONL lines: {"username":"...","post_url":"...","is_quiz":true,"quiz_type":"...","buzz_id":"..."}
 *  - TXT lines: post_url
 *
 * Usage:
 *   node tools/filter-buzzfeed-quiz-posts.mjs --in buzzfeed_user_posts.jsonl --out buzzfeed_quiz_posts.jsonl
 *
 * Options:
 *   --in <path>              Input JSONL (default: buzzfeed_user_posts.jsonl)
 *   --out <path>             Output JSONL (default: buzzfeed_quiz_posts.jsonl)
 *   --txt <path>             Output TXT URLs (default: buzzfeed_quiz_posts.txt)
 *   --concurrency <n>        Concurrent fetches (default: 6)
 *   --timeout-ms <n>         Fetch timeout (default: 25000)
 *   --max <n>                Process at most N input lines (default: 0 = all)
 *   --resume-from <n>        Skip first N input lines (default: 0)
 *   --append                 Append to outputs instead of overwriting
 *   --concurrency <n>        Higher = faster, may rate-limit (default: 6)
 *   --log-every <n>          Log progress every N processed (default: 200)
 *   --print-matches          Print each matched quiz URL as found
 */

function parseArgs(argv) {
  const args = {
    in: "buzzfeed_user_posts.jsonl",
    out: "buzzfeed_quiz_posts.jsonl",
    txt: "buzzfeed_quiz_posts.txt",
    concurrency: 6,
    timeoutMs: 25_000,
    max: 0,
    resumeFrom: 0,
    append: false,
    logEvery: 200,
    printMatches: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === "--in" && next) { args.in = next; i++; continue; }
    if (a === "--out" && next) { args.out = next; i++; continue; }
    if (a === "--txt" && next) { args.txt = next; i++; continue; }
    if (a === "--concurrency" && next) { args.concurrency = Math.max(1, Number(next) || 1); i++; continue; }
    if (a === "--timeout-ms" && next) { args.timeoutMs = Math.max(1000, Number(next) || 25_000); i++; continue; }
    if (a === "--max" && next) { args.max = Math.max(0, Number(next) || 0); i++; continue; }
    if (a === "--resume-from" && next) { args.resumeFrom = Math.max(0, Number(next) || 0); i++; continue; }
    if (a === "--append") { args.append = true; continue; }
    if (a === "--log-every" && next) { args.logEvery = Math.max(10, Number(next) || 200); i++; continue; }
    if (a === "--print-matches") { args.printMatches = true; continue; }
  }
  return args;
}

function withTimeout(ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, cancel: () => clearTimeout(t) };
}

async function fetchHtml(url, timeoutMs) {
  const { signal, cancel } = withTimeout(timeoutMs);
  try {
    const res = await fetch(url, {
      signal,
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; buzzfeed-quiz-filter/1.0)",
        "accept": "text/html,*/*",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    cancel();
  }
}

function extractNextData(html) {
  const m = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  return m ? m[1] : null;
}

function safeJsonParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function getQuizMetaFromNextData(nextDataObj) {
  const pp = nextDataObj?.props?.pageProps;
  const buzz = pp?.buzz;
  if (!buzz || typeof buzz !== "object") return null;
  const isQuiz = !!buzz.is_quiz;
  if (!isQuiz) return null;
  const format = buzz.format && typeof buzz.format === "object" ? buzz.format : null;
  const pageType = format?.page_type || "";
  // For quiz type (trivia/personality/checklist/poll/showdown/bracket) we can often read from bfp_data.data.type,
  // but easiest is to look at subbuzzData objects; keep best-effort only.
  let quizType = "";
  const sbd = pp?.subbuzzData;
  if (sbd && typeof sbd === "object") {
    for (const entry of Object.values(sbd)) {
      const bfp = entry?.bfp_data;
      const d = bfp?.data;
      if (d && typeof d === "object" && typeof d.type === "string") {
        quizType = d.type;
        break;
      }
    }
  }
  return {
    is_quiz: true,
    quiz_type: String(quizType || pageType || ""),
    buzz_id: String(buzz.id || ""),
  };
}

async function run() {
  const args = parseArgs(process.argv);
  const inPath = path.resolve(process.cwd(), args.in);
  const outPath = path.resolve(process.cwd(), args.out);
  const txtPath = path.resolve(process.cwd(), args.txt);

  if (!fs.existsSync(inPath)) throw new Error(`Input not found: ${inPath}`);

  const shouldAppend = args.append || args.resumeFrom > 0;
  const outStream = fs.createWriteStream(outPath, { flags: shouldAppend ? "a" : "w" });
  const txtStream = fs.createWriteStream(txtPath, { flags: shouldAppend ? "a" : "w" });
  const checkpointPath = path.resolve(process.cwd(), "buzzfeed_quiz_posts.checkpoint.json");

  const rl = readline.createInterface({
    input: fs.createReadStream(inPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  let seen = 0;
  let processed = 0;
  let matched = 0;
  let skipped = 0;
  let errors = 0;
  const startedAt = Date.now();

  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();

  function writeCheckpoint() {
    const elapsedMs = Date.now() - startedAt;
    const rate = processed > 0 ? processed / (elapsedMs / 1000) : 0;
    fs.writeFileSync(
      checkpointPath,
      JSON.stringify(
        {
          input: inPath,
          out: outPath,
          txt: txtPath,
          seen_lines: seen,
          processed,
          matched_quizzes: matched,
          skipped,
          errors,
          concurrency: args.concurrency,
          timeout_ms: args.timeoutMs,
          elapsed_ms: elapsedMs,
          processed_per_sec: Number(rate.toFixed(2)),
          resume_from_hint: seen,
          updated_at: new Date().toISOString(),
        },
        null,
        2
      )
    );
  }

  function maybeLog(active) {
    if (processed > 0 && processed % args.logEvery === 0) {
      const elapsedMs = Date.now() - startedAt;
      const rate = processed / (elapsedMs / 1000);
      console.log(
        JSON.stringify(
          { seen, processed, matched, skipped, errors, active, per_sec: Number(rate.toFixed(2)) },
          null,
          0
        )
      );
      writeCheckpoint();
    }
  }

  async function schedule(item) {
    const task = (async () => {
      try {
        const html = await fetchHtml(item.post_url, args.timeoutMs);
        const nd = extractNextData(html);
        if (!nd) return;
        const obj = safeJsonParse(nd);
        if (!obj) return;
        const meta = getQuizMetaFromNextData(obj);
        if (!meta) return;
        matched++;
        const outLine = JSON.stringify({ username: item.username, post_url: item.post_url, ...meta }) + "\n";
        outStream.write(outLine);
        txtStream.write(item.post_url + "\n");
        if (args.printMatches) {
          console.log(JSON.stringify({ match: item.post_url, username: item.username, quiz_type: meta.quiz_type }, null, 0));
        }
      } catch {
        errors++;
      } finally {
        processed++;
      }
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    if (inFlight.size >= args.concurrency) {
      await Promise.race(inFlight);
    }
    maybeLog(inFlight.size);
  }

  for await (const line of rl) {
    seen++;
    if (args.resumeFrom && seen <= args.resumeFrom) { skipped++; continue; }
    if (args.max && (seen - skipped) > args.max) break;
    const s = line.trim();
    if (!s) continue;
    let row = null;
    try { row = JSON.parse(s); } catch { /* ignore */ }
    if (!row || typeof row.post_url !== "string" || typeof row.username !== "string") continue;
    await schedule({ username: row.username, post_url: row.post_url });
  }

  // Wait for remaining tasks
  await Promise.allSettled(Array.from(inFlight));
  outStream.end();
  txtStream.end();
  writeCheckpoint();

  const summary = {
    input: inPath,
    out: outPath,
    txt: txtPath,
    seen_lines: seen,
    processed,
    matched_quizzes: matched,
    skipped,
    errors,
  };
  fs.writeFileSync(path.resolve(process.cwd(), "buzzfeed_quiz_posts.summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

run().catch((e) => {
  console.error("FAILED:", e?.stack || String(e));
  process.exitCode = 1;
});

