// retrieval/consensusGraph.ts — 共识 / 分歧图（ADR-006 P4.6，产出物 ⑫）
//
// 输入是当前工作区的结构化主张（content_facts 的 主体-谓词-客体，每个来源文档/会议是一个立场方），
// 按 (主体, 谓词) 归组、按客体归并立场：
//   - consensus：只有一种立场，且至少 2 个不同来源；
//   - disagreement：至少 2 种立场；
//   - single：只有 1 个来源。
// 边：同组同立场的来源之间是 agree，不同立场之间是 disagree。
// 专家知识是自由文本，无法确定立场，只作为 commentary 挂在图上（不参与共识判定）。
// 纯函数部分（buildConsensusGraph）输出顺序完全确定。

import type { DatabaseAdapter } from '../types.js';
import { likePatterns, queryTerms, searchKnowledge } from './knowledgeSearch.js';

export interface Claim {
  sourceId: string;
  sourceKind: 'document' | 'meeting';
  sourceTitle: string | null;
  subject: string;
  predicate: string;
  object: string;
  confidence: number | null;
  factId: string;
}

export interface Commentary {
  sourceId: string;
  expertId: string;
  title: string | null;
  snippet: string;
  shared: boolean;
}

export interface Position {
  object: string;
  sources: string[];
  factIds: string[];
  avgConfidence: number | null;
}

export interface ClaimTopic {
  key: string;
  subject: string;
  predicate: string;
  status: 'consensus' | 'disagreement' | 'single';
  positions: Position[];
}

export interface GraphNode { id: string; kind: 'document' | 'meeting' | 'expert_knowledge'; label: string | null }
export interface GraphEdge { from: string; to: string; type: 'agree' | 'disagree'; topicKey: string }

