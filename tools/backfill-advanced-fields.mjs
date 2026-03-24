#!/usr/bin/env node
import mysql from 'mysql2/promise';
import { randomUUID } from 'node:crypto';

const pool = mysql.createPool({
  host: 'localhost',
  port: 3306,
  user: 'root',
  database: 'quiz_crawl_db',
  connectionLimit: 6,
});

function parseJson(v) {
  if (!v) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
}

async function backfillScaleMarkers(conn) {
  await conn.query('DELETE FROM question_scale_markers');

  const [rows] = await conn.query(
    "SELECT id, settings_json FROM quiz_questions WHERE question_type='scale' AND settings_json IS NOT NULL"
  );

  let inserted = 0;
  for (const r of rows) {
    const q = parseJson(r.settings_json);
    const markers = Array.isArray(q?.mid_range_positions)
      ? q.mid_range_positions
      : Array.isArray(q?.scale?.markers)
        ? q.scale.markers
        : [];

    for (let i = 0; i < markers.length; i += 1) {
      const m = markers[i] || {};
      await conn.execute(
        `INSERT INTO question_scale_markers
          (id, question_id, order_index, marker_label, marker_value, marker_min_percent, marker_max_percent)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          r.id,
          Number.isFinite(Number(m.order)) ? Number(m.order) : i,
          m.label || null,
          m.value ?? null,
          m.min_percent ?? null,
          m.max_percent ?? null,
        ]
      );
      inserted += 1;
    }
  }

  return { questions: rows.length, inserted };
}

async function backfillTapTargets(conn) {
  await conn.query('DELETE FROM tap_image_targets');

  const [answers] = await conn.query(`
    SELECT a.id AS answer_id, a.question_id, a.answer_key, a.order_index, a.settings_json
    FROM quiz_answers a
    JOIN quiz_questions q ON q.id = a.question_id
    WHERE q.question_type IN ('tap_on_image', 'tap_onimage')
      AND a.settings_json IS NOT NULL
  `);

  const [maps] = await conn.query('SELECT answer_id, result_id FROM answer_result_map');
  const resultMap = new Map();
  for (const m of maps) {
    if (!resultMap.has(m.answer_id)) resultMap.set(m.answer_id, []);
    resultMap.get(m.answer_id).push(m.result_id);
  }

  let inserted = 0;
  for (const a of answers) {
    const obj = parseJson(a.settings_json);
    const t = obj?.target_props;
    if (!t || typeof t !== 'object') continue;

    const mappedResults = resultMap.get(a.answer_id) || [];
    const mappedResultId = mappedResults.length > 0 ? mappedResults[0] : null;

    const shape = t.radius != null ? 'circle' : (t.width != null || t.height != null ? 'rect' : null);

    await conn.execute(
      `INSERT INTO tap_image_targets
        (id, question_id, target_key, order_index, target_type, x, y, width, height, shape, polygon_json, mapped_result_id, mapped_answer_id, target_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        a.question_id,
        a.answer_key || null,
        Number.isFinite(Number(t.order)) ? Number(t.order) : Number(a.order_index || 0),
        'answer_target',
        t.x ?? null,
        t.y ?? null,
        t.width ?? null,
        t.height ?? null,
        shape,
        null,
        mappedResultId,
        a.answer_id,
        JSON.stringify(t),
      ]
    );

    inserted += 1;
  }

  return { answers: answers.length, inserted };
}

async function backfillPollQuestionStats(conn) {
  await conn.query('DELETE FROM poll_question_stats');

  const [questions] = await conn.query(`
    SELECT q.id, q.settings_json
    FROM quiz_questions q
    JOIN quizzes z ON z.id = q.quiz_id
    WHERE z.quiz_type = 'poll'
  `);

  const [answerVotes] = await conn.query(`
    SELECT question_id, COALESCE(SUM(COALESCE(votes, 0)), 0) AS total_votes
    FROM quiz_answers
    GROUP BY question_id
  `);

  const voteMap = new Map();
  for (const row of answerVotes) {
    voteMap.set(row.question_id, Number(row.total_votes || 0));
  }

  let inserted = 0;
  for (const q of questions) {
    const obj = parseJson(q.settings_json) || {};
    const pollResults = obj?.pollResults && typeof obj.pollResults === 'object' ? obj.pollResults : null;

    const totalVotes = Number.isFinite(Number(pollResults?.total_votes))
      ? Number(pollResults.total_votes)
      : Number.isFinite(Number(pollResults?.totalVotes))
        ? Number(pollResults.totalVotes)
        : (voteMap.get(q.id) || 0);

    await conn.execute(
      `INSERT INTO poll_question_stats (question_id, total_votes, stats_json)
       VALUES (?, ?, ?)`,
      [q.id, totalVotes || null, JSON.stringify(pollResults || { votes_from_answers: voteMap.get(q.id) || 0 })]
    );

    inserted += 1;
  }

  return { questions: questions.length, inserted };
}

async function main() {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const scale = await backfillScaleMarkers(conn);
    const tap = await backfillTapTargets(conn);
    const poll = await backfillPollQuestionStats(conn);

    await conn.commit();

    console.log(JSON.stringify({
      status: 'ok',
      scale,
      tap,
      poll,
    }, null, 2));
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error('FAILED:', e?.stack || String(e));
  process.exit(1);
});
