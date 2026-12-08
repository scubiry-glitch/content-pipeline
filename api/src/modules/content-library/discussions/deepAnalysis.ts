// api/src/modules/content-library/discussions/deepAnalysis.ts
// A4.5 讨论深挖：评分、提炼、抽决策/目标、共识图、相关文档匹配（统一走 A4.1 discussion_analysis 开关与缓存）
import { runContentModelJob, type ModelJobInput, type ModelJobResult } from '../model/jobs.js';
import type { StorylineQueryClient } from '../storylines/repository.js';

export const DISCUSSION_ANALYSIS_REVISION = 'a4.5-v1';

export interface DiscussionInput {
  id: string;
  title: string;
  content: string;
  subjects?: string[];
}

export interface RelatedDocumentCandidate {
  id: string;
  title: string;
  subjects?: string[];
}

export interface RelatedDocumentMatch {
  id: string;
  title: string;
  score: number;
  sharedTerms: string[];
}

export interface DiscussionDeepAnalysisResult {
  discussionId: string;
  title: string;
  jobStatus: ModelJobResult['status'];
  modelCalls: number;
  source: 'model' | 'deterministic_fallback';
  score5: number;
  signalTier: 'high' | 'medium' | 'low';
  distilledSummary: string;
  decisions: string[];
  goals: string[];
  consensusMap: {
    agreements: string[];
    divergences: string[];
  };
  relatedDocuments: RelatedDocumentMatch[];
}

export type DiscussionJobRunner = (
  input: ModelJobInput,
  validate?: (output: string) => void,
) => Promise<ModelJobResult>;

function tokenizeTerms(text: string): string[] {
  const cleaned = text.toLowerCase();
  const latin = cleaned.match(/[a-z0-9_-]{2,}/g) ?? [];
  const cjk = cleaned.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  return [...new Set([...latin, ...cjk])];
}

