import { useEffect, useRef, useState } from 'react';
import { graphApi, type GraphContext } from './graphApi';
import type { ExpandedLineMembersState } from './GraphTreeView';

export function useGraphMembers(context: GraphContext, revision: number) {
  const [expanded, setExpanded] = useState<Record<string, ExpandedLineMembersState>>({});
  // 每个展开的故事线持有自己的控制器。同一条线在多个主体下出现时共享请求。
  const active = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const requests = active.current;
    setExpanded({});
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, [context, revision]);

  const read = async (key: string) => {
    active.current.get(key)?.abort();
    const controller = new AbortController();
    active.current.set(key, controller);
    setExpanded(current => ({ ...current, [key]: { loading: true } }));
    try {
      const { data } = await graphApi.members(context, key, controller.signal);
      if (controller.signal.aborted) return;
      setExpanded(current => ({ ...current, [key]: { loading: false, members: data.members } }));
    } catch {
      if (controller.signal.aborted) return;
      setExpanded(current => ({ ...current, [key]: { loading: false, error: '证据加载失败。' } }));
    }
  };

  const toggle = (key: string) => {
    const controller = active.current.get(key);
    if (!controller) {
      void read(key);
      return;
    }
    controller.abort();
    active.current.delete(key);
    setExpanded(current => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  return { expanded, toggle, retry: read };
}
