// _apiAdapters.ts — 共享 API → ANALYSIS 形状适配器
// 三个 Variant（A/B/C 视图）共用：getMeetingDetail(view='A') 返回 sections-based 数据，
// 此 adapter 映射到 fixture ANALYSIS 形状供前端渲染。

import { ANALYSIS } from './_fixtures';

export function presentationText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (!value || typeof value !== 'object') return '';

  const assessment = value as {
    assessment?: unknown;
    evidence_excerpt?: unknown;
    inferred?: unknown;
  };
  return presentationText(assessment.assessment)
    || presentationText(assessment.evidence_excerpt)
    || presentationText(assessment.inferred);
}

/** API 可能返回 string[] 或 { who, text }[]，统一成 ANALYSIS 的 string[] 形态 */
export function normalizeTensionMoments(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x === 'string') { out.push(x); continue; }
    if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      // {who,text} 主形态；{turn,quote}/{by,quote} 为 mn_tensions jsonb 锚点形态；纯 {turn} 无文本可展示 → 跳过
      const excerpt = typeof o.text === 'string' ? o.text : typeof o.quote === 'string' ? o.quote : '';
      if (!excerpt.trim()) continue;
      const text = o.reported === true ? '转述：' + excerpt : excerpt;
      const who = typeof o.who === 'string' && o.who.trim() ? o.who.trim() : typeof o.by === 'string' && o.by.trim() ? o.by.trim() : '';
      const turn = typeof o.turn === 'number' ? `（#t${o.turn}）` : '';
      out.push(who ? `${who}${turn ? ` ${turn}：` : '：'}${text}` : `${turn}${turn ? '：' : ''}${text}`);
      continue;
    }
    // 其余原始类型（number 等）保留，仅对象不再 String() 出 [object Object]
    if (x != null && typeof x !== 'object') out.push(String(x));
  }
  return out;
}

/** Global axis IDs and legacy analysis IDs are fallbacks for older responses. */
export function tensionPartyIds(row: { display_between?: string[]; between_ids?: string[]; between?: string[] }): string[] {
  return [row.display_between, row.between_ids, row.between].find(Array.isArray) ?? [];
}

export function consensusSide(side: any, authors: unknown) {
  const validAuthors = Array.isArray(authors) && authors.every(ref => typeof ref === 'string' && ref.trim());
  return {
    ...side,
    stance: presentationText(side?.stance),
    reason: presentationText(side?.reason),
    by: validAuthors ? authors : [],
    invalidAttribution: authors != null && !validAuthors,
  };
}

/** The C endpoint can also return the stored analysis when the axis table has no rows. */
export function adaptAxisConsensus(item: any) {
  return {
    id: item.id as string,
    kind: item.kind as 'consensus' | 'divergence',
    text: item.text as string,
    supportedBy: (item.display_supported_by ?? item.supported_by ?? item.supportedBy ?? []) as string[],
    sides: Array.isArray(item.sides)
      ? item.sides.map((side: any) => consensusSide(side, side?.display_by ?? side?.by_ids ?? side?.by))
      : [],
  };
}

export interface ApiMeetingMeta {
  title: string | null;
  date: string | null;
  participants: Array<{ name: string; role?: string }>;
}

/**
 * 把 GET /meetings/:id/detail?view=A 的 analysis payload 映射成 fixture 形状。
 * 注意 engine 用连字符 IDs（'new-cognition'/'focus-map'/'cross-view'），
 * 兼容旧下划线形式。
 */
