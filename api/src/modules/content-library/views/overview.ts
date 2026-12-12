import { qcTimeZone } from '../../../config/qualityCheck.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { summarizeQcHistory } from '../qc/goldStandards.js';
import { sourceKey } from '../storylines/aggregation.js';
import { readDiagnosedAggregation } from '../storylines/diagnosticRepository.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { readSourceDetails } from './projection.js';

type SubjectRow = { id: string; name: string; high: number; mid: number; low: number; total: number };

/** 与图谱使用同一诊断口径，无需展开节点、目录、编辑权限和成员关系。 */
export async function readKnowledgeOverview(db: StorylineQueryClient, ws: string) {
  const { inputs, view, catalog, diagnostics } = await readDiagnosedAggregation(db, ws, null);
  const details = await readSourceDetails(db, ws, inputs.candidates, 'meta');
  const sourceKeys = new Set(inputs.candidates.map(sourceKey));
  const meta = buildViewMeta(Array.from(sourceKeys, key => details.get(key) ?? {}));
  const names = new Map(catalog.subjects.map(s => [s.id, s.name]));
  const rows = new Map<string, SubjectRow>();
  const byKey = new Map(diagnostics.lines.map(d => [d.key, d]));
  const highlights = view.lines.flatMap(line => {
    const { flags, status, signal } = byKey.get(line.key)!;
    const ids = line.subjects.filter(id => names.has(id));
    // 分布统计所有故事线，包括归档。多主体的线在每个主体下计一次。
    for (const id of ids.length ? ids : ['__none']) {
      const row = rows.get(id) ?? { id, name: names.get(id) ?? '未归属主体', high: 0, mid: 0, low: 0, total: 0 };
      row[signal.tier]++;
      row.total++;
      rows.set(id, row);
    }
    if (status === 'archived' || flags.includes('archived')) return [];
    return [{
      key: line.key, label: line.label, flags, score5: signal.score5,
      memberCount: line.members.length, subjectNames: ids.map(id => names.get(id)!),
    }];
  }).sort((a, b) => b.score5 - a.score5 || b.memberCount - a.memberCount || a.label.localeCompare(b.label)).slice(0, 3);
  const none = rows.get('__none');
  rows.delete('__none');
  const subjects = [...rows.values()]
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .slice(0, none ? 5 : 6);
  if (none) subjects.push(none);
  return {
    data: {
      lineCount: view.lines.length, highlights, subjects, diagnostics: diagnostics.counts,
      reviewCount: new Set(view.review.map(sourceKey)).size,
    },
    meta,
  };
}

/** 与质检历史同一日历窗口。最新一次无分数也要保留其状态，不用较早的分数代替。 */
export async function readQcSnapshot(db: StorylineQueryClient, ws: string) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT day, overall, status, computed_at FROM content_qc_daily
       WHERE workspace_id=$1 AND day BETWEEN (now() AT TIME ZONE $2)::date - 29 AND (now() AT TIME ZONE $2)::date
     )
     SELECT day::text, overall, status, computed_at AS updated_at FROM recent
     WHERE overall IS NOT NULL OR day=(SELECT MAX(day) FROM recent)
     ORDER BY day DESC LIMIT 2`,
    [ws, qcTimeZone()],
  );
  const last = summarizeQcHistory(rows).series.at(-1);
  const latest = last ? { day: last.day, status: last.status, overall: last.overall } : null;
  return { data: { latest, deltaOverall: last?.delta ?? null }, meta: buildViewMeta(rows) };
}
