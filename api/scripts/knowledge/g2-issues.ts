// 同一只读快照、同一份投影，只改变议题分组。验证主线成员、行动及未归线来源逐项不变。
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { loadKnowledgeProjection } from '../../src/modules/content-library/views/projection.js';
import { readBoard } from '../../src/modules/content-library/views/storylineBoard.js';
import { pilotCounts } from '../../src/scripts/storyline-pilot.js';
import type { StorylineQueryClient } from '../../src/modules/content-library/storylines/repository.js';

type Board = Awaited<ReturnType<typeof readBoard>>['data'];
const id = (f: { kind: string; id: string }) => f.kind + ':' + f.id;
function snapshot(b: Board) {
  return JSON.stringify({
    lines: b.items
      .map((l) => [
        l.lineId,
        l.issues.flatMap((i) => i.facts.flatMap((f) => f.sources.map(id))).sort(),
        l.attention.map(id).sort(),
        l.current.map(id).sort(),
      ])
      .sort(),
    unassigned: b.unassigned.map(id).sort(),
    follow: b.followUps,
  });
}
// 汇总按关系去重，不导出业务内容、原文、责任人、日期或任何标识。
function business(b: Board) {
  if (!b.unassignedBrief) return;
  const briefs = b.items.map((l) => l.brief!);
  const groups = b.items.flatMap((l) => l.issues);
  const all = [...briefs, b.unassignedBrief];
  const unique = new Map(all.flatMap((l) => l.events.map((e) => [JSON.stringify(e), e] as const)));
  const events = [...unique.values()];
  const counts: Record<string, number> = {};
  for (const e of events) {
    const k = [e.status, e.cross ? 'cross' : 'local', e.rel].join('.');
    counts[k] = (counts[k] ?? 0) + 1;
  }
  for (const l of b.items) {
    const keys = l.current.map(id).sort();
    if (JSON.stringify(keys) !== JSON.stringify([...l.brief!.current].sort())) throw Error('current');
    const sources = l.issues.flatMap((i) => i.facts.flatMap((f) => f.sources));
    const allowed = new Set([...sources, ...l.brief!.context].map(id));
    if (l.brief!.events.some((e) => !allowed.has(e.to) || (e.from && !allowed.has(e.from))))
      throw Error('endpoint');
  }
  return {
    briefs: briefs.length,
    issues: groups.filter((g) => g.brief).length,
    decisions: briefs.filter((l) => l.current.length).length,
    blocked: briefs.filter((l) => l.blockers.length).length,
    actionable: briefs.filter((l) => l.next.length).length,
    unassignedNext: b.unassignedBrief.next.length,
    events: events.length,
    counts,
  };
}
function metrics(b: Board) {
  const groups = b.items.flatMap((l) => l.issues);
  const sources = new Set(b.unassigned.map(id));
  const listed = b.reviewIssues.flatMap((i) => i.sources);
  if (
    b.items.length !== b.total ||
    listed.some((s) => !sources.has(s)) ||
    new Set(listed).size !== listed.length
  )
    throw Error('review');
  const basis = (g: { basis?: string[] }[]) =>
    g
      .flatMap((i) => i.basis ?? [])
      .reduce<Record<string, number>>((a, k) => {
        a[k] = (a[k] ?? 0) + 1;
        return a;
      }, {});
  const { lines, sources: total, assigned, issues, singletons, evolving } = pilotCounts(b);
  return {
    business: business(b),
    lines,
    total,
    assigned,
    issues,
    singletons,
    evolving,
    cross: groups.filter(
      (i) => new Set(i.facts.flatMap((f) => f.sources.flatMap((s) => s.meetingId ?? []))).size > 1,
    ).length,
    basis: basis(groups),
    review: {
      groups: b.reviewIssues.length,
      sources: listed.length,
      cross: b.reviewIssues.filter((i) => i.meetingCount > 1).length,
      basis: basis(b.reviewIssues),
    },
  };
}
async function run(client: Client, ws: string, scope: string, models: string[]) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const guard = await client.query(
      `SELECT count(distinct v.id)::int AS n FROM workspaces w JOIN mn_scopes s ON s.workspace_id=w.id
   JOIN mn_scope_members m ON m.workspace_id=w.id AND m.scope_id=s.id
   JOIN v_mn_meeting v ON v.workspace_id=w.id AND v.id=m.meeting_id::text
   JOIN assets a ON a.workspace_id=w.id AND a.id=v.id
   WHERE w.id=$1 AND s.id=$2 AND s.status='active' AND s.kind='project'
   AND current_setting('transaction_read_only')='on' AND w.settings->'storylineAutomation' IS NULL
   AND w.settings->'contentLibraryQuality' IS NULL AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
   AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
   AND NOT EXISTS(SELECT FROM content_dashboard_config WHERE workspace_id=$1 AND kind='route')`,
      [ws, scope],
    );
    if (!guard.rows[0]?.n) throw Error('baseline');
    const db: StorylineQueryClient = {
      query: async (sql, args) => {
        const result = await client.query(sql, args);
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
    const p = await loadKnowledgeProjection(db, ws, scope, undefined, true);
    if (!p.growth) throw Error('unavailable');
    const query = { scopeId: scope, limit: Math.max(1, p.lines.length), offset: 0 };
    const before = (await readBoard(db, ws, { ...p, growth: false }, query)).data;
    const results = [];
    for (const model of ['', ...models]) {
      const start = performance.now();
      const b = (await readBoard(db, ws, p, query, model)).data;
      const ms = Math.round(performance.now() - start);
      if (snapshot(before) !== snapshot(b) || b.issueMode !== (model ? 'local' : 'stage'))
        throw Error('inconsistent');
      const again = (await readBoard(db, ws, p, query, model)).data;
      if (again.version !== b.version) throw Error('unstable');
      results.push({ mode: b.issueMode, ms, ...metrics(b) });
    }
    console.log(JSON.stringify({ meetings: guard.rows[0].n, baseline: metrics(before), results }));
  } finally {
    await client.query('ROLLBACK');
  }
}
async function main() {
  const [file, ws, scope, ...models] = process.argv.slice(2);
  if (!file || !ws || !scope) throw Error('parameters');
  const e = parse(readFileSync(file));
  if (!e.DB_HOST || !e.DB_PORT || !e.DB_USER || !e.DB_NAME || e.DB_PASSWORD === undefined)
    throw Error('config');
  const db = new Client({
    host: e.DB_HOST,
    port: +e.DB_PORT,
    user: e.DB_USER,
    password: e.DB_PASSWORD,
    database: e.DB_NAME,
    connectionTimeoutMillis: 4000,
    options: '-c default_transaction_read_only=on -c statement_timeout=7000 -c lock_timeout=1000',
  });
  try {
    await db.connect();
    await run(db, ws, scope, models);
  } finally {
    await db.end();
  }
}
main().catch((e) => {
  console.error('G2 只读回放失败', e.code ?? '基线、来源、模型或稳定性异常');
  process.exitCode = 1;
});
