import type { GraphContext } from './graphApi';
import { knowledgeRequest } from './knowledgeApi';
export type Citation = { meetingId: string; turn: number };
export type AngleMatch = { key: string; label: string; citation?: Citation; at?: string };
export type Angle = {
  id: string;
  title: string;
  count: number;
  version: string;
  examples: AngleMatch[];
  anchor?: Citation;
};
export type Pin = Pick<Angle, 'id' | 'title' | 'count'> & { unavailable?: boolean };
export type Catalog = { revision: number; pins: Pin[]; current?: Angle; groups: Pin[]; suggestions: Angle[] };
export type Action = {
  id: string;
  action: 'pin' | 'close' | 'left' | 'right' | 'rename' | 'ignore';
  version?: string;
  name?: string;
};
export function angleHref(id: string, scopeId?: string) {
  const p = new URLSearchParams();
  if (scopeId) p.set('scopeId', scopeId);
  if (id) p.set('angle', id);
  return '/kb/storylines' + (p.size ? '?' + p : '');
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
    save(action: Action, revision: number) {
      return knowledgeRequest(base + 'angles?' + params, 'PATCH', undefined, { action, revision });
    },
    index(key: string, indexed: boolean) {
      return knowledgeRequest(base + 'index-choice?' + params, 'PATCH', undefined, { key, indexed });
    },
  };
}
