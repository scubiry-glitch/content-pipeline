import { isPrimaryHost } from './publicSearch.js';
import { groupNews, eventContext } from './newsEvents.js';
import { newsHits } from './newsIntake.js';
import { externalGap } from './externalReview.js';
import { mergeConcerns } from './dualTrack.js';
/** 选题流水线（对齐 vm46）：先立候选池，再逐题补搜落库，最后逐题独立评审。
 *  替代旧的一次性 compose('topics')——题目之间不再互相挤占注意力。 */
import { z } from 'zod';
import type { Run } from './store.js';
import { saveEvidence } from './store.js';
import { topicSchema, type Evidence } from './contracts.js';
import { totalHits } from './internalIndex.js';
import { cutoffInstant } from './contracts.js';
import { filterTopics, momentumByChannel, structured, type ResearchModel } from './composition.js';

export interface SearchHit {
  url: string;
  title: string;
  snippet: string;
  content?: string;
  source: string;
  publishedAt?: string;
}

export interface TopicPipelineDeps {
  ws: string;
  tx: <T>(ws: string, fn: (db: any) => Promise<T>) => Promise<T>;
  gather: (query: string, opts?: { dateRange?: 'week' | 'month' }) => Promise<SearchHit[]>;
}

export interface TopicPipelineOpts {
  model: ResearchModel;
}

const draftSchema = z.object({
  candidates: z
    .array(
      z
        .object({
          key: z.string().min(4),
          title: z.string().min(6),
          tier: z.enum(['当期高热', '加速趋势', '前瞻']),
          mechanism: z.string().min(4),
          keywords: z.array(z.string().min(2)).min(1).max(4),
          preliminaryIds: z.array(z.string()).max(12).default([]),
        })
        .strict(),
    )
    .min(1)
    .max(12),
});

const reviewSchema = z
  .object({ topic: topicSchema.optional(), rejectedReason: z.string().max(600).optional() })
  .strict();

const draftInstructions =
  'eventGroups 标注疑似同一事件的来源 ID。每组只提一个方向，优先引用首个来源，勿用转载数量推断动量。' +
  '你是选题编辑。先通读全部证据与动量，仅基于公开外部证据提出尽可能多的外部市场候选题方向（跨机制、跨层级，不要同质化），' +
  '数量下限见 material.minCandidates；凑不够就在每条候选里给出最接近的方向，不得编造。' +
  '严禁提出内部组织分工、人事归属或内部会议议题（内部关切由独立双轨通道自动产出）；internalIndex 仅作关联线索，不得将内部词条当作候选题。' +
  '已在本区 history/dismissedTopics 有处置且无新增量的方向不要列。' +
  '兼顾当期高热（截稿前 72 小时内有非 pending 权威来源）、加速趋势（近 7–30 天跨周变化）、前瞻（未来 3–12 个月变量）。' +
  '每条候选给 key（可跨期比较的机制名）、title、tier、mechanism、keywords（2-3 个独立检索词组）、' +
  'preliminaryIds（本池中支持该方向的证据 ID）。输出 {candidates:[...]}。';

const reviewInstructions =
  '你只评审这一个候选题。材料.candidate 是候选定义，材料.evidence 是与它相关的全部公开外部证据（含针对它的补搜结果）。' +
  '本环节是纯外部观察评审，材料刻意不含工作区内部资料（内部关切由独立双轨通道后续合并），因此 N=0、localHits=0 或公开新闻未披露本行内部未公开数据属正常现象，' +
  '不得以此拒绝对标价值明确、能落到本行可执行验证动作的行业或同业议题。可根据实际证据在当期高热、加速趋势、前瞻之间调整最终 tier。' +
  topicFormatSingle() +
  '输出 {topic:{...}} 或 {rejectedReason:"..."}：能成题就给完整 topic（gates T1-T8、scores、density、counterClaim、lossIfWrong 齐全，' +
  'evidenceIds 只能引用材料.evidence 里的 ID）；证据不足、机制不在本区范围、或与 history/dismissedTopics 冲突且无增量，就给 rejectedReason 说清死因。' +
  '当期高热必须引用截稿前72小时内非pending的原始来源，incremental说明为何今天关注。' +
  '待核验材料仅作补充线索。趋势每个观测点、前瞻的先行信号均须引用截稿前非pending的公开来源。' +
  '仅加速趋势填写 trend:{metric,points:[{day,excerpt,evidenceId}]}。同指标从基线到最新至少两点，间隔7–30天，按日递增，排除转载。' +
  'day 优先使用对应证据的 publishedDay（报期时区 YYYY-MM-DD），若取原文更早日期须在 excerpt 中包含该日期原文（如 11月25日 或 2026-11-25）；excerpt 逐字摘自 quote（最多160字），包含对应观测，evidenceId 须同时列在 evidenceIds。' +
  '仅前瞻填写 forecast:{months,signal,disproof,reviewOn}，分别为3至12的整数月数、先行信号、反证条件、晚于报期且不超过报期顺延 months 个月同日的复查日 YYYY-MM-DD（如报期 2026-12-11、months=3 上限为 2027-03-11，不得填 2027-03-31）。' +
  '续记或翻案必须引用观察时间晚于原处置时点的证据，并在 incremental 写明原缺口与新增事实。';

