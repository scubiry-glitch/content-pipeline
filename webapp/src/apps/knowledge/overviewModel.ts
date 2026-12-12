// webapp/src/apps/knowledge/overviewModel.ts
// 知识总览（/kb）的汇总数据、诊断和趋势。
import { DIAGNOSTIC_LIST, type DiagnosticFlag, type KnowledgeGraphData } from './graphModel';
import type { DailyIngestRow } from './KnowledgeOpsViews';

/** 需要人处理的诊断类：强候选 / 可升级 OKR（等你确认），脏归属 / 疑似分裂（等你清理） */
const ATTENTION: ReadonlySet<DiagnosticFlag> = new Set(['dirty', 'split_review', 'anchor_candidate', 'okr_candidate']);

export interface KnowledgeOverview extends Pick<KnowledgeGraphData, 'diagnostics' | 'reviewCount'> {
  lineCount: number;
  highlights: Array<{
    key: string;
    label: string;
    flags: DiagnosticFlag[];
    score5: number;
    memberCount: number;
    subjectNames: string[];
  }>;
  subjects: Array<{ id: string; name: string; high: number; mid: number; low: number; total: number }>;
}

export interface DiagnosticTile { key: DiagnosticFlag; label: string; description: string; tone: string; count: number; attention: boolean }

export function diagnosticTiles(graph: Pick<KnowledgeOverview, 'diagnostics'>): DiagnosticTile[] {
  return DIAGNOSTIC_LIST.map((d) => {
    const count = graph.diagnostics?.[d.key] ?? 0;
    return { key: d.key, label: d.label, description: d.description, tone: d.tone, count, attention: ATTENTION.has(d.key) && count > 0 };
  });
}

export function overviewHeadline(graph: Pick<KnowledgeOverview, 'diagnostics' | 'lineCount'> | null): string {
  if (!graph || graph.lineCount === 0) return '知识库还没有可展示的故事线';
  const { active = 0, archived = 0 } = graph.diagnostics ?? {};
  return `${graph.lineCount} 条故事线 · ${active} 条活跃${archived ? ` · ${archived} 条已归档` : ''}`;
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
