// webapp/src/apps/knowledge/overviewModel.ts
// 知识看板总览（/kb）纯计算：故事线雷达、主体分布、8 类生长诊断、一句话结论、入库趋势、迷你折线。
import { DIAGNOSTIC_LIST, type DiagnosticFlag, type GraphLineSummary, type KnowledgeGraphData } from './graphModel';
import type { DailyIngestRow } from './KnowledgeOpsViews';

/** 需要人处理的诊断类：强候选 / 可升级 OKR（等你确认），脏归属 / 疑似分裂（等你清理） */
const ATTENTION: ReadonlySet<DiagnosticFlag> = new Set(['dirty', 'split_review', 'anchor_candidate', 'okr_candidate']);

export function topStorylines(lines: readonly GraphLineSummary[], n: number): GraphLineSummary[] {
  return lines
    .filter((l) => l.status !== 'archived' && !l.flags.includes('archived'))
    .slice()
    .sort((a, b) => b.signal.score5 - a.signal.score5 || b.memberCount - a.memberCount || a.label.localeCompare(b.label))
    .slice(0, n);
}

export interface SubjectRow { id: string; name: string; high: number; mid: number; low: number; total: number }

export function subjectDistribution(graph: KnowledgeGraphData, n: number): SubjectRow[] {
  const names = new Map(graph.subjects.map((s) => [s.id, s.name]));
  const rows = new Map<string, SubjectRow>();
  for (const l of graph.lines) {
    const ids = l.subjectIds.length > 0 ? l.subjectIds : ['__none'];
    for (const id of ids) {
      const name = id === '__none' ? '未归属主体' : names.get(id) ?? id;
      const r = rows.get(id) ?? { id, name, high: 0, mid: 0, low: 0, total: 0 };
      r[l.signal.tier] += 1;
      r.total += 1;
      rows.set(id, r);
    }
  }
  // 未归属主体始终排在最后（它是待清理项，不是一个主体）
  const none = rows.get('__none');
  rows.delete('__none');
  const sorted = [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return (none ? [...sorted.slice(0, Math.max(0, n - 1)), none] : sorted.slice(0, n));
}

export interface DiagnosticTile { key: DiagnosticFlag; label: string; description: string; tone: string; count: number; attention: boolean }

export function diagnosticTiles(graph: KnowledgeGraphData): DiagnosticTile[] {
  return DIAGNOSTIC_LIST.map((d) => {
    const count = graph.diagnostics?.[d.key] ?? 0;
    return { key: d.key, label: d.label, description: d.description, tone: d.tone, count, attention: ATTENTION.has(d.key) && count > 0 };
  });
}

export function overviewHeadline(graph: KnowledgeGraphData | null): string {
  if (!graph || graph.lines.length === 0) return '知识库还没有可展示的故事线';
  const d = graph.diagnostics ?? ({} as Record<DiagnosticFlag, number>);
  const anchors = d.anchor_candidate ?? 0;
  const okr = d.okr_candidate ?? 0;
  const cleanup = (d.dirty ?? 0) + (d.split_review ?? 0);
  const n = graph.lines.length;
  if (anchors + okr + cleanup === 0) return `${n} 条故事线，目前没有待你处理的归属问题`;
  const parts: string[] = [];
  if (anchors > 0) parts.push(`${anchors} 条强候选等你确认`);
  if (okr > 0) parts.push(`${okr} 条可升级 OKR`);
  if (cleanup > 0) parts.push(`${cleanup} 条需要清理`);
  return `${n} 条故事线里，${parts.join('，')}`;
}

export interface IngestDay { day: string; meeting: number; document: number; discussion: number; total: number }

export function ingestTotals(rows: readonly DailyIngestRow[]): { days: IngestDay[]; total: number; peak: number } {
  const days = rows
    .map((r) => {
      const meeting = Number(r.meeting) || 0;
      const document = Number(r.document) || 0;
      const discussion = Number(r.discussion) || 0;
      return { day: r.day, meeting, document, discussion, total: meeting + document + discussion };
    })
    .sort((a, b) => a.day.localeCompare(b.day));
  return {
    days,
    total: days.reduce((s, d) => s + d.total, 0),
    peak: days.reduce((m, d) => Math.max(m, d.total), 0),
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** 数值序列 → SVG path；x 按原序号均分（空值留空隙不连线前后点之外的位置），y 按最小–最大缩放 */
export function sparkPath(values: ReadonlyArray<number | null>, w: number, h: number): string {
  const pts = values
    .map((v, i) => ({ v, i }))
    .filter((p): p is { v: number; i: number } => typeof p.v === 'number' && Number.isFinite(p.v));
  if (pts.length < 2) return '';
  const min = Math.min(...pts.map((p) => p.v));
  const max = Math.max(...pts.map((p) => p.v));
  const span = values.length - 1 || 1;
  return pts
    .map((p, k) => {
      const x = r1((p.i / span) * w);
      const y = max === min ? r1(h / 2) : r1(h - ((p.v - min) / (max - min)) * h);
      return `${k === 0 ? 'M' : 'L'}${x},${y}`;
    })
    .join(' ');
}
