import { createHash } from 'node:crypto';
import { projectMemory } from '../../src/modules/meeting-notes/scope/projectMemory.js';
import { agendaProject, readProjectAgendas } from '../../src/modules/meeting-notes/scope/projectAgenda.js';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { readProjectHistory } from '../../src/modules/meeting-notes/scope/projectHeading.js';
import { descriptionProject, planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';
import {
  meetingHeading,
  meetingNames,
  readGrowthInputs,
} from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import type { StorylineQueryClient } from '../../src/modules/content-library/storylines/repository.js';
import { loadRoutingInputs } from '../../src/modules/content-library/storylines/routingInputs.js';
import { advanceDiscovery, type GrowthState } from '../../src/modules/content-library/storylines/growthJournal.js';
import { sourceKey, type AggregateLine } from '../../src/modules/content-library/storylines/aggregation.js';

type ReplayOrder = 'day' | 'arrival';
export function historyDays(
  meetings: { id: string; date: string | null; ingestedAt?: string }[],
  order: ReplayOrder = 'day',
) {
  const days = new Map<string, string[]>();
  for (const m of meetings) {
    const day = m.date?.slice(0, 10);
    if (!day || !/^\d{4}-\d\d-\d\d$/.test(day)) continue;
    if (order === 'arrival' && !m.ingestedAt) throw Error('missing arrival');
    const key = order === 'arrival' ? m.ingestedAt + '|' + m.id : day;
    if (!days.has(key)) days.set(key, []);
    days.get(key)!.push(m.id);
  }
  const seen = new Set<string>();
  return [...days.keys()].sort().map((day) => {
    const prior = new Set(seen);
    const incoming = days.get(day)!.sort();
    for (const id of incoming) seen.add(id);
    return { prior, incoming };
  });
}
// 两个时间都由 PostgreSQL 输出为 UTC 固定六位小数，不经 Date 截断微秒。
export function availableBindings(history: Awaited<ReturnType<typeof readProjectHistory>>, cutoff: string) {
  return history.filter((h) => h.boundAt && h.boundAt < cutoff);
}
// 只用参照筛选评估样本。预测保持当前批次时间边界，不向分类器传入参照。
export function titleAuditSample(ids: string[], history: Awaited<ReturnType<typeof readProjectHistory>>) {
  const count = new Map<string, number>();
  for (const h of history) count.set(h.meetingId, (count.get(h.meetingId) ?? 0) + 1);
  const rows = [...new Set(ids)]
    .filter((id) => count.get(id) === 1)
    .map((id) => ({
      id,
      hash: createHash('sha256')
        .update('ADR008-HOLDOUT-01:' + id)
        .digest('hex'),
    }));
  return new Set(
    rows
      .sort((a, b) => a.hash.localeCompare(b.hash))
      .slice(0, 10)
      .map((x) => x.id),
  );
}
export function scopeCoverage(ids: string[], groups: string[][]) {
  const coveredIds = new Set(groups.flat());
  const total = new Set(ids).size;
  const covered = [...new Set(ids)].filter((id) => coveredIds.has(id)).length;
  return { total, covered, missing: total - covered, passed: total > 0 && covered * 100 >= total * 95 };
}
export function scoreProject(actual: string[], proposed: (string | undefined)[], rejected: string[] = []) {
  if (proposed.some((id) => id && rejected.includes(id))) return 'excluded';
  if (actual.length > 1 || proposed.length > 1) return 'ambiguous';
  if (!actual.length) return proposed.length ? 'unverified' : 'unknown';
  if (!proposed.length) return 'miss';
  return actual[0] === proposed[0] ? 'hit' : 'conflict';
}
function owners(lines: AggregateLine[]) {
  return new Map(lines.flatMap((l) => l.members.map((m) => [sourceKey(m.node), l.key] as const)));
}
export async function replayHistory(db: StorylineQueryClient, ws: string, order: ReplayOrder = 'day') {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const guard = await db.query(
      `SELECT 1 FROM workspaces WHERE id=$1 AND current_setting('transaction_read_only')='on'
 AND settings->'storylineAutomation' IS NULL AND settings->'contentLibraryQuality' IS NULL`,
      [ws],
    );
    if (guard.rows.length !== 1) throw Error('baseline mismatch');
    const cache = new Map<string, Awaited<ReturnType<StorylineQueryClient['query']>>>();
    // 只缓存同一只读快照内不随日期变化的结果。主体、项目和归线每批重算。
    const snapshot: StorylineQueryClient = {
      query: async (sql, args) => {
        if (args?.some(Array.isArray)) return db.query(sql, args);
        const key = JSON.stringify([sql, args]);
        if (!cache.has(key)) {
          const r = await db.query(sql, args);
          cache.set(
            key,
            args?.[0] === ws && sql.includes('AS automation')
              ? {
                  rows: r.rows.map((x) => ({ ...x, signals: true, automation: { growth: true, subjects: true } })),
                }
              : r,
          );
        }
        return cache.get(key)!;
      },
    };
    const { meetings, profiles: allProfiles } = await readGrowthInputs(snapshot, ws, null);
    const agendas = await readProjectAgendas(db, ws, meetings);
    const days = historyDays(meetings, order);
    const history = await readProjectHistory(db, ws);
    const scopes = (
      await db.query(
        "SELECT id,name,kind,status,description FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('project','client')",
        [ws],
      )
    ).rows;
    const rejected = (
      await db.query(
        "SELECT meeting_id,scope_id FROM mn_scope_suggestions WHERE workspace_id=$1 AND state='rejected'",
        [ws],
      )
    ).rows;
    if (
      (await db.query("SELECT to_regclass('mn_scope_tag_events') IS NOT NULL AS installed")).rows[0]?.installed
    ) {
      const events = await db.query(
        'SELECT DISTINCT ON(meeting_id,scope_id) meeting_id,scope_id,event FROM mn_scope_tag_events WHERE workspace_id=$1 ORDER BY meeting_id,scope_id,id DESC',
        [ws],
      );
      rejected.push(...events.rows.filter((x) => x.event === 'excluded'));
    }
    const allIds = meetings.map((m) => m.id);
    const sample = titleAuditSample(
      days.flatMap((batch) => batch.incoming),
      history,
    );
    const titleAudit = {
      sample: sample.size,
      original: { covered: 0, hit: 0, wrong: 0 },
      generic: { covered: 0, hit: 0, wrong: 0 },
    };
    const previousScopes = await db.query(
      `SELECT DISTINCT m.meeting_id::text AS id,m.scope_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1 WHERE m.workspace_id=$1 AND s.status='active' AND s.kind IN ('client','project')`,
      [ws],
    );
    const arrivalIds: string[] = [];
    const existing = scopeCoverage(allIds, [previousScopes.rows.map((r) => r.id)]);
    const blocked = (
      await db.query(
        "SELECT name,role FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='scope' AND state IN ('rejected','merged')",
        [ws],
      )
    ).rows;
    const norm = (s: string) => s.trim().normalize('NFKC').toLowerCase();
    const allowed = (m: string, t: ReturnType<typeof planTags>[number]) =>
      !blocked.some((r) => r.role === t.kind && norm(r.name) === norm(t.name)) &&
      !rejected.some((r) => r.meeting_id === m && r.scope_id === t.id);
    const snapshotTags = planTags(meetings, allProfiles, scopes, [], agendas);
    const automatic = scopeCoverage(
      allIds,
      snapshotTags.map((t) => t.meetings.filter((m) => allowed(m, t))),
    );
    const projects = { hit: 0, miss: 0, conflict: 0, ambiguous: 0, unknown: 0, unverified: 0, excluded: 0 };
    const asOfBindings = { ...projects };
    const memoryReview = { ambiguous: 0, withReference: 0, consistent: 0, withoutReference: 0 };
    let withEarlierBinding = 0;
    const descriptionReview = { ambiguous: 0, withReference: 0, consistent: 0, withoutReference: 0 };
    const agendaReview = { ambiguous: 0, withReference: 0, consistent: 0, withoutReference: 0 };
    const activeProjects = scopes.filter((s) => s.kind === 'project' && s.status === 'active');
    const misses = { noTitleMatch: 0, otherProjectClues: 0, insufficientHistory: 0 };
    let lost = 0,
      moved = 0;
    let previous = new Map<string, string>(),
      continued = 0,
      signals = 0,
      profiles = 0,
      dated = 0;
    let state: GrowthState = new Map();
    const seenLines = new Set<string>();
    for (const { prior, incoming } of days) {
      const meetingIds = new Set([...prior, ...incoming]);
      dated += incoming.length;
      const growth = await readGrowthInputs(snapshot, ws, null, meetingIds);
      profiles = growth.profiles.length;
      const earlier = history.filter((h) => prior.has(h.meetingId));
      const memory = projectMemory(growth.meetings, earlier, scopes);
      const tags = planTags(growth.meetings, growth.profiles, scopes, earlier, agendas);
      const first = growth.meetings.find((m) => m.id === incoming[0])!;
      const cutoff = order === 'day' ? first.date!.slice(0, 10) + 'T00:00:00.000000Z' : first.ingestedAt!;
      const visible = availableBindings(earlier, cutoff);
      const strict =
        visible.length === earlier.length
          ? tags
          : planTags(growth.meetings, growth.profiles, scopes, visible, agendas);
      for (const id of incoming) {
        const actual = history.filter((h) => h.meetingId === id).map((h) => h.scopeId);
        const proposed = tags.filter((t) => t.kind === 'project' && t.meetings.includes(id)).map((t) => t.id);
        const outcome = scoreProject(
          actual,
          proposed,
          rejected.filter((x) => x.meeting_id === id).map((x) => x.scope_id),
        );
        projects[outcome]++;
        const current = growth.meetings.find((m) => m.id === id)!;
        if (visible.length && actual.length) withEarlierBinding++;
        if (strict.some((t) => t.meetings.includes(id) && allowed(id, t))) arrivalIds.push(id);
        if (sample.has(id)) {
          const training = visible.filter((h) => !sample.has(h.meetingId));
          const baseline =
            training.length === visible.length
              ? strict
              : planTags(growth.meetings, growth.profiles, scopes, training, agendas);
          const masked = planTags(
            growth.meetings.map((m) => (m.id === id ? { ...m, title: '例会' } : m)),
            growth.profiles,
            scopes,
            training,
            agendas,
          );
          for (const [group, plan] of [
            [titleAudit.original, baseline],
            [titleAudit.generic, masked],
          ] as const) {
            const labels = plan.filter((t) => t.meetings.includes(id) && allowed(id, t));
            if (labels.length) group.covered++;
            const choice = scoreProject(
              actual,
              labels.filter((t) => t.kind === 'project').map((t) => t.id),
            );
            if (choice === 'hit') group.hit++;
            if (choice === 'conflict' || choice === 'ambiguous') group.wrong++;
          }
        }
        const predicted = strict.filter((t) => t.kind === 'project' && t.meetings.includes(id)).map((t) => t.id);
        asOfBindings[
          scoreProject(
            actual,
            predicted,
            rejected.filter((x) => x.meeting_id === id).map((x) => x.scope_id),
          )
        ]++;
        if (!proposed.length) {
          const candidate = memory(current);
          if (candidate === 'ambiguous') memoryReview.ambiguous++;
          else if (candidate) {
            if (!actual.length) memoryReview.withoutReference++;
            else {
              memoryReview.withReference++;
              if (actual.includes(candidate.id)) memoryReview.consistent++;
            }
          }
          // 同一场可能命中多种线索，独立计数，不能计作成功绑定。
          const meeting = current;
          const candidateByDescription = descriptionProject(meeting, scopes);
          if (candidateByDescription === 'ambiguous') descriptionReview.ambiguous++;
          else if (candidateByDescription) {
            if (!actual.length) descriptionReview.withoutReference++;
            else {
              descriptionReview.withReference++;
              if (actual.includes(candidateByDescription.id)) descriptionReview.consistent++;
            }
          }
          const clue = agendaProject(
            meeting,
            agendas.get(id) ?? [],
            activeProjects.map((s) => s.name),
          );
          if (clue === 'ambiguous') agendaReview.ambiguous++;
          else if (clue) {
            const candidate = activeProjects.find((s) => s.name === clue.name);
            if (!actual.length) agendaReview.withoutReference++;
            else {
              agendaReview.withReference++;
              if (actual.includes(candidate?.id)) agendaReview.consistent++;
            }
          }
        }
        if (outcome === 'miss') {
          const m = growth.meetings.find((x) => x.id === id)!;
          const name = scopes.find((s) => s.id === actual[0])?.name;
          if (!name || !meetingHeading(m.title).includes(name)) misses.noTitleMatch++;
          else if (meetingNames(m).projects.length) misses.otherProjectClues++;
          else misses.insufficientHistory++;
        }
      }
      const { candidates, growth: enabled } = await loadRoutingInputs(
        snapshot,
        ws,
        null,
        ['meeting_signal', 'meeting_question'],
        undefined,
        { meetingIds },
      );
      if (!enabled || candidates.some((n) => !n.meetingId || !meetingIds.has(n.meetingId)))
        throw Error('window mismatch');
      signals = candidates.length;
      const step = advanceDiscovery(candidates, state);
      const lines = step.lines;
      state = step.state;
      const current = owners(lines);
      const keys = new Set(previous.values());
      for (const line of lines) {
        if (new Set(line.members.map((m) => m.node.meetingId)).size < 2) throw Error('single meeting');
        seenLines.add(line.key);
        if (keys.has(line.key) && line.members.some((m) => incoming.includes(m.node.meetingId!))) continued++;
      }
      for (const [id, key] of previous)
        if (!current.has(id)) lost++;
        else if (current.get(id) !== key) moved++;
      const repeated = advanceDiscovery([...candidates, ...candidates].reverse(), state);
      if (repeated.changes.length) throw Error('duplicate journal events');
      const retry = owners(repeated.lines);
      if (current.size !== retry.size || [...current].some(([id, key]) => retry.get(id) !== key))
        throw Error('unstable replay');
      previous = current;
    }
    return {
      dated,
      undated: meetings.length - dated,
      order,
      batches: days.length,
      days: historyDays(meetings).length,
      signals,
      profiles,
      lines: new Set(previous.values()).size,
      assigned: previous.size,
      ever: seenLines.size,
      continued,
      lost,
      moved,
      projects,
      coverage: {
        existing,
        automatic,
        matchingExisting: new Set(
          previousScopes.rows
            .filter((r) =>
              snapshotTags.some((t) => t.id === r.scope_id && t.meetings.includes(r.id) && allowed(r.id, t)),
            )
            .map((r) => r.id),
        ).size,
        firstPass: scopeCoverage(allIds, [arrivalIds]),
      },
      titleAudit,
      asOfBindings,
      withEarlierBinding,
      memoryReview,
      agendaReview,
      descriptionReview,
      misses,
    };
  } finally {
    await db.query('ROLLBACK');
  }
}
async function main() {
  const [file, ws, order = 'day'] = process.argv.slice(2);
  if (order !== 'day' && order !== 'arrival') throw Error('order');
  if (!file || !ws) throw Error('arguments');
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
    console.log(JSON.stringify(await replayHistory(db, ws, order)));
  } finally {
    await db.end();
  }
}
if (/[/]meeting-history\.(ts|js)$/.test(process.argv[1] ?? ''))
  main().catch(() => {
    console.error('只读核对失败，请核实配置、时间与工作区边界。');
    process.exitCode = 1;
  });
