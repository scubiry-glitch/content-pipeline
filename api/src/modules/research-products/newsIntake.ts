import type { SearchHit } from './topicPipeline.js';

const day = 86_400_000;
export function nonNews(title: string) {
  const t = title.trim();
  if (/公告|通知|调整|变更|发布|暂停|下线|取消|新增|上线|发行|修订|终止|生效/.test(t)) return false;
  return /^(日历网|今天是什么节日|政策[_｜| -]+中国政府网|中国银行网站_银行卡_信用卡产品)|\d{4}年\d{1,2}月(?:份)?(?:日历|月历)|在线申请|首刷享|_.*信用卡中心$/.test(t)
    || /^[\u4e00-\u9fffA-Za-z0-9]{2,16}银行.{0,18}(?:联名卡|信用卡|白金卡)$/.test(t);
}

function link(raw: string) {
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    url.hash = '';
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(k)) url.searchParams.delete(k);
    return url.href;
  } catch { return; }
}

export function newsHits<T extends SearchHit>(hits: T[], cutoff: string, days: number) {
  const end = Date.parse(cutoff);
  const byLink = new Map<string, T>();
  for (const hit of hits) {
    const url = link(hit.url);
    const age = end - Date.parse(hit.publishedAt ?? '');
    if (!url || !Number.isFinite(age) || age < 0 || age > days * day || !hit.title?.trim() ||
        nonNews(hit.title) || !(hit.content || hit.snippet)?.trim()) continue;
    const prior = byLink.get(url);
    if (!prior || Date.parse(hit.publishedAt!) > Date.parse(prior.publishedAt!)) byLink.set(url, hit);
  }
  return [...byLink.values()].sort((a,b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));
}

export async function supplementNews<T extends SearchHit>(hits: T[], cutoff: string, days: number,
  fetchDay: () => Promise<T[]>) {
  const valid = newsHits(hits, cutoff, days);
  if (newsHits(valid, cutoff, 1).length) return valid;
  const extra = await fetchDay().catch(() => []);
  return newsHits([...valid, ...newsHits(extra, cutoff, 1)], cutoff, days);
}

type Item = { channel?: string; sourceId: string | null; sourceUrl?: string; originalUrl?: string; title: string; observedAt: string };
export function newsStats(items: Item[], cutoff: string) {
  const links72 = new Set<string>(), titles = new Set<string>(), links24 = new Set<string>();
  for (const e of items) {
    const age = Date.parse(cutoff) - Date.parse(e.observedAt);
    const url = link(e.originalUrl || e.sourceUrl || '');
    if (e.channel === '当日农历 节日' || !url || !e.sourceId || !Number.isFinite(age) || age < 0 || age > 3 * day || nonNews(e.title)) continue;
    links72.add(url);
    if (age <= day && !links24.has(url)) {
      links24.add(url);
      titles.add(e.title.normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase());
    }
  }
  return {links24:links24.size, links72:links72.size, titles24:titles.size};
}
