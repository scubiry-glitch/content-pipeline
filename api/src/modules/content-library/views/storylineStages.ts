// views/storylineStages.ts — 线内时间推进的阶段命名与总结（因果 A 叙事层 + 模型命名）
//
// 两层，遵循 ADR-006 的确定性优先原则：
// 1. narrateSteps（零成本、纯函数）：每个阶段取首要成员的标题命名（提问 → 文档 → 讨论），
//    总结 = 成员构成 + 到下一阶段的间隔天数；末阶段标记收官；未标注时间的证据在末阶段提示。
// 2. prepareStorylineStages（走 A4.1 模型任务基建）：把阶段草稿与成员标题交给模型，
//    让它给出更凝练的阶段名与总结；按输入哈希缓存、日限额，模型输出必须覆盖全部阶段，
//    否则整个校验失败（不落缓存），前端退回确定性草稿。
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { sourceKey } from '../storylines/aggregation.js';
import { inferLineCausality } from '../storylines/causality.js';
import type { ModelJobInput } from '../model/jobs.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { isSignalType, SIGNAL_TYPE_LABEL, type SignalType } from '../storylines/signals.js';
import type { KnowledgeLine, KnowledgeProjection, SourceKind } from './projection.js';

export const STAGE_NARRATIVE_REVISION = 'stages-v1';

const DAY = 86_400_000;

const KIND_META: Record<string, { label: string; unit: string; rank: number }> = {
  meeting_question: { label: '提问', unit: '个', rank: 0 },
  document: { label: '文档', unit: '份', rank: 1 },
  discussion: { label: '讨论', unit: '条', rank: 2 },
  meeting_signal: { label: '会议信号', unit: '条', rank: 3 },
};
const SIGNAL_UNIT: Record<SignalType, string> = {
  decision: '项',
  assumption: '条',
  tension: '处',
  judgment: '条',
  commitment: '项',
  counterfactual: '条',
};

export interface StageMemberRef {
  kind: string;
  title: string;
  /** 会议信号的子类型；其他成员类型没有 */
  signalType?: string | null;
}

/** 会议信号按子类型命名（决议 / 承诺…），其余成员类型按固定元数据。 */
function metaOf(m: StageMemberRef) {
  if (m.kind === 'meeting_signal' && isSignalType(m.signalType)) {
    return { label: SIGNAL_TYPE_LABEL[m.signalType], unit: SIGNAL_UNIT[m.signalType], rank: 3 };
  }
  return KIND_META[m.kind];
}

export interface StageNarrative {
  name: string;
  summary: string;
}

function truncate(text: string, max: number) {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join('') + '…' : text;
}

function composition(members: StageMemberRef[]): string {
  const counts = new Map<number, { label: string; unit: string; count: number }>();
  for (const m of members) {
    const meta = metaOf(m);
    if (!meta) continue;
    const row = counts.get(meta.rank) ?? { ...meta, count: 0 };
    row.count++;
    counts.set(meta.rank, row);
  }
  const parts = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, row]) => `${row.count} ${row.unit}${row.label}`);
  return parts.join('、');
}

function gapProgression(fromAt: string, toAt: string | undefined): string {
  if (!toAt) return '本线最后一阶段';
  const from = Date.parse(fromAt);
  const to = Date.parse(toAt);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return '本线最后一阶段';
  const days = Math.round((to - from) / DAY);
  return days >= 1 ? `隔 ${days} 天进入下一阶段` : '同日进入下一阶段';
}

/** 确定性阶段叙事：name 取首要成员标题，summary = 构成 + 节奏（纯函数，顺序无关）。 */
export function narrateSteps(
  steps: Array<{ at: string; eventIds: string[] }>,
  undatedCount: number,
  resolve: (eventKey: string) => StageMemberRef | undefined,
): StageNarrative[] {
  return steps.map((step, i) => {
    const members = step.eventIds
      .map(resolve)
      .filter((m): m is StageMemberRef => Boolean(m));
    const ranked = members
      .map((m) => ({ m, rank: metaOf(m)?.rank ?? 9 }))
      .sort((a, b) => a.rank - b.rank || a.m.title.localeCompare(b.m.title));
    const compositionText = composition(members) || '空阶段';
    const primary = ranked[0]?.m;
    const name = primary?.title?.trim()
      ? truncate(primary.title.trim(), 24)
      : ranked.map((x) => metaOf(x.m)?.label ?? x.m.kind).join(' + ') || '空阶段';
    const progression = gapProgression(step.at, steps[i + 1]?.at);
    const tail = i + 1 === steps.length && undatedCount > 0
      ? `；另有 ${undatedCount} 份证据未标注时间，未纳入推进`
      : '';
    return { name, summary: `${compositionText}；${progression}${tail}` };
  });
}

