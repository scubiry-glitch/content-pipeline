import { editorialReady } from '../storylines/editorial.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { sourceKey } from '../storylines/aggregation.js';
import type { KnowledgeProjection, KnowledgeNode } from './projection.js';
import { lineRouteValues, storyCards, suggestedLineGoal } from './storylineDetail.js';

export const boardDimensions = ['战略', '战术', '策略', '沟通', '洞察', '其他'] as const;
export type BoardDimension = (typeof boardDimensions)[number];
type BoardQuery = {
  section: 'goals' | 'tensions' | 'facts';
  dimension?: BoardDimension;
  severity: 'high' | 'all';
  limit: number;
  offset: number;
};
type Signal = {
  text: string;
  status: string;
  evidence: string;
  intensity: string;
  high: boolean;
  type: 'fact' | 'tension';
};
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const resolved = new Set(['已解', '已解决', '关闭', '已关闭', 'resolved', 'closed', 'settled']);
const pending = new Set([
  '',
  '待核验',
  '待核实',
  '待核查',
  '待验证',
  '未核实',
  '未核验',
  '存疑',
  '有争议',
  '待确认',
  '待查证',
  'unverified',
  'pending',
  'questionable',
  'disputed',
  'needs_verification',
  'needs_review',
]);
function nodeSignals(factCheck: unknown, consensusMap: unknown) {
  const result: Signal[] = [],
    seen = new Set<string>();
  function add(signal: Signal) {
    const key = JSON.stringify(signal);
    if (signal.text && !seen.has(key)) {
      seen.add(key);
      result.push(signal);
    }
  }
  const check = object(factCheck);
  for (const item of [...list(check.claims), ...list(check.facts)]) {
    const c = object(item),
      status = str(c.status);
    if (pending.has(status.toLowerCase()))
      add({
        type: 'fact',
        text: str(c.claim) || str(item),
        status: status || '未标注',
        evidence: str(c.evidence) || str(c.source),
        intensity: '',
        high: false,
      });
  }
  for (const item of list(object(consensusMap).tensions)) {
    const t = object(item),
      status = str(t.status),
      intensity = str(t.intensity);
    if (!resolved.has(status.toLowerCase()))
      add({
        type: 'tension',
        text: str(t.essence) || str(t.topic) || str(item),
        status: status || '未标记解决',
        intensity: intensity || '未标注',
        high: ['高', 'high'].includes(intensity.toLowerCase()),
        evidence: str(t.evidence) || str(t.type),
      });
  }
  return result;
}

async function readSignals(db: StorylineQueryClient, ws: string, nodes: KnowledgeNode[]) {
  const docs = nodes.filter((n) => n.kind === 'document').map((n) => n.id),
    discussions = nodes.filter((n) => n.kind === 'discussion').map((n) => n.id);
  const { rows } = await db.query(
    `SELECT a.id,a.source_kind AS kind,
 CASE WHEN a.source_kind='document' THEN a.metadata#>'{archive,enrichment,factCheck}'
 ELSE coalesce(a.metadata#>'{enrichment,factCheck}',a.metadata#>'{discussion,enrichment,factCheck}',a.metadata#>'{discussion,factCheck}') END AS checks,
 CASE WHEN a.source_kind='document' THEN a.metadata#>'{archive,enrichment,consensusMap}'
 ELSE coalesce(a.metadata#>'{enrichment,consensusMap}',a.metadata#>'{discussion,enrichment,consensusMap}',a.metadata#>'{discussion,consensusMap}') END AS consensus
 FROM assets a WHERE a.workspace_id=$1 AND ((a.source_kind='document' AND a.id=ANY($2::text[]))
 OR (a.source_kind='discussion' AND a.id=ANY($3::text[]))) ORDER BY a.source_kind,a.id`,
    [ws, docs, discussions],
  );
  return rows.map((r) => ({
    key: sourceKey(r as { kind: string; id: string }),
    signals: nodeSignals(r.checks, r.consensus),
  }));
}

