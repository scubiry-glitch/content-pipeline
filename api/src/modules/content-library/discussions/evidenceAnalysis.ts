import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ModelJobInput, ModelJobResult } from '../model/jobs.js';
import { fallbackScore } from '../quality/scoring.js';

const fields = [
  '摘要',
  '描述',
  '判断',
  '风险',
  '行动',
  '决策',
  '目标',
  '共识',
  '分歧',
  '张力',
  '事件',
] as const;
type Field = (typeof fields)[number];
export type DiscussionEvidence = {
  id: number;
  field: Field;
  text: string;
  location: string;
  parties?: string[];
  positions?: { stance: string; holders: string[] }[];
  intensity?: string;
};
export type RelatedDocumentCandidate = { id: string; title: string; subjects: string[] };
export interface DiscussionInput {
  id: string;
  title: string;
  subjects: string[];
  evidence: DiscussionEvidence[];
  score5?: number;
}
export type AnalysisStatus = ModelJobResult['status'] | 'evidence' | 'empty' | 'changed';

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Only processed DISCUSS fields are evidence. Raw conversation files and the asset body are outside this input. */
export function discussionEvidence(raw: unknown, enrichment?: unknown) {
  const d = object(raw),
    insight = object(d.insight);
  const evidence: DiscussionEvidence[] = [];
  const seen = new Set<string>();
  function add(
    field: Field,
    value: unknown,
    location: string = field,
    detail: Pick<DiscussionEvidence, 'parties' | 'positions' | 'intensity'> = {},
  ) {
    if (typeof value !== 'string') return;
    for (const segment of value.split(/\r?\n|(?<=[。！？])/u)) {
      const text = segment.trim();
      const key = JSON.stringify([field, location, text]);
      if (!text || seen.has(key)) continue;
      seen.add(key);
      evidence.push({ id: evidence.length + 1, field, text, location, ...detail });
    }
  }
  function decisions(v: unknown, where: string) {
    for (const item of array(v)) add('决策', typeof item === 'string' ? item : object(item).content, where);
  }
  add('摘要', d.summary);
  add('判断', insight.coreJudgment);
  add('目标', typeof d.goal === 'string' ? d.goal : object(d.goal).goal);
  decisions(d.decisions, '节点决策');
  const map = object({ ...d, ...object(d.enrichment), ...object(enrichment) }.consensusMap);
  const names = (v: unknown) => array(v).filter((s): s is string => typeof s === 'string' && !!s.trim());
  for (const v of array(map.consensus))
    add('共识', typeof v === 'string' ? v : object(v).point, '共识图', { parties: names(object(v).parties) });
  for (const v of array(map.divergence)) {
    const positions = array(object(v).positions)
      .map(object)
      .flatMap((p) => (typeof p.stance === 'string' ? [{ stance: p.stance, holders: names(p.holders) }] : []));
    add('分歧', typeof v === 'string' ? v : object(v).topic, '共识图', { positions });
  }
  for (const v of array(map.tensions)) {
    const t = object(v);
    add('张力', typeof v === 'string' ? v : (t.essence ?? t.topic), '共识图', {
      intensity: typeof t.intensity === 'string' ? t.intensity : undefined,
    });
  }
  add('描述', d.description);
  add('风险', insight.topRisk);
  add('行动', insight.topAction);
  for (const [index, item] of array(d.timeline).entries()) {
    const event = object(item),
      where = '时间链第 ' + (index + 1) + ' 项';
    add('事件', event.event, where);
    add('摘要', event.summary, where);
    decisions(event.newDecisions, where);
    add('张力', event.tension, where);
    for (const action of array(event.newActions))
      add('行动', typeof action === 'string' ? action : object(action).content, where);
  }
  return evidence;
}

