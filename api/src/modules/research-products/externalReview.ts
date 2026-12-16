import { date, type Topic, type Evidence } from './contracts.js';
import type { Run } from './store.js';

const dayMs = 86400000;
function monthEndLimit(day: string, months: number) {
  const d = new Date(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0));
  target.setUTCDate(Math.min(target.getUTCDate(), d.getUTCDate()));
  return target.toISOString().slice(0, 10);
}

/** 校验引文摘录是否提及目标日期（兼容 YYYY-MM-DD、YYYY/M/D、YYYY年M月D日 与 M月D日；若带年份须一致）。 */
function excerptMentionsDay(excerpt: string, day: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return false;
  const [, yearStr, monthStr, dayStr] = match;
  const m = Number(monthStr);
  const d = Number(dayStr);
  if (new RegExp(`(?<!\\d)${yearStr}[-/.]0?${m}[-/.]0?${d}(?!\\d)`).test(excerpt)) return true;
  const zhRe = new RegExp(`(?:(\\d{4})\\s*年\\s*)?(?<!\\d)0?${m}\\s*月\\s*0?${d}\\s*[日号]`, 'g');
  for (const hit of excerpt.matchAll(zhRe)) {
    if (!hit[1] || hit[1] === yearStr) return true;
  }
  return false;
}

// Applied to new candidate reviews only. Archived reports keep their original contract.
export function externalGap(r: Run, t: Topic, evidence: Evidence[]): string | undefined {
  const cited = evidence.filter(e => t.evidenceIds.includes(e.id) && e.sourceId && e.confidentiality === 'public');
  const cutoff = Date.parse(r.input.cutoff);
  if (t.tier === '当期高热') {
    if (!t.incremental.trim()) return '当期高热缺少今天关注的理由';
    if (!cited.some(e => {
      const age = cutoff - Date.parse(e.observedAt);
      return age >= 0 && age <= 3 * dayMs && e.verification !== 'pending' && (e.originalUrl || e.sourceUrl);
    })) return '当期高热缺少截稿前 72 小时内已核验的外部原始来源';
  }
  if (t.tier === '前瞻') {
    if (!cited.some(e => e.verification !== 'pending' && (e.originalUrl || e.sourceUrl) && Date.parse(e.observedAt) <= cutoff))
      return '前瞻至少需要一条截稿前非待核验的公开来源支撑先行信号';
    const f = t.forecast;
    if (!f || !Number.isInteger(f.months) || f.months < 3 || f.months > 12 ||
        !f.signal.trim() || !f.disproof.trim() || f.signal.trim() === f.disproof.trim())
      return '前瞻缺少未来 3–12 个月的先行信号或反证';
    if (!date.safeParse(f.reviewOn).success || f.reviewOn <= r.issue_date ||
        f.reviewOn > monthEndLimit(r.issue_date, f.months)) return '前瞻复查日须晚于报期且不超过预测期';
  }
  if (t.tier !== '加速趋势') return;
  const series = t.trend;
  if (!series?.metric.trim() || series.points.length < 2) return '趋势缺少同一指标的基线与后续观测';
  const originals = new Map<string,string>();
  const excerpts = new Set<string>();
  let previous = '';
  for (const point of series.points) {
    const source = cited.find(e => e.id === point.evidenceId);
    const url = source?.originalUrl || source?.sourceUrl;
    if (!source || !url || !point.excerpt.trim() || !source.quote.includes(point.excerpt))
      return '趋势观测未绑定本题的原始引文';
    if (source.verification === 'pending') return '趋势观测不能使用待核验材料，请改用可定位的原始来源';
    if (originals.has(url) && originals.get(url) !== source.id) return '趋势不能把同稿转载计为多次观测';
    const excerpt = point.excerpt.replace(/\s+/g, '');
    if (excerpts.has(excerpt)) return '不同链接中的相同引文不能证明趋势变化';
    excerpts.add(excerpt);
    originals.set(url, source.id);
    const published = new Date(source.observedAt).toLocaleDateString('sv-SE', {timeZone:r.input.config.timezone});
    const age = Date.parse(r.issue_date) - Date.parse(point.day);
    if (!date.safeParse(point.day).success || point.day <= previous || age < 0 || age > 30 * dayMs ||
        point.day > published || Date.parse(source.observedAt) > cutoff ||
        (point.day !== published && !excerptMentionsDay(point.excerpt, point.day)))
      return '趋势观测须按时间递增，日期须对应近 30 天内的来源日期或原文日期';
    previous = point.day;
  }
  if (Date.parse(previous) - Date.parse(series.points[0].day) < 7 * dayMs)
    return '趋势的基线与最新观测间隔不足 7 天';
}
