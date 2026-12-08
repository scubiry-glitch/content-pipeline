// api/src/modules/content-library/storylines/infographic.ts
// A4.6 一键信息图：强制先过 kernel/egress 外发门禁（商密未经人工二次确认 0 模型调用、0 外发、审计落库），
// 放行后统一走 A4.1 runContentModelJob({ job: 'infographic' })，关闭或失败时确定性 SVG 卡片兜底。
import {
  enforceEgressGate,
  type EgressCheckResult,
  type EgressDbLike,
} from '../../../kernel/egress/index.js';
import { runContentModelJob, type ModelJobInput, type ModelJobResult } from '../model/jobs.js';
import type { StorylineQueryClient } from './repository.js';
import { loadKnowledgeProjection } from '../views/projection.js';

export const INFOGRAPHIC_REVISION = 'a4.6-v1';

export interface InfographicMemberInput {
  id: string;
  title: string;
  at: string | null;
  confidentiality?: string | null;
}

export interface GenerateInfographicInput {
  workspaceId: string;
  lineKey: string;
  label: string;
  status: string;
  signalScore5: number;
  members: readonly InfographicMemberInput[];
  actorId?: string | null;
  humanConfirmed?: boolean;
  confirmedBy?: string | null;
  confirmationReason?: string | null;
}

export interface InfographicGenerationResult {
  lineKey: string;
  label: string;
  gate: EgressCheckResult;
  jobStatus: ModelJobResult['status'];
  modelCalls: number;
  source: 'model' | 'deterministic_fallback';
  headline: string;
  highlights: string[];
  svg: string;
}

