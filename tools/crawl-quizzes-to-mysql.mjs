#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';

function parseArgs(argv) {
  const args = {
    input: 'tools/buzzfeed_post_quizz/buzzfeed_quiz_posts.jsonl',
    dbHost: '127.0.0.1',
    dbPort: 3306,
    dbUser: 'root',
    dbPassword: '',
    dbName: 'quiz_crawl_db',
    concurrency: 6,
    timeoutMs: 15000,
    max: 0,
    resumeFrom: 0,
    logEvery: 100,
    checkpoint: 'tools/crawl_mysql.checkpoint.json',
  };

  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--input' && next) { args.input = next; i += 1; continue; }
    if (a === '--db-host' && next) { args.dbHost = next; i += 1; continue; }
    if (a === '--db-port' && next) { args.dbPort = Number(next) || 3306; i += 1; continue; }
    if (a === '--db-user' && next) { args.dbUser = next; i += 1; continue; }
    if (a === '--db-password' && next) { args.dbPassword = next; i += 1; continue; }
    if (a === '--db-name' && next) { args.dbName = next; i += 1; continue; }
    if (a === '--concurrency' && next) { args.concurrency = Math.max(1, Number(next) || 1); i += 1; continue; }
    if (a === '--timeout-ms' && next) { args.timeoutMs = Math.max(1000, Number(next) || 15000); i += 1; continue; }
    if (a === '--max' && next) { args.max = Math.max(0, Number(next) || 0); i += 1; continue; }
    if (a === '--resume-from' && next) { args.resumeFrom = Math.max(0, Number(next) || 0); i += 1; continue; }
    if (a === '--log-every' && next) { args.logEvery = Math.max(10, Number(next) || 100); i += 1; continue; }
    if (a === '--checkpoint' && next) { args.checkpoint = next; i += 1; continue; }
  }

  return args;
}

function withTimeout(ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return {
    signal: ctrl.signal,
    clear: () => clearTimeout(t),
  };
}

async function fetchHtml(url, timeoutMs) {
  const t = withTimeout(timeoutMs);
  try {
    const res = await fetch(url, {
      signal: t.signal,
      redirect: 'follow',
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) quiz-crawler/1.0',
        'accept': 'text/html,*/*',
      },
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    return await res.text();
  } finally {
    t.clear();
  }
}

