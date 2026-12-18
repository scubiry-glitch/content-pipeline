type IndexCard = {
  key: string;
  candidate?: boolean;
  label: string;
  subjectNames: string[];
  topicLabel: string | null;
  signal: { tier: string };
  memberCount: number;
};

type PageQuery = {
  catalog?: 'main';
  limit: number;
  offset: number;
  q?: string;
  tier?: string;
  order?: 'members';
  first?: string;
};

// 先按范围内的结果检索，再把深链命中项移到首位。所有页使用同一个 first，避免翻页重复或漏项。
export function storylinePage<T extends IndexCard>(cards: T[], query: PageQuery) {
  const { limit, offset, tier, first, order } = query;
  const search = query.q?.toLocaleLowerCase();
  const matched = cards.filter(card =>
    (query.catalog !== 'main' || !card.candidate || search || card.key === first) &&
    (!tier || card.signal.tier === tier) &&
    (!search || [card.label, card.topicLabel ?? '', ...card.subjectNames].some(s => s.toLocaleLowerCase().includes(search))),
  );
  if (order === 'members') matched.sort((a, b) => b.memberCount - a.memberCount);
  if (first) {
    const index = matched.findIndex(card => card.key === first);
    if (index > 0) matched.unshift(...matched.splice(index, 1));
  }
  return { items: matched.slice(offset, offset + limit), total: matched.length, limit, offset };
}
