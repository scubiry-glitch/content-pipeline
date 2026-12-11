import type { ViewMeta } from '../../shared/viewMeta';
import { knowledgeRequest, type PivotSource } from './knowledgeApi';

export const growthNames = {
  new: '新芽',
  active: '活跃',
  stable: '稳定',
  dirty: '脏归属',
  split_review: '疑似分裂',
  anchor_candidate: '强候选',
  archived: '已归档',
  okr_candidate: '可升级 OKR',
};
export type Growth = keyof typeof growthNames;
export interface GraphEntry {
  id: string;
  name: string;
}
export interface GraphLine {
  key: string;
  label: string;
  subjectIds: string[];
  topicId: string | null;
  groupIds: string[];
  memberCount: number;
  flags: Growth[];
  dirtyReasons: string[];
  splitPeers: string[];
  okrMatches: { routeId: string; krIds: string[]; score: number }[];
  content: { qualified: boolean; reasons: string[] };
}
export interface Graph {
  subjects: GraphEntry[];
  domains: (GraphEntry & { subjectIds: string[] })[];
  groups: (GraphEntry & { axis: string; lines: string[] })[];
  topics: { id: string; label: string }[];
  lines: GraphLine[];
  diagnostics: Record<Growth, number>;
  reviewCount: number;
  editing: { subjects: GraphEntry[]; domains: GraphEntry[]; moveLine: boolean; moveDomain: boolean };
}
export type GraphEdit = { kind: 'name' | 'domain' | 'subject'; id: string; label: string };
export interface GraphMember {
  kind: PivotSource;
  id: string;
  title: string;
  /** ISO 时间；无日期为 null */
  at?: string | null;
}

/** 证据时间线：新的在上，无日期的垫底；同日按标题 */
export function timelineMembers(members: GraphMember[]): GraphMember[] {
  return [...members].sort((a, b) => {
    if (!a.at || !b.at) return a.at ? -1 : b.at ? 1 : a.title.localeCompare(b.title, 'zh');
    return b.at.localeCompare(a.at) || a.title.localeCompare(b.title, 'zh');
  });
}
export type GraphContext = { workspaceId: string; scopeId?: string };
function query(ctx: GraphContext) {
  const q = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  return q;
}
export const graphApi = {
  read(ctx: GraphContext, signal: AbortSignal) {
    return knowledgeRequest<{ data: Graph; meta: ViewMeta }>('/knowledge/graph?' + query(ctx), 'GET', signal);
  },
  members(ctx: GraphContext, key: string, signal: AbortSignal) {
    return knowledgeRequest<{ data: { members: GraphMember[] } }>(
      '/knowledge/storylines/' + encodeURIComponent(key) + '?' + query(ctx),
      'GET',
      signal,
    );
  },
  edit(ctx: GraphContext, edit: GraphEdit, value: string) {
    const line = edit.kind === 'subject';
    const body = line ? { subjectId: value } : edit.kind === 'domain' ? { domainId: value } : { name: value };
    const resource = line ? 'storylines' : 'subjects';
    const q = query(line ? ctx : { workspaceId: ctx.workspaceId });
    return knowledgeRequest(
      '/knowledge/' + resource + '/' + encodeURIComponent(edit.id) + '/' + edit.kind + '?' + q,
      'PATCH',
      undefined,
      body,
    );
  },
};