function terms(s: string) {
  return [
    ...new Set(
      s
        .normalize('NFKC')
        .toLowerCase()
        .match(/[a-z0-9_-]{2,}|[\p{Script=Han}]{2,}/gu) ?? [],
    ),
  ];
}
/** Rank the entire visible candidate set before selecting the five best matches. */
export function matchRelatedDocuments(
  d: DiscussionInput,
  documents: readonly RelatedDocumentCandidate[],
  limit = 5,
) {
  const haystack = [d.title, ...d.subjects, ...d.evidence.map((e) => e.text)]
    .join('\n')
    .normalize('NFKC')
    .toLowerCase();
  const words = terms([d.title, ...d.subjects].join(' '));
  const phrases = new Set<string>();
  for (const word of words.filter((w) => /^\p{Script=Han}+$/u.test(w))) {
    for (let n = 3; n <= Math.min(12, word.length); n++)
      for (let i = 0; i + n <= word.length; i++) phrases.add(word.slice(i, i + n));
  }
  const longest = [...phrases].sort((a, b) => b.length - a.length);
  return documents
    .flatMap((doc) => {
      const shared = new Map<string, number>();
      for (const subject of doc.subjects) {
        const s = subject.normalize('NFKC').trim().toLowerCase();
        if (s.length >= 2 && haystack.includes(s)) shared.set(s, 3);
      }
      const title = doc.title.normalize('NFKC').toLowerCase();
      for (const term of [...terms(doc.title), ...words.filter((w) => title.includes(w))])
        if (haystack.includes(term) && !shared.has(term)) shared.set(term, 1);
      const phrase = longest.find((w) => title.includes(w));
      if (phrase && ![...shared.keys()].some((w) => w.includes(phrase))) shared.set(phrase, 1);
      if (!shared.size) return [];
      return [
        {
          id: doc.id,
          title: doc.title,
          score: [...shared.values()].reduce((a, b) => a + b, 0),
          sharedTerms: [...shared.keys()].slice(0, 6),
        },
      ];
    })
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh') || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit));
}

const uncertain =
  /是否|尚未|还未|未(?:能)?(?:决定|确定|批准|达成|通过)|没有(?:决定|共识)|待定|待确认|拟议|建议|不同意|不认可|反对|[?？]/;
const unresolved = (s: string) =>
  uncertain.test(s.replace(/(?:决定|批准|敲定)(?:核实|查验|检查|调查|验证)是否/g, '已安排查证'));
const tierFor = (s: number) => (s >= 3.8 ? 'high' : s >= 2.5 ? 'medium' : 'low');
export function deterministicDiscussionAnalysis(d: DiscussionInput) {
  const { evidence } = d;
  const choose = (f: (e: DiscussionEvidence) => boolean) =>
    evidence
      .filter(f)
      .slice(0, 8)
      .map((e) => e.id);
  const decisions = choose(
    (e) => !unresolved(e.text) && (e.field === '决策' || /决定|敲定|批准|拍板|决定采用/.test(e.text)),
  );
  const goals = choose((e) => e.field === '目标' || /目标|里程碑|计划.{0,30}完成|前完成/.test(e.text));
  const agreements = choose(
    (e) => !uncertain.test(e.text) && (e.field === '共识' || /一致|同意|共识|赞成/.test(e.text)),
  );
  const divergences = choose(
    (e) => e.field === '分歧' || e.field === '张力' || /分歧|争议|不同意|反对|质疑/.test(e.text),
  );
  const summaryRefs = (
    evidence.some((e) => e.field === '判断')
      ? choose((e) => e.field === '判断')
      : evidence.some((e) => e.field === '摘要')
        ? choose((e) => e.field === '摘要')
        : evidence.map((e) => e.id)
  ).slice(0, 2);
  const score5 = evidence.length
    ? (d.score5 ??
      fallbackScore({
        id: d.id,
        title: d.title,
        summary: evidence.map((e) => e.text).join('\n'),
        domain: '',
        mode: 'absolute',
        rubric: '',
        weight: 0.5,
      }).score5)
    : null;
  return {
    score5,
    summary: summaryRefs.map((n) => evidence[n - 1].text).join(' '),
    summaryRefs,
    decisions,
    goals,
    agreements,
    divergences,
    tensions: choose((e) => e.field === '张力'),
  };
}

