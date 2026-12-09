import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { addAlias } from '../../../kernel/registry/index.js';
import type { DatabaseAdapter, MeetingNotesDeps } from '../types.js';
import { ScopeService } from './scopeService.js';

const names = z
  .array(
    z.object({
      name: z.string().trim().min(2).max(200),
      kind: z.enum(['client', 'project']),
    }),
  )
  .max(16);

// Reserve each model call before releasing the workspace lock. Failed calls count toward today's cap.
async function reserve(ws: string, tx: typeof withWorkspaceTx) {
  return tx(ws, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      'scope-extract:' + ws,
    ]);
    const used = await db.query(
      'SELECT count(*)::int AS n FROM mn_scope_extractions WHERE workspace_id=$1 AND attempted_at >= current_date',
      [ws],
    );
    if (used.rows[0].n >= 24) return;
    const row = (
      await db.query(
        `WITH texts AS (
      SELECT v.id::uuid AS id, concat_ws(E'\n',v.title,left(a.content,1600)) AS sample, v.meeting_date
      FROM v_mn_meeting v LEFT JOIN assets a ON a.id=v.id WHERE v.workspace_id=$1
      AND v.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
      SELECT t.*, md5(t.sample) AS hash FROM texts t LEFT JOIN mn_scope_extractions x
      ON x.workspace_id=$1 AND x.meeting_id=t.id WHERE x.meeting_id IS NULL OR
      (x.attempted_at < current_date AND (x.names IS NULL OR x.fingerprint<>md5(t.sample)))
      ORDER BY t.meeting_date DESC NULLS LAST,t.id LIMIT 1`,
        [ws],
      )
    ).rows[0];
    if (!row) return;
    await db.query(
      `INSERT INTO mn_scope_extractions(workspace_id,meeting_id,fingerprint) VALUES($1,$2,$3)
      ON CONFLICT(workspace_id,meeting_id) DO UPDATE SET fingerprint=excluded.fingerprint,names=NULL,attempted_at=now()`,
      [ws, row.id, row.hash],
    );
    return row;
  });
}

