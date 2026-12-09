import type { DatabaseAdapter } from '../types.js';
import { identifiableName, makeLaneResolver, type ReviewedName } from '../review/participantLane.js';
import { sourceTensionReader, type TensionDisplay } from './sourceTensionParties.js';
import { currentTensionReviewsSql, reviewedTensionFields } from './tensionSourceReview.js';

export async function readMeetingTensions(db: DatabaseAdapter, id: string) {
  const r = await db.query(
    `WITH reviewed AS MATERIALIZED (SELECT ${currentTensionReviewsSql} AS cards FROM assets WHERE id=$1::text)
     SELECT t.id, t.tension_key, t.between_ids, t.topic, t.intensity, t.summary, t.computed_at,
            (SELECT cards->('axis/' || t.id::text) FROM reviewed) AS saved_review,
            t.meta->>'conflict' AS conflict, t.meta->>'evidence' AS evidence,
            CASE WHEN t.source = 'staged' AND t.meta->>'manualOverride' IS DISTINCT FROM 'true' THEN t.meta->>'runId' END AS stage_run,
            t.meta->>'localId' AS stage_card, t.meta->'parties' AS stage_parties,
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
      WHERE t.meeting_id = $1::text
      GROUP BY t.id
      ORDER BY t.intensity DESC`,
    [id],
  );
  return withTensionDisplayParties(db, id, r.rows);
}

/** Resolve card-local participant references without changing global person bindings. */
export async function withTensionDisplayParties(db: DatabaseAdapter, id: string, rows: Record<string, any>[]): Promise<Record<string, any>[]> {
  const reviewed = new Map(rows.filter(r => r.saved_review).map(r =>
    [r, reviewedTensionFields(r, r.stage_run, r.saved_review)]));
  const needsParties = (r: Record<string, any>) => !reviewed.get(r) && r.stage_run && r.stage_card && (r.between_ids?.length ?? 0) < 2;
  let displayParties: ((r: any) => TensionDisplay | undefined) | undefined;
  if (rows.some(needsParties)) {
    const [asset, confirmed] = await Promise.all([db.query(
      `SELECT content, metadata#>>'{analysis,_generated,runId}' AS run,
              metadata#>'{analysis,tension}' AS cards, metadata->'participants' AS roster
         FROM assets WHERE id=$1 AND metadata#>>'{analysis,manualOverride}' IS DISTINCT FROM 'true'`, [id]),
      readConfirmedMeetingPeople(db, id)]);
    const current = asset.rows[0];
    if (Array.isArray(current?.cards)) {
      const roster = (Array.isArray(current.roster) ? current.roster : []).filter((p: any) => typeof p?.id === 'string' && typeof p.name === 'string');
      const reviews: Record<string, ReviewedName> = Object.create(null);
      for (const p of confirmed) reviews[p.raw_label] = { reviewed: true, confirmedId: p.id, canonicalName: p.name };
      const names: Record<string, string> = Object.create(null);
      for (const row of rows) row.between_ids?.forEach((ref: string, i: number) => {
        if (row.between_names?.[i]) names[ref] = row.between_names[i];
      });
      const resolve = makeLaneResolver(roster, names, reviews);
      let fromSource: ReturnType<typeof sourceTensionReader> | undefined;
      displayParties = row => {
        if (row.stage_run !== current.run) return;
        const matches = current.cards.filter((c: any) => c?.id === row.stage_card && c.topic === row.topic);
        if (matches.length !== 1 || !Array.isArray(matches[0].between)) return;
        const card = matches[0];
        let grounded: TensionDisplay | undefined;
        if (current.content) {
          fromSource ??= sourceTensionReader(current.content, roster, reviews);
          const stored = row.stage_parties;
          if (card.between.length < 2 && Array.isArray(stored) && stored.length === 2 &&
              stored.every(p => p && typeof (p.personId || p.name) === 'string') &&
              card.between.every((ref: string) => stored.some(p => p.personId === ref || p.name === ref))) {
            grounded = fromSource(row, { ...card, between: stored.map(p => p.personId || p.name) }, resolve);
          }
          if (grounded?.display_between.length !== 2 && [1, 2].includes(card.between.length)) {
            grounded = fromSource(row, card, resolve) || grounded;
          }
          if (grounded?.display_between.length === 2) return grounded;
        }
        if (matches[0].between.length !== 2) return grounded;
        const pair: string[] = [];
        const identities = new Set<string>();
        for (const ref of matches[0].between) {
          const lane = resolve(ref);
          const people = roster.filter((p: any) => p.id === lane);
          if (people.length !== 1) return grounded;
          const name = identifiableName(reviews[people[0].name]?.canonicalName || people[0].name);
          if (!name || identities.has(name)) return;
          identities.add(name);
          pair.push(people[0].id);
        }
        // Keep an existing global binding in its original party's slot.
        if (row.between_ids?.length) {
          const id = row.between_ids[0];
          const lane = resolve(id) || resolve(row.between_names?.[0]);
          const slot = pair.indexOf(lane ?? '');
          if (slot < 0) return grounded;
          pair[slot] = id;
        }
        return { display_between: pair };
      };
    }
  }
  return rows.map(row => {
    const { stage_run, stage_card, stage_parties, saved_review, ...item } = row;
    return { ...item, ...(reviewed.get(row) || (needsParties(row) && displayParties?.(row)) || { display_between: item.between_ids }) };
  });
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
