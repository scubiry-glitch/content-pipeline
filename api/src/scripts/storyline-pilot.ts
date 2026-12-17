// ADR-008 S5.2 单次只读核对。只允许在原配置基线内模拟开关，不启动应用或任务。
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { loadKnowledgeProjection } from '../modules/content-library/views/projection.js';
import { readBoard, type buildBoard } from '../modules/content-library/views/storylineBoard.js';
import type { StorylineQueryClient } from '../modules/content-library/storylines/repository.js';
import { readGrowthInputs } from '../modules/meeting-notes/scope/subjectGrowth.js';
import { planTags } from '../modules/meeting-notes/scope/autoScope.js';

type Meeting = {
  id: string;
  meeting_date: Date | string | null;
  created_at: Date | string;
  bound_at: Date | string;
};
export function pilotWindow(rows: Meeting[], start: string, now: Date) {
  const from = Date.parse(start),
    until = now.getTime();
  if (!Number.isFinite(until) || !Number.isFinite(from) || from > until || until - from > 7 * 86400000)
    throw new Error('invalid observation window');
  const counts = { newCandidates: 0, backfilled: 0, rebound: 0, unknown: 0 };
  for (const m of new Map(rows.map((r) => [r.id, r])).values()) {
    const bound = +new Date(m.bound_at),
      created = +new Date(m.created_at);
    const held = m.meeting_date ? +new Date(m.meeting_date) : NaN;
    if (!Number.isFinite(bound) || bound < from || bound > until) continue;
    if (!Number.isFinite(created) || !Number.isFinite(held) || held > until || created > until) counts.unknown++;
    else if (created < from) counts.rebound++;
    else if (held < from) counts.backfilled++;
    else counts.newCandidates++;
  }
  return counts;
}

export function pilotCounts(b: ReturnType<typeof buildBoard>) {
  const assigned = new Map<string, Set<string>>();
  const byKind: Record<string, { visible: number; assigned: number }> = {};
  let issues = 0,
    singletons = 0,
    decisions = 0,
    evolving = 0;
  for (const line of b.items)
    for (const i of line.issues) {
      issues++;
      const sources = i.facts.flatMap((f) => f.sources);
      if (sources.length === 1) singletons++;
      if (i.evolution) evolving++;
      if (i.evolution || (i.facts.length > 1 && i.facts.some((f) => f.kind === 'decision'))) decisions++;
      for (const s of sources) {
        const k = s.kind + ':' + s.id;
        if (!assigned.has(k)) {
          const t = (byKind[s.kind] ??= { visible: 0, assigned: 0 });
          t.visible++;
          t.assigned++;
          assigned.set(k, new Set());
        }
        assigned.get(k)!.add(line.lineId);
      }
    }
  for (const f of b.unassigned) (byKind[f.kind] ??= { visible: 0, assigned: 0 }).visible++;
  if (assigned.size !== b.totals.assigned || assigned.size + b.unassigned.length !== b.totals.sources)
    throw new Error('source mismatch');
  return {
    lines: b.items.length,
    crossMeeting: b.items.filter((l) => l.meetingCount >= 2).length,
    ...b.totals,
    byKind,
    multiLineSources: [...assigned.values()].filter((s) => s.size > 1).length,
    issues,
    singletons,
    decisionIssues: decisions,
    evolving,
  };
}

export async function runPilot(db: StorylineQueryClient, ws: string, scope: string, start?: string) {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const guard = await db.query(
      `SELECT now() AS observed FROM workspaces w JOIN mn_scopes s ON s.workspace_id=w.id
 WHERE w.id=$1 AND s.id=$2 AND s.status='active' AND s.kind='project'
 AND current_setting('transaction_read_only')='on'
 AND (w.settings->'storylineAutomation') IS NULL AND (w.settings->'contentLibraryQuality') IS NULL
 AND NOT EXISTS(SELECT 1 FROM content_dashboard_config WHERE workspace_id=$1 AND kind='route')`,
      [ws, scope],
    );
    if (guard.rows.length !== 1) throw new Error('pilot baseline mismatch');
    const observed = new Date(guard.rows[0].observed);
    if (start) pilotWindow([], start, observed);
    const meetings = await db.query(
      `SELECT v.id,v.meeting_date,a.created_at,m.bound_at
 FROM mn_scope_members m JOIN v_mn_meeting v ON v.id=m.meeting_id::text AND v.workspace_id=$1
 JOIN assets a ON a.id=v.id AND a.workspace_id=$1
 WHERE m.workspace_id=$1 AND m.scope_id=$2 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
 AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'`,
      [ws, scope],
    );
    const visible = new Set(meetings.rows.map((r) => r.id));
    const simulated: StorylineQueryClient = {
      query: async (sql, args) => {
        const result = await db.query(sql, args);
        if (args?.[0] !== ws || !sql.includes('AS automation')) return result;
        return {
          ...result,
          rows: result.rows.map((r) => ({
            ...r,
            automation: { growth: true, subjects: true, pilotScopeId: scope },
          })),
        };
      },
    };
    const t = performance.now();
    const p = await loadKnowledgeProjection(simulated, ws, scope, undefined, true);
    if (!p.growth) throw new Error('preview inactive');
    const { data: b } = await readBoard(simulated, ws, p, {
      scopeId: scope,
      limit: Math.max(1, p.lines.length),
      offset: 0,
    });
    const readMs = Math.round(performance.now() - t);
    if (b.total !== b.items.length) throw new Error('partial result');
    const all = [
      ...b.unassigned,
      ...b.items.flatMap((l) => l.issues.flatMap((i) => i.facts.flatMap((f) => f.sources))),
    ];
    if (all.some((s) => s.meetingId && !visible.has(s.meetingId))) throw new Error('scope mismatch');
    const input = await readGrowthInputs(db, ws, scope);
    if (input.meetings.length !== visible.size || input.meetings.some((m) => !visible.has(m.id)))
      throw new Error('meeting mismatch');
    const scopes = await db.query(
      "SELECT id,name,kind,status FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('client','project')",
      [ws],
    );
    const tags = planTags(input.meetings, input.profiles, scopes.rows);
    return {
      observed,
      meetings: visible.size,
      window: start ? pilotWindow(meetings.rows, start, observed) : null,
      subjects: input.profiles.length,
      tagGroups: tags.length,
      tagCandidates: tags.reduce((n, g) => n + g.meetings.length, 0),
      ...pilotCounts(b),
      readMs,
    };
  } finally {
    await db.query('ROLLBACK');
  }
}

async function main() {
  const [file, ws, scope, start] = process.argv.slice(2);
  if (!file || !ws || !scope) throw new Error('missing arguments');
  if (start) pilotWindow([], start, new Date());
  const e = parse(readFileSync(file));
  if (!e.DB_HOST || !e.DB_PORT || !e.DB_USER || !e.DB_NAME || e.DB_PASSWORD === undefined)
    throw new Error('missing db config');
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
    console.log(JSON.stringify(await runPilot(db, ws, scope, start)));
  } finally {
    await db.end();
  }
}
if (/[/]storyline-pilot\.(ts|js)$/.test(process.argv[1] ?? ''))
  main().catch(() => {
    console.error('只读核对未完成，请检查连接、项目归属、配置基线、窗口和来源边界。');
    process.exitCode = 1;
  });
