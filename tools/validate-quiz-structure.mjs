#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

const ROOT = process.cwd();
const URL_SOURCE = path.join(ROOT, 'tools', 'buzzfeed_post_quizz', 'buzzfeed_quiz_posts.txt');
const REPORT_JSON = path.join(ROOT, 'tools', 'quiz_structure_validation_report.json');
const REPORT_MD = path.join(ROOT, 'tools', 'quiz_structure_validation_report.md');

const SAMPLE_SIZE = Number(process.env.SAMPLE_SIZE || 100);
const CONCURRENCY = Number(process.env.CONCURRENCY || 8);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 15000);

function readUrls(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const unique = new Set();
  for (const line of text.split(/\r?\n/)) {
    const url = line.trim();
    if (!url) continue;
    if (!url.startsWith('http')) continue;
    unique.add(url);
  }
  return [...unique];
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function fetchHtml(url, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) QuizStructureValidator/1.0'
      }
    }, (res) => {
      if ((res.statusCode || 0) >= 300 && (res.statusCode || 0) < 400 && res.headers.location) {
        const redirected = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).toString();
        res.resume();
        fetchHtml(redirected, timeoutMs).then(resolve).catch(reject);
        return;
      }

      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 0,
          html: data
        });
      });
    });

    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Request timeout'));
    });
  });
}

function extractNextData(html) {
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function findBfpQuizPayloads(nextData) {
  const out = [];
  const buzz = nextData?.props?.pageProps?.buzz;
  const subs = Array.isArray(buzz?.sub_buzzes) ? buzz.sub_buzzes : [];
  for (const sb of subs) {
    if (sb?.form !== 'bfp') continue;
    const data = sb?.bfp_data?.data;
    if (data && typeof data === 'object') out.push(data);
  }
  return out;
}

function classifyQuizType(q) {
  const t = String(q?.type || '').toLowerCase();
  if (!t) return 'unknown';
  return t;
}

function validateQuizAgainstStructure(q) {
  const issues = [];

  if (!q || typeof q !== 'object') {
    return { level: 'no_match', issues: ['quiz payload is not an object'] };
  }

  if (!q.type || typeof q.type !== 'string') {
    issues.push('missing quiz.type');
  }

  if (!Array.isArray(q.questions)) {
    issues.push('missing questions[]');
  }

  const qType = classifyQuizType(q);
  const questions = Array.isArray(q.questions) ? q.questions : [];
  const results = Array.isArray(q.results) ? q.results : [];

  if (['personality', 'trivia', 'calculator', 'checklist', 'tap_on_image', 'scale'].includes(qType) && results.length === 0) {
    issues.push('results[] empty for a result-driven type');
  }

  if (qType === 'poll' && questions.length === 0) {
    issues.push('poll has no questions');
  }

  let missingQuestionIds = 0;
  let missingAnswerArrays = 0;

  for (const question of questions) {
    if (question?.id == null) missingQuestionIds += 1;

    const hasAnswers = Array.isArray(question?.answers);
    if (!hasAnswers) {
      missingAnswerArrays += 1;
    }
  }

  if (missingQuestionIds > 0) {
    issues.push(`questions missing id: ${missingQuestionIds}`);
  }

  if (missingAnswerArrays > 0 && qType !== 'showdown') {
    issues.push(`questions missing answers[]: ${missingAnswerArrays}`);
  }

  if (issues.length === 0) {
    return { level: 'full_match', issues };
  }

  const critical = issues.some((v) => v.includes('missing questions[]') || v.includes('quiz.type'));
  if (critical) return { level: 'no_match', issues };
  return { level: 'partial_match', issues };
}

async function runOne(url) {
  try {
    const { statusCode, html } = await fetchHtml(url);

    if (statusCode >= 400) {
      return {
        url,
        status: 'http_error',
        httpStatus: statusCode,
        extractedQuizCount: 0,
        matches: []
      };
    }

    const nextData = extractNextData(html);
    if (!nextData) {
      return {
        url,
        status: 'no_next_data',
        httpStatus: statusCode,
        extractedQuizCount: 0,
        matches: []
      };
    }

    const payloads = findBfpQuizPayloads(nextData);
    if (payloads.length === 0) {
      return {
        url,
        status: 'no_bfp_payload',
        httpStatus: statusCode,
        extractedQuizCount: 0,
        matches: []
      };
    }

    const matches = payloads.map((q) => {
      const v = validateQuizAgainstStructure(q);
      return {
        quizType: classifyQuizType(q),
        level: v.level,
        issues: v.issues,
        questionCount: Array.isArray(q.questions) ? q.questions.length : 0,
        resultCount: Array.isArray(q.results) ? q.results.length : 0
      };
    });

    return {
      url,
      status: 'ok',
      httpStatus: statusCode,
      extractedQuizCount: payloads.length,
      matches
    };
  } catch (error) {
    return {
      url,
      status: 'request_error',
      error: String(error?.message || error),
      extractedQuizCount: 0,
      matches: []
    };
  }
}

async function runPool(urls, concurrency) {
  const results = [];
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= urls.length) return;
      const url = urls[index];
      const res = await runOne(url);
      results[index] = res;
      const n = index + 1;
      if (n % 10 === 0 || n === urls.length) {
        process.stdout.write(`Validated ${n}/${urls.length}\n`);
      }
    }
  }

  const workers = [];
  const count = Math.max(1, Math.min(concurrency, urls.length));
  for (let i = 0; i < count; i += 1) workers.push(worker());
  await Promise.all(workers);
  return results;
}