export interface StageStep extends StageNarrative {
  at: string;
  eventIds: string[];
}

export interface PreparedStorylineStages {
  lineKey: string;
  label: string;
  steps: StageStep[];
  undatedCount: number;
  input: ModelJobInput;
  meta: ReturnType<KnowledgeProjection['meta']>;
}

function stageJobInput(
  ws: string,
  scope: string | null,
  filter: SourceKind | undefined,
  line: KnowledgeLine,
  members: Array<{ key: string; title: string }>,
  steps: StageStep[],
): ModelJobInput {
  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        STAGE_NARRATIVE_REVISION,
        scope,
        filter,
        line.key,
        line.label,
        members.map((m) => [m.key, m.title]),
        steps.map((s) => [s.at, s.eventIds, s.name]),
      ]),
    )
    .digest('hex');
  return {
    workspaceId: ws,
    job: 'summary',
    // 复用 A4.2 综述的 summary 任务配额与缓存表，无需新增迁移；输入哈希已含完整 prompt，互不冲突。
    revision,
    system:
      '你是故事线编辑。给定一条故事线按时间切分的阶段（每阶段若干成员：会议提问/文档/讨论及其标题）和确定性草稿，为每个阶段重新命名并写一句总结。名字不超过 14 字，具体、能区分不同阶段，不必照抄草稿；总结不超过 60 字，概括该阶段发生了什么、以及它如何推动下一阶段。只能依据给定成员标题，不得编造。只输出 JSON：{"stages":[{"index":1,"name":"阶段名","summary":"一句总结"}]}，index 从 1 开始、必须覆盖每个阶段且不重复。',
    prompt: JSON.stringify({
      line: line.label,
      steps: steps.map((s, i) => ({
        index: i + 1,
        at: s.at.slice(0, 10),
        members: s.eventIds.map((k) => {
          const m = members.find((x) => x.key === k);
          return m ? { title: m.title.slice(0, 120) } : { title: k };
        }),
        draft: { name: s.name, summary: s.summary },
      })),
    }),
    options: { temperature: 0, maxTokens: 800, responseFormat: 'json' },
  };
}

export async function prepareStorylineStages(
  _db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  filter: SourceKind | undefined,
  p: KnowledgeProjection,
  line: KnowledgeLine,
): Promise<PreparedStorylineStages> {
  const members = line.members.map((m) => p.nodeByKey.get(sourceKey(m))!);
  const causality = inferLineCausality(
    members.map((n) => ({
      id: sourceKey(n),
      sourceId: n.id,
      role: n.kind === 'meeting_question' ? 'question' : 'evidence',
      at: n.at && Number.isFinite(Date.parse(n.at)) ? new Date(Date.parse(n.at)).toISOString() : null,
    })),
    undefined, true,
  );
  const byKey = new Map(members.map((n) => [sourceKey(n), { kind: n.kind, title: n.title, signalType: n.signalType }]));
  const drafts = narrateSteps(causality.steps, causality.undated.length, (k) => byKey.get(k));
  const steps: StageStep[] = causality.steps.map((s, i) => ({ ...s, ...drafts[i] }));
  const input = stageJobInput(
    ws,
    scope,
    filter,
    line,
    members.map((n) => ({ key: sourceKey(n), title: n.title })),
    steps,
  );
  return { lineKey: line.key, label: line.label, steps, undatedCount: causality.undated.length, input, meta: p.meta(line.members) };
}

/** 严格解析：阶段必须 1..N 全覆盖且不重复；任一不合格整体验证失败（不写缓存）。 */
export function parseStageNarratives(raw: string, stepCount: number) {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const stage = z
    .object({
      index: z.number().int().min(1).max(stepCount),
      name: z.string().trim().min(1).max(24),
      summary: z.string().trim().min(1).max(120),
    })
    .strict();
  const parsed = z
    .object({ stages: z.array(stage).length(stepCount) })
    .strict()
    .parse(JSON.parse(text));
  const byIndex = new Map(parsed.stages.map((s) => [s.index, s]));
  const missing = [...Array(stepCount).keys()].some((i) => !byIndex.has(i + 1));
  if (missing || byIndex.size !== stepCount) throw new Error('模型未覆盖全部阶段');
  return byIndex;
}

export function stagesView(
  p: PreparedStorylineStages,
  status: string,
  raw?: string,
) {
  const narratives = raw === undefined ? null : parseStageNarratives(raw, p.steps.length);
  return {
    data: {
      lineKey: p.lineKey,
      label: p.label,
      status,
      steps: p.steps.map((s, i) => {
        const m = narratives?.get(i + 1);
        return m ? { ...s, name: m.name, summary: m.summary, model: true } : { ...s, model: false };
      }),
    },
    meta: p.meta,
  };
}