function extractNextData(html) {
  const m = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function getBuzzAndBfpPayloads(nextData) {
  const buzz = nextData?.props?.pageProps?.buzz;
  if (!buzz || typeof buzz !== 'object') {
    return { buzz: null, payloads: [] };
  }

  const subBuzzes = Array.isArray(buzz.sub_buzzes) ? buzz.sub_buzzes : [];
  const payloads = [];

  for (let i = 0; i < subBuzzes.length; i += 1) {
    const sb = subBuzzes[i];
    if (sb?.form !== 'bfp') continue;
    const data = sb?.bfp_data?.data;
    if (!data || typeof data !== 'object') continue;
    payloads.push({
      index: i,
      subBuzzId: sb?.id ?? null,
      data,
    });
  }

  return { buzz, payloads };
}

function safeJson(v) {
  try {
    return JSON.stringify(v ?? {});
  } catch {
    return '{}';
  }
}

function normalizeType(rawType) {
  const t = String(rawType || '').trim().toLowerCase();
  if (!t) return 'unknown';
  return t;
}

function pickQuizSubtype(type, quizData) {
  if (type === 'tap_on_image') {
    const hasResults = Array.isArray(quizData?.results) && quizData.results.length > 0;
    return hasResults ? 'tap_on_image_personality' : 'tap_on_image_trivia';
  }
  if (type === 'scale') {
    const hasResultMapping = Array.isArray(quizData?.results) && quizData.results.length > 0;
    return hasResultMapping ? 'scale_personality' : 'scale_trivia';
  }
  return null;
}

function stripQuizSettings(quizData) {
  const copy = { ...quizData };
  delete copy.questions;
  delete copy.results;
  return copy;
}

function stripQuestionSettings(q) {
  const copy = { ...q };
  delete copy.answers;
  return copy;
}

function toBoolOrNull(v) {
  if (v === true) return 1;
  if (v === false) return 0;
  return null;
}

async function ensureQuizzesUrlColumn(pool) {
  await pool.query('ALTER TABLE quizzes ADD COLUMN IF NOT EXISTS url VARCHAR(2048) NULL AFTER external_id');
}

async function ensurePollQuestionStatsTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS poll_question_stats (
      question_id CHAR(36) NOT NULL,
      total_votes BIGINT NULL,
      stats_json JSON NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (question_id),
      CONSTRAINT fk_poll_question_stats_question
        FOREIGN KEY (question_id) REFERENCES quiz_questions(id)
        ON DELETE CASCADE ON UPDATE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function upsertQuiz(conn, {
  externalId,
  url,
  quizType,
  quizSubtype,
  title,
  description,
  uiGeneration,
  sourceFile,
  settingsJson,
}) {
  const [rows] = await conn.execute('SELECT id FROM quizzes WHERE external_id = ? LIMIT 1', [externalId]);

  if (rows.length > 0) {
    const quizId = rows[0].id;
    await conn.execute(
      `UPDATE quizzes
       SET url = ?, quiz_type = ?, quiz_subtype = ?, title = ?, description = ?,
           ui_generation = ?, source_file = ?, captured_at = UTC_TIMESTAMP(), settings_json = ?
       WHERE id = ?`,
      [url, quizType, quizSubtype, title, description, uiGeneration, sourceFile, settingsJson, quizId]
    );
    return quizId;
  }

  const quizId = randomUUID();
  await conn.execute(
    `INSERT INTO quizzes
      (id, external_id, url, quiz_type, quiz_subtype, title, description, ui_generation, source_file, captured_at, settings_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
    [quizId, externalId, url, quizType, quizSubtype, title, description, uiGeneration, sourceFile, settingsJson]
  );
  return quizId;
}

async function clearQuizChildren(conn, quizId) {
  await conn.execute('DELETE FROM quiz_media WHERE quiz_id = ?', [quizId]);
  await conn.execute('DELETE FROM showdown_cards WHERE quiz_id = ?', [quizId]);
  await conn.execute('DELETE FROM showdown_quizzes WHERE quiz_id = ?', [quizId]);
  await conn.execute(
    'DELETE p FROM poll_question_stats p INNER JOIN quiz_questions q ON q.id = p.question_id WHERE q.quiz_id = ?',
    [quizId]
  );
  await conn.execute('DELETE FROM quiz_answers WHERE quiz_id = ?', [quizId]);
  await conn.execute('DELETE FROM quiz_questions WHERE quiz_id = ?', [quizId]);
  await conn.execute('DELETE FROM quiz_results WHERE quiz_id = ?', [quizId]);
}

async function insertQuizMedia(conn, quizId, ownerType, ownerId, mediaRole, mediaObj) {
  if (!mediaObj || typeof mediaObj !== 'object') return;
  const hasSomeMedia = mediaObj.url || mediaObj.credit || mediaObj.alt_text || mediaObj.meta;
  if (!hasSomeMedia) return;

  await conn.execute(
    `INSERT INTO quiz_media
      (id, quiz_id, owner_type, owner_id, media_role, url, alt_text, credit, credit_url, source, width, height, meta_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      quizId,
      ownerType,
      ownerId,
      mediaRole,
      mediaObj.url || null,
      mediaObj.alt_text || null,
      mediaObj.credit || null,
      mediaObj.credit_url || null,
      mediaObj.source || null,
      mediaObj?.meta?.width ?? null,
      mediaObj?.meta?.height ?? null,
      safeJson(mediaObj?.meta || {}),
    ]
  );
}

async function insertShowdownData(conn, quizId, quizData) {
  const type = normalizeType(quizData?.type);
  if (type !== 'showdown') return;

  const shouldRandomize = quizData?.should_randomize ? 1 : 0;
  await conn.execute(
    `INSERT INTO showdown_quizzes (quiz_id, should_randomize, theme_json, card_design_json)
     VALUES (?, ?, ?, ?)`,
    [quizId, shouldRandomize, safeJson(quizData?.theme || {}), safeJson(quizData?.card_design || {})]
  );

  const cards = Array.isArray(quizData?.subjects)
    ? quizData.subjects
    : Array.isArray(quizData?.items)
      ? quizData.items
      : [];

  for (let i = 0; i < cards.length; i += 1) {
    const c = cards[i] || {};
    await conn.execute(
      `INSERT INTO showdown_cards
        (id, quiz_id, card_key, order_index, title, subtitle, image_credit, pair_group, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        quizId,
        c.id != null ? String(c.id) : null,
        i,
        c.title || null,
        c.subtitle || null,
        c.image_credit || null,
        c.pair_group ?? null,
        safeJson(c),
      ]
    );
  }
}

async function importOnePayload(conn, row, buzz, payloadEntry, sourceFile) {
  const quizData = payloadEntry.data;
  const type = normalizeType(quizData?.type);
  const subtype = pickQuizSubtype(type, quizData);
  const buzzId = String(buzz?.id || row?.buzz_id || '');
  const extId = `${buzzId}:${payloadEntry.index}`;
  const quizTitle = quizData?.title || buzz?.title || null;
  const quizDescription = quizData?.description || buzz?.description || null;

  const quizId = await upsertQuiz(conn, {
    externalId: extId,
    url: row.post_url,
    quizType: type,
    quizSubtype: subtype,
    title: quizTitle,
    description: quizDescription,
    uiGeneration: 'next_data',
    sourceFile,
    settingsJson: safeJson(stripQuizSettings(quizData)),
  });

  await clearQuizChildren(conn, quizId);

  await insertQuizMedia(conn, quizId, 'quiz', null, 'cover', quizData?.media);

  const resultIdByKey = new Map();
  const results = Array.isArray(quizData?.results) ? quizData.results : [];
  for (let i = 0; i < results.length; i += 1) {
    const r = results[i] || {};
    const resultDbId = randomUUID();
    const resultKey = r.id != null ? String(r.id) : String(i + 1);
    resultIdByKey.set(resultKey, resultDbId);

    await conn.execute(
      `INSERT INTO quiz_results
        (id, quiz_id, result_key, order_index, title, description, score_min, score_max, score_required, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        resultDbId,
        quizId,
        resultKey,
        i,
        r.title || null,
        r.description || null,
        r.score_min ?? null,
        r.score_max ?? null,
        r.score_required ?? null,
        safeJson(r),
      ]
    );

    await insertQuizMedia(conn, quizId, 'result', resultDbId, 'result_media', r.media);
  }

  const questions = Array.isArray(quizData?.questions) ? quizData.questions : [];
  for (let qi = 0; qi < questions.length; qi += 1) {
    const q = questions[qi] || {};
    const questionDbId = randomUUID();
    const questionKey = q.id != null ? String(q.id) : String(qi + 1);

    await conn.execute(
      `INSERT INTO quiz_questions
        (id, quiz_id, question_key, order_index, title, question_type, format, multiselect, reveal_title, reveal_description, settings_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        questionDbId,
        quizId,
        questionKey,
        qi,
        q.title || null,
        q.type || null,
        q.format || null,
        q.multiselect ? 1 : 0,
        q?.reveal?.title || null,
        q?.reveal?.description || null,
        safeJson(stripQuestionSettings(q)),
      ]
    );

    await insertQuizMedia(conn, quizId, 'question', questionDbId, 'question_media', q.media);
    await insertQuizMedia(conn, quizId, 'reveal', questionDbId, 'reveal_media', q?.reveal?.media);

    const looksScale = q.type === 'scale' || q.scale != null || q.scale_range_min != null || q.scale_range_max != null;
    if (looksScale) {
      const scale = q.scale || {};
      await conn.execute(
        `INSERT INTO question_scale_config
          (question_id, min_value, max_value, correct_value, precision_digits, min_label, max_label, prefix, suffix, config_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          questionDbId,
          scale.min_value ?? q.scale_range_min ?? null,
          scale.max_value ?? q.scale_range_max ?? null,
          scale.correct_value ?? q.scale_correct_answer ?? null,
          scale.precision_digits ?? q.scale_precision ?? null,
          scale.min_label ?? q.scale_range_min_label ?? null,
          scale.max_label ?? q.scale_range_max_label ?? null,
          scale.prefix ?? q.scale_prefix ?? null,
          scale.suffix ?? q.scale_suffix ?? null,
          safeJson(scale),
        ]
      );

      const markers = Array.isArray(scale.markers)
        ? scale.markers
        : Array.isArray(q.mid_range_positions)
          ? q.mid_range_positions
          : [];
      for (let mi = 0; mi < markers.length; mi += 1) {
        const m = markers[mi] || {};
        await conn.execute(
          `INSERT INTO question_scale_markers
            (id, question_id, order_index, marker_label, marker_value, marker_min_percent, marker_max_percent)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            questionDbId,
            mi,
            m.label || null,
            m.value ?? null,
            m.min_percent ?? null,
            m.max_percent ?? null,
          ]
        );
      }
    }

    const targets = Array.isArray(q.targets)
      ? q.targets
      : Array.isArray(q.tap_targets)
        ? q.tap_targets
        : [];

    for (let ti = 0; ti < targets.length; ti += 1) {
      const t = targets[ti] || {};
      const mappedResult = t.result_id != null ? resultIdByKey.get(String(t.result_id)) || null : null;
      await conn.execute(
        `INSERT INTO tap_image_targets
          (id, question_id, target_key, order_index, target_type, x, y, width, height, shape, polygon_json, mapped_result_id, mapped_answer_id, target_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          questionDbId,
          t.id != null ? String(t.id) : null,
          ti,
          t.type || null,
          t.x ?? null,
          t.y ?? null,
          t.width ?? null,
          t.height ?? null,
          t.shape || null,
          safeJson(t.polygon || null),
          mappedResult,
          null,
          safeJson(t),
        ]
      );
    }

    const answers = Array.isArray(q.answers) ? q.answers : [];
    let pollVotesFromAnswers = 0;
    for (let ai = 0; ai < answers.length; ai += 1) {
      const a = answers[ai] || {};
      const answerDbId = randomUUID();
      const answerKey = a.id != null ? String(a.id) : String(ai + 1);

      if (a.votes != null && Number.isFinite(Number(a.votes))) {
        pollVotesFromAnswers += Number(a.votes);
      }

      await conn.execute(
        `INSERT INTO quiz_answers
          (id, quiz_id, question_id, answer_key, order_index, text, points, is_correct, votes, tile_text, settings_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          answerDbId,
          quizId,
          questionDbId,
          answerKey,
          ai,
          a.text || null,
          a.points ?? null,
          toBoolOrNull(a.correct),
          a.votes ?? null,
          a?.tile_metadata?.tile_text || null,
          safeJson(a),
        ]
      );

      await insertQuizMedia(conn, quizId, 'answer', answerDbId, 'answer_media', a.media);

      const resultIds = Array.isArray(a.result_ids) ? a.result_ids : [];
      let firstMappedResultId = null;
      for (const rid of resultIds) {
        const mappedResultId = resultIdByKey.get(String(rid));
        if (!mappedResultId) continue;
        if (!firstMappedResultId) firstMappedResultId = mappedResultId;
        await conn.execute(
          `INSERT INTO answer_result_map (answer_id, result_id, weight) VALUES (?, ?, ?)`,
          [answerDbId, mappedResultId, null]
        );
      }

      if (q.type === 'tap_on_image' || q.type === 'tap_onimage') {
        const tp = a?.target_props;
        if (tp && typeof tp === 'object') {
          const shape = tp.radius != null ? 'circle' : ((tp.width != null || tp.height != null) ? 'rect' : null);
          await conn.execute(
            `INSERT INTO tap_image_targets
              (id, question_id, target_key, order_index, target_type, x, y, width, height, shape, polygon_json, mapped_result_id, mapped_answer_id, target_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              randomUUID(),
              questionDbId,
              answerKey,
              Number.isFinite(Number(tp.order)) ? Number(tp.order) : ai,
              'answer_target',
              tp.x ?? null,
              tp.y ?? null,
              tp.width ?? null,
              tp.height ?? null,
              shape,
              null,
              firstMappedResultId,
              answerDbId,
              safeJson(tp),
            ]
          );
        }
      }
    }

    if (type === 'poll') {
      const pollResults = q?.pollResults && typeof q.pollResults === 'object' ? q.pollResults : null;
      const totalVotes = Number.isFinite(Number(pollResults?.total_votes))
        ? Number(pollResults.total_votes)
        : Number.isFinite(Number(pollResults?.totalVotes))
          ? Number(pollResults.totalVotes)
          : pollVotesFromAnswers;

      await conn.execute(
        `INSERT INTO poll_question_stats (question_id, total_votes, stats_json)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE total_votes = VALUES(total_votes), stats_json = VALUES(stats_json), updated_at = CURRENT_TIMESTAMP`,
        [questionDbId, totalVotes || null, safeJson(pollResults || { votes_from_answers: pollVotesFromAnswers })]
      );
    }
  }

  await insertShowdownData(conn, quizId, quizData);
}