function aggregate(results, sampledUrls) {
  const summary = {
    sampled: sampledUrls.length,
    okPages: 0,
    noNextData: 0,
    noBfpPayload: 0,
    httpErrors: 0,
    requestErrors: 0,
    extractedQuizPayloads: 0,
    fullMatch: 0,
    partialMatch: 0,
    noMatch: 0,
    matchRateOnExtractedPayloads: 0,
    strictPagePassRate: 0,
    byQuizType: {}
  };

  for (const row of results) {
    if (!row) continue;

    if (row.status === 'ok') summary.okPages += 1;
    else if (row.status === 'no_next_data') summary.noNextData += 1;
    else if (row.status === 'no_bfp_payload') summary.noBfpPayload += 1;
    else if (row.status === 'http_error') summary.httpErrors += 1;
    else if (row.status === 'request_error') summary.requestErrors += 1;

    summary.extractedQuizPayloads += row.extractedQuizCount || 0;

    for (const m of row.matches || []) {
      if (m.level === 'full_match') summary.fullMatch += 1;
      else if (m.level === 'partial_match') summary.partialMatch += 1;
      else summary.noMatch += 1;

      if (!summary.byQuizType[m.quizType]) {
        summary.byQuizType[m.quizType] = {
          payloads: 0,
          fullMatch: 0,
          partialMatch: 0,
          noMatch: 0
        };
      }

      const t = summary.byQuizType[m.quizType];
      t.payloads += 1;
      t[m.level === 'full_match' ? 'fullMatch' : m.level === 'partial_match' ? 'partialMatch' : 'noMatch'] += 1;
    }
  }

  const matched = summary.fullMatch + summary.partialMatch;
  summary.matchRateOnExtractedPayloads = summary.extractedQuizPayloads
    ? Number((matched / summary.extractedQuizPayloads).toFixed(4))
    : 0;

  const strictPassedPages = results.filter((r) => r?.status === 'ok' && (r.matches || []).every((m) => m.level === 'full_match')).length;
  summary.strictPagePassRate = sampledUrls.length ? Number((strictPassedPages / sampledUrls.length).toFixed(4)) : 0;

  return summary;
}

function writeMarkdown(report) {
  const s = report.summary;

  const lines = [];
  lines.push('# Quiz Structure Validation Report');
  lines.push('');
  lines.push(`- Sampled URLs: ${s.sampled}`);
  lines.push(`- Pages fetched OK: ${s.okPages}`);
  lines.push(`- no_next_data: ${s.noNextData}`);
  lines.push(`- no_bfp_payload: ${s.noBfpPayload}`);
  lines.push(`- http_errors: ${s.httpErrors}`);
  lines.push(`- request_errors: ${s.requestErrors}`);
  lines.push(`- Extracted quiz payloads: ${s.extractedQuizPayloads}`);
  lines.push(`- full_match: ${s.fullMatch}`);
  lines.push(`- partial_match: ${s.partialMatch}`);
  lines.push(`- no_match: ${s.noMatch}`);
  lines.push(`- match_rate_on_extracted_payloads: ${s.matchRateOnExtractedPayloads}`);
  lines.push(`- strict_page_pass_rate: ${s.strictPagePassRate}`);
  lines.push('');
  lines.push('## By quiz type');
  lines.push('');
  lines.push('| quiz_type | payloads | full_match | partial_match | no_match |');
  lines.push('|---|---:|---:|---:|---:|');

  const keys = Object.keys(s.byQuizType).sort();
  for (const k of keys) {
    const v = s.byQuizType[k];
    lines.push(`| ${k} | ${v.payloads} | ${v.fullMatch} | ${v.partialMatch} | ${v.noMatch} |`);
  }

  lines.push('');
  lines.push('## Sample mismatches');
  lines.push('');

  const mismatches = report.results
    .flatMap((r) => (r.matches || []).map((m) => ({ url: r.url, status: r.status, ...m })))
    .filter((x) => x.level !== 'full_match')
    .slice(0, 30);

  if (mismatches.length === 0) {
    lines.push('No mismatches found in sampled payloads.');
  } else {
    for (const row of mismatches) {
      lines.push(`- ${row.level} | ${row.quizType} | ${row.url}`);
      lines.push(`  - issues: ${row.issues.join('; ')}`);
    }
  }

  fs.writeFileSync(REPORT_MD, lines.join('\n'), 'utf8');
}

async function main() {
  if (!fs.existsSync(URL_SOURCE)) {
    throw new Error(`URL source not found: ${URL_SOURCE}`);
  }

  const all = readUrls(URL_SOURCE);
  if (all.length === 0) throw new Error('No URLs found');

  const sampled = shuffle([...all]).slice(0, Math.min(SAMPLE_SIZE, all.length));

  process.stdout.write(`Total URLs available: ${all.length}\n`);
  process.stdout.write(`Sampling: ${sampled.length}\n`);

  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const results = await runPool(sampled, CONCURRENCY);
  const elapsedMs = Date.now() - t0;

  const summary = aggregate(results, sampled);
  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    sampleSize: sampled.length,
    concurrency: CONCURRENCY,
    timeoutMs: TIMEOUT_MS,
    elapsedMs,
    summary,
    results
  };

  fs.writeFileSync(REPORT_JSON, JSON.stringify(report, null, 2), 'utf8');
  writeMarkdown(report);

  process.stdout.write(`\nDone. Report JSON: ${REPORT_JSON}\n`);
  process.stdout.write(`Done. Report MD: ${REPORT_MD}\n`);
  process.stdout.write(`Match rate (payload-level): ${summary.matchRateOnExtractedPayloads}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