export function adaptApiAnalysis(data: any): typeof ANALYSIS {
  const sections: any[] = Array.isArray(data?.sections) ? data.sections : [];

  const secAny = (id: string, alt?: string) =>
    sections.find((s: any) => s?.id === id) ?? (alt ? sections.find((s: any) => s?.id === alt) : undefined);

  const minutesBody = secAny('minutes')?.body ?? {};
  // sections 形态(view A) 优先;view B/C 没 sections,共享场景下 server 把真张力塞在 data.tensions
  // (来源:mn_tensions 表),不再退回到 cognitive_biases 错配
  const tensionBody: any[] = Array.isArray(secAny('tension')?.body)
    ? secAny('tension').body
    : Array.isArray(data?.tensions) ? data.tensions : [];
  const newCogBody: any[] = Array.isArray(secAny('new-cognition', 'new_cognition')?.body)
    ? secAny('new-cognition', 'new_cognition').body : [];
  const focusBody: any[] = Array.isArray(secAny('focus-map', 'focus_map')?.body)
    ? secAny('focus-map', 'focus_map').body : [];
  const consensusBody: any[] = Array.isArray(secAny('consensus')?.body) ? secAny('consensus').body : [];
  const crossBody: any[] = Array.isArray(secAny('cross-view', 'cross_view')?.body)
    ? secAny('cross-view', 'cross_view').body : [];

  // SCQA 四要素必须四段齐全才采用，缺任一段一律置 null（前端隐藏整块）
  const rawScqa = minutesBody?.scqa;
  const scqa = (rawScqa && typeof rawScqa === 'object'
    && typeof rawScqa.situation === 'string' && rawScqa.situation.trim()
    && typeof rawScqa.complication === 'string' && rawScqa.complication.trim()
    && typeof rawScqa.question === 'string' && rawScqa.question.trim()
    && typeof rawScqa.answer === 'string' && rawScqa.answer.trim())
    ? {
        situation: String(rawScqa.situation),
        complication: String(rawScqa.complication),
        question: String(rawScqa.question),
        answer: String(rawScqa.answer),
      }
    : null;

  // metrics 5 字段都是必填数字 + verdict 枚举；缺字段时整块置 null
  const rawMetrics = minutesBody?.metrics;
  const verdict = rawMetrics?.necessityVerdict;
  const metrics = (rawMetrics && typeof rawMetrics === 'object'
    && (verdict === 'async_ok' || verdict === 'partial' || verdict === 'needed' || verdict === null))
    ? {
        topicsCount: Number(rawMetrics.topicsCount ?? 0) || 0,
        decisionsCount: Number(rawMetrics.decisionsCount ?? 0) || 0,
        openQuestionsCount: Number(rawMetrics.openQuestionsCount ?? 0) || 0,
        chronicCount: Number(rawMetrics.chronicCount ?? 0) || 0,
        necessityVerdict: verdict as 'async_ok' | 'partial' | 'needed' | null,
      }
    : null;

  return {
    summary: {
      tldr: presentationText(minutesBody?.tldr) || null,
      scqa,
      metrics,
      decision: presentationText(minutesBody?.decision),
      actionItems: Array.isArray(minutesBody?.actionItems)
        ? minutesBody.actionItems.map((item: any) => ({
            ...item,
            what: presentationText(item?.what),
            due: presentationText(item?.due),
          }))
        : [],
      risks: Array.isArray(minutesBody?.risks) ? minutesBody.risks.map(presentationText).filter(Boolean) : [],
    },
    tension: tensionBody.map((t: any) => ({
      id: t.id ?? String(Math.random()),
      between: tensionPartyIds(t),
      sourceReview: t.source_review,
      topic: presentationText(t.topic ?? t.bias_type),
      intensity: typeof t.intensity === 'number' ? t.intensity : 0.5,
      summary: presentationText(t.summary ?? t.where_excerpt),
      moments: normalizeTensionMoments(t.display_moments ?? t.moments),
    })),
    newCognition: newCogBody.map((n: any) => ({
      id: n.id ?? String(Math.random()),
      // v1 形状 who；staged knowledge 轴形状为 judgments.author_person_id / counterfactuals.rejected_by_person_id
      who: n.who ?? n.by_person_id ?? n.author_person_id ?? n.rejected_by_person_id ?? '',
      before: presentationText(n.before ?? n.prior_belief),
      after: presentationText(n.after ?? n.updated_belief),
      trigger: presentationText(n.trigger),
    })),
    focusMap: focusBody.map((f: any) => ({
      who: f.who ?? f.person_id ?? '',
      themes: Array.isArray(f.themes) ? f.themes.map(presentationText).filter(Boolean) : [],
      returnsTo: typeof f.returnsTo === 'number' ? f.returnsTo : (typeof f.returns_to === 'number' ? f.returns_to : 0),
    })),
    consensus: consensusBody.map((c: any) => ({
      id: c.id ?? String(Math.random()),
      kind: c.kind === 'divergence' ? 'divergence' as const : 'consensus' as const,
      text: presentationText(c.text),
      supportedBy: Array.isArray(c.supportedBy) ? c.supportedBy : (Array.isArray(c.supported_by) ? c.supported_by : []),
      sides: Array.isArray(c.sides) ? c.sides.map((s: any) => consensusSide(s, s?.by ?? s?.by_ids)) : [],
    })),
    crossView: crossBody.map((v: any) => ({
      id: v.id ?? String(Math.random()),
      claimBy: v.claimBy ?? v.claim_by ?? v.by_person_id ?? '',
      claim: presentationText(v.claim ?? v.text),
      responses: Array.isArray(v.responses) ? v.responses.map((response: any) => ({
        ...response,
        text: presentationText(response?.text),
      })) : [],
    })),
  } as typeof ANALYSIS;
}

/** 从 detail payload 抽 meeting metadata（title/date/participants）。 */
export function extractApiMeta(data: any): ApiMeetingMeta {
  return {
    title: data?.title ?? null,
    date: data?.date ?? null,
    participants: Array.isArray(data?.participants) ? data.participants : [],
  };
}
