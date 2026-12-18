import { useEffect, useState } from 'react';
import { storiesApi, type Card, type LensInfo, type StoryContext } from './storiesApi';

interface IndexState extends LensInfo {
  cards: Card[];
  first?: string | null;
  resolvedKey?: string;
  choices?: { key: string; label: string }[];
  total: number;
  next: number | null;
}

// 工作区、范围、来源或搜索改变时，StorylineBrowser 会重建这个索引。
// 一次翻页序列固定 first。选择已加载项、切换页签或返回目录都复用已有结果。
export function useStorylineIndex(context: StoryContext, query: string, selectedKey: string | null) {
  const [request, setRequest] = useState({ first: selectedKey, offset: 0 });
  const [page, setPage] = useState<IndexState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(false);
    const { first, offset } = request;
    storiesApi.index(context, query, first, offset, signal).then(({ data }) => {
      if (signal.aborted) return;
      const { items, total } = data;
      if (!Array.isArray(items) || !Number.isInteger(total) || total < 0) throw new Error('故事线索引格式错误');
      const end = offset + items.length;
      setPage(previous => {
        const cards = offset && previous ? previous.cards : [];
        const seen = new Set(cards.map(c => c.key));
        return {
          lens: data.lens, counts: data.counts, basisCounts: data.basisCounts, outside: offset ? previous?.outside : data.outside,
          first, resolvedKey: data.resolvedKey, choices: data.choices,
          cards: [...cards, ...items.filter(item => !seen.has(item.key))],
          total,
          next: items.length && end < total ? end : null,
        };
      });
    }).catch(() => {
      if (!signal.aborted) setError(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [context, query, request]);

  // 跨线跳转或历史记录可能指向尚未翻到的页，交给服务端在同一筛选范围内查找。
  const needsLookup = !!page && !!selectedKey && selectedKey !== request.first
    && page.outside?.key !== selectedKey && !page.cards.some(card => card.key === selectedKey);
  useEffect(() => {
    if (!needsLookup) return;
    setPage(null);
    setRequest({ first: selectedKey, offset: 0 });
  }, [needsLookup, selectedKey]);

  return {
    page: needsLookup ? null : page, loading, error,
    retry: () => setRequest({ ...request }),
    more: () => {
      if (!loading && page?.next != null) setRequest({ ...request, offset: page.next });
    },
  };
}
