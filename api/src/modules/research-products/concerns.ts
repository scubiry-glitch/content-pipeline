import { benchmarks, benchmarkIntent } from './benchmark.js';
import type { DB } from './store.js';
import { hash } from './contracts.js';

export interface Signal {
  workspace: string;
  id: string;
  meeting: string;
  canonical: string;
  kind: 'question' | 'decision' | 'commitment' | 'tension' | 'document';
  title: string;
  occurred: string;
  text: string;
  due?: string;
  sides?: string[];
}

export interface Concern {
  key: string;
  kind: '内部热点' | '内部矛盾' | '决策缺口';
  subject: string;
  reference: string;
  sources: Signal[];
  priority: number;
}

// Only fixed, generic questions can become public research suggestions. No interpolation.
const references: [RegExp, string, string][] = [
  [/饭卡|餐卡/, '饭卡支付', '同业饭卡与银行卡合并支付后，日常活跃和补贴退出后的留存如何变化？'],
  [/^(?=.*(?:代发|工资账户))(?=.*(?:财政|政府单位|基本户|代发行|行政事业单位))/, '财政工资代发', '公开案例中，财政工资代发如何确定银行准入、账户要求及支付流程？'],
  [/^(?=.*(?:代发|工资账户))(?=.*(?:切入|合作|拓客|获客|准入|开发|拓展))/, '代发拓客', '同业切入企业工资代发时，如何比较切换成本、客户意愿与长期留存？'],
  [/代发|工资账户/, '代发业务', '同业如何考核代发户的有效性、留存和长期贡献？'],
  [/宠物卡|宠物主题|留学生卡/, '场景卡', '同业如何比较宠物卡、留学生卡采用借记与信用载体的获客成本和留存？'],
  [/审批通过|通过率|风控模型/, '审批质量', '同业如何按产品、渠道和客群对照审批通过率与后续逾期率？'],
  [/助贷|自营消费|消费贷/, '消费贷经营', '同业压降助贷后自营消费贷的获客成本与风险调整收益如何变化？'],
  [/客户经理/, '客户经理产能', '同业如何对照招聘、培训和工具投入带来的客户经理人均产能变化？'],
  [/风险评级|适当性/, '风险评级', '同业调整产品风险评级后如何评估适当性与客户留存？'],
  [/代销费|公募费率|尾佣/, '公募费率', '公开财报如何拆分公募费率调整与规模变化对代销收入的影响？'],
  [/商务信用卡|商务卡/, '商务卡获客', '同业商务卡方案如何衡量企业拓展成本与员工个人账户转化？'],
  [/信用卡/, '信用卡经营', '同业如何评估信用卡活跃率、用信与风险成本之间的关系？'],
  [/存款|负债成本/, '存款经营', '同业如何衡量存款定价变化对负债成本和客户留存的影响？'],
  [/考核|绩效/, '绩效考核', '同业怎样评估考核指标调整对跨部门协作与长期收益的影响？'],
];
const day = 86400000;
const generated = /研究漏斗|深度学习选题|研究选题单|每日研究|消费金融日报|时光小笺|选题报告/;
const normalize = (s: string) => s.replace(/[\s\p{P}]/gu,'').toLowerCase();

// A business label alone is insufficient. Require matching decision language across meetings.
function decisionScope(text: string) {
  for (const pattern of [
    /权责|职责|分工|牵头|归属/, /考核|有效户|绩效|口径/, /准入|基本户|财政|代发行/, /获客|拓客|切入|开发|拓展/,
    /活跃|留存|转化/, /成本|收益|定价/, /合规|风险|风控|逾期/, /审批|通过率/,
    /系统|工具|接口/, /招聘|培训|产能/,
  ]) if (pattern.test(text)) return pattern.source;
  return normalize(text).slice(0,24);
}

export function discoverConcerns(ws: string, cutoff: string, rows: Signal[]): Concern[] {
  const end = Date.parse(cutoff);
  const groups = new Map<string, Signal[]>();
  for (const row of rows) {
    const age = (end - Date.parse(row.occurred))/day;
    if (row.workspace !== ws || !row.text?.trim() || !row.canonical || !Number.isFinite(age) ||
        age < 0 || age > 90 || generated.test(row.title ?? '')) continue;
    const sides = [...new Set(row.sides?.map(s => s.trim()).filter(Boolean))];
    if (row.kind === 'tension' && (age > 30 || sides.length < 2)) continue;
    if ((row.kind === 'decision' || row.kind === 'document') && age > 7) continue;
    const intent = benchmarkIntent(row.text);
    const match = references.find(([pattern]) => pattern.test(row.text));
    if (row.kind === 'commitment' && !/研究|分析|评估|对标|比较|可行|决策|取舍|验证/.test(row.text)) continue;
    const subject = intent?.subject ?? match?.[1] ?? normalize(row.text).slice(0,24);
    if (!subject) continue;
    const key = row.kind === 'tension' ? '分歧/' + subject : subject;
    const items = groups.get(key) ?? [];
    items.push({ ...row, sides, occurred: new Date(row.occurred).toISOString() });
    groups.set(key,items);
  }
  const out: Concern[] = [];
  for (const [group, items] of groups) {
    const ordered = items.sort((a,b) => b.occurred.localeCompare(a.occurred) ||
      Number(b.kind === 'question') - Number(a.kind === 'question') || a.id.localeCompare(b.id));
    const recent = ordered.filter(s => end-Date.parse(s.occurred) <= 7*day);
    const conflict = ordered[0].kind === 'tension';
    const byDecision = new Map<string,Signal[]>();
    for (const row of recent) {
      const key = decisionScope(row.text);
      const group = byDecision.get(key) ?? [];
      group.push(row);
      byDecision.set(key,group);
    }
    const repeated = [...byDecision.values()].find(rows=>new Set(rows.map(row=>row.canonical)).size>=2);
    const hot = !conflict && !!repeated;
    const eligible = conflict ? ordered : repeated ?? ordered.filter(s => ['question','commitment'].includes(s.kind));
    const seen = new Set<string>();
    const sources = eligible.filter(s => !seen.has(s.canonical) && seen.add(s.canonical)).slice(0,5);
    if (!sources.length) continue;
    const subject = group.replace(/^分歧\//,'');
    const profile = benchmarks.find(b=>b.subject===subject);
    const match = references.find(([,key]) => key === subject);
    const nearDue = sources.some(s => s.due && Date.parse(s.due) >= end-day && Date.parse(s.due) <= end+7*day);
    out.push({
      key: 'internal-' + hash(group).slice(0,20),
      subject,
      kind: conflict ? '内部矛盾' : hot ? '内部热点' : '决策缺口',
      reference: profile?.reference ?? match?.[2] ?? '有哪些可比案例能验证当前方案的成本、成效和失败条件？',
      sources,
      priority: (nearDue ? 6 : 0) + (conflict ? 4 : 0) + (profile || match ? 2 : 0) +
        Math.min(4,sources.length) + (end-Date.parse(sources[0].occurred) <= 7*day ? 3 : 0),
    });
  }
  return out.sort((a,b) => b.priority-a.priority || b.sources[0].occurred.localeCompare(a.sources[0].occurred)).slice(0,16);
}

export async function loadConcerns(db: DB, ws: string, cutoff: string) {
  const { readMeetingSignals } = await import('../meeting-notes/index.js');
  const { readDocumentSignals } = await import('../content-library/index.js');
  return discoverConcerns(ws,cutoff,[
    ...await readMeetingSignals(db,ws,cutoff),
    ...await readDocumentSignals(db,ws,cutoff),
  ]);
}
