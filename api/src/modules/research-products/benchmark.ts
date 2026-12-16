import type { Evidence } from './contracts.js';
import { groupNews } from './newsEvents.js';

// Fixed public questions only. The matching text and review conditions stay in the workspace.
export const benchmarks = [
  {
    subject:'经营通报口径',
    cues:[/通报|合并大表|清单|报表/,/统一|合并|重复|独立|归属|条线|对齐/],
    publicCues:[/银行|分行|信贷|零售/,/客户清单|名单制|经营通报|业务通报|经营报表|统计口径|业绩归属/,/重复|归属|统一|合并|考核/],
    reference:'银行怎样统一跨条线经营通报与客户清单，处理指标归属、重复统计和独立考核？',
    reconsider:'若合并通报后重复计数或归属争议仍未减少，先统一客户标识和统计口径，再决定是否合并报表。',
  },
  {
    subject:'客群拓展激励',
    cues:[/客群|高价值客户|客户拓展/,/拓展|开发|获客/,/激励|奖励|费用|绩效/],
    publicCues:[/银行|分行/,/客户经理|网点|支行|分支机构/,/客群|拓展|获客/,/绩效|提成|考核|员工激励|拓展奖励/],
    reference:'同业怎样为分支机构设计高价值客群拓展激励，兼顾新增、留存和单位成本？',
    reconsider:'若提高激励只增加开户量，未提高持续活跃或净贡献，改为按留存和贡献分期兑现。',
  },
  {
    subject:'公务卡功能替代',
    cues:[/公务卡/,/商务卡|替代|功能|报销/],
    publicCues:[/公务卡|商务卡/,/报销|预算|垫付|对账|单位结算/],
    reference:'银行的个人公务卡与单位商务卡在报销、额度控制、对账和还款责任上有哪些差别？',
    reconsider:'若个人公务卡无法支持单位对账、预算控制或明确还款责任，保留独立的单位结算方案。',
  },
  {
    subject:'饭卡清算',
    cues:[/食堂|饭卡|餐卡/,/财政|直付|供应商|虚拟卡/],
    publicCues:[/食堂|饭卡|餐卡/,/清算|对账|财政|直付/],
    reference:'机关食堂虚拟饭卡与银行卡支付如何接入财政直付、供应商清算及对账流程？',
    reconsider:'若资金必须直付供应商，评估对账效率和支付体验，剔除资金留存假设。',
  },
];
export function benchmarkIntent(text: string) {
  return benchmarks.find(b=>b.cues.every(pattern=>pattern.test(text)));
}
export function publicLeads(subject:string, evidence:Evidence[], cutoff:string, cited:string[]) {
  const profile=benchmarks.find(b=>b.subject===subject);
  if (!profile) return [];
  const matches=evidence.filter(e=>{
    const age=Date.parse(cutoff)-Date.parse(e.observedAt);
    if (!e.sourceId || e.confidentiality!=='public' || !e.sourceUrl || cited.includes(e.id) ||
        !Number.isFinite(age) || age<0 || age>30*86400000) return false;
    const sample=e.title+' '+e.quote.slice(0,800);
    return profile.publicCues.every(p=>p.test(sample));
  });
  const seen=new Set<string>();
  return groupNews(matches).map(g=>g[0]).sort((a,b)=>
    Number(a.verification==='pending')-Number(b.verification==='pending') ||
    Date.parse(b.observedAt)-Date.parse(a.observedAt)).filter(e=>{
      const key=e.title.normalize('NFKC').replace(/[\s\p{P}]/gu,'');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0,3).map(e=>e.id);
}
