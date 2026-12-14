// 专家频道「主理人」分工：顾问 → 关键词。议题文本命中最多的顾问主理。
// 现有 matchDiscussion 的关键词分在这类长句议题上区分度不够（常见同分、半数无命中），
// 先用显式分工；以后可迁入专家档案由用户维护。
export const LEAD_ROLES: Record<string, readonly string[]> = {
  // 99wiki · 银行顾问
  'e13-03': ['风险', '安全', '合规', '监管', '不良', '催收', '投诉', '问责', '外包', '网贷', '黑箱', '红线', '出事'],
  'e13-02': ['定价', '息差', '利率', '费率', '返佣', '收益', '成本', '价格', '毛利', '中收', '贴息', '折扣', '量价'],
  'e13-01': ['战略', '政策', '转型', '三低', '长期', '定位', '资源', '高质量', '社保', 'REITs', '养老', '白名单', '规模'],
  'bank-09': ['分行', '执行', '考核', 'KPI', '拓客', '样板', '消费贷', '分期', '车', '网点', '推进'],
  'bank-11': ['管什么', '团队', '组织', '调整', '党建', '竞合', '围标', '银联', '合作模式', '是否', '载体'],
  'bank-10': ['数据', '口径', '核验', '客群', '产品', '破净', '理财', '代销', '信用卡', '卡'],
};

export type Lead = { id: string; reason: string };

/**
 * 在可用顾问中挑主理人。prefer 是「负责人」：命中时加权，用于日报负责人等已知分工。
 * 没有顾问命中时返回 null，由页面标出缺这一视角。
 */
export function assignLead(text: string, expertIds: readonly string[], prefer?: { id: string; reason: string }): Lead | null {
  let best: { id: string; score: number; words: string[] } | null = null;
  for (const id of expertIds) {
    const words = (LEAD_ROLES[id] ?? []).filter(w => text.includes(w));
    const score = words.length + (prefer?.id === id ? 1.5 : 0);
    if (score > 0 && (!best || score > best.score)) best = { id, score, words };
  }
  if (!best) return null;
  if (prefer?.id === best.id && (prefer.reason || !best.words.length)) return { id: best.id, reason: prefer.reason };
  return { id: best.id, reason: '命中「' + best.words.slice(0, 2).join('」「') + '」' };
}
