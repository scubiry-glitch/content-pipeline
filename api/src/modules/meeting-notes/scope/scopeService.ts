import {visibleMeeting} from './visibility.js';
import { SuggestionError,type SuggestDb } from './suggestRepository.js';
// scope/scopeService.ts — mn_scopes + mn_scope_members CRUD
//
// Scope = project / client / topic 三种聚合容器（参见 migration 001）
// library 是隐式全库 scope，不落 mn_scopes 表

import type { MeetingNotesDeps } from '../types.js';

export type ScopeKind = 'project' | 'client' | 'topic';
export type ScopeStatus = 'active' | 'archived';

export interface ScopeRow {
  id: string;
  kind: ScopeKind;
  slug: string;
  name: string;
  status: ScopeStatus;
  stewardPersonIds: string[];
  description: string | null;
  metadata: Record<string, any>;
  /** 二级项目支持：父 scope 的 id；NULL 表示顶层 scope */
  parentScopeId: string | null;
  /** 028: dirty 标记 — 绑/解绑会议后非空，runEngine 成功 g4/g5/all 后清 */
  dirtyAt: string | null;
  dirtyReason: string | null;
  lastRunId: string | null;
  createdAt: string;
  updatedAt: string;
  /** 绑定到该 scope 的会议数（LEFT JOIN mn_scope_members；只在 list() 路径返回） */
  meetingsCount?: number;
}

export interface CreateScopeInput {
  kind: ScopeKind;
  slug: string;
  name: string;
  status?: ScopeStatus;
  stewardPersonIds?: string[];
  description?: string;
  metadata?: Record<string, any>;
  workspaceId?: string;
  /** 父 scope id；必须与本 scope 同 kind；不指定则为顶层 */
  parentScopeId?: string | null;
}

export interface UpdateScopeInput {
  name?: string;
  status?: ScopeStatus;
  stewardPersonIds?: string[];
  description?: string;
  metadata?: Record<string, any>;
}

function mapScope(row: Record<string, any>): ScopeRow {
  const out: ScopeRow = {
    id: row.id,
    kind: row.kind,
    slug: row.slug,
    name: row.name,
    status: row.status,
    stewardPersonIds: row.steward_person_ids ?? [],
    description: row.description,
    metadata: row.metadata ?? {},
    parentScopeId: row.parent_scope_id ?? null,
    dirtyAt: row.dirty_at ?? null,
    dirtyReason: row.dirty_reason ?? null,
    lastRunId: row.last_run_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.meetings_count != null) out.meetingsCount = Number(row.meetings_count);
  return out;
}

export class ScopeService {
  constructor(private readonly deps: MeetingNotesDeps,private readonly expectedProjectId?:string) {}

  async list(filter: { kind?: ScopeKind; status?: ScopeStatus; workspaceId?: string; dirty?: boolean } = {}): Promise<ScopeRow[]> {
    const where: string[] = [];
    const params: any[] = [];
    if (filter.workspaceId) {
      params.push(filter.workspaceId);
      where.push(`(workspace_id = $${params.length} OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`);
    }
    if (filter.kind)        { params.push(filter.kind);        where.push(`kind = $${params.length}`); }
    if (filter.status)      { params.push(filter.status);      where.push(`status = $${params.length}`); }
    if (filter.dirty === true)  { where.push(`dirty_at IS NOT NULL`); }
    if (filter.dirty === false) { where.push(`dirty_at IS NULL`); }
    // 列加 s. 前缀，避免和 LEFT JOIN 子查询里的同名列歧义
    const safeWhere = where
      .map((w) => w.replace(/\b(workspace_id|kind|status|dirty_at)\b/g, 's.$1'))
      .join(' AND ');
    const safeClause = safeWhere ? `WHERE ${safeWhere}` : '';
    const orderBy = filter.dirty === true
      ? 'ORDER BY s.dirty_at DESC'
      : 'ORDER BY s.created_at DESC';
    // 附带 meetings_count（绑定到该 scope 的会议数）— ScopePill instance row 用
    const r = await this.deps.db.query(
      `SELECT s.*,
              COALESCE(m.cnt, 0) AS meetings_count
         FROM mn_scopes s
         LEFT JOIN (
           SELECT scope_id, COUNT(*)::int AS cnt
             FROM mn_scope_members
            GROUP BY scope_id
         ) m ON m.scope_id = s.id
         ${safeClause}
         ${orderBy}`,
      params,
    );
    return r.rows.map(mapScope);
  }