export function matchRelatedDocuments(
  discussion: DiscussionInput,
  candidates: readonly RelatedDocumentCandidate[],
  limit = 5,
): RelatedDocumentMatch[] {
  const discSubjects = new Set((discussion.subjects ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean));
  const discText = `${discussion.title} ${discussion.content}`.toLowerCase();
  const discTokens = new Set(tokenizeTerms(`${discussion.title} ${(discussion.subjects ?? []).join(' ')}`));

  const matches: RelatedDocumentMatch[] = [];
  for (const doc of candidates) {
    if (doc.id === discussion.id) continue;
    let score = 0;
    const sharedTerms = new Set<string>();

    for (const s of doc.subjects ?? []) {
      const norm = s.trim().toLowerCase();
      if (!norm) continue;
      if (discSubjects.has(norm) || discText.includes(norm)) {
        score += 3;
        sharedTerms.add(s.trim());
      }
    }

    for (const tok of tokenizeTerms(doc.title)) {
      if (discTokens.has(tok) || (tok.length >= 2 && discText.includes(tok))) {
        score += 1;
        sharedTerms.add(tok);
      }
    }

    if (score > 0) {
      matches.push({
        id: doc.id,
        title: doc.title,
        score,
        sharedTerms: [...sharedTerms].slice(0, 6),
      });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh'))
    .slice(0, Math.max(1, limit));
}

export function deterministicDiscussionAnalysis(discussion: DiscussionInput): Omit<
  DiscussionDeepAnalysisResult,
  'discussionId' | 'title' | 'jobStatus' | 'modelCalls' | 'source' | 'relatedDocuments'
> {
  const lines = discussion.content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const decisions = lines.filter((l) => /决定|确定|敲定|通过|批准|采用|拍板/.test(l)).slice(0, 8);
  const goals = lines.filter((l) => /目标|里程碑|达成|交付|deadline|前完成/i.test(l)).slice(0, 8);
  const agreements = lines.filter((l) => /一致|同意|共识|认可|赞成/.test(l)).slice(0, 8);
  const divergences = lines.filter((l) => /分歧|争议|反对|待定|风险|质疑/.test(l)).slice(0, 8);

  const rawScore =
    1.5 +
    Math.min(1.2, lines.length * 0.2) +
    (decisions.length > 0 ? 0.9 : 0) +
    (goals.length > 0 ? 0.7 : 0) +
    (agreements.length + divergences.length > 0 ? 0.5 : 0);
  const score5 = Math.round(Math.min(5, Math.max(1, rawScore)) * 10) / 10;
  const signalTier: 'high' | 'medium' | 'low' = score5 >= 3.8 ? 'high' : score5 >= 2.5 ? 'medium' : 'low';

  const distilledSummary =
    lines.length > 0
      ? `${discussion.title}：共 ${lines.length} 条讨论片段，识别决策 ${decisions.length} 条、目标 ${goals.length} 条、分歧 ${divergences.length} 条。`
      : `${discussion.title}：暂无可提炼讨论正文。`;

  return {
    score5,
    signalTier,
    distilledSummary,
    decisions,
    goals,
    consensusMap: { agreements, divergences },
  };
}

function parseDiscussionJson(raw: string) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid discussion analysis JSON');
  return parsed as {
    score5?: number;
    signalTier?: 'high' | 'medium' | 'low';
    distilledSummary?: string;
    decisions?: string[];
    goals?: string[];
    consensusMap?: { agreements?: string[]; divergences?: string[] };
  };
}

export async function analyzeDiscussionDeep(
  input: {
    workspaceId: string;
    discussion: DiscussionInput;
    candidateDocuments?: readonly RelatedDocumentCandidate[];
  },
  deps: { runJob?: DiscussionJobRunner } = {},
): Promise<DiscussionDeepAnalysisResult> {
  const relatedDocuments = matchRelatedDocuments(input.discussion, input.candidateDocuments ?? [], 5);
  const fallback = deterministicDiscussionAnalysis(input.discussion);
  const runJob: DiscussionJobRunner =
    deps.runJob ?? ((jobInput, validate) => runContentModelJob(jobInput, { validate }));

  const jobResult = await runJob(
    {
      workspaceId: input.workspaceId,
      job: 'discussion_analysis',
      revision: DISCUSSION_ANALYSIS_REVISION,
      system:
        '你是讨论深挖助手。阅读讨论原文，返回严格 JSON：{score5(1-5), signalTier("high"|"medium"|"low"), distilledSummary, decisions[], goals[], consensusMap:{agreements[], divergences[]}}。',
      prompt: JSON.stringify({
        title: input.discussion.title,
        subjects: input.discussion.subjects ?? [],
        content: input.discussion.content.slice(0, 6000),
      }),
      options: { responseFormat: 'json', temperature: 0.2, maxTokens: 1000 },
    },
    (raw) => {
      parseDiscussionJson(raw);
    },
  );

  if (jobResult.status === 'generated' || jobResult.status === 'cached') {
    const parsed = parseDiscussionJson(jobResult.output);
    const score5 =
      typeof parsed.score5 === 'number' && Number.isFinite(parsed.score5)
        ? Math.round(Math.min(5, Math.max(1, parsed.score5)) * 10) / 10
        : fallback.score5;
    const signalTier =
      parsed.signalTier === 'high' || parsed.signalTier === 'medium' || parsed.signalTier === 'low'
        ? parsed.signalTier
        : fallback.signalTier;

    return {
      discussionId: input.discussion.id,
      title: input.discussion.title,
      jobStatus: jobResult.status,
      modelCalls: jobResult.calls,
      source: 'model',
      score5,
      signalTier,
      distilledSummary:
        typeof parsed.distilledSummary === 'string' && parsed.distilledSummary.trim()
          ? parsed.distilledSummary.trim()
          : fallback.distilledSummary,
      decisions: Array.isArray(parsed.decisions) ? parsed.decisions.map(String) : fallback.decisions,
      goals: Array.isArray(parsed.goals) ? parsed.goals.map(String) : fallback.goals,
      consensusMap: {
        agreements: Array.isArray(parsed.consensusMap?.agreements)
          ? parsed.consensusMap!.agreements.map(String)
          : fallback.consensusMap.agreements,
        divergences: Array.isArray(parsed.consensusMap?.divergences)
          ? parsed.consensusMap!.divergences.map(String)
          : fallback.consensusMap.divergences,
      },
      relatedDocuments,
    };
  }

  return {
    discussionId: input.discussion.id,
    title: input.discussion.title,
    jobStatus: jobResult.status,
    modelCalls: jobResult.calls,
    source: 'deterministic_fallback',
    ...fallback,
    relatedDocuments,
  };
}

export async function analyzeDiscussionByAssetId(
  db: StorylineQueryClient,
  workspaceId: string,
  assetId: string,
  deps: { runJob?: DiscussionJobRunner } = {},
): Promise<DiscussionDeepAnalysisResult | undefined> {
  const res = await db.query(
    `SELECT id, title, content,
            ARRAY(SELECT f.value FROM content_document_facets f WHERE f.workspace_id = a.workspace_id AND f.asset_id = a.id) AS subjects
     FROM assets a
     WHERE a.workspace_id = $1 AND a.id = $2`,
    [workspaceId, assetId],
  );
  if (!res.rows.length) return undefined;
  const row = res.rows[0];

  const candRes = await db.query(
    `SELECT a.id, a.title,
            ARRAY(SELECT f.value FROM content_document_facets f WHERE f.workspace_id = a.workspace_id AND f.asset_id = a.id) AS subjects
     FROM assets a
     WHERE a.workspace_id = $1 AND a.id <> $2 AND COALESCE(a.source_kind, 'document') <> 'discussion'
     ORDER BY a.updated_at DESC
     LIMIT 100`,
    [workspaceId, assetId],
  );

  return analyzeDiscussionDeep(
    {
      workspaceId,
      discussion: {
        id: String(row.id),
        title: String(row.title ?? row.id),
        content: String(row.content ?? ''),
        subjects: Array.isArray(row.subjects) ? row.subjects.map(String) : [],
      },
      candidateDocuments: candRes.rows.map((r: any) => ({
        id: String(r.id),
        title: String(r.title ?? r.id),
        subjects: Array.isArray(r.subjects) ? r.subjects.map(String) : [],
      })),
    },
    deps,
  );
}
