import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

/**
 * Ultra-fast BuzzFeed quiz post filter using STREAMING with early abort.
 *
 * Key optimization: "is_quiz" appears in the first ~7KB of the HTML response,
 * while the full page is ~1.2MB. We stream the response and abort as soon as
 * we detect "is_quiz":true or "is_quiz":false — reading only ~8-65KB instead
 * of 1.2MB per request (~100x less bandwidth).
 *
 * Usage:
 *   node tools/fast-filter-quiz-posts.mjs [options]
 *
 * Options:
 *   --in <path>           Input JSONL (default: buzzfeed_user_posts.jsonl)
 *   --out <path>          Output JSONL (default: buzzfeed_quiz_posts.jsonl)
 *   --txt <path>          Output TXT URLs (default: buzzfeed_quiz_posts.txt)
 *   --concurrency <n>     Concurrent requests (default: 150)
 *   --timeout-ms <n>      Per-request timeout (default: 15000)
 *   --max-bytes <n>       Max bytes to read per response before giving up (default: 80000)
 *   --resume-from <n>     Skip first N input lines (default: auto from checkpoint)
 *   --max <n>             Process at most N lines (default: 0 = all)
 *   --log-every <n>       Log progress every N processed (default: 500)
 *   --retry <n>           Retries per URL on failure (default: 1)
 */

const CHECKPOINT_FILE = "buzzfeed_quiz_posts.fast_checkpoint.json";

function parseArgs(argv) {
  const args = {
    in: "buzzfeed_user_posts.jsonl",
    out: "buzzfeed_quiz_posts.jsonl",
    txt: "buzzfeed_quiz_posts.txt",
    concurrency: 150,
    timeoutMs: 15_000,
    maxBytes: 80_000,
    resumeFrom: -1, // -1 = auto from checkpoint
    max: 0,
    logEvery: 500,
    retry: 1,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i], next = argv[i + 1];
    if (a === "--in" && next) { args.in = next; i++; }
    else if (a === "--out" && next) { args.out = next; i++; }
    else if (a === "--txt" && next) { args.txt = next; i++; }
    else if (a === "--concurrency" && next) { args.concurrency = Math.max(1, +next || 150); i++; }
    else if (a === "--timeout-ms" && next) { args.timeoutMs = Math.max(2000, +next || 15_000); i++; }
    else if (a === "--max-bytes" && next) { args.maxBytes = Math.max(10_000, +next || 80_000); i++; }
    else if (a === "--resume-from" && next) { args.resumeFrom = Math.max(0, +next || 0); i++; }
    else if (a === "--max" && next) { args.max = Math.max(0, +next || 0); i++; }
    else if (a === "--log-every" && next) { args.logEvery = Math.max(10, +next || 500); i++; }
    else if (a === "--retry" && next) { args.retry = Math.max(0, +next || 1); i++; }
  }
  return args;
}

/**
 * Stream-fetch a URL and detect "is_quiz":true/false in the first N bytes.
 * Returns: { isQuiz: boolean|null, bytesRead: number }
 */
async function streamDetectQuiz(url, timeoutMs, maxBytes) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "accept": "text/html,*/*",
        "accept-encoding": "gzip, deflate",
      },
    });

    if (!res.ok) {
      return { isQuiz: null, bytesRead: 0, status: res.status };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let totalBytes = 0;

    try {
      while (totalBytes < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;

        totalBytes += value.length;
        buf += decoder.decode(value, { stream: true });

        // Quick string search — "is_quiz" appears at ~byte 7000 in BuzzFeed HTML
        const idxTrue = buf.indexOf('"is_quiz":true');
        if (idxTrue !== -1) {
          return { isQuiz: true, bytesRead: totalBytes, status: 200 };
        }
        const idxFalse = buf.indexOf('"is_quiz":false');
        if (idxFalse !== -1) {
          return { isQuiz: false, bytesRead: totalBytes, status: 200 };
        }
      }
    } finally {
      reader.cancel().catch(() => {});
    }

    // Reached maxBytes without finding is_quiz — not a quiz
    return { isQuiz: false, bytesRead: totalBytes, status: 200 };
  } finally {
    clearTimeout(timer);
  }
}