export type InfographicJobRunner = (
  input: ModelJobInput,
  validate?: (output: string) => void,
) => Promise<ModelJobResult>;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildDeterministicInfographicSvg(params: {
  label: string;
  headline: string;
  status: string;
  signalScore5: number;
  memberCount: number;
  highlights: readonly string[];
}): string {
  const rows = params.highlights.slice(0, 5);
  const height = 170 + rows.length * 32;
  const itemsXml = rows
    .map(
      (h, idx) =>
        `<text x="36" y="${152 + idx * 32}" font-size="13" fill="#e2e8f0">• ${escapeXml(h.slice(0, 64))}</text>`,
    )
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="${height}" viewBox="0 0 760 ${height}">
  <rect width="760" height="${height}" rx="14" fill="#0f172a" />
  <rect x="16" y="16" width="728" height="${height - 32}" rx="10" fill="#1e293b" stroke="#d9b88e" stroke-opacity="0.35" />
  <text x="36" y="54" font-size="20" font-weight="700" fill="#f8fafc">${escapeXml(params.label.slice(0, 48))}</text>
  <text x="36" y="82" font-size="13" fill="#cbd5e1">${escapeXml(params.headline.slice(0, 76))}</text>
  <text x="36" y="112" font-size="12" fill="#d9b88e">状态：${escapeXml(params.status)}  ·  信号分：${params.signalScore5.toFixed(1)} / 5  ·  成员证据：${params.memberCount}</text>
  <line x1="36" y1="126" x2="724" y2="126" stroke="#334155" />
  ${itemsXml}
</svg>`;
}

function parseInfographicJson(raw: string): { headline?: string; highlights?: string[] } {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('Invalid infographic JSON');
  return parsed;
}

export async function generateStorylineInfographic(
  db: EgressDbLike,
  input: GenerateInfographicInput,
  deps: { runJob?: InfographicJobRunner } = {},
): Promise<InfographicGenerationResult> {
  const { gate, result } = await enforceEgressGate(
    db,
    {
      workspaceId: input.workspaceId,
      channel: 'webhook',
      destination: `infographic:${input.lineKey}`,
      items: input.members.map((m) => ({
        id: m.id,
        confidentiality: m.confidentiality ?? 'internal',
        label: m.title,
      })),
      payloadSummary: `infographic:${input.lineKey}:${input.label}:${input.members.length}`,
      actorId: input.actorId ?? null,
      humanConfirmed: Boolean(input.humanConfirmed),
      confirmedBy: input.confirmedBy ?? null,
      confirmationReason: input.confirmationReason ?? null,
    },
    async () => {
      const runJob: InfographicJobRunner =
        deps.runJob ?? ((jobInput, validate) => runContentModelJob(jobInput, { validate }));

      const fallbackHeadline = `基于 ${input.members.length} 份证据汇总的故事线概览卡片`;
      const fallbackHighlights = input.members
        .slice(0, 5)
        .map((m) => `${m.at ? `[${m.at.slice(0, 10)}] ` : ''}${m.title}`);

      const jobResult = await runJob(
        {
          workspaceId: input.workspaceId,
          job: 'infographic',
          revision: INFOGRAPHIC_REVISION,
          system:
            '你是信息图文案提炼助手。基于故事线与成员标题，输出严格 JSON：{headline, highlights[]}，最多 5 条要点。',
          prompt: JSON.stringify({
            lineKey: input.lineKey,
            label: input.label,
            status: input.status,
            signalScore5: input.signalScore5,
            members: input.members.slice(0, 15).map((m) => ({ title: m.title, at: m.at })),
          }),
          options: { responseFormat: 'json', temperature: 0.3, maxTokens: 600 },
        },
        (raw) => {
          parseInfographicJson(raw);
        },
      );

      let source: InfographicGenerationResult['source'] = 'deterministic_fallback';
      let headline = fallbackHeadline;
      let highlights = fallbackHighlights;

      if (jobResult.status === 'generated' || jobResult.status === 'cached') {
        const parsed = parseInfographicJson(jobResult.output);
        source = 'model';
        if (typeof parsed.headline === 'string' && parsed.headline.trim()) {
          headline = parsed.headline.trim();
        }
        if (Array.isArray(parsed.highlights) && parsed.highlights.length > 0) {
          highlights = parsed.highlights.map(String).filter(Boolean).slice(0, 5);
        }
      }

      const svg = buildDeterministicInfographicSvg({
        label: input.label,
        headline,
        status: input.status,
        signalScore5: input.signalScore5,
        memberCount: input.members.length,
        highlights,
      });

      return {
        jobStatus: jobResult.status,
        modelCalls: jobResult.calls,
        source,
        headline,
        highlights,
        svg,
      };
    },
  );

  return {
    lineKey: input.lineKey,
    label: input.label,
    gate,
    ...result,
  };
}

export async function generateStorylineInfographicByKey(
  db: StorylineQueryClient & EgressDbLike,
  workspaceId: string,
  lineKey: string,
  opts: {
    scopeId?: string | null;
    actorId?: string | null;
    humanConfirmed?: boolean;
    confirmedBy?: string | null;
    confirmationReason?: string | null;
    runJob?: InfographicJobRunner;
  } = {},
): Promise<InfographicGenerationResult | undefined> {
  const projection = await loadKnowledgeProjection(db, workspaceId, opts.scopeId ?? null);
  const line = projection.lines.find((l) => l.key === lineKey);
  if (!line) return undefined;

  const nodeById = new Map(projection.nodes.map((n) => [`${n.kind}:${n.id}`, n]));
  const members: InfographicMemberInput[] = line.members.map((m) => {
    const node = nodeById.get(`${m.kind}:${m.id}`);
    return {
      id: m.id,
      title: m.title,
      at: m.at ?? null,
      confidentiality: node?.confidentiality ?? 'internal',
    };
  });

  return generateStorylineInfographic(
    db,
    {
      workspaceId,
      lineKey: line.key,
      label: line.label,
      status: line.status,
      signalScore5: line.signal.score5,
      members,
      actorId: opts.actorId ?? null,
      humanConfirmed: opts.humanConfirmed,
      confirmedBy: opts.confirmedBy ?? null,
      confirmationReason: opts.confirmationReason ?? null,
    },
    { runJob: opts.runJob },
  );
}