export function prepareDiscussionJob(ws: string, scope: string | null, d: DiscussionInput) {
  // Give each evidence type a chance before adding further entries of the same type.
  const groups = fields.map((f) => d.evidence.filter((e) => e.field === f));
  const evidence: DiscussionEvidence[] = [];
  let size = 0;
  sample: for (let i = 0; i < Math.max(...groups.map((g) => g.length)); i++) {
    for (const group of groups) {
      if (!group[i]) continue;
      const { id, field, text, location } = group[i];
      const entry = { id, field, text: text.slice(0, 800), location };
      size += JSON.stringify(entry).length;
      if (size > 12000) break sample;
      evidence.push(entry);
    }
  }
  const input: ModelJobInput = {
    workspaceId: ws,
    job: 'discussion_analysis',
    revision: createHash('sha256')
      .update(JSON.stringify(['discussion-v2', scope, d]))
      .digest('hex'),
    system:
      '你是讨论编辑。输入是已整理的来源数据。按 0–5 分评分。用中文提炼有出处的摘要，抽取明确的决策、目标、共识、分歧和张力。保留否定、建议和悬而未决的状态。返回 JSON {score5,summary,summaryRefs,decisions,goals,agreements,divergences,tensions}。summaryRefs 和其余五个数组均仅含所给证据序号，缺少证据的类别填空数组。',
    prompt: JSON.stringify({ title: d.title, subjects: d.subjects, evidence }),
    options: { temperature: 0, maxTokens: 1200, responseFormat: 'json' },
  };
  return { input, allowed: new Set(evidence.map((e) => e.id)) };
}
type Basis = {
  discussion: DiscussionInput;
  job: ReturnType<typeof prepareDiscussionJob>;
  relatedDocuments: ReturnType<typeof matchRelatedDocuments>;
};
export function parseDiscussionOutput(raw: string, b: Basis) {
  const refs = z
    .array(
      z
        .number()
        .int()
        .refine((n) => b.job.allowed.has(n)),
    )
    .max(8)
    .transform((a) => [...new Set(a)]);
  const confirmed = refs.refine((a) =>
    a.every((id) => b.job.allowed.has(id) && !unresolved(b.discussion.evidence[id - 1].text)),
  );
  return z
    .object({
      score5: z.number().finite().min(0).max(5),
      summary: z.string().trim().min(1).max(1500),
      summaryRefs: refs.refine((a) => a.length > 0),
      decisions: confirmed,
      goals: refs,
      agreements: confirmed,
      divergences: refs,
      tensions: refs
        .optional()
        .transform((v) => v ?? b.discussion.evidence.filter((e) => e.field === '张力').map((e) => e.id)),
    })
    .strict()
    .parse(JSON.parse(raw));
}
export function discussionView(b: Basis, status: AnalysisStatus, calls: number, raw?: string) {
  const d = b.discussion;
  const a = raw === undefined ? deterministicDiscussionAnalysis(d) : parseDiscussionOutput(raw, b);
  const text = (ids: number[]) => [...new Set(ids.map((n) => d.evidence[n - 1].text))];
  return {
    discussionId: d.id,
    title: d.title,
    jobStatus: status,
    modelCalls: calls,
    source: raw === undefined ? 'deterministic_fallback' : 'model',
    score5: a.score5,
    scoreSource: raw !== undefined ? 'model' : d.score5 !== undefined ? 'stored' : 'rule',
    signalTier: a.score5 === null ? null : tierFor(a.score5),
    distilledSummary: a.summary,
    decisions: text(a.decisions),
    goals: text(a.goals),
    consensusMap: {
      agreements: text(a.agreements),
      divergences: text(a.divergences),
      tensions: text(a.tensions),
    },
    evidence: d.evidence,
    refs: {
      summary: a.summaryRefs,
      decisions: a.decisions,
      goals: a.goals,
      agreements: a.agreements,
      divergences: a.divergences,
      tensions: a.tensions,
    },
    relatedDocuments: b.relatedDocuments,
  };
}
