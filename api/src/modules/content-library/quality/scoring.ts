import { runContentModelJob, type ModelJobInput, type ModelJobResult } from '../model/jobs.js';

export const dimensions = { 决策性: 0.30, 信息密度: 0.25, 张力: 0.20, 业务价值: 0.15, 时效: 0.10 } as const;
type Dimension = keyof typeof dimensions;
export type ScoreMode = 'relative' | 'absolute';
export interface ScoreNode {
  id: string;
  title: string;
  summary: string;
  domain: string;
  mode: ScoreMode;
  rubric: string;
  weight: number;
  evidence?: Partial<Record<string, Array<{ quote: string; finding?: string }>>>;
}
export interface Score {
  id: string;
  domain: string;
  source: 'semantic' | 'rule';
  score: number;
  score5: number;
  tier: 'low' | 'mid' | 'high';
  reasons: string[];
  dims?: Record<Dimension, number>;
}
export type Generate = (input: ModelJobInput, validate: (output: string) => void) => Promise<ModelJobResult>;
export const generateQuality: Generate = (input, validate) => runContentModelJob(input, { validate });

const clamp = (value: number) => Math.min(1, Math.max(0, value));
function result(node: ScoreNode, raw: number, source: Score['source'], reasons: string[]): Score {
  const weight = Number.isFinite(node.weight) ? clamp(node.weight) : 0.5;
  const score = Math.round(clamp(raw + (weight - 0.5) * 0.2) * 1e6) / 1e6;
  return {
    id: node.id, domain: node.domain, source, score, score5: Math.round(score * 50) / 10,
    tier: score >= 0.45 ? 'high' : score >= 0.2 ? 'mid' : 'low', reasons
  };
}

export function fallbackScore(node: ScoreNode) {
  const text = (node.title + '\n' + node.summary).trim();
  const reasons = ['规则评分'];
  let value = 0.3 + Math.min(0.2, text.length / 1000);
  if (/决定|确定|拍板|选定|敲定|放弃|否决|通过|上线|立项|结论|方案/.test(text)) {
    value += 0.25; reasons.push('含决策信号');
  }
  if (/[¥$]|\d+(?:\.\d+)?\s*(?:万|亿|元|块|w|k|%|个点|bp)/i.test(text)) {
    value += 0.2; reasons.push('含定量信息');
  }
  if (/分歧|反对|质疑|风险|争议|不同意|担心|问题|但是|however|vs|对比/i.test(text)) {
    value += 0.15; reasons.push('含分歧或风险');
  }
  return result(node, clamp(value), 'rule', reasons);
}

export function tierByDomain(scores: Score[], mode: ScoreMode): Score[] {
  if (mode !== 'relative' || scores.length < 4) return scores;
  const ranked = [...scores].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const relative = new Map<string, Score>();
  for (const [index, entry] of ranked.entries()) {
    const p = index / ranked.length;
    const tier = p < 0.3 ? 'high' : p < 0.7 ? 'mid' : 'low';
    const bands = { high: [0, 0.3, 1, 0.82], mid: [0.3, 0.7, 0.8, 0.52], low: [0.7, 1, 0.5, 0.24] };
    const [start, end, hi, lo] = bands[tier];
    const score = hi - (p - start) / (end - start) * (hi - lo);
    relative.set(entry.id, { ...entry, score, score5: Math.round(score * 50) / 10, tier });
  }
  return scores.map(s => relative.get(s.id)!);
}

export function parseQualityJson(raw: string) {
  return JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
}
function readScores(raw: string, nodes: ScoreNode[]) {
  const parsed = parseQualityJson(raw);
  if (!Array.isArray(parsed?.scores)) throw new Error('缺少 scores 数组');
  const rows = new Map<string, Score>();
  const known = new Map(nodes.map(n => [n.id, n]));
  for (const row of parsed.scores) {
    const node = known.get(row?.id);
    if (!node || rows.has(node.id)) continue;
    const dims = row.dims;
    const names = Object.keys(dimensions) as Dimension[];
    if (!names.every(k => Number.isFinite(dims?.[k]) && dims[k] >= 0 && dims[k] <= 1)) continue;
    const rawScore = names.reduce((sum, k) => sum + dims[k] * dimensions[k], 0);
    const reasons = Array.isArray(row.reasons) ? row.reasons.filter((v: unknown) => typeof v === 'string').slice(0, 4)
      .map((s: string) => s.slice(0, 200)) : [];
    rows.set(node.id, { ...result(node, rawScore, 'semantic', reasons), dims: Object.fromEntries(names.map(k => [k, dims[k]])) as Record<Dimension, number> });
  }
  if (!rows.size) throw new Error('评分未包含有效的五项细则');
  return rows;
}

export async function scoreNodes(workspaceId: string, nodes: ScoreNode[], generate: Generate = generateQuality) {
  const groups = new Map<string, ScoreNode[]>();
  for (const node of nodes) {
    const group = groups.get(node.domain) ?? [];
    group.push(node);
    groups.set(node.domain, group);
  }
  const byId = new Map<string, Score>();
  let llmCalls = 0;
  for (const group of groups.values()) {
    group.sort((a, b) => a.id.localeCompare(b.id));
    const scores: Score[] = [];
    for (let offset = 0; offset < group.length; offset += 25) {
      const batch = group.slice(offset, offset + 25);
      const input: ModelJobInput = {
        workspaceId, job: 'semantic_score', revision: 'node-score-v1',
        system: '按五维给知识节点评分：决策性（30%）看拍板与方向，信息密度（25%）看数据与可执行项，张力（20%）看分歧与权衡，业务价值（15%）看本域细则，时效（10%）看当期时间要求。每维 0 到 1。只输出 JSON {"scores":[{"id":"输入ID","dims":{"决策性":0,"信息密度":0,"张力":0,"业务价值":0,"时效":0},"reasons":["依据"]}]}。',
        prompt: JSON.stringify({
          domain: group[0].domain, rubric: group[0].rubric,
          nodes: batch.map(n => ({ id: n.id, title: n.title, summary: n.summary.slice(0, 1000), evidence: n.evidence }))
        }),
        options: { temperature: 0, maxTokens: 8192, responseFormat: 'json' },
      };
      const generation = await generate(input, raw => { readScores(raw, batch); });
      llmCalls += generation.calls;
      const semantic = 'output' in generation ? readScores(generation.output, batch) : new Map<string, Score>();
      scores.push(...batch.map(n => semantic.get(n.id) ?? fallbackScore(n)));
    }
    for (const score of tierByDomain(scores, group[0].mode)) byId.set(score.id, score);
  }
  return { scores: nodes.map(n => byId.get(n.id)!), llmCalls };
}