export interface ConsensusGraph {
  topics: ClaimTopic[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  commentary: Commentary[];
  summary: { consensus: number; disagreement: number; single: number };
}

export function normClaimText(s: string): string {
  return String(s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildConsensusGraph(claims: Claim[], commentary: Commentary[] = []): ConsensusGraph {
  const groups = new Map<string, { subject: string; predicate: string; byObject: Map<string, { object: string; claims: Claim[] }> }>();
  for (const c of claims) {
    const s = normClaimText(c.subject);
    const p = normClaimText(c.predicate);
    const o = normClaimText(c.object);
    if (!s || !p || !o) continue;
    const key = `${s}|${p}`;
    const g = groups.get(key) ?? { subject: c.subject.trim(), predicate: c.predicate.trim(), byObject: new Map() };
    // 展示文本取字典序最小的原文，保证确定
    if (c.subject.trim() < g.subject) g.subject = c.subject.trim();
    if (c.predicate.trim() < g.predicate) g.predicate = c.predicate.trim();
    const pos = g.byObject.get(o) ?? { object: c.object.trim(), claims: [] };
    if (c.object.trim() < pos.object) pos.object = c.object.trim();
    pos.claims.push(c);
    g.byObject.set(o, pos);
    groups.set(key, g);
  }

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const topics: ClaimTopic[] = [];

  for (const [key, g] of [...groups.entries()].sort(([a], [b]) => cmp(a, b))) {
    const positions: Position[] = [...g.byObject.values()]
      .map((p) => {
        const confs = p.claims.map((c) => c.confidence).filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
        return {
          object: p.object,
          sources: [...new Set(p.claims.map((c) => c.sourceId))].sort(cmp),
          factIds: [...new Set(p.claims.map((c) => c.factId))].sort(cmp),
          avgConfidence: confs.length ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 1000) / 1000 : null,
        };
      })
      .sort((a, b) => b.sources.length - a.sources.length || cmp(normClaimText(a.object), normClaimText(b.object)));
    const allSources = new Set(positions.flatMap((p) => p.sources));
    const status: ClaimTopic['status'] =
      positions.length >= 2 ? 'disagreement' : allSources.size >= 2 ? 'consensus' : 'single';
    topics.push({ key, subject: g.subject, predicate: g.predicate, status, positions });

    for (const p of g.byObject.values()) {
      for (const c of p.claims) {
        if (!nodes.has(c.sourceId)) nodes.set(c.sourceId, { id: c.sourceId, kind: c.sourceKind, label: c.sourceTitle });
      }
    }
    if (status === 'single') continue;
    for (let i = 0; i < positions.length; i++) {
      for (let j = i; j < positions.length; j++) {
        const type = i === j ? 'agree' : 'disagree';
        for (const a of positions[i].sources) {
          for (const b of positions[j].sources) {
            if (a === b) continue;
            const [from, to] = a < b ? [a, b] : [b, a];
            const id = `${type}|${key}|${from}|${to}`;
            if (!edges.has(id)) edges.set(id, { from, to, type, topicKey: key });
          }
        }
      }
    }
  }

  for (const c of commentary) {
    if (!nodes.has(c.sourceId)) nodes.set(c.sourceId, { id: c.sourceId, kind: 'expert_knowledge', label: c.title });
  }

  const order = { disagreement: 0, consensus: 1, single: 2 } as const;
  topics.sort((a, b) => order[a.status] - order[b.status] || cmp(a.key, b.key));
  return {
    topics,
    nodes: [...nodes.values()].sort((a, b) => cmp(a.id, b.id)),
    edges: [...edges.values()].sort((a, b) =>
      cmp(a.topicKey, b.topicKey) || cmp(a.type, b.type) || cmp(a.from, b.from) || cmp(a.to, b.to)),
    commentary: [...commentary].sort((a, b) => cmp(a.sourceId, b.sourceId)),
    summary: {
      consensus: topics.filter((t) => t.status === 'consensus').length,
      disagreement: topics.filter((t) => t.status === 'disagreement').length,
      single: topics.filter((t) => t.status === 'single').length,
    },
  };
}

/** 读取当前工作区内与查询相关的主张，组装共识 / 分歧图。 */
export async function loadConsensusGraph(
  db: DatabaseAdapter,
  workspaceId: string,
  query: string,
  maxClaims = 500,
): Promise<ConsensusGraph & { query: string }> {
  if (!workspaceId) throw new Error('loadConsensusGraph: workspaceId is required');
  const terms = queryTerms(query);
  if (terms.length === 0) return { query, ...buildConsensusGraph([]) };
  const r = await db.query(
    `SELECT f.id::text AS fact_id, f.asset_id, a.title, f.subject, f.predicate, f.object, f.confidence,
            EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id) AS is_meeting
       FROM content_facts f
       JOIN assets a ON a.id = f.asset_id
      WHERE a.workspace_id = $1::uuid
        AND a.is_deleted IS NOT TRUE
        AND f.is_current IS NOT FALSE
        AND concat_ws(' ', f.subject, f.predicate, f.object) ILIKE ALL($2::text[])
      ORDER BY f.id
      LIMIT $3`,
    [workspaceId, likePatterns(terms), maxClaims],
  );
  const claims: Claim[] = r.rows.map((row: any) => ({
    sourceId: String(row.asset_id),
    sourceKind: row.is_meeting ? 'meeting' : 'document',
    sourceTitle: row.title ?? null,
    subject: String(row.subject ?? ''),
    predicate: String(row.predicate ?? ''),
    object: String(row.object ?? ''),
    confidence: row.confidence == null ? null : Number(row.confidence),
    factId: String(row.fact_id),
  }));
  const experts = await searchKnowledge(db, workspaceId, { query, sources: ['expert_knowledge'], limit: 20 });
  const commentary: Commentary[] = experts.hits.map((h) => ({
    sourceId: `expert_knowledge:${h.source.id}`,
    expertId: h.source.expertId ?? '',
    title: h.source.title,
    snippet: h.snippet,
    shared: h.source.shared,
  }));
  return { query, ...buildConsensusGraph(claims, commentary) };
}
