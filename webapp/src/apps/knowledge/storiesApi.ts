import type {Angle,AngleMatch,AngleControls} from './angleApi';
import { KnowledgeRequestError, knowledgeRequest, type PivotSource } from './knowledgeApi';
import type { GraphContext, Growth } from './graphApi';
import type { ViewMeta } from '../../shared/viewMeta';
export type Lens = 'reading' | 'index' | 'discovery' | 'leads';
export type Basis = 'change' | 'recurring';
export type StoryContext = GraphContext & { angle?:string; source?: PivotSource; lens?: Lens; basis?: Basis };
export type Perspective = {
  indexed: boolean;
  quality: Basis | 'lead';
  phase: 'active' | 'stalled' | 'completed' | 'history';
  meetings: number;
  workMeetings: number;
  examples: {meetingId: string; turn: number}[];
  lastChange: string | null;
  event?: { meetingId: string; rel: string; turn: number; at: string };
  related: { key: string; label: string; direction: 'prior' | 'next' | 'related'; rel: string; meetingId: string; turn: number }[];
};
export type LensInfo = {
  angle?:Angle; workbench?:AngleControls; snapshot?:string;
  lens?: Lens;
  basisCounts?: Record<Basis, number>;
  counts?: Record<Exclude<Lens, 'reading'>,number>;
  readingCount?: number;
  reviewEnabled?: boolean;
  outside?: Card;
};
export const sourceLabels: Record<PivotSource, string> = {
  document: '文档',
  discussion: '讨论',
  meeting_question: '会议问题',
  meeting_signal: '会议信号',
};
export type ReadingPoint = { excerpt?: string; meetingId: string; turn?: number; at: string; kind: string; text: string };
export type Reading = {
  basis: 'turn' | 'progress' | 'discussion';
  before: ReadingPoint;
  after: ReadingPoint;
  rel?: string;
  revision: string;
};
export interface Card {
  reading?: Reading;
  angleMatches?:AngleMatch[];
  perspective?: Perspective;
  key: string;
  label: string;
  topicId: string | null;
  topicLabel: string | null;
  subjectNames: string[];
  memberCount: number;
  lastAt: string | null;
  signal: { tier: string; score5: number };
  status: Growth;
  content: { qualified: boolean; reasons: string[] };
  /** 看板二级目录（路由配置的 conceptGroup，如「消费贷」）；旧接口没有 */
  conceptGroup?: string | null;
}
export interface StoryNode {
  key: string;
  kind: PivotSource;
  id: string;
  title: string;
  at: string | null;
  signalTier: string | null;
  pinned: boolean;
  /** 会议信号的子类型；其他类型没有 */
  signalType?: string | null;
  meetingId?: string | null;
  turn?: number | null;
}
export interface StreamEvent extends StoryNode {
  lines: { key: string; label: string }[];
}
interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}
type Response<T> = { data: T; meta: ViewMeta };
export interface Analysis {
  id: string;
  fiveW2H: Record<string, string>;
  consensus: string[];
  divergence: string[];
  tensions: string[];
  claims: { claim: string; status: string; evidence: string }[];
}
export interface EvolutionLink {
  origin?: string; destination?: string;
  from?: string; to: string; rel: string; turn: number; at: string; cross: boolean; meetingId: string;
}
export interface Evolution {
  focus?: string;
  phases: {
    id?: string; reason?: string; basis?: string[];
    start: string | null; end: string | null; name: string; summary?: string; model: boolean;
    lead: string; ids: string[]; highlights: string[]; turns: string[];
    decisions: number; commitments: number; tracked?: number; fulfilled?: number; risks: number;
  }[];
  links: EvolutionLink[];
  spine?: string[];
}
export interface Detail extends Omit<Card, 'lastAt'> {
  members: StoryNode[];
  goal: { text: string; confirmed: boolean; revision: number; confirmedAt: string | null };
  editable: boolean;
  analysis: Analysis[];
  documents: { id: string; title: string; relation: string; lineKey: string; lineLabel: string }[];
  causality: {
    evolution?: Evolution;
    steps: { at: string; eventIds: string[]; name?: string; summary?: string; model?: boolean }[];
    edges: { from: string; to: string; lagDays: number; basis: 'temporal' }[];
    undated: string[];
  };
  handoffs: { from: string; to: string; fromLabel: string; toLabel: string; gapDays: number }[];
  relatedLines: { key: string; label: string; shared: number }[];
}
export type InfographicResponse = {
  status: string;
  image?: { mimeType: 'image/png' | 'image/jpeg'; data: string };
  gate?: { auditId: string; secretItemIds: string[]; reason: string };
  destination?: string;
  jobId?: string;
  workerId?: string;
  error?: string;
};
export interface StorylineStagesStep {
  at: string;
  eventIds: string[];
  name: string;
  summary: string;
  model: boolean;
}
export interface StorylineStagesView {
  lineKey: string;
  label: string;
  status: 'empty' | 'evidence' | 'cached' | 'generated' | 'failed' | 'disabled' | 'changed';
  steps: StorylineStagesStep[];
}
export interface SummaryEvidence {
  text: string;
  label: string;
  detail: string;
  source: Pick<StoryNode, 'id' | 'kind' | 'title'>;
}
type Statement = { text: string; citations: SummaryEvidence[] };
export interface StorySummary {
  goal: Detail['goal'];
  status:
    | 'evidence'
    | 'generated'
    | 'cached'
    | 'disabled'
    | 'empty'
    | 'limited'
    | 'in_flight'
    | 'failed'
    | 'changed';
  sections: Record<'judgments' | 'conclusions' | 'facts' | 'fiveW2H' | 'checks', SummaryEvidence[]>;
  synthesis: {
    goal: Statement | null;
    judgment: Statement | null;
    conclusion: Statement | null;
    highlights: Record<'facts' | 'fiveW2H' | 'checks', SummaryEvidence[]>;
  } | null;
  coverage: { members: number; available: number; sampled: number; sampledMembers: number };
}
export { storyLink } from '../../shared/appLinks';
function query(ctx: StoryContext) {
  const p = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) p.set('scopeId', ctx.scopeId);
  if (ctx.source) p.set('source', ctx.source);
  return p;
}
function storyBase(key: string) {
  return '/knowledge/storylines/' + encodeURIComponent(key);
}
export const storiesApi = {
  index(ctx: StoryContext, search: string, first: string | null, offset: number, signal: AbortSignal) {
    const p = query(ctx);
    p.set('offset', String(offset));
    p.set('limit', '30');
    if(ctx.angle){
      p.set("aggregate","1");
      if(search)p.set('q',search);
      if(first)p.set('first',first);
      return knowledgeRequest<Response<Page<Card>&LensInfo&{resolvedKey?:string;choices?:{key:string;label:string}[]}>>('/knowledge/storylines/angles/'+encodeURIComponent(ctx.angle)+'?'+p,'GET',signal);
    }
    const lenses = !ctx.source && !search;
    if (lenses && ctx.lens) p.set('lens', ctx.lens);
    if (lenses && ctx.lens === 'discovery' && ctx.basis) p.set('basis', ctx.basis);
    if (!lenses) p.set('order', 'members');
    if (search) p.set('q', search);
    if (first) p.set('first', first);
    const path = lenses ? '/knowledge/storylines/perspectives?' : '/knowledge/storylines?';
    return knowledgeRequest<Response<Page<Card> & LensInfo & { resolvedKey?: string; choices?: { key: string; label: string }[] }>>(path + p, 'GET', signal);
  },
  list(
    ctx: StoryContext,
    stream: boolean,
    search: string,
    tier: string,
    offset: number,
    signal: AbortSignal,
  ): Promise<Response<Page<StreamEvent | Card>>> {
    const p = query(ctx);
    p.set('offset', String(offset));
    p.set('limit', '30');
    if (search) p.set('q', search);
    if (tier) p.set('tier', tier);
    return stream
      ? knowledgeRequest<Response<Page<StreamEvent>>>('/knowledge/storylines/stream?' + p, 'GET', signal)
      : knowledgeRequest<Response<Page<Card>>>('/knowledge/storylines?' + p, 'GET', signal);
  },
  detail(ctx: StoryContext, key: string, signal: AbortSignal) {
    const params = query(ctx);
    params.set('evolution', 'true');
    return knowledgeRequest<Response<Detail>>(storyBase(key) + '/detail?' + params, 'GET', signal);
  },
  async infographic(ctx: StoryContext, key: string, members: Pick<StoryNode, 'kind'|'id'>[], confirmation?: { auditId: string; reason: string }, signal?: AbortSignal) {
    try {
      return await knowledgeRequest<InfographicResponse>(storyBase(key) + '/infographic?' + query(ctx), 'POST', signal, { members, confirmation });
    } catch (error) {
      if (error instanceof KnowledgeRequestError && (error.status === 403 || error.status === 409)) {
        const details = error.details as InfographicResponse | null;
        if ((details?.status === 'blocked' && details.gate?.auditId) || details?.status === 'changed') return details;
      }
      throw error;
    }
  },
  infographicJob(ctx: StoryContext, key: string, jobId: string, signal?: AbortSignal) {
    return knowledgeRequest<InfographicResponse>(
      storyBase(key) + '/infographic/jobs/' + encodeURIComponent(jobId) + '?' + query(ctx),
      'GET',
      signal,
    );
  },
  summary(ctx: StoryContext, key: string, method: 'GET' | 'POST', signal?: AbortSignal) {
    return knowledgeRequest<Response<StorySummary>>(storyBase(key) + '/summary?' + query(ctx), method, signal);
  },
  stages(ctx: StoryContext, key: string, method: 'GET' | 'POST', signal?: AbortSignal) {
    return knowledgeRequest<Response<StorylineStagesView>>(storyBase(key) + '/stages?' + query(ctx), method, signal);
  },
  candidates(ctx: StoryContext, kind: PivotSource, search: string, signal: AbortSignal) {
    const q = query({ ...ctx, source: kind });
    q.set('q', search);
    q.set('limit', '20');
    return knowledgeRequest<Response<Page<Pick<StoryNode, 'kind' | 'id' | 'title'>>>>(
      '/knowledge/nodes?' + q,
      'GET',
      signal,
    );
  },
  save(ctx: StoryContext, key: string, path: 'goal' | 'members', body: object) {
    const p = query({ workspaceId: ctx.workspaceId, scopeId: ctx.scopeId });
    return knowledgeRequest(storyBase(key) + '/' + path + '?' + p, 'PATCH', undefined, body);
  },
};