  async getById(id: string): Promise<ScopeRow | null> {
    const r = await this.deps.db.query(`SELECT * FROM mn_scopes WHERE id = $1`, [id]);
    return r.rows[0] ? mapScope(r.rows[0]) : null;
  }

  async getBySlug(kind: ScopeKind, slug: string): Promise<ScopeRow | null> {
    const r = await this.deps.db.query(
      `SELECT * FROM mn_scopes WHERE kind = $1 AND slug = $2`,
      [kind, slug],
    );
    return r.rows[0] ? mapScope(r.rows[0]) : null;
  }

  async create(input: CreateScopeInput): Promise<ScopeRow> {
    // 父 scope 校验：必须存在 + 同 kind + （工作区一致由数据库行级安全或上层保证）
    if (input.parentScopeId) {
      const parent = await this.getById(input.parentScopeId);
      if (!parent) {
        throw new Error(`parent scope not found: ${input.parentScopeId}`);
      }
      if (parent.kind !== input.kind) {
        throw new Error(`parent scope kind mismatch: parent=${parent.kind} child=${input.kind}`);
      }
    }
    const r = input.workspaceId
      ? await this.deps.db.query(
          `INSERT INTO mn_scopes (kind, slug, name, status, steward_person_ids, description, metadata, workspace_id, parent_scope_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
           RETURNING *`,
          [
            input.kind,
            input.slug,
            input.name,
            input.status ?? 'active',
            input.stewardPersonIds ?? [],
            input.description ?? null,
            JSON.stringify(input.metadata ?? {}),
            input.workspaceId,
            input.parentScopeId ?? null,
          ],
        )
      : await this.deps.db.query(
          `INSERT INTO mn_scopes (kind, slug, name, status, steward_person_ids, description, metadata, parent_scope_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
           RETURNING *`,
          [
            input.kind,
            input.slug,
            input.name,
            input.status ?? 'active',
            input.stewardPersonIds ?? [],
            input.description ?? null,
            JSON.stringify(input.metadata ?? {}),
            input.parentScopeId ?? null,
          ],
        );
    return mapScope(r.rows[0]);
  }

