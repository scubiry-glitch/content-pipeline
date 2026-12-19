import type { GraphContext } from './graphApi';
import type { Card } from './storiesApi';
import { knowledgeRequest } from './knowledgeApi';

export type PlanItem = {
  id: number;
  key: string;
  lineId?: string;
  kind: 'angle' | 'line';
  indexed: boolean;
  title: string;
  count: number;
  group?: string;
  subject?: string;
  example?: string;
  earlier?: string;
  sharedWith?: { id: number; count: number }[];
  last?: string;
  meetings?: number;
  focus?: 'change' | 'ongoing' | 'discussion';
  change?: string;
  focusEvidence?: string;
};
export type Catalog = {
  items: PlanItem[];
  material?: { details: PlanItem[]; titles: [number, string][] };
  revision: string;
  admin: boolean;
  enabled: boolean;
  profile?: { indexed: number; groups: number; grouped: number; medianNodes: number };
};
export const modes = {
  pin: '固定为个人页签',
  create: '创建共享索引',
  merge: '归并到已有索引',
  split: '拆出主题分支',
  archive: '移出共享索引',
  keep: '保持独立',
};
export type Mode = keyof typeof modes;
export type Operation = {
  mode: Mode;
  sources: number[];
  title?: string;
  target?: number;
  group?: string;
  terms?: string[];
  reason?: string;
};
export const strategies = {
  directory: '沿用现有目录',
  compact: '优先归入已有索引',
  branches: '按独立交付拆分支',
};
export type Strategy = keyof typeof strategies;
export type Study = { check: string; rows: { id: number; evidence: [string, string][] }[] };
type Comparison = 'same' | 'different' | 'single';
export type Proposal = {
  comparison?: Comparison[];
  priorComparison?: Comparison[];
  inputHash?: string;
  investigate?: number[];
  preference?: Strategy;
  revision: string;
  check: string;
  operations: Operation[];
  question?: string;
  rows: {
    card: Card;
    total: number;
    added: number;
    before: number;
    duplicates: number;
    blocked: number;
    filtered: number;
    warnings?: string[];
    missing?: number[];
  }[];
};
export type Result = { id?: string; key?: string; archived?: number; kept?: boolean };
export async function planRequest<T>(ctx: GraphContext, signal: AbortSignal, action = '', body?: object) {
  const params = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) params.set('scopeId', ctx.scopeId);
  const url = '/knowledge/storylines/index-plans' + (action ? '/' + action : '') + '?' + params;
  return (await knowledgeRequest<{ data: T }>(url, action ? 'POST' : 'GET', signal, body)).data;
}
export const category = (i: PlanItem) =>
  i.kind === 'angle' ? '自由视角' : i.indexed ? '已有索引' : '发现线';
export function describe(op: Operation, items: PlanItem[]) {
  const title =
    op.title ??
    (op.target ? items[op.target - 1].title : op.sources.map((id) => items[id - 1].title).join('、'));
  return [modes[op.mode], op.group, title].filter(Boolean).join(' · ');
}

export const focusName = (item: PlanItem) =>
  item.focus === 'change' ? '跨会变化' : item.focus === 'ongoing' ? '持续事项' : undefined;