export async function refreshCandidates(
  ws: string,
  deps: MeetingNotesDeps,
  tx = withWorkspaceTx,
) {
  let extractionError: unknown;
  for (let i = 0; i < 24; i++) {
    const row = await reserve(ws, tx);
    if (!row) break;
    try {
      const raw = await deps.llm.completeWithSystem(
        '从会议文本中提取有明确名称的项目(project)和机构(client)，仅用原文连续出现的名称，排除人名、地点和主题。输出 JSON {"names":[{"name":"…","kind":"client"}]}。',
        row.sample,
        { responseFormat: 'json', temperature: 0, maxTokens: 600 },
      );
      const extracted = names
        .parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')).names)
        .filter((n) => row.sample.includes(n.name));
      await tx(ws, (db) =>
        db.query(
          'UPDATE mn_scope_extractions SET names=$4 WHERE workspace_id=$1 AND meeting_id=$2 AND fingerprint=$3',
          [ws, row.id, row.hash, JSON.stringify(extracted)],
        ),
      );
    } catch (error) {
      extractionError = error;
      break;
    }
  }
  await tx(ws, async (db) => {
    const hasLinks = (
      await db.query(
        "SELECT to_regclass('content_party_links') IS NOT NULL AS present",
      )
    ).rows[0].present;
    const linkedOrgs = hasLinks
      ? `UNION ALL SELECT 'client', e.name, v.id::uuid
      FROM content_party_links p JOIN kernel_registry_entries e ON e.workspace_id=p.workspace_id AND e.id=p.entry_id
      JOIN v_mn_meeting v ON v.id=p.asset_id AND v.workspace_id=p.workspace_id
      WHERE p.workspace_id=$1 AND p.state='confirmed' AND e.kind='entity' AND e.role='org' AND e.state='confirmed'`
      : '';
    const groups = await db.query(
      `WITH signals(kind,name,meeting_id) AS (
      SELECT n.kind,n.name,x.meeting_id FROM mn_scope_extractions x
      JOIN v_mn_meeting v ON v.workspace_id=x.workspace_id AND v.id=x.meeting_id::text
      CROSS JOIN LATERAL jsonb_to_recordset(x.names) n(kind text,name text)
      WHERE x.workspace_id=$1
      UNION ALL SELECT 'project', m.line_label,v.id::uuid FROM content_storyline_membership m
      JOIN v_question_ledger q ON q.workspace_id=m.workspace_id AND q.id::text=m.member_id
      JOIN v_mn_meeting v ON v.workspace_id=q.workspace_id AND v.id=q.first_meeting::text
      WHERE m.workspace_id=$1 AND m.member_kind='meeting_question'
      AND (m.line_label LIKE '%项目%' OR position(m.line_label in v.title)>0)
      ${linkedOrgs})
      SELECT n.kind,n.name,array_agg(DISTINCT n.meeting_id ORDER BY n.meeting_id) AS evidence,
      (SELECT s.id FROM mn_scopes s WHERE s.workspace_id=$1 AND s.kind=n.kind AND s.status='active'
       AND position(s.name in n.name)>0 ORDER BY length(s.name) DESC,s.id LIMIT 1) AS parent_id
      FROM signals n WHERE length(trim(n.name)) BETWEEN 2 AND 200 AND NOT EXISTS(
        SELECT 1 FROM mn_scopes s WHERE s.workspace_id=$1 AND s.kind=n.kind AND s.name=n.name)
      GROUP BY n.kind,n.name HAVING count(DISTINCT n.meeting_id)>=2 ORDER BY n.kind,n.name`,
      [ws],
    );
    for (const g of groups.rows) {
      const entry =
        (
          await db.query(
            `INSERT INTO kernel_registry_entries(workspace_id,kind,role,name,external_key)
        VALUES($1,'scope',$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,
            [ws, g.kind, g.name, 'group-candidate:' + g.kind + ':' + g.name],
          )
        ).rows[0] ??
        (
          await db.query(
            "SELECT id FROM kernel_registry_entries WHERE workspace_id=$1 AND external_key=$2 AND state='candidate'",
            [ws, 'group-candidate:' + g.kind + ':' + g.name],
          )
        ).rows[0];
      if (entry)
        await db.query(
          `INSERT INTO mn_scope_candidate_reviews(workspace_id,entry_id,kind,evidence,parent_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(entry_id) DO UPDATE SET evidence=excluded.evidence,parent_id=excluded.parent_id
        WHERE mn_scope_candidate_reviews.decision IS NULL`,
          [ws, entry.id, g.kind, g.evidence, g.parent_id],
        );
    }
  });
  if (extractionError) throw extractionError;
}

export function listCandidates(db: DatabaseAdapter, ws: string) {
  return db.query(
    `SELECT c.entry_id AS id,e.name,c.kind,c.parent_id AS "parentId",
    ARRAY(SELECT coalesce(v.title,v.id) FROM v_mn_meeting v WHERE v.workspace_id=$1 AND v.id=ANY(c.evidence::text[])) AS meetings
    FROM mn_scope_candidate_reviews c JOIN kernel_registry_entries e ON e.id=c.entry_id
    WHERE c.workspace_id=$1 AND c.decision IS NULL AND e.state='candidate' ORDER BY cardinality(c.evidence) DESC,e.name`,
    [ws],
  );
}

export const verdict = z.object({
  action: z.enum(['create', 'alias', 'theme', 'reject']),
  scopeId: z.string().uuid().optional(),
});
export async function decideCandidate(
  ws: string,
  id: string,
  input: z.infer<typeof verdict>,
  deps: MeetingNotesDeps,
  tx = withWorkspaceTx,
) {
  return tx(ws, async (db) => {
    const c = (
      await db.query(
        `SELECT c.*,e.name FROM mn_scope_candidate_reviews c JOIN kernel_registry_entries e ON e.id=c.entry_id
      WHERE c.workspace_id=$1 AND c.entry_id=$2 AND c.decision IS NULL AND e.state='candidate' FOR UPDATE OF c,e`,
        [ws, id],
      )
    ).rows[0];
    if (!c) return false;
    let target = input.scopeId;
    if (
      target &&
      !(
        await db.query(
          "SELECT id FROM mn_scopes WHERE id=$1 AND workspace_id=$2 AND kind=$3 AND status='active' FOR SHARE",
          [target, ws, c.kind],
        )
      ).rowCount
    )
      return false;
    const scopes = new ScopeService({ ...deps, db });
    if (input.action === 'create') {
      const group = await scopes.create({
        kind: c.kind,
        slug: 'candidate-' + id,
        name: c.name,
        workspaceId: ws,
        parentScopeId: target,
      });
      target = group.id;
    }
    let merged: string | null = null;
    if (input.action === 'alias' || input.action === 'create') {
      if (!target) return false;
      const group = await scopes.getById(target);
      if (input.action === 'create') {
        await db.query(
          'UPDATE kernel_registry_entries SET external_key=$2 WHERE id=$1',
          [id, 'mn_scope:' + target],
        );
      } else {
        const registry = await db.query(
          `INSERT INTO kernel_registry_entries(workspace_id,kind,role,name,state,external_key)
          VALUES($1,'scope',$2,$3,'confirmed',$4) ON CONFLICT(workspace_id,external_key)
          DO UPDATE SET external_key=excluded.external_key RETURNING id`,
          [ws, c.kind, group!.name, 'mn_scope:' + target],
        );
        merged = registry.rows[0].id;
        await addAlias(db, ws, merged!, c.name);
      }
      for (const meeting of c.evidence) {
        const exists = await db.query(
          'SELECT id FROM v_mn_meeting WHERE workspace_id=$1 AND id=$2',
          [ws, meeting],
        );
        if (exists.rowCount)
          await scopes.bindMeeting(target, meeting, {
            reason: '人工确认新分组候选',
          });
      }
    } else if (input.action === 'theme') {
      const topic = await db.query(
        `INSERT INTO kernel_registry_entries(workspace_id,kind,role,name,state) VALUES($1,'topic','issue',$2,'candidate')
        ON CONFLICT DO NOTHING RETURNING id`,
        [ws, c.name],
      );
      merged =
        topic.rows[0]?.id ??
        (
          await db.query(
            "SELECT id FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='topic' AND role='issue' AND name_key=kernel_registry_key($2) AND state IN ('confirmed','candidate') ORDER BY id LIMIT 1",
            [ws, c.name],
          )
        ).rows[0]?.id;
      if (!merged) return false;
    }
    await db.query(
      'UPDATE kernel_registry_entries SET state=$3,merged_into=$4 WHERE workspace_id=$1 AND id=$2',
      [
        ws,
        id,
        input.action === 'reject'
          ? 'rejected'
          : input.action === 'create'
            ? 'confirmed'
            : 'merged',
        input.action === 'create' ? null : merged,
      ],
    );
    await db.query(
      'UPDATE mn_scope_candidate_reviews SET decision=$3 WHERE workspace_id=$1 AND entry_id=$2',
      [ws, id, input.action],
    );
    return true;
  });
}