  async update(id: string, patch: UpdateScopeInput): Promise<ScopeRow | null> {
    const sets: string[] = [];
    const params: any[] = [];
    if (patch.name !== undefined)              { params.push(patch.name);              sets.push(`name = $${params.length}`); }
    if (patch.status !== undefined)            { params.push(patch.status);            sets.push(`status = $${params.length}`); }
    if (patch.stewardPersonIds !== undefined)  { params.push(patch.stewardPersonIds);  sets.push(`steward_person_ids = $${params.length}`); }
    if (patch.description !== undefined)       { params.push(patch.description);       sets.push(`description = $${params.length}`); }
    if (patch.metadata !== undefined)          { params.push(JSON.stringify(patch.metadata)); sets.push(`metadata = $${params.length}::jsonb`); }

    if (sets.length === 0) return this.getById(id);
    params.push(id);
    const r = await this.deps.db.query(
      `UPDATE mn_scopes SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
      params,
    );
    return r.rows[0] ? mapScope(r.rows[0]) : null;
  }

  async delete(id: string): Promise<boolean> {
    const r = await this.deps.db.query(`DELETE FROM mn_scopes WHERE id = $1`, [id]);
    return (r as any).rowCount > 0;
  }

  // ============================================================
  // Membership (scope × meeting)
  // ============================================================

  async bindTopic(ws:string,id:string,meetingId:string,actor:string,reason?:string){
        await this.deps.db.query(`INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id,bound_by,reason)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT(scope_id,meeting_id) DO NOTHING`,[ws,id,meetingId,actor,reason??null]);
  }

  async bindMeeting(
    scopeId: string,
    meetingId: string,
    opts?: { workspaceId?: string; boundBy?: string; reason?: string; replace?: boolean },
  ): Promise<void> {
    if (opts?.workspaceId !== undefined) {
      await this.confirmSuggestion(opts.workspaceId, scopeId, meetingId, opts.boundBy, opts.reason);
      return;
    }
    // 049: client（相关方）默认“添加”语义 —— 一场会议可挂多个相关方；
    // project/topic 维持“移动即替换”。opts.replace 可显式覆盖默认。
    const scope = await this.getById(scopeId);
    if (!scope) throw new Error(`scope not found: ${scopeId}`);
    const replace = opts?.replace ?? scope.kind !== 'client';
    if (replace) {
      // 删除同 meeting 在同 kind 下的旧 binding；同时标记被替换的旧 scope 为 dirty。
      const replaced = await this.deps.db.query(
        `DELETE FROM mn_scope_members sm
         USING mn_scopes s
         WHERE sm.meeting_id = $1
           AND sm.scope_id   = s.id
           AND s.kind = (SELECT kind FROM mn_scopes WHERE id = $2)
           AND sm.scope_id  != $2
         RETURNING sm.scope_id::text AS scope_id`,
        [meetingId, scopeId],
      );
      for (const row of (replaced.rows ?? []) as { scope_id: string }[]) {
        await this.markDirty(row.scope_id, `-1 meeting unbound (replaced): ${meetingId}`);
      }
    }
    await this.deps.db.query(
      `INSERT INTO mn_scope_members (scope_id, meeting_id, bound_by, reason)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (scope_id, meeting_id) DO NOTHING`,
      [scopeId, meetingId, opts?.boundBy ?? null, opts?.reason ?? null],
    );
    await this.markDirty(scopeId, `+1 meeting bound: ${meetingId}`);
  }

  // The suggestion transaction has already locked the pending choice. A
  // matching automatic assignment still needs to become a durable decision.
  private async confirmSuggestion(
    ws: string,
    scopeId: string,
    meetingId: string,
    actor?: string,
    reason?: string,
  ) {
    if (!ws || !reason || (reason !== 'review-assigned' && reason !== 'suggestion-accepted' && !reason.startsWith('suggestion-replaced:')))
      throw Error('invalid scope confirmation');
    const db = this.deps.db;
    const selected = await db.query(
      `SELECT s.kind FROM mn_scopes s JOIN v_mn_meeting v ON v.workspace_id=$1 AND v.id=$3::text
       WHERE s.workspace_id=$1 AND s.id=$2 AND ${visibleMeeting('$3')} AND s.status='active' AND s.kind IN ('project','client')
       FOR NO KEY UPDATE OF s`,
      [ws, scopeId, meetingId],
    );
    if (!selected.rows.length) throw new SuggestionError('NOT_FOUND','目标不可用');
    const blocked=await db.query(`SELECT 1 WHERE
      (SELECT event FROM mn_scope_tag_events WHERE workspace_id=$1 AND meeting_id=$2 AND scope_id=$3 ORDER BY id DESC LIMIT 1)='excluded'
      OR EXISTS(SELECT FROM mn_scope_suggestions WHERE workspace_id=$1 AND meeting_id=$2 AND scope_id=$3 AND state='rejected')`,[ws,meetingId,scopeId]);
    if(blocked.rows.length)throw new SuggestionError('INVALID_TARGET','目标已排除');
    const changed = [scopeId];
    if (selected.rows[0].kind === 'project') {
      const current=await db.query(`SELECT s.id,s.metadata->>'locked' AS locked FROM mn_scope_members m
        JOIN mn_scopes s ON m.scope_id=s.id AND s.workspace_id=$1
        WHERE m.workspace_id=$1 AND m.meeting_id=$2 AND s.kind='project' AND s.status='active' FOR UPDATE OF m,s`,[ws,meetingId]);
      if(current.rows.length>1||current.rows.some(p=>p.locked==='true'||(p.id!==scopeId&&p.id!==this.expectedProjectId)))
        throw new SuggestionError('PROJECT_CONFLICT','请先核对现有项目');
      const old = await db.query(
        `DELETE FROM mn_scope_members m USING mn_scopes s
         WHERE m.workspace_id=$1 AND s.workspace_id=$1 AND m.scope_id=s.id AND s.kind='project'
           AND m.meeting_id=$2 AND m.scope_id<>$3 RETURNING m.scope_id`,
        [ws, meetingId, scopeId],
      );
      changed.push(...old.rows.map((r) => r.scope_id));
    }
    await db.query(
      `INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id,bound_by,reason)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (scope_id,meeting_id) DO UPDATE
       SET bound_by=excluded.bound_by, reason=excluded.reason, bound_at=now()
       WHERE mn_scope_members.workspace_id=$1 AND mn_scope_members.bound_by IS NULL AND mn_scope_members.reason='adr008:classification:v1'`,
      [ws, scopeId, meetingId, actor ?? null, reason],
    );
    await db.query(
      'UPDATE mn_scopes SET dirty_at=now(),dirty_reason=$3 WHERE workspace_id=$1 AND id=ANY($2::uuid[])',
      [ws, changed, 'scope feedback'],
    );
  }

  async unbindMeeting(scopeId: string, meetingId: string): Promise<boolean> {
    const r = await this.deps.db.query(
      `DELETE FROM mn_scope_members WHERE scope_id = $1 AND meeting_id = $2`,
      [scopeId, meetingId],
    );
    const removed = (r as any).rowCount > 0;
    if (removed) {
      await this.markDirty(scopeId, `-1 meeting unbound: ${meetingId}`);
    }
    return removed;
  }

  /** 028: 标记 scope 为 dirty（绑/解绑会议时）；runEngine 成功 g4/g5/all 后清。 */
  async markDirty(scopeId: string, reason: string): Promise<void> {
    await this.deps.db.query(
      `UPDATE mn_scopes SET dirty_at = NOW(), dirty_reason = $2 WHERE id = $1`,
      [scopeId, reason],
    );
  }

  /** 028: 清 dirty 标记 — 由 runEngine 成功完成 project g4/g5/all 时调用 */
  async clearDirty(scopeId: string, runId: string): Promise<void> {
    await this.deps.db.query(
      `UPDATE mn_scopes SET dirty_at = NULL, last_run_id = $1::uuid WHERE id = $2::uuid`,
      [runId, scopeId],
    );
  }

  /** 列出此 scope 绑定的所有 meeting_id（= assets.id） */
  async listMeetings(scopeId: string): Promise<string[]> {
    const r = await this.deps.db.query(
      `SELECT meeting_id FROM mn_scope_members
         WHERE scope_id = $1 ORDER BY bound_at DESC`,
      [scopeId],
    );
    return r.rows.map((row) => row.meeting_id as string);
  }

  /** 反查：某 meeting 绑的所有 scopes */
  async listScopesForMeeting(meetingId: string): Promise<ScopeRow[]> {
    const r = await this.deps.db.query(
      `SELECT s.* FROM mn_scopes s
         JOIN mn_scope_members m ON m.scope_id = s.id
         WHERE m.meeting_id = $1`,
      [meetingId],
    );
    return r.rows.map(mapScope);
  }

  /** ADR-008 只替换系统自身产生的分类，人工分组仍优先。调用方持有工作区事务。 */
  static async applyClassification(
    db: SuggestDb,
    ws: string,
    desired: { meeting: string; scope: string; kind: 'project' | 'client' }[],
    allowed: string[] | null = null,
    intakeIds: string[] | null = null,
  ) {
    const reason = 'adr008:classification:v1';
    // 049 的项目插入触发器会替换旧项目。序列化最后的短写入窗口，在锁内再次检查人工绑定。
    await db.query('LOCK TABLE mn_scope_members IN SHARE ROW EXCLUSIVE MODE');
    // An import has no authority to withdraw tags or infer exclusions from missing rows.
    const events = intakeIds ? { rows: [] } : await db.query(
      `WITH wanted AS (
      SELECT * FROM jsonb_to_recordset($2::jsonb) w(meeting uuid,scope uuid,kind text)
    ), last_event AS (
      SELECT DISTINCT ON(meeting_id,scope_id) meeting_id,scope_id,event FROM mn_scope_tag_events
      WHERE workspace_id=$1 AND ($4::uuid[] IS NULL OR (meeting_id=ANY($4) AND scope_id IN
        (SELECT id FROM mn_scopes WHERE workspace_id=$1 AND kind='client'
          AND metadata->>'origin' IS DISTINCT FROM 'adr008-delivery'))) ORDER BY meeting_id,scope_id,id DESC
    ), excluded AS (
      SELECT meeting_id,scope_id FROM last_event l WHERE event IN ('auto','manual') AND NOT EXISTS(
        SELECT 1 FROM mn_scope_members b WHERE b.workspace_id=$1 AND b.meeting_id=l.meeting_id AND b.scope_id=l.scope_id)
    ), withdrawn AS (
      DELETE FROM mn_scope_members b WHERE b.workspace_id=$1 AND b.bound_by IS NULL AND b.reason=$3
      AND ($4::uuid[] IS NULL OR (b.meeting_id=ANY($4) AND b.scope_id IN
        (SELECT id FROM mn_scopes WHERE workspace_id=$1 AND kind='client'
          AND metadata->>'origin' IS DISTINCT FROM 'adr008-delivery')))
      AND (NOT EXISTS (SELECT 1 FROM wanted w WHERE w.meeting=b.meeting_id AND w.scope=b.scope_id)
        OR EXISTS (SELECT 1 FROM mn_scope_suggestions q WHERE q.workspace_id=$1
                   AND q.meeting_id=b.meeting_id AND q.scope_id=b.scope_id AND q.state='rejected')
        OR EXISTS (SELECT 1 FROM mn_scope_tag_events e WHERE e.workspace_id=$1
                   AND e.meeting_id=b.meeting_id AND e.scope_id=b.scope_id AND e.event='excluded'))
      RETURNING meeting_id,scope_id
    )
    INSERT INTO mn_scope_tag_events(workspace_id,meeting_id,scope_id,event)
    SELECT $1,meeting_id,scope_id,'excluded' FROM excluded UNION ALL
    SELECT $1,meeting_id,scope_id,'withdrawn' FROM withdrawn RETURNING scope_id`,
      [ws, JSON.stringify(desired), reason, allowed],
    );
    const added = await db.query(
      `WITH wanted AS (
     SELECT * FROM jsonb_to_recordset($2::jsonb) w(meeting uuid,scope uuid,kind text)
   ), bound AS (
     INSERT INTO mn_scope_members(workspace_id,meeting_id,scope_id,reason)
     SELECT $1,w.meeting,w.scope,$3 FROM wanted w
     JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=w.scope AND s.status='active' AND s.kind=w.kind
     JOIN v_mn_meeting v ON v.workspace_id=$1 AND v.id=w.meeting::text
     WHERE ($4::uuid[] IS NULL OR (w.meeting=ANY($4) AND w.kind='client'))
     AND ($5::uuid[] IS NULL OR (w.meeting=ANY($5::uuid[])
       AND NOT EXISTS (SELECT 1 FROM mn_runs r WHERE r.workspace_id=$1 AND r.scope_kind='meeting'
         AND r.scope_id=w.meeting AND r.module='mn' AND r.state='succeeded')
       AND NOT EXISTS (SELECT 1 FROM mn_scope_members m WHERE m.workspace_id=$1 AND m.meeting_id=w.meeting)
       AND NOT EXISTS (SELECT 1 FROM mn_scope_tag_events e WHERE e.workspace_id=$1 AND e.meeting_id=w.meeting)))
     AND NOT EXISTS (SELECT 1 FROM mn_scope_members b JOIN mn_scopes p ON p.id=b.scope_id
       WHERE b.workspace_id=$1 AND b.meeting_id=w.meeting AND (b.scope_id=w.scope OR (w.kind='project' AND p.kind='project')))
     AND NOT EXISTS (SELECT 1 FROM mn_scope_suggestions q WHERE q.workspace_id=$1 AND q.meeting_id=w.meeting AND q.scope_id=w.scope AND q.state='rejected')
     AND NOT EXISTS (SELECT 1 FROM mn_scope_tag_events e WHERE e.workspace_id=$1 AND e.meeting_id=w.meeting AND e.scope_id=w.scope AND e.event='excluded')
     ON CONFLICT DO NOTHING RETURNING meeting_id,scope_id
   )
   INSERT INTO mn_scope_tag_events(workspace_id,meeting_id,scope_id,event,evidence)
   SELECT $1,meeting_id,scope_id,'auto',jsonb_build_object('policy',$3::text,'source',meeting_id,
       'trigger',CASE WHEN $5::uuid[] IS NULL THEN 'reconcile' ELSE 'intake' END) FROM bound RETURNING scope_id`,
      [ws, JSON.stringify(desired), reason, allowed, intakeIds],
    );
    const changed = [...events.rows, ...added.rows].map((r) => r.scope_id);
    if (changed.length)
      await db.query(
        'UPDATE mn_scopes SET dirty_at=now(),dirty_reason=$3 WHERE workspace_id=$1 AND id=ANY($2::uuid[])',
        [ws, changed, reason],
      );
    return { added: added.rows.length, changes: changed.length };
  }
}
