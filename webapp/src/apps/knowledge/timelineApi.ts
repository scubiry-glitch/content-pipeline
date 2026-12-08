import { knowledgeRequest } from './knowledgeApi';
import type { StoryContext } from './storiesApi';
import type { ViewMeta } from '../../shared/viewMeta';
import type { AxisData } from './timelineLayout';
type View<T> = { data: T; meta: ViewMeta };
export interface ChainEvent {
  ordinal: number;
  at: string | null;
  event: string;
  summary: string;
  facts: string[];
  decisions: string[];
  actions: string[];
  viewpoints: { author: string; content: string; stance: string }[];
  causedBy: string[];
  ledTo: string[];
  tension: string;
  perspectiveShift: string;
  expertReview: { author: string; comment: string } | null;
  tracking: {
    decision: string;
    rationale: string;
    expectedOutcome: string;
    actualOutcome: string;
    expectedDate: string;
    verifiedDate: string;
  }[];
}
export interface Chain {
  id: string;
  title: string;
  groupId: string | null;
  signalTier: string | null;
  lines: { key: string; label: string }[];
  ruleIds: string[];
  entries: ChainEvent[];
}
export interface RuleFields {
  name: string;
  type: 'group-keyword' | 'cross-group-keyword';
  enabled: boolean;
  groupIds: string[];
  keywords: string[];
}
export interface Rule extends RuleFields {
  id: string;
  revision: number;
  matches: { id: string; title: string; hasTimeline: boolean }[];
}
export interface RuleListing {
  editable: boolean;
  groups: string[];
  rules: Rule[];
}
function query(ctx: StoryContext) {
  const q = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  if (ctx.source) q.set('source', ctx.source);
  return q;
}
const base = '/knowledge/timeline/';
export const timelineApi = {
  axis: (ctx: StoryContext, signal: AbortSignal) =>
    knowledgeRequest<View<AxisData>>(base + 'axis?' + query(ctx), 'GET', signal),
  chains: (ctx: StoryContext, signal: AbortSignal) =>
    knowledgeRequest<View<{ chains: Chain[]; rules: { id: string; name: string }[] }>>(
      base + 'chains?' + query({ ...ctx, source: 'discussion' }),
      'GET',
      signal,
    ),
  rules: (ctx: StoryContext, signal: AbortSignal) =>
    knowledgeRequest<View<RuleListing>>(
      base + 'rules?' + query({ ...ctx, source: 'discussion' }),
      'GET',
      signal,
    ),
  save: (workspaceId: string, id: string, revision: number, fields: RuleFields) =>
    knowledgeRequest(
      base + 'rules/' + encodeURIComponent(id) + '?' + query({ workspaceId }),
      'PUT',
      undefined,
      { ...fields, revision },
    ),
  remove: (workspaceId: string, id: string, revision: number) =>
    knowledgeRequest(
      base + 'rules/' + encodeURIComponent(id) + '?' + query({ workspaceId }) + '&revision=' + revision,
      'DELETE',
    ),
};
