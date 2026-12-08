import type { DatabaseAdapter } from '../types.js';

export async function readMeetingTensions(db: DatabaseAdapter, id: string) {
  const r = await db.query(
    `SELECT t.id, t.tension_key, t.between_ids, t.topic, t.intensity, t.summary, t.meta->>'conflict' AS conflict, t.meta->>'evidence' AS evidence,
            -- 把 between_ids（mn_people.id UUID）解析成真实姓名数组，顺序与 between_ids 严格一致
            -- （WITH ORDINALITY + ORDER BY，LEFT JOIN 无匹配时占位空串——旧 person 被花名册重建替换后
            --  会悬空，绝不把裸 UUID 当人名返回；前端再兜底成中性占位）
            ARRAY(
              SELECT COALESCE(p.canonical_name, '')
                FROM unnest(t.between_ids) WITH ORDINALITY AS u(bid, ord)
                LEFT JOIN mn_people p ON p.id = u.bid
               ORDER BY u.ord
            ) AS between_names,
            COALESCE(
              NULLIF(t.moments, '[]'::jsonb),
              NULLIF(t.meta->'moments', 'null'::jsonb),
              COALESCE(
                json_agg(
                  json_build_object('who', m.person_id::text, 'text', m.quote)
                  ORDER BY m.seq
                ) FILTER (WHERE m.id IS NOT NULL),
                '[]'::json
              )::jsonb
            ) AS moments
       FROM mn_tensions t
       LEFT JOIN mn_tension_moments m ON m.tension_id = t.id
      WHERE t.meeting_id = $1
      GROUP BY t.id
      ORDER BY t.intensity DESC`,
    [id],
  );
  return r.rows;
}

export async function readMeetingPersonNames(db: DatabaseAdapter, id: string): Promise<Record<string, string>> {
  // 候选 person UUID 来自两处：
  //  (1) 轴表数组列 between_ids / supported_by / by_ids；
  //  (2) metadata.analysis JSON —— A 视图直接读它，focusMap/newCognition/crossView 等段里的
  //      人物 UUID 不在轴表里，必须一并收集，否则前端解析不出而被兜底成泛「参会人」。
  // 两处 union 后一次性 JOIN mn_people；非人物 UUID（会议 id / 条目 id）JOIN 不上，自然丢弃。
  const candidates = new Set<string>();
  const axis = await db.query(
    `SELECT DISTINCT unnest(between_ids)::text AS pid FROM mn_tensions WHERE meeting_id = $1
     UNION SELECT DISTINCT unnest(supported_by)::text FROM mn_consensus_items WHERE meeting_id = $1
     UNION SELECT DISTINCT unnest(s.by_ids)::text
       FROM mn_consensus_sides s JOIN mn_consensus_items ci ON ci.id = s.item_id
      WHERE ci.meeting_id = $1`,
    [id],
  );
  for (const row of axis.rows as Array<{ pid: string | null }>) if (row.pid) candidates.add(row.pid.toLowerCase());
  const anRes = await db.query(`SELECT metadata->'analysis' AS an FROM assets WHERE id::text = $1`, [id]);
  const anRaw = anRes.rows[0]?.an ? JSON.stringify(anRes.rows[0].an) : '';
  const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  for (const m of anRaw.matchAll(UUID_G)) candidates.add(m[0].toLowerCase());
  const ids = [...candidates];
  const map: Record<string, string> = {};
  if (ids.length === 0) return map;
  const r = await db.query(
    `SELECT id::text AS id, canonical_name AS name FROM mn_people WHERE id::text = ANY($1::text[])`,
    [ids],
  );
  for (const row of r.rows as Array<{ id: string; name: string }>) {
    if (row.name) map[row.id] = row.name;
  }
  return map;
}

export async function readConfirmedMeetingPeople(db: DatabaseAdapter, id: string) {
  const r = await db.query(
    `SELECT mp.raw_label, mp.confirmed_person_id::text AS id, p.canonical_name AS name, mp.role
       FROM mn_meeting_participants mp JOIN mn_people p ON p.id = mp.confirmed_person_id
      WHERE mp.meeting_id = $1 AND mp.status = 'confirmed'`, [id]);
  return r.rows as Array<{ raw_label: string; id: string; name: string; role: string | null }>;
}