function localDay(iso: string, timezone: string): string | undefined {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return undefined;
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/** 为模型提供报期时区下的 publishedDay 视图，绝不修改或落库原始 evidence。 */
function presentEvidence(evidence: Evidence[], timezone: string) {
  return evidence.map((e) => {
    const publishedDay = localDay(e.observedAt, timezone);
    return publishedDay ? { ...e, publishedDay } : { ...e };
  });
}

function topicFormatSingle() {
  return (
    'topic 字段结构与整期单题一致：{key,title,tier,mechanism,responsible,action,evidenceIds,incremental,gates,scores,density,counterClaim,lossIfWrong}。' +
    'gates 按 T1-T8 键入 {status:"pass|conditional|fail|unknown",reason}，完整八项。' +
    'scores（density/momentum/importance/actionability 各 0-10 整数，weighted = (density + momentum + 2*importance + actionability) / 5 保留一位小数）。' +
    'density（N=引用的内部证据数，S=不同外部原始源数，L=history 中关联选题数，R=近 30 天同机制出现次数）。' +
    'internalIndex 和 localHits 仅是检索线索。N 按引用中无 sourceId 的证据 ID 去重，S 仅计非 pending 外部原始链接去重。' +
    '本题 localHits 为 0 时核对引文并在 T8 说明是否为新机制，缺失时为查询未完成。动量 momentum.byChannel 是近三日各渠道逐日命中数，两日连发的权威报道动量应打 7 分以上。'
  );
}

/** 逐候选补搜：用候选 keywords 检索，新证据落库（幂等）并并入 r.input.evidence。 */
async function deepen(
  r: Run,
  c: { key: string; tier: '当期高热' | '加速趋势' | '前瞻'; keywords: string[] },
  deps: TopicPipelineDeps,
) {
  const query = c.keywords.join(' ');
  const hits = await deps.gather(query, { dateRange: c.tier === '加速趋势' ? 'month' : 'week' });
  const fresh: Evidence[] = [];
  for (const hit of newsHits(hits, r.input.cutoff, c.tier === '加速趋势' ? 30 : 7)) {
    try {
      const at = hit.publishedAt ? new Date(hit.publishedAt) : null;
      if (!at || !Number.isFinite(at.getTime()) || at.getTime() > Date.parse(r.input.cutoff)) continue;
      const title = (hit.title ?? '').trim().slice(0, 4000);
      const content = (hit.content || hit.snippet || '').trim();
      if (!title || !content || !/^https?:\/\//.test(hit.url)) continue;
      const host = new URL(hit.url).hostname;
      const direct = Boolean(hit.content) && isPrimaryHost(host, r.input.config.primaryDomains ?? []);
      const entry = {
        title,
        quote: content.slice(0, 4000),
        locator: hit.content ? '候选深挖 · 检索返回正文' : '候选深挖 · 检索摘要',
        figure: '',
        basis: '',
        verification: direct ? ('single' as const) : ('pending' as const),
        confidentiality: 'public' as const,
        channel: '候选深挖 · ' + c.key,
        origin: hit.url,
        observedAt: at.toISOString(),
      };
      const q = (await deps.tx(deps.ws, async (db) => {
        const saved = await saveEvidence(db, deps.ws, {
          publication: {
            url: hit.url,
            publisher: (hit.source || host).trim() || host,
            publishedAt: at.toISOString(),
            content: content.slice(0, 200000),
          },
          entry,
        });
        const row = await db.query(
          'SELECT source_id AS "sourceId", digest FROM research_evidence WHERE workspace_id=$1 AND id=$2',
          [deps.ws, saved],
        );
        return { id: saved as string, sourceId: (row.rows[0]?.sourceId ?? null) as string | null, digest: (row.rows[0]?.digest ?? '') as string };
      })) as { id: string; sourceId: string | null; digest: string };
      if (!q.sourceId) continue;
      const existing = r.input.evidence?.find((e) => e.id === q.id && e.sourceId && e.confidentiality === 'public');
      if (existing) {
        fresh.push(existing);
        continue;
      }
      const evidence: Evidence = {
        ...entry,
        id: q.id,
        sourceId: q.sourceId,
        digest: q.digest,
        sourceUrl: hit.url,
        publisher: (hit.source || host).trim() || host,
      };
      r.input.evidence = [...(r.input.evidence ?? []), evidence];
      fresh.push(evidence);
    } catch (e) {
      if ((e as { statusCode?: number })?.statusCode === 409) throw e;
    }
  }
  return fresh;
}

function reviewContext(r: Run, c: (z.infer<typeof draftSchema>['candidates'])[number], initial: Evidence[], fresh: Evidence[], hits: number | undefined) {
  const rel = new Set(c.preliminaryIds);
  const kw = c.keywords.map((k) => k.toLowerCase());
  const relevant = initial.filter(
    (e) => rel.has(e.id) || kw.some((k) => e.title.toLowerCase().includes(k) || (e.quote ?? '').toLowerCase().includes(k)),
  );
  // 只在本题的公开材料内优先采用同址正文，不改原快照或其他候选的引用。
  const pool = [...new Map([...relevant, ...fresh].map(e => [e.id, e])).values()];
  const originals = new Set(pool.filter(e => e.verification !== 'pending' && e.sourceUrl).map(e => e.sourceUrl));
  const evidence = pool.filter(e => e.verification !== 'pending' || !e.sourceUrl || !originals.has(e.sourceUrl));
  return {
    date: r.issue_date,
    scope: r.input.config.scope,
    rules: r.input.config.rules,
    timezone: r.input.config.timezone,
    candidate: { ...c, preliminaryIds:c.preliminaryIds.filter(id=>evidence.some(e=>e.id===id)) },
    evidence: presentEvidence(evidence, r.input.config.timezone),
    eventGroups: eventContext(evidence),
    history: r.input.history?.filter(h=>!h.key.startsWith('internal-')),
    dismissedTopics: r.input.dismissedTopics ?? [],
    internalIndex: r.input.internalIndex ?? [],
    localHits: hits === undefined ? {} : { [c.key]: hits },
    momentum: momentumByChannel(groupNews(evidence).map(g=>g[0]), r.input.config.timezone, r.issue_date),
    minHotSources: r.input.config.minHotSources,
    requireInternalForHot: r.input.config.requireInternalForHot,
    minTopicWeight: r.input.config.minTopicWeight,
  };
}

function candidateTopicError(
  r: Run,
  t: z.infer<typeof topicSchema>,
  ctxEvidence: Evidence[],
): { reason: string; repairable: boolean } | null {
  if (t.concern || !['当期高热', '加速趋势', '前瞻'].includes(t.tier) || t.key.startsWith('internal-')) {
    return { reason: '外部候选不得声明内部议题', repairable: false };
  }
  if (t.evidenceIds.some((id) => !ctxEvidence.some((e) => e.id === id))) {
    return { reason: '引用了本候选材料之外的证据', repairable: false };
  }
  const gap = externalGap(r, t, ctxEvidence);
  return gap ? { reason: gap, repairable: true } : null;
}

/** 立候选 → 逐题补搜 → 逐题评审 → filterTopics 硬闸（T1-T8/去重/重开/INDEX 复核/funnel 照旧）。 */
export async function runTopicPipeline(r: Run, deps: TopicPipelineDeps & TopicPipelineOpts) {
  const discover = r.input.config.internalDiscovery !== false;
  const hasConcerns = discover && !!r.input.concerns?.length;
  const ev = (r.input.evidence ?? []).filter(e => e.sourceId && e.confidentiality === 'public');
  if (!ev.length && !hasConcerns) throw Object.assign(new Error('本期证据为空，补证后重试'), { status: 422 });
  const candidateGaps: string[] = [];
  const draft = !ev.length ? { candidates: [] } : await structured(deps.model, draftSchema, 'planning', draftInstructions, {
    date: r.issue_date,
    scope: r.input.config.scope,
    rules: r.input.config.rules,
    evidence: presentEvidence(ev, r.input.config.timezone),
    eventGroups: eventContext(ev),
    history: r.input.history?.filter(h=>!h.key.startsWith('internal-')),
    dismissedTopics: r.input.dismissedTopics ?? [],
    momentum: momentumByChannel(groupNews(ev).map(g=>g[0]), r.input.config.timezone, r.issue_date),
    internalIndex: r.input.internalIndex ?? [],
    minCandidates: r.input.config.topicCandidates ?? 4,
  }).catch(error => {
    if (!hasConcerns) throw error;
    candidateGaps.push('外部选题生成失败，仅展示内部关切');
    return { candidates:[] };
  });
  const candidates = draft.candidates.filter((c) => !c.key.startsWith('internal-'));
  const minCandidates = r.input.config.topicCandidates ?? 4;
  if (candidates.length < minCandidates)
    candidateGaps.push('候选 ' + candidates.length + ' 个低于下限 ' + minCandidates + '，可能错过可成题方向');
  const topics: unknown[] = [];
  const rejected: { title: string; reason: string }[] = [];
  const cutoff = cutoffInstant(r.issue_date, r.input.config.cutoff, r.input.config.timezone);
  for (const c of candidates) {
    let fresh: Evidence[] = [];
    try {
      fresh = await deepen(r, c, deps);
    } catch (e) {
      if ((e as { statusCode?: number })?.statusCode === 409) throw e;
      candidateGaps.push(c.key + ' · 深挖检索未完成');
    }
    // 同一份命中快照用于评审和报告，查询不完整时保留未知状态。
    const terms = new Set([c.key, c.mechanism, ...c.keywords].map(t => t.toLowerCase()));
    let hits: number | undefined = 0;
    for (const term of terms) {
      try {
        const n = await deps.tx(deps.ws, db => totalHits(db, deps.ws, term, cutoff));
        hits = Math.max(hits, n);
      } catch {
        hits = undefined;
        candidateGaps.push(c.key + ' · 索引查询未完成');
        break;
      }
    }
    const ctx = reviewContext(r, c, ev, fresh, hits);
    let verdict = await structured(deps.model, reviewSchema, 'planning', reviewInstructions, ctx)
      .catch(() => ({ topic: undefined, rejectedReason: '外部评审未完成' }));
    let t = verdict.topic;
    let err = t ? candidateTopicError(r, t, ctx.evidence as Evidence[]) : null;
    if (t && err?.repairable) {
      const repaired = await structured(
        deps.model,
        reviewSchema,
        'planning',
        reviewInstructions +
          ' 上次生成的 topic 未通过硬校验，请仅根据既有材料修正对应字段或切换为证据充分的外部层级；若确实不满足任何外部层级条件，请返回 {rejectedReason}。',
        { ...ctx, previousTopic: t, validationGap: err.reason },
      ).catch(() => ({ topic: undefined, rejectedReason: err!.reason }));
      verdict = repaired;
      t = repaired.topic;
      err = t ? candidateTopicError(r, t, ctx.evidence as Evidence[]) : null;
    }
    if (!t) {
      rejected.push({ title: c.title, reason: verdict.rejectedReason ?? '评审未给成题理由' });
    } else if (err) {
      rejected.push({ title: c.title, reason: err.reason });
    } else {
      topics.push({ ...t, indexHits: hits });
    }
  }
  if (candidates.length && !hasConcerns &&
      rejected.every(x=>x.reason==='外部评审未完成') && rejected.length===candidates.length)
    throw new Error('外部候选全部评审失败');
  const out = filterTopics(r, { topics, rejected: [...rejected] }) as Record<string, any>;
  out.candidateGaps = candidateGaps;
  return discover ? mergeConcerns(r, out) : out;
}
