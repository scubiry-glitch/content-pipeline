import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';

export const groupKeys = ['project', 'client', 'topic'] as const;
export type GroupKey = typeof groupKeys[number];
export interface ScopeRow {
  id: string;
  name: string;
  slug: string;
  label?: string;
  status?: string;
  parentScopeId?: string | null;
  parent_scope_id?: string | null;
  meetingsCount?: number;
  meetingCount?: number;
  n?: number;
}
type Directory = { groups: Record<GroupKey, ScopeRow[]>; failures: GroupKey[] };

// 仅由当前用户和工作区的 MeetingScopeProvider 持有，离开模块即释放。
export function useDirectorySource(enabled: boolean) {
  const [requested, setRequested] = useState(false);
  const [data, setData] = useState<Directory | null>(null);
  const loading = (enabled || requested) && !data;
  const request = useCallback(() => setRequested(true), []);
  const refresh = useCallback(() => { setRequested(true); setData(null); }, []);

  useEffect(() => {
    if (!loading) return;
    let cancelled = false;
    Promise.allSettled(groupKeys.map(kind => meetingNotesApi.listScopes({ kind }))).then(results => {
      if (cancelled) return;
      const groups: Directory['groups'] = { project: [], client: [], topic: [] };
      const failures: GroupKey[] = [];
      results.forEach((result, i) => {
        if (result.status === 'fulfilled' && Array.isArray(result.value?.items)) {
          groups[groupKeys[i]] = result.value.items.filter(row => row?.id);
        } else failures.push(groupKeys[i]);
      });
      setData({ groups, failures });
    });
    return () => { cancelled = true; };
  }, [loading]);
  return { data, loading, request, refresh };
}

export const ScopeDirectoryContext = createContext<ReturnType<typeof useDirectorySource> | null>(null);

export function useLibraryDirectory(reload: number) {
  const shared = useContext(ScopeDirectoryContext);
  const local = useDirectorySource(!shared);
  const source = shared ?? local;
  const { refresh, request } = source;
  useEffect(() => {
    if (reload) refresh();
    else request();
  }, [reload, refresh, request]);
  return source;
}
