import { createContext, useContext, useMemo, type ReactNode } from 'react';

export interface CacheEntry<T = unknown> {
  data: T;
  updatedAt: number;
}

export interface ViewCacheStore {
  readonly scopeKey: string;
  get<T>(key: string): CacheEntry<T> | undefined;
  set<T>(key: string, data: T): void;
  invalidate(prefix?: string): void;
  clear(): void;
}

const MAX_ENTRIES = 120;

export function createViewCacheStore(scopeKey: string): ViewCacheStore {
  const map = new Map<string, CacheEntry>();

  return {
    scopeKey,
    get<T>(key: string): CacheEntry<T> | undefined {
      const entry = map.get(key) as CacheEntry<T> | undefined;
      if (!entry) return undefined;
      // 命中后移至末尾维持简易 LRU
      map.delete(key);
      map.set(key, entry);
      return entry;
    },
    set<T>(key: string, data: T) {
      if (map.has(key)) map.delete(key);
      map.set(key, { data, updatedAt: Date.now() });
      while (map.size > MAX_ENTRIES) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    invalidate(prefix?: string) {
      if (!prefix) {
        map.clear();
        return;
      }
      for (const k of Array.from(map.keys())) {
        if (k.startsWith(prefix)) map.delete(k);
      }
    },
    clear() {
      map.clear();
    },
  };
}

// 默认 null：未包 Provider 的单元测试完全不复用缓存，避免跨用例污染与请求次数断言偏差。
const ViewCacheContext = createContext<ViewCacheStore | null>(null);

export function ViewCacheProvider({
  scopeKey,
  children,
}: {
  scopeKey: string;
  children: ReactNode;
}) {
  const store = useMemo(() => createViewCacheStore(scopeKey), [scopeKey]);
  return <ViewCacheContext.Provider value={store}>{children}</ViewCacheContext.Provider>;
}

export function useViewCache(): ViewCacheStore | null {
  return useContext(ViewCacheContext);
}