async function importOneRow(pool, row, sourceFile, timeoutMs) {
  const html = await fetchHtml(row.post_url, timeoutMs);
  const nextData = extractNextData(html);
  if (!nextData) {
    return { status: 'no_next_data', imported: 0 };
  }

  const { buzz, payloads } = getBuzzAndBfpPayloads(nextData);
  if (!buzz || payloads.length === 0) {
    return { status: 'no_payload', imported: 0 };
  }

  let imported = 0;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const p of payloads) {
      await importOnePayload(conn, row, buzz, p, sourceFile);
      imported += 1;
    }
    await conn.commit();
    return { status: 'ok', imported };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

async function loadRows(inputPath, max, resumeFrom) {
  const rows = [];
  const rl = readline.createInterface({
    input: fs.createReadStream(inputPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let lineNo = 0;
  for await (const line of rl) {
    lineNo += 1;
    if (resumeFrom && lineNo <= resumeFrom) continue;
    if (max && rows.length >= max) break;

    const s = line.trim();
    if (!s) continue;

    let obj;
    try {
      obj = JSON.parse(s);
    } catch {
      continue;
    }

    if (!obj || typeof obj.post_url !== 'string') continue;
    rows.push(obj);
  }

  return rows;
}

async function run() {
  const args = parseArgs(process.argv);
  const inputPath = path.resolve(process.cwd(), args.input);
  const checkpointPath = path.resolve(process.cwd(), args.checkpoint);

  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${inputPath}`);
  }

  const rows = await loadRows(inputPath, args.max, args.resumeFrom);
  if (rows.length === 0) {
    console.log('No rows to process.');
    return;
  }

  const poolConfig = {
    host: args.dbHost,
    port: args.dbPort,
    user: args.dbUser,
    database: args.dbName,
    connectionLimit: Math.max(2, args.concurrency + 2),
    charset: 'utf8mb4',
    supportBigNumbers: true,
  };

  if (args.dbPassword !== '') {
    poolConfig.password = args.dbPassword;
  }

  const pool = mysql.createPool(poolConfig);

  await ensureQuizzesUrlColumn(pool);
  await ensurePollQuestionStatsTable(pool);

  const stats = {
    total: rows.length,
    processed: 0,
    imported_payloads: 0,
    ok_rows: 0,
    no_next_data: 0,
    no_payload: 0,
    failed: 0,
    started_at: new Date().toISOString(),
  };

  const started = Date.now();
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= rows.length) return;

      const row = rows[idx];
      try {
        const res = await importOneRow(pool, row, path.relative(process.cwd(), inputPath), args.timeoutMs);
        if (res.status === 'ok') {
          stats.ok_rows += 1;
          stats.imported_payloads += res.imported;
        } else if (res.status === 'no_next_data') {
          stats.no_next_data += 1;
        } else if (res.status === 'no_payload') {
          stats.no_payload += 1;
        }
      } catch (e) {
        stats.failed += 1;
      } finally {
        stats.processed += 1;
        if (stats.processed % args.logEvery === 0 || stats.processed === rows.length) {
          const elapsedSec = (Date.now() - started) / 1000;
          const perSec = stats.processed / Math.max(1, elapsedSec);
          const snapshot = {
            ...stats,
            elapsed_sec: Number(elapsedSec.toFixed(1)),
            rows_per_sec: Number(perSec.toFixed(2)),
            updated_at: new Date().toISOString(),
          };
          fs.writeFileSync(checkpointPath, JSON.stringify(snapshot, null, 2), 'utf8');
          console.log(`[${stats.processed}/${stats.total}] ok_rows=${stats.ok_rows} imported_payloads=${stats.imported_payloads} failed=${stats.failed}`);
        }
      }
    }
  }

  const workers = [];
  const n = Math.min(args.concurrency, rows.length);
  for (let i = 0; i < n; i += 1) workers.push(worker());

  await Promise.all(workers);

  stats.finished_at = new Date().toISOString();
  stats.elapsed_sec = Number(((Date.now() - started) / 1000).toFixed(1));

  fs.writeFileSync(checkpointPath, JSON.stringify(stats, null, 2), 'utf8');
  console.log(JSON.stringify(stats, null, 2));

  await pool.end();
}

run().catch((e) => {
  console.error('FAILED:', e?.stack || String(e));
  process.exit(1);
});