export async function goalBoard(
  db: StorylineQueryClient,
  workspaceId: string,
  scope: string | null,
  p: KnowledgeProjection,
  q: BoardQuery,
) {
  const confirmed = new Map<string, string>();
  if (p.lines.length && (await editorialReady(db))) {
    const { rows } = await db.query(
      `SELECT line_key,goal FROM content_storyline_confirmed_goals
     WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid AND line_key=ANY($3::text[])`,
      [workspaceId, scope, p.lines.map((l) => l.key)],
    );
    for (const r of rows) confirmed.set(r.line_key, r.goal);
  }
  const cards = new Map(storyCards(p).map((c) => [c.key, c]));
  const goals = p.lines.map((line) => {
    const card = cards.get(line.key)!;
    const mapped = new Set(lineRouteValues(line, p.routeDimensions));
    const dimensions = boardDimensions.filter((d) => d !== '其他' && mapped.has(d));
    const reasons = [...line.dirtyReasons, ...line.content.reasons];
    if (line.flags.includes('split_review')) reasons.push('疑似拆分，待复核');
    return {
      key: line.key,
      label: line.label,
      dimensions: dimensions.length ? dimensions : ['其他'],
      subjects: card.subjectNames,
      goal: confirmed.get(line.key) ?? suggestedLineGoal(line, p),
      confirmed: confirmed.has(line.key),
      status: line.status,
      members: line.memberCount,
      lastAt: card.lastAt,
      highTensions: 0,
      pendingFacts: 0,
      riskAlerts: [...new Set(reasons)],
    };
  });
  const byLine = new Map(goals.map((g) => [g.key, g]));
  const rows = await readSignals(db, workspaceId, p.nodes);
  const all = rows.flatMap(({ key, signals }) => {
    const node = p.nodeByKey.get(key)!;
    const owners = node.lineKeys.map((k) => byLine.get(k)!);
    const dims = [...new Set(owners.flatMap((l) => l.dimensions))];
    return signals.map((signal) => {
      for (const goal of owners) {
        if (signal.type === 'fact') goal.pendingFacts++;
        if (signal.high) goal.highTensions++;
      }
      return {
        ...signal,
        node: { kind: node.kind, id: node.id, title: node.title, at: node.at },
        lineKeys: node.lineKeys,
        dimensions: dims.length ? dims : ['其他'],
      };
    });
  });
  const includes = (r: { dimensions: string[] }) => !q.dimension || r.dimensions.includes(q.dimension);
  const facts = all.filter((s) => s.type === 'fact'),
    tensions = all.filter((s) => s.type === 'tension');
  const filtered = goals
    .filter(includes)
    .sort(
      (a, b) =>
        b.highTensions - a.highTensions ||
        b.pendingFacts - a.pendingFacts ||
        (b.lastAt ?? '').localeCompare(a.lastAt ?? '') ||
        a.key.localeCompare(b.key),
    );
  const relevant = (
    q.section === 'facts'
      ? facts
      : q.section === 'tensions'
        ? tensions.filter((s) => q.severity === 'all' || s.high)
        : []
  )
    .filter(includes)
    .sort(
      (a, b) =>
        Number(b.high) - Number(a.high) ||
        (b.node.at ?? '').localeCompare(a.node.at ?? '') ||
        a.node.id.localeCompare(b.node.id) ||
        a.text.localeCompare(b.text, 'zh'),
    );
  const summary = {
    lines: goals.length,
    confirmed: confirmed.size,
    highTensions: tensions.filter((s) => s.high).length,
    tensions: tensions.length,
    pendingFacts: facts.length,
  };
  return {
    data: {
      summary,
      total: q.section === 'goals' ? filtered.length : relevant.length,
      limit: q.limit,
      offset: q.offset,
      goals: q.section === 'goals' ? filtered.slice(q.offset, q.offset + q.limit) : [],
      items: q.section === 'goals' ? [] : relevant.slice(q.offset, q.offset + q.limit),
    },
    meta: p.meta(p.nodes),
  };
}
