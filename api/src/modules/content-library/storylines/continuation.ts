import type { Evidence } from './aggregation.js';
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

// 只在同一已绑定项目内使用。相近词需要独立业务佐证，不能作为全局同义词。
const contextualTerms = [
  {
    canonical: '估值报告',
    variant:
      /(?:银行|房产|资产|抵押物|不动产)评估报告|评估报告(?:与|和|对接|适配|用于)(?:银行|房产|资产|抵押物|不动产)(?:评估|估价|授信)/,
    exclude: /(?:风险|安全|效果|信用|能力|人员|绩效|环境|质量|模型)评估报告/,
    support: /(?:房产|不动产|资产|抵押物)估值/,
  },
];
const negative = /不涉及|仅举例|不属于|无关|排除|并非/;

export function contextualAliases(nodes: Evidence[]) {
  const aliases = new Map<Evidence, { label: string; anchors: Evidence[] }>();
  if (!nodes[0]?.project || nodes[0].project.startsWith('pending:')) return aliases;
  const eligible = nodes.filter(
    (n) => !n.projectConflict && n.meetingId && n.project === nodes[0].project && !negative.test(n.title),
  );
  function sharesSubject(a: Evidence,b: Evidence,c: Evidence) {
    if (a.identity || b.identity || c.identity)
      return a.identity?.refs.some(r => r.name !== b.projectName && [b,c].every(node =>
        node.identity?.refs.some(x => x.origin === r.origin && x.id === r.id)));
    return a.subjects.some(s => s !== b.projectName && b.subjects.includes(s) && c.subjects.includes(s));
  }
  for (const rule of contextualTerms) {
    const direct = eligible.filter((n) => n.title.includes(rule.canonical) && !n.decision);
    if (!direct.length) continue;
    const support = eligible.filter((n) => rule.support.test(n.title));
    for (const n of eligible) {
      if (n.decision || !n.subjects.length || !rule.variant.test(n.title) || rule.exclude.test(n.title)) continue;
      const witnesses = support.filter((x) => x !== n && x.meetingId === n.meetingId);
      if (!witnesses.length) continue;
      const anchors = direct.filter(
        (x) =>
          x.meetingId !== n.meetingId &&
          witnesses.some(w => sharesSubject(x,n,w)),
      );
      if (anchors.length) aliases.set(n, { label: rule.canonical, anchors });
    }
  }
  return aliases;
}
