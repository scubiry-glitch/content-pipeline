import { meetingFamilies } from './scopeDiscovery.js';
import { randomUUID } from 'node:crypto';
import { visibleAsset, visibleMeeting } from './visibility.js';
import { decideScope, ReviewError } from './decision.js';
import { snapshots } from './reviewRead.js';
import { excluded, reviewOf } from './review.js';
import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { addAlias, ensureEntry, findEntryByName, setExternalKey, settleEntry } from '../../../kernel/registry/index.js';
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
      FROM v_mn_meeting v JOIN assets a ON a.id=v.id AND a.workspace_id=v.workspace_id WHERE v.workspace_id=$1 AND ${visibleAsset('a')}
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

// 抽取（每工作区每日上限 24 次，见 reserve）后重新聚合候选。模型中途失败不丢已抽取的结果：
// 聚合照常完成，错误经 error 字段返回给调用方（调度器记日志，接口原样返回）。
export async function refreshCandidates(
  ws: string,
  deps: MeetingNotesDeps,
  tx = withWorkspaceTx,
): Promise<{ extracted: number; candidates: number; error?: string }> {
  let extracted = 0;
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
      const found = names
        .parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')).names)
        .filter((n) => row.sample.includes(n.name));
      await tx(ws, (db) =>
        db.query(
          `UPDATE mn_scope_extractions SET names=(
            SELECT coalesce(jsonb_agg(t.value || jsonb_build_object('recordedAt',
              to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY t.ord),'[]'::jsonb)
            FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS t(value,ord))
          WHERE workspace_id=$1 AND meeting_id=$2 AND fingerprint=$3`,
          [ws, row.id, row.hash, JSON.stringify(found)],
        ),
      );
      extracted += 1;
    } catch (error) {
      extractionError = error;
      break;
    }
  }
  const candidates = await tx(ws, async (db) => {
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
      JOIN assets a ON a.workspace_id=$1 AND a.id=v.id AND x.fingerprint=md5(concat_ws(chr(10),v.title,left(a.content,1600)))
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
      FROM signals n WHERE ${visibleMeeting('n.meeting_id')} AND length(trim(n.name)) BETWEEN 2 AND 200 AND NOT EXISTS(
        SELECT 1 FROM mn_scopes s WHERE s.workspace_id=$1 AND s.kind=n.kind AND s.name=n.name)
      GROUP BY n.kind,n.name HAVING count(DISTINCT n.meeting_id)>=2 ORDER BY n.kind,n.name`,
      [ws],
    );
    for (const g of groups.rows) {
      // kind='scope' 分组候选存于内核注册表，但一切写入必须经 kernel/registry 的公开接口。
      const entry = await ensureEntry(
        db,
        ws,
        {
          kind: 'scope',
          role: g.kind,
          name: g.name,
          externalKey: 'group-candidate:' + g.kind + ':' + g.name,
        },
        ['candidate'],
      );
      if (entry)
        await db.query(
          `INSERT INTO mn_scope_candidate_reviews(workspace_id,entry_id,kind,evidence,parent_id)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(entry_id) DO UPDATE SET evidence=excluded.evidence,parent_id=excluded.parent_id
        WHERE mn_scope_candidate_reviews.decision IS NULL`,
          [ws, entry.id, g.kind, g.evidence, g.parent_id],
        );
    }
    return groups.rows.length;
  });
  if (extractionError === undefined) return { extracted, candidates };
  return {
    extracted,
    candidates,
    error: extractionError instanceof Error ? extractionError.message : String(extractionError),
  };
}

// A candidate is a single decision over its complete evidence set.
const visibleCandidate = `e.workspace_id=$1 AND c.workspace_id=$1 AND e.kind='scope'
  AND NOT EXISTS (SELECT FROM unnest(c.evidence) src(mid) WHERE NOT ${visibleMeeting('src.mid')})`;

export async function listCandidates(db: DatabaseAdapter, ws: string) {
  const result = await db.query(
    `SELECT c.entry_id AS id,e.name,c.kind,c.parent_id AS "parentId", c.evidence,
    ARRAY(SELECT coalesce(v.title,v.id) FROM v_mn_meeting v WHERE v.workspace_id=$1 AND v.id=ANY(c.evidence::text[])) AS meetings
    FROM mn_scope_candidate_reviews c JOIN kernel_registry_entries e ON e.id=c.entry_id
    WHERE ${visibleCandidate} AND c.decision IS NULL AND e.state='candidate' ORDER BY cardinality(c.evidence) DESC,e.name`,
    [ws],
  );
  if (!result.rows.length) return result;
  const ids = [...new Set(result.rows.flatMap((c) => c.evidence as string[]))];
  const docs = await db.query(
    `SELECT a.id,md5(nullif(regexp_replace(a.content,'[[:space:]]+','','g'),'')) AS fingerprint
    FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND ${visibleAsset('a')}`,
    [ws, ids],
  );
  const same = new Map<string, string>();
  if ((await db.query("SELECT to_regclass('mn_meeting_same_as') AS present")).rows[0]?.present) {
    const aliases = await db.query(
      `SELECT m.meeting_id,m.canonical_meeting_id FROM mn_meeting_same_as m
      WHERE m.workspace_id=$1 AND m.meeting_id=ANY($2::text[]) AND ${visibleMeeting('m.canonical_meeting_id')}`,
      [ws, ids],
    );
    for (const row of aliases.rows) same.set(row.meeting_id, row.canonical_meeting_id);
  }
  const families = meetingFamilies(
    docs.rows.map((d) => ({ id: d.id, text: d.fingerprint ?? '' })),
    same,
  );
  const choices = new Map(
    (await snapshots(db, ws, undefined, '', ids)).map((row) => [row.meetingId, reviewOf(row)]),
  );
  return {
    rows: result.rows.flatMap(({ evidence, ...candidate }) => {
      const keys: string[] = Array.from(new Set<string>(evidence));
      if (keys.some((k) => !choices.has(k) || !families.has(k))) return [];
      const sources = new Set(keys.map((k) => families.get(k))).size;
      const eligible = keys.filter((k) => {
        const review = choices.get(k)!;
        return (
          !(candidate.kind === 'project' && review.bindings.some((b) => b.kind === 'project')) &&
          review.allowedActions.some((a) => a.kind === candidate.kind && a.action === 'assign')
        );
      }).length;
      return [{ ...candidate, preview: { sources, eligible, skipped: keys.length - eligible } }];
    }),
  };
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
  actor?: string,
) {
  return tx(ws, async (db) => {
    const linking = input.action === 'alias' || input.action === 'create';
    if (linking && (!actor || (input.action === 'alias' && !input.scopeId))) return false;
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
    let bound = 0;
    const c = (
      await db.query(
        `SELECT c.*,e.name FROM mn_scope_candidate_reviews c JOIN kernel_registry_entries e ON e.id=c.entry_id
      WHERE ${visibleCandidate} AND c.entry_id=$2 AND c.decision IS NULL AND e.state='candidate' FOR UPDATE OF c,e`,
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
        await setExternalKey(db, ws, id, 'mn_scope:' + target);
      } else {
        const registry = await ensureEntry(
          db,
          ws,
          {
            kind: 'scope',
            role: c.kind,
            name: group!.name,
            state: 'confirmed',
            externalKey: 'mn_scope:' + target,
          },
          ['candidate', 'confirmed', 'rejected', 'merged'],
        );
        merged = registry.id;
        await addAlias(db, ws, merged!, c.name);
      }
      for (const meeting of c.evidence) {
        const [row] = await snapshots(db, ws, meeting);
        if (!row) throw new ReviewError(409, 'EVIDENCE_CHANGED');
        const review = reviewOf(row);
        if (
          review.bindings.some(b => b.scopeId === target || (c.kind === 'project' && b.kind === 'project')) ||
          !review.allowedActions.some(a => a.kind === c.kind && a.action === 'assign') ||
          excluded(row, target)
        ) continue;
        await decideScope(db, deps, ws, actor!, meeting, randomUUID(), {
          kind: c.kind, action: 'assign', scopeId: target, reviewVersion: review.reviewVersion,
        });
        bound++;
      }
    } else if (input.action === 'theme') {
      const topic =
        (await ensureEntry(db, ws, {
          kind: 'topic',
          role: 'issue',
          name: c.name,
          state: 'candidate',
        })) ??
        (await findEntryByName(db, ws, {
          kind: 'topic',
          role: 'issue',
          name: c.name,
          states: ['confirmed', 'candidate'],
        }));
      merged = topic?.id;
      if (!merged) return false;
    }
    await settleEntry(
      db,
      ws,
      id,
      input.action === 'reject'
        ? 'rejected'
        : input.action === 'create'
          ? 'confirmed'
          : 'merged',
      input.action === 'create' ? null : merged,
    );
    await db.query(
      'UPDATE mn_scope_candidate_reviews SET decision=$3 WHERE workspace_id=$1 AND entry_id=$2',
      [ws, id, input.action],
    );
    return linking ? { bound, skipped: c.evidence.length - bound } : true;
  });
}
