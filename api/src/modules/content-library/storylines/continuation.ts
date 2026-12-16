// 仅对业务对象和属性一起相同的短语做保守归一。显式别名来自已确认议题注册表。
const synonyms: [RegExp, string][] = [
  [/(?:货款)?(?:付款|打款|支付|到账|收款|回款)(?:周期|时间|时点|期限|日期|账期)/g, '款项时间'],
  [/(?:交付|交货)(?:日期|时间|期限|时点)/g, '交付日期'],
  [/(?:上线|发布)(?:日期|时间|期限|排期)/g, '上线日期'],
  [/(?:退款|退费)(?:流程|机制|路径)/g, '退款流程'],
  [/(?:账单|帐单)(?:核对|复核|校验)/g, '账单核对'],
];
export function normalizedPhrase(input: string) {
  let value = input.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  for (const [pattern, canonical] of synonyms) value = value.replace(pattern, canonical);
  return value;
}
export function phraseMatch(text: string, terms: string[]) {
  const normalized = normalizedPhrase(text);
  return terms.map(normalizedPhrase).some((term) => term.length >= 4 && normalized.includes(term));
}
