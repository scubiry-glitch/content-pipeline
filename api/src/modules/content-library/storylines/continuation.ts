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

// 间接时间表述只能补入唯一且已成立的项目议题，禁止作为建线证据。
export function timingReference(title: string) {
  const text = title.normalize('NFKC').replace(/\s+/g, '');
  const time =
    /(?:提前|延期|延后|推迟|按期|逾期|何时|多久|几时|[一二三四五六七八九十百半两\d]+(?:个工作日|天|日|周|月)(?:内|后|前)?)/;
  const topics = new Set<string>();
  for (const clause of text.split(/[。;,，！？]/)) {
    if (
      /到账安排|收款安排|付款安排/.test(clause) ||
      (time.test(clause) && /付款|打款|支付|到账|收款|回款|收到(?:货款|款项)/.test(clause))
    )
      topics.add('款项时间');
    if (time.test(clause) && /交付|交货/.test(clause)) topics.add('交付日期');
    if (time.test(clause) && /上线|发布/.test(clause)) topics.add('上线日期');
  }
  return topics.size === 1 ? [...topics][0] : undefined;
}
