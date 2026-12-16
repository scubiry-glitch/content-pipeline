import { readProjectAgendas } from '../../src/modules/meeting-notes/scope/projectAgenda.js';
// ADR-008 单日影子核对。按资产创建时间选取新增会议，仅会议信号可作跨会证据。
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { readProjectHistory } from '../../src/modules/meeting-notes/scope/projectHeading.js';
import { planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';
import { readGrowthInputs } from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { loadKnowledgeProjection } from '../../src/modules/content-library/views/projection.js';
import type { StorylineQueryClient } from '../../src/modules/content-library/storylines/repository.js';

export function projectOutcome(
  bound: string[],
  pending: string[],
  proposed: (string | null)[],
  rejected: string[],
) {
  if (proposed.length > 1 || bound.length > 1) return 'conflict';
  const [id] = proposed;
  if (id && rejected.includes(id)) return 'excluded';
  if (bound.length) return proposed.length && id !== bound[0] ? 'manual-conflict' : 'bound';
  if (!proposed.length) return pending.length ? 'legacy-only' : 'no-evidence';
  if (pending.length) return id && pending.includes(id) ? 'agree' : 'conflict';
  return id ? 'existing-project' : 'new-project';
}

// 只对同一条线内的两个独立会议核实佐证，待确认推荐不等于已绑定项目。
export function corroborated(a: string[], b: string[], left: string[], right: string[]) {
  if (a.length > 1 || b.length > 1) return false;
  if (a.length && b.length) return a[0] === b[0];
  return left.some((s) => right.includes(s));
}

export async function shadowDay(db: StorylineQueryClient, ws: string, pilot: string, day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
    throw new Error('invalid day');
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const guard = await db.query(
      `SELECT 1 FROM mn_scopes s JOIN workspaces w ON w.id=s.workspace_id
 WHERE s.workspace_id=$1 AND s.id=$2 AND s.kind='project' AND s.status='active'
 AND current_setting('transaction_read_only')='on' AND w.settings->'storylineAutomation' IS NULL
 AND w.settings->'contentLibraryQuality' IS NULL`,
      [ws, pilot],
    );
    if (guard.rows.length !== 1) throw new Error('baseline mismatch');
    const { rows: today } = await db.query(
      `SELECT a.id,
 (SELECT r.state FROM mn_runs r WHERE r.workspace_id=$1 AND r.module='mn'
 AND (r.scope_id::text=a.id OR r.trigger_meeting_id::text=a.id) ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS analysis,
 to_char(a.created_at AT TIME ZONE 'Australia/Sydney','HH24:MI:SS') as created,
 ARRAY(SELECT m.scope_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
 WHERE m.workspace_id=$1 AND m.meeting_id::text=a.id AND s.kind='project') AS bound,
 (SELECT count(*)::int FROM assets d WHERE d.workspace_id=$1 AND d.source_kind='document' AND d.id<>a.id
 AND d.is_hidden IS NOT TRUE AND d.is_deleted IS NOT TRUE AND d.confidentiality IN ('public','internal')
 AND d.metadata->>'archived' IS DISTINCT FROM 'true' AND trim(a.content)<>'' AND trim(d.content)=trim(a.content)) AS copies
 FROM assets a JOIN v_mn_meeting m ON m.id=a.id AND m.workspace_id=$1 WHERE a.workspace_id=$1
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND a.created_at >= ($2::date::timestamp AT TIME ZONE 'Australia/Sydney')
 AND a.created_at < (($2::date+1)::timestamp AT TIME ZONE 'Australia/Sydney') ORDER BY a.created_at,a.id`,
      [ws, day],
    );
    if (!today.length) return [];
    const ids = today.map((r) => r.id);
    const { rows: legacy } = await db.query(
      `SELECT x.meeting_id,x.scope_id,x.state,
 (jsonb_array_length(x.reasons)>0 AND NOT EXISTS(
 SELECT 1 FROM jsonb_array_elements(x.reasons) e WHERE e->>'signal' IS DISTINCT FROM 'mention')) AS mention_only FROM mn_scope_suggestions x
 JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=x.scope_id AND s.status='active' AND s.kind='project'
 WHERE x.workspace_id=$1 AND x.meeting_id::text=ANY($2::text[])`,
      [ws, ids],
    );
    const exclusions = await db.query("SELECT to_regclass('mn_scope_tag_events') IS NOT NULL AS installed");
    if (exclusions.rows[0]?.installed) {
      const latest = await db.query(
        `SELECT DISTINCT ON(meeting_id,scope_id) meeting_id,scope_id,event
      FROM mn_scope_tag_events WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[])
      ORDER BY meeting_id,scope_id,id DESC`,
        [ws, ids],
      );
      for (const e of latest.rows) if (e.event === 'excluded') legacy.push({ ...e, state: 'rejected' });
    }
    const prior = new Map<string, string[]>(
      (
        await db.query(
          `SELECT a.id,ARRAY(SELECT m.scope_id FROM mn_scope_members m JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=m.scope_id
 WHERE m.workspace_id=$1 AND m.meeting_id::text=a.id AND s.kind='project') AS bound FROM assets a JOIN v_mn_meeting v ON v.workspace_id=$1 AND v.id=a.id
 WHERE a.workspace_id=$1 AND a.created_at < ($2::date::timestamp AT TIME ZONE 'Australia/Sydney')
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('internal','public')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true'`,
          [ws, day],
        )
      ).rows.map((r) => [r.id, r.bound] as const),
    );
    const { meetings, profiles } = await readGrowthInputs(db, ws, null);
    const scopes = await db.query(
      "SELECT id,name,kind,status,description FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('project','client')",
      [ws],
    );
    const tags = planTags(
      meetings,
      profiles,
      scopes.rows,
      await readProjectHistory(db, ws),
      await readProjectAgendas(db, ws, meetings),
    );
    const simulated: StorylineQueryClient = {
      query: async (sql, args) => {
        const result = await db.query(sql, args);
        if (args?.[0] !== ws || !sql.includes('AS automation')) return result;
        return {
          ...result,
          rows: result.rows.map((r) => ({ ...r, signals: true, automation: { growth: true, subjects: true } })),
        };
      },
    };
    const p = await loadKnowledgeProjection(simulated, ws, null, undefined, true);
    if (!p.growth || p.nodes.some((n) => n.kind !== 'meeting_signal' && n.kind !== 'meeting_question'))
      throw new Error('not meeting-only');
    const members = new Map<string, Map<string, string[]>>();
    for (const n of p.nodes)
      if (n.meetingId)
        for (const key of n.lineKeys) {
          if (!members.has(key)) members.set(key, new Map());
          const set = members.get(key)!;
          set.set(n.meetingId, [...(set.get(n.meetingId) ?? []), ...n.subjects]);
        }
    return today.map((r) => {
      const proposed = tags.filter((t) => t.meetings.includes(r.id));
      const projects = proposed.filter((t) => t.kind === 'project').map((t) => t.id ?? null);
      const previous = (state: string) =>
        legacy.filter((s) => s.meeting_id === r.id && s.state === state).map((s) => s.scope_id);
      const pending = previous('pending');
      const nodes = p.nodes.filter((n) => n.meetingId === r.id);
      const entries = [...members].filter(([, set]) => set.has(r.id) && set.size >= 2);
      const lines = entries.map(([, set]) => set);
      const base = {
        created: r.created,
        boundToPilot: r.bound.includes(pilot),
        analysis: r.analysis ?? 'unknown',
        pendingProjects: pending.length,
        mentionOnly: legacy.filter((x) => x.meeting_id === r.id && x.state === 'pending' && x.mention_only).length,
        duplicateDocuments: r.copies,
      };
      if (r.analysis !== 'succeeded') return { ...base, project: 'await-analysis', crossDayLines: null };
      const historical = lines.map((set) => [...set.keys()].filter((id) => prior.has(id)));
      const counts = historical.map((ids) => ids.length);
      const project = projectOutcome(r.bound, pending, projects, previous('rejected'));
      // 逐线核验，项目冲突或人工排除时，主体重合也不能替代人工决定。
      const supportedKeys = new Set<string>();
      if (!['excluded', 'conflict', 'manual-conflict'].includes(project)) {
        for (const [i, ids] of historical.entries()) {
          if (ids.some((id) => corroborated(r.bound, prior.get(id)!, lines[i].get(r.id)!, lines[i].get(id)!)))
            supportedKeys.add(entries[i][0]);
        }
      }
      const supported = supportedKeys.size;
      const crossDayLines = counts.filter((n) => n > 0).length;
      return {
        ...base,
        project,
        supportedSignals: nodes.filter((n) => n.lineKeys.some((k) => supportedKeys.has(k))).length,
        proposedProjects: projects.length,
        clientCandidates: proposed.length - projects.length,
        subjects: profiles.filter((f) => f.history.some((h) => h.meetingId === r.id)).length,
        signals: nodes.length,
        assigned: nodes.filter((n) => n.lineKeys.length).length,
        crossDayLines,
        supported,
        needsReview: crossDayLines - supported,
        onePrior: counts.filter((n) => n === 1).length,
        multiplePrior: counts.filter((n) => n >= 2).length,
        sameDayLines: lines.filter((set) => [...set.keys()].every((id) => ids.includes(id))).length,
      };
    });
  } finally {
    await db.query('ROLLBACK');
  }
}

async function main() {
  const [file, ws, pilot, day] = process.argv.slice(2);
  if (!file || !ws || !pilot || !day) throw Error('arguments');
  const e = parse(readFileSync(file));
  if (!e.DB_HOST || !e.DB_PORT || !e.DB_NAME || !e.DB_USER || e.DB_PASSWORD === undefined)
    throw Error('database settings');
  const db = new Client({
    host: e.DB_HOST,
    port: +e.DB_PORT,
    user: e.DB_USER,
    password: e.DB_PASSWORD,
    database: e.DB_NAME,
    connectionTimeoutMillis: 4000,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000',
  });
  try {
    await db.connect();
    console.log(JSON.stringify(await shadowDay(db, ws, pilot, day)));
  } finally {
    await db.end();
  }
}
if (/[/]meeting-shadow\.(ts|js)$/.test(process.argv[1] ?? ''))
  main().catch(() => {
    console.error('只读核对失败，请核实配置、时间与工作区边界。');
    process.exitCode = 1;
  });
