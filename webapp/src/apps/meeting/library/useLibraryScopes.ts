import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { groupKeys as kinds, useLibraryDirectory, type GroupKey, type ScopeRow } from '../scopeDirectory';
import { EMPTY_KINDS, type ScopeInstance, type ScopeKindGroup } from '../../../prototype/meeting/_scopeContext';

export type { GroupKey };
const isGroupKey = (key: string): key is GroupKey => kinds.some(k => k === key);
export type ColorKey = 'accent' | 'teal' | 'amber' | 'ghost';
const colors: ColorKey[] = ['accent', 'teal', 'amber', 'ghost'];
export interface TreeNode {
  id: string;
  name: string;
  color?: ColorKey;
  count: number;
  children?: TreeNode[];
}
type Binding = { groups: Record<GroupKey, string>; clientIds?: string[] };

function boundTo(meeting: Binding, kind: GroupKey) {
  return kind === 'client' && meeting.clientIds ? meeting.clientIds : [meeting.groups[kind]];
}

// 一次构建树、手机选项和右上角菜单。父级包含子级，同场会议绑定多个相关方时只计一次。
function buildGroup(kind: GroupKey, scopes: ScopeRow[], meetings: Binding[] | null) {
  const nodes = new Map<string, TreeNode>();
  const parent = new Map<string, string>();
  for (const [index, scope] of scopes.entries()) {
    const { id, name, slug } = scope;
    nodes.set(id, { id, name: name || slug || '未命名', count: 0, color: colors[index % colors.length] });
    const pid = scope.parentScopeId ?? scope.parent_scope_id;
    if (pid) parent.set(id, pid);
  }
  const roots: TreeNode[] = [];
  for (const node of nodes.values()) {
    const owner = nodes.get(parent.get(node.id) ?? '');
    if (owner) (owner.children ??= []).push(node);
    else roots.push(node);
  }
  for (const meeting of meetings ?? []) {
    const counted = new Set<string>();
    for (const id of boundTo(meeting, kind)) {
      let node = nodes.get(id);
      while (node && !counted.has(node.id)) {
        counted.add(node.id);
        node.count++;
        node = nodes.get(parent.get(node.id) ?? '');
      }
    }
  }
  const instances: ScopeInstance[] = [];
  function walk(branch: TreeNode[], prefix = '') {
    branch.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    for (const node of branch) {
      const label = prefix + node.name;
      instances.push({ id: node.id, label, meta: meetings ? node.count + ' 场会议' : '' });
      if (node.children) walk(node.children, label + ' / ');
    }
  }
  walk(roots);
  return { tree: roots, instances };
}

export function useLibraryScopes<T extends Binding>(reload: number, meetings: T[] | null) {
  const [params, setParams] = useSearchParams();
  const requestedKind = params.get('scopeKind') || 'project';
  const groupBy = isGroupKey(requestedKind) ? requestedKind : 'project';
  const activeGroup = params.get('scopeId') || null;
  const showArchived = params.get('archived') === '1';

  function select(kind: string, id: string) {
    const next = new URLSearchParams(params);
    const key = isGroupKey(kind) ? kind : groupBy;
    if (id || key !== 'project') next.set('scopeKind', key);
    else next.delete('scopeKind');
    if (id) next.set('scopeId', id);
    else next.delete('scopeId');
    if (next.toString() !== params.toString()) setParams(next);
  }

  function toggleArchive() {
    const next = new URLSearchParams(params);
    if (showArchived) next.delete('archived');
    else next.set('archived', '1');
    setParams(next);
  }

  const { data, refresh: retryScopes } = useLibraryDirectory(reload);
  const apiScopes = data?.groups ?? null;
  const scopeFailures = data?.failures ?? [];

  const directory = useMemo(() => ({
    project: buildGroup('project', apiScopes?.project ?? [], meetings),
    client: buildGroup('client', apiScopes?.client ?? [], meetings),
    topic: buildGroup('topic', apiScopes?.topic ?? [], meetings),
  }), [apiScopes, meetings]);
  const groups: ScopeKindGroup[] = EMPTY_KINDS.map(g => isGroupKey(g.id)
    ? { ...g, instances: directory[g.id].instances } : g);
  const { tree, instances } = directory[groupBy];
  const unavailable = !isGroupKey(requestedKind) || Boolean(
    activeGroup && apiScopes && !instances.some(instance => instance.id === activeGroup),
  );
  const grouped = useMemo(() => {
    if (!meetings || unavailable) return [];
    if (!activeGroup) return meetings;
    const ids = new Set<string>();
    function collect(branch: TreeNode[], include = false) {
      for (const node of branch) {
        const selected = include || node.id === activeGroup;
        if (selected) ids.add(node.id);
        if (node.children) collect(node.children, selected);
      }
    }
    collect(tree);
    return meetings.filter(m => boundTo(m, groupBy).some(id => ids.has(id)));
  }, [meetings, unavailable, activeGroup, groupBy, tree]);

  return {
    apiScopes, scopeFailures, retryScopes,
    groupBy, activeGroup, showArchived, toggleArchive, select,
    setActiveGroup: (id: string | null) => select(groupBy, id ?? ''),
    groups, tree, groupOptions: instances, grouped, unavailable,
  };
}