async function run() {
  const args = parseArgs(process.argv);
  const cwd = process.cwd();
  const inPath = path.resolve(cwd, args.in);
  const outPath = path.resolve(cwd, args.out);
  const txtPath = path.resolve(cwd, args.txt);
  const cpPath = path.resolve(cwd, CHECKPOINT_FILE);

  if (!fs.existsSync(inPath)) throw new Error(`Input not found: ${inPath}`);

  // Auto-resume: load checkpoint if resumeFrom == -1
  let resumeFrom = args.resumeFrom;
  if (resumeFrom === -1) {
    // Try fast checkpoint first, then old checkpoint
    for (const cp of [cpPath, path.resolve(cwd, "buzzfeed_quiz_posts.checkpoint.json")]) {
      if (fs.existsSync(cp)) {
        try {
          const cpData = JSON.parse(fs.readFileSync(cp, "utf8"));
          if (cpData.seen_lines > 0) {
            resumeFrom = cpData.seen_lines;
            console.log(`Auto-resuming from line ${resumeFrom} (checkpoint: ${cp})`);
            break;
          }
        } catch {}
      }
    }
    if (resumeFrom === -1) resumeFrom = 0;
  }

  const shouldAppend = resumeFrom > 0;
  const outStream = fs.createWriteStream(outPath, { flags: shouldAppend ? "a" : "w" });
  const txtStream = fs.createWriteStream(txtPath, { flags: shouldAppend ? "a" : "w" });

  const rl = readline.createInterface({
    input: fs.createReadStream(inPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  let seen = 0;
  let processed = 0;
  let matched = 0;
  let skipped = 0;
  let errors = 0;
  let totalBytes = 0;
  const startedAt = Date.now();

  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();
  let rateLimitUntil = 0;

  function writeCheckpoint() {
    const elapsedMs = Date.now() - startedAt;
    const rate = processed > 0 ? processed / (elapsedMs / 1000) : 0;
    const mbRead = (totalBytes / 1_048_576).toFixed(1);
    const avgKB = processed > 0 ? (totalBytes / processed / 1024).toFixed(1) : 0;
    try {
      fs.writeFileSync(cpPath, JSON.stringify({
        input: inPath, out: outPath, txt: txtPath,
        seen_lines: seen, processed, matched_quizzes: matched,
        skipped, errors, concurrency: args.concurrency,
        timeout_ms: args.timeoutMs, max_bytes: args.maxBytes,
        elapsed_ms: elapsedMs, processed_per_sec: +rate.toFixed(2),
        total_mb_read: +mbRead, avg_kb_per_request: +avgKB,
        resume_from_hint: seen,
        updated_at: new Date().toISOString(),
      }, null, 2));
    } catch {}
  }

  function logProgress() {
    const elapsedMs = Date.now() - startedAt;
    const rate = processed / (elapsedMs / 1000);
    const remaining = 595837 - seen;
    const etaSec = rate > 0 ? remaining / rate : 0;
    const mbRead = (totalBytes / 1_048_576).toFixed(1);
    const avgKB = processed > 0 ? (totalBytes / processed / 1024).toFixed(1) : 0;
    console.log(
      `[${new Date().toLocaleTimeString()}] seen=${seen} proc=${processed} quiz=${matched} err=${errors}` +
      ` | ${rate.toFixed(0)}/sec | ${mbRead}MB read (${avgKB}KB/req avg)` +
      ` | ETA ~${(etaSec / 60).toFixed(1)}min | active=${inFlight.size}`
    );
    writeCheckpoint();
  }

  async function processUrl(item, attempt = 0) {
    // Rate limit backoff
    if (rateLimitUntil > Date.now()) {
      await new Promise(r => setTimeout(r, rateLimitUntil - Date.now()));
    }

    try {
      const result = await streamDetectQuiz(item.post_url, args.timeoutMs, args.maxBytes);
      totalBytes += result.bytesRead;

      if (result.status === 429) {
        rateLimitUntil = Date.now() + 5000;
        if (attempt < args.retry) return processUrl(item, attempt + 1);
        errors++;
        return;
      }

      if (result.isQuiz === null) {
        // HTTP error (404, 500, etc.)
        if (attempt < args.retry) return processUrl(item, attempt + 1);
        errors++;
        return;
      }

      if (result.isQuiz) {
        matched++;
        const outLine = JSON.stringify({
          username: item.username,
          post_url: item.post_url,
          is_quiz: true,
        }) + "\n";
        outStream.write(outLine);
        txtStream.write(item.post_url + "\n");
      }
    } catch (err) {
      if (attempt < args.retry) return processUrl(item, attempt + 1);
      errors++;
    } finally {
      processed++;
    }
  }

  async function schedule(item) {
    const task = processUrl(item);
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
    if (inFlight.size >= args.concurrency) {
      await Promise.race(inFlight);
    }
    if (processed > 0 && processed % args.logEvery === 0) {
      logProgress();
    }
  }

  console.log(`Starting fast quiz filter:`);
  console.log(`  Input: ${inPath}`);
  console.log(`  Resume from line: ${resumeFrom}`);
  console.log(`  Concurrency: ${args.concurrency}`);
  console.log(`  Max bytes/request: ${args.maxBytes}`);
  console.log(`  Timeout: ${args.timeoutMs}ms`);
  console.log(`  Append mode: ${shouldAppend}`);
  console.log();

  for await (const line of rl) {
    seen++;
    if (resumeFrom && seen <= resumeFrom) { skipped++; continue; }
    if (args.max && (seen - skipped) > args.max) break;
    const s = line.trim();
    if (!s) continue;
    let row;
    try { row = JSON.parse(s); } catch { continue; }
    if (!row || typeof row.post_url !== "string" || typeof row.username !== "string") continue;
    await schedule({ username: row.username, post_url: row.post_url });
  }

  // Wait for remaining
  await Promise.allSettled(Array.from(inFlight));
  outStream.end();
  txtStream.end();
  writeCheckpoint();

  const elapsedMs = Date.now() - startedAt;
  const summary = {
    input: inPath, out: outPath, txt: txtPath,
    seen_lines: seen, processed, matched_quizzes: matched,
    skipped, errors,
    elapsed_sec: +(elapsedMs / 1000).toFixed(1),
    processed_per_sec: +(processed / (elapsedMs / 1000)).toFixed(2),
    total_mb_read: +(totalBytes / 1_048_576).toFixed(1),
    avg_kb_per_request: processed > 0 ? +(totalBytes / processed / 1024).toFixed(1) : 0,
  };
  fs.writeFileSync(path.resolve(cwd, "buzzfeed_quiz_posts.summary.json"), JSON.stringify(summary, null, 2));
  console.log("\nDone!");
  console.log(JSON.stringify(summary, null, 2));
}

run().catch(e => {
  console.error("FAILED:", e?.stack || String(e));
  process.exitCode = 1;
});
