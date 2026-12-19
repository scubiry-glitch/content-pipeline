import type { GraphContext } from './graphApi';
import { knowledgeRequest } from './knowledgeApi';
export type Citation = { meetingId: string; turn: number };
export type AngleMatch = { text?: string; key: string; label: string; citation?: Citation; at?: string };
export type AngleScores = {
  total: number;
  evidence: number;
  persistence: number;
  contrast: number | null;
  acceleration: number | null;
  through?: string;
  previous: number;
  current: number;
  sessions: number;
  weeks: number;
  quotes: number;
  lines: number;
  reason?: string;
  basis?: Citation;
  prior?: Citation;
  expectation?: string;
  result?: string;
};
export type Angle = {
  scores?: AngleScores;
  id: string;
  title: string;
  count: number;
  version: string;
  examples: AngleMatch[];
  anchor?: Citation;
  kind?: string;
  meetings?: number;
  facts?: number;
  question?: string;
};
export type Pin = Pick<Angle, 'id' | 'title' | 'count'> & { unavailable?: boolean };
export type ReviewPacket = {
  revision: string;
  packet: {
    topic: string;
    facts: {
      id: number;
      meeting: number;
      line: number;
      text: string;
      kind?: string;
      date?: string;
      agenda?: string;
    }[];
  }[];
};
export type Catalog = {
  review?: ReviewPacket;
  reviewed?: boolean;
  reviewDisabled?: boolean;
  setAside?: Angle[];
  history?: Angle[];
  clues?: Angle[];
  revision: number;
  pins: Pin[];
  current?: Angle;
  groups: Pin[];
  suggestions: Angle[];
};
export type Action = {
  id: string;
  action: 'pin' | 'close' | 'left' | 'right' | 'rename' | 'ignore';
  version?: string;
  name?: string;
};
function angleQuery(id: string, scopeId?: string, line?: string) {
  const p = new URLSearchParams();
  if (scopeId) p.set('scopeId', scopeId);
  if (id) p.set('angle', id);
  if (id && line) p.set('line', line);
  return p.size ? '?' + p : '';
}
export function angleHref(id: string, scopeId?: string, line?: string) {
  return '/kb/storylines' + angleQuery(id, scopeId, line);
}
export function graphAngleHref(id: string, scopeId?: string, line?: string) {
  return '/kb/graph' + angleQuery(id, scopeId, line);
}
export function angleApi(ctx: GraphContext) {
  const params = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) params.set('scopeId', ctx.scopeId);
  const base = '/knowledge/storylines/';
  return {
    read(current: string, signal: AbortSignal, nav = false) {
      const p = new URLSearchParams(params);
      if (nav) p.set('nav', '1');
      if (current) p.set('current', current);
      return knowledgeRequest<{ data: Catalog }>(base + 'angles?' + p, 'GET', signal);
    },
    review(revision: string) {
      return knowledgeRequest<{ data: { status: string } }>(
        base + 'angles/review?' + params,
        'POST',
        undefined,
        { confirmed: true, revision },
      );
    },
    save(action: Action, revision: number) {
      return knowledgeRequest(base + 'angles?' + params, 'PATCH', undefined, { action, revision });
    },
    index(key: string, indexed: boolean) {
      return knowledgeRequest(base + 'index-choice?' + params, 'PATCH', undefined, { key, indexed });
    },
  };
}

export type AngleControls = {
  revision: string;
  enabled: boolean;
  edited: boolean;
  canIndex: boolean;
  created?: string;
  targets: { key: string; label: string; related: boolean; count: number; added: number }[];
  facts: { id: number; text: string; date?: string; kind?: string; selected: boolean; citation?: Citation }[];
};
export type AngleProposal = {
  title: string;
  question: string;
  reason: string;
  added: number[];
  removed: number[];
  digest: string;
};
export function storyAction<T>(
  ctx: GraphContext,
  id: string,
  action: 'feedback' | 'apply' | 'reset' | 'index',
  body: object,
) {
  const params = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) params.set('scopeId', ctx.scopeId);
  return knowledgeRequest<{ data: T }>(
    '/knowledge/storylines/angles/' + encodeURIComponent(id) + '/' + action + '?' + params,
    'POST',
    undefined,
    body,
  );
}
export function sourceStoryHref(key: string, scopeId?: string) {
  const params = new URLSearchParams({ line: key });
  if (scopeId) params.set('scopeId', scopeId);
  return '/kb/storylines?' + params;
}
