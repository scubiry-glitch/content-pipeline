// ADR-008 G1. 原项目只定位已授权工作区。只做只读快照内的增量发现，不调用分类或刷新任务。
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import {
  advanceDiscovery,
  type GrowthState,
} from '../../src/modules/content-library/storylines/growthJournal.js';
import { loadRoutingInputs } from '../../src/modules/content-library/storylines/routingInputs.js';
import type { StorylineQueryClient } from '../../src/modules/content-library/storylines/repository.js';
import { sourceKey } from '../../src/modules/content-library/storylines/aggregation.js';
import { loadKnowledgeProjection } from '../../src/modules/content-library/views/projection.js';
import { readBoard } from '../../src/modules/content-library/views/storylineBoard.js';

async function replay(client: Client, project: string) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const guard = await client.query(
      `SELECT w.id FROM workspaces w JOIN mn_scopes s ON w.id=s.workspace_id
      WHERE s.id=$1 AND s.kind='project' AND s.status='active' AND current_setting('transaction_read_only')='on'
      AND w.settings->'storylineAutomation' IS NULL AND w.settings->'contentLibraryQuality' IS NULL`,
      [project],
    );
    if (guard.rows.length !== 1) throw Error('baseline');
    const ws = guard.rows[0].id;
    // 同一只读快照内缓存不带动态会议集合的原始查询，逐步重建可见的主体与候选。
    const cache = new Map<string, Awaited<ReturnType<StorylineQueryClient['query']>>>();
    const db: StorylineQueryClient = {
      query: async (sql, params) => {
        const key = JSON.stringify([sql, params]);
        const cacheable = !params?.some(Array.isArray);
        const result = (cacheable && cache.get(key)) || (await client.query(sql, params));
        if (cacheable) cache.set(key, result);
        if (params?.[0] === ws && sql.includes('AS automation'))
          return {
            rows: result.rows.map((r) => ({
              ...r,
              signals: true,
              automation: {
                growth: true,
                subjects: true,
                scopes: false,
                suggestions: false,
                intake: false,
                backfill: false,
              },
            })),
          };
        return result;
      },
    };
    const { rows } = await db.query(
      `SELECT v.id,NOT EXISTS(SELECT 1 FROM mn_scope_members m JOIN mn_scopes s
      ON s.workspace_id=$1 AND s.id=m.scope_id AND s.kind IN ('project','client') AND s.status='active'
      WHERE m.workspace_id=$1 AND m.meeting_id::text=v.id) AS ungrouped
      FROM v_mn_meeting v JOIN assets a ON a.id=v.id AND a.workspace_id=$1
      WHERE v.workspace_id=$1 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
        AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
      ORDER BY a.created_at,v.id`,
      [ws],
    );
    const bare = new Set(rows.filter((r) => r.ungrouped).map((r) => r.id));
    const seen = new Set<string>();
    let state: GrowthState = new Map(),
      prior = new Map<string, string>();
    let continued = 0,
      lost = 0,
      changed = 0,
      found = 0,
      inputs = 0,
      lines = 0,
      covered = new Set<string>();
    let reference: GrowthState = new Map(),
      withoutLinks = new Map<string, string>();
    const affected = { withProject: 0, priorLineStillExists: 0, partnerChanged: 0, relationEdges: 0 };
    const drift = { missing: 0, conflict: 0, project: 0, subjects: 0, same: 0 };
    let previous = new Map<string, Awaited<ReturnType<typeof loadRoutingInputs>>['candidates'][number]>();
    for (const m of rows) {
      seen.add(m.id);
      const q = await loadRoutingInputs(db, ws, null, ['meeting_question', 'meeting_signal'], undefined, {
        meetingIds: seen,
      });
      if (!q.growth || q.candidates.some((n) => !n.meetingId || !seen.has(n.meetingId)))
        throw Error('out of range');
      const step = advanceDiscovery(q.candidates, state);
      const control = advanceDiscovery(
        q.candidates.map(({ predecessors, ...node }) => node),
        reference,
      );
      reference = control.state;
      withoutLinks = new Map(
        control.lines.flatMap((l) => l.members.map((m) => [sourceKey(m.node), l.key] as const)),
      );
      const keys = new Set(prior.values());
      const owners = new Map<string, string>();
      covered = new Set<string>();
      for (const line of step.lines) {
        const meetings = new Set(line.members.map((x) => x.node.meetingId!));
        if (meetings.size < 2) throw Error('not cross-meeting');
        if (!keys.has(line.key)) found++;
        else if (meetings.has(m.id)) continued++;
        for (const { node } of line.members) {
          if (owners.has(sourceKey(node))) throw Error('duplicate');
          owners.set(sourceKey(node), line.key);
          covered.add(node.meetingId!);
        }
      }
      const now = new Map(q.candidates.map((n) => [sourceKey(n), n]));
      for (const [id, key] of prior) {
        if (owners.get(id) !== key) {
          const old = previous.get(id)!,
            n = now.get(id);
          if (old.project) affected.withProject++;
          if (old.predecessors?.length) affected.relationEdges++;
          if (step.lines.some((l) => l.key === key)) affected.priorLineStillExists++;
          if (
            [...prior].some(
              ([k, v]) =>
                v === key &&
                JSON.stringify(previous.get(k)?.subjects) !== JSON.stringify(now.get(k)?.subjects),
            )
          )
            affected.partnerChanged++;
          if (!n) drift.missing++;
          else if (n.projectConflict) drift.conflict++;
          else if (n.project !== old.project) drift.project++;
          else if (JSON.stringify(n.subjects) !== JSON.stringify(old.subjects)) drift.subjects++;
          else drift.same++;
        }
        if (!owners.has(id)) lost++;
        else if (owners.get(id) !== key) changed++;
      }
      const duplicate = advanceDiscovery([...q.candidates, ...q.candidates].reverse(), step.state);
      if (duplicate.changes.length) throw Error('unstable');
      previous = now;
      prior = owners;
      state = step.state;
      inputs = q.candidates.length;
      lines = step.lines.length;
    }
    const p = await loadKnowledgeProjection(db, ws, null, undefined, true);
    const { data } = await readBoard(db, ws, p, { limit: 200, offset: 0 });
    const all = [...data.items];
    while (all.length < data.total) {
      const page = await readBoard(db, ws, p, { limit: 200, offset: all.length });
      if (!page.data.items.length || page.data.version !== data.version) throw Error('inconsistent view');
      all.push(...page.data.items);
    }
    const displayed = new Set(
      all.flatMap((l) =>
        l.issues.flatMap((i) => i.facts.flatMap((f) => f.sources.flatMap((s) => s.meetingId ?? []))),
      ),
    );
    return {
      meetings: seen.size,
      ungrouped: bare.size,
      incremental: {
        inputs,
        lines,
        found,
        continued,
        lost,
        changed,
        drift,
        affected,
        assigned: prior.size,
        covered: covered.size,
        coveredUngrouped: [...bare].filter((id) => covered.has(id)).length,
      },
      comparison: {
        withoutLinks: withoutLinks.size,
        added: [...prior.keys()].filter((k) => !withoutLinks.has(k)).length,
        removed: [...withoutLinks.keys()].filter((k) => !prior.has(k)).length,
        moved: [...prior].filter(([k, v]) => withoutLinks.has(k) && withoutLinks.get(k) !== v).length,
      },
      board: {
        lines: data.total,
        shown: all.length,
        decisionLinks: all.reduce((n, l) => n + (l.decisionLinks?.length ?? 0), 0),
        ...data.totals,
        unassigned: data.unassigned.length,
        covered: displayed.size,
        coveredUngrouped: [...bare].filter((id) => displayed.has(id)).length,
      },
    };
  } finally {
    await client.query('ROLLBACK');
  }
}
async function main() {
  const [file, project] = process.argv.slice(2);
  if (!file || !project) throw Error('missing parameters');
  const e = parse(readFileSync(file));
  if (!e.DB_HOST || !e.DB_PORT || !e.DB_NAME || !e.DB_USER || e.DB_PASSWORD === undefined)
    throw Error('missing config');
  const client = new Client({
    host: e.DB_HOST,
    port: +e.DB_PORT,
    user: e.DB_USER,
    password: e.DB_PASSWORD,
    database: e.DB_NAME,
    options: '-c default_transaction_read_only=on -c statement_timeout=7000 -c lock_timeout=1000',
    connectionTimeoutMillis: 4000,
  });
  try {
    await client.connect();
    console.log(JSON.stringify(await replay(client, project)));
  } finally {
    await client.end();
  }
}
main().catch((e) => {
  console.error('只读回放未通过', e.code ?? '输入、范围或稳定性检查失败');
  process.exitCode = 1;
});
