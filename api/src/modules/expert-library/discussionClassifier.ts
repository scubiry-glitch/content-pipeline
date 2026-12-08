import { frontendExpertsData } from './data/frontendExperts.js';
import { expertDisplayProfile } from './expertProfileDb.js';

const domainTerms: Record<string,string[]> = {
  E01: ['宏观', '经济', 'GDP', '通胀', '利率', '政策', '央行', '货币', '财政', '周期', '衰退', '复苏'],
  E02: ['金融', '科技', '支付', '银行', '保险', '区块链', '信贷', '风控', '信用卡', '消费贷', '零售银行', '普惠', '支行', '网点', '借记卡', '联名卡'],
  E03: ['新能源', '光伏', '电池', '储能', '电动车', '氢能', '碳中和', '充电桩', '锂电'],
  E04: ['医疗', '医药', '器械', '健康', '临床', '医保', '生物', '创新药', 'CRO'],
  E05: ['消费', '零售', '品牌', '电商', '新零售', '直播', '流量', '用户增长', '私域', '会员'],
  E06: ['芯片', '半导体', '集成电路', '晶圆', '光刻', 'EDA', '封装', '算力', 'GPU'],
  E07: ['人工智能', 'AI', '大模型', '算法', '机器学习', 'LLM', '深度学习', 'GPT', '智能体', 'RAG', 'Agent'],
  E08: ['房地产', '地产', '住宅', '商业', '物业', '租赁', '惠居', '长租', '住房', '保租', '装修', '不动产'],
  E09: ['文化', '传媒', '内容', '娱乐', '影视', '短视频', 'IP', '游戏', '广告', '社交'],
  E10: ['制造', '工业', '自动化', '工艺', '质量', '机器人', '数字孪生', '工业互联网'],
  E11: ['ESG', '可持续', '碳中和', '绿色', '环保', '碳市场', '绿色金融', '社会责任'],
  E12: ['出海', '跨境', '国际化', '海外', '全球化', '外贸', 'SHEIN', '独立站'],
};

export type ExpertAngle = 'challenger' | 'expander' | 'synthesizer';
export interface DiscussionOptions { topK?:number; domainFilter?:string; angleFilter?:ExpertAngle; preferSenior?:boolean }

function strings(value:unknown):string[] {
  return Array.isArray(value) ? value.filter((s):s is string => typeof s==='string' && !!s.trim()) : [];
}

// Built-in metadata can fill an old row only after its local identity and name agree.
const domainVocabulary = [...new Set(Object.values(domainTerms).flat())];
const builtins = new Map(frontendExpertsData.map(p => [p.id,p]));
export function discussionProfile(row:Record<string,any>) {
  const display = expertDisplayProfile(row);
  const builtin = builtins.get(display.id);
  const fallback = builtin?.name===display.name ? builtin : undefined;
  const profile = display.profile as {title?:string;background?:string};
  const tags = strings(row.domain);
  const core = strings(display.philosophy.core);
  const review = strings(display.reviewDimensions);
  const expertise = [profile?.title, ...core, ...review, ...tags].join(' ').toLowerCase();
  const specialties = domainVocabulary.filter(w => expertise.includes(w.toLowerCase()));
  return {
    id:String(display.id),name:String(display.name),level:String(display.level),
    code:String(display.domainCode),domain:String(display.domainName || ''),
    title:String(profile?.title ?? ''), background:String(profile?.background ?? ''),
    core, review, specialties,
    achievements:display.achievements.flatMap((a:any) => strings([typeof a==='string' ? a : a?.title])),
    angle:display.angle ?? fallback?.angle, tags,
    acceptance:Math.max(0,Math.min(1,Number(display.acceptanceRate) || 0)),
  };
}
type Candidate=ReturnType<typeof discussionProfile>;
export function classifyExpertDomains(text:string) {
  const lower=text.toLowerCase();
  const matches=Object.entries(domainTerms).map(([code,words])=>({
    code,score:words.reduce((sum,w)=>sum+(lower.includes(w.toLowerCase()) ? w.length : 0),0),
  })).filter(d=>d.score>0).sort((a,b)=>b.score-a.score || a.code.localeCompare(b.code));
  return matches.map(d=>({...d,score:d.score/matches[0].score}));
}

function terms(fields: string[]) {
  return [...new Set(fields.flatMap(s => s.split(/[，,、：:。；;]/).map(w=>w.trim()).filter(w=>w.length>=2)))];
}
function scoreCandidate(expert:Candidate,text:string,domainScore:number,preferSenior:boolean) {
  const hit = (words:string[]) => terms(words).filter(w=>text.includes(w.toLowerCase()));
  const core=hit(expert.core), review=hit(expert.review);
  const tags=hit(expert.tags), achievements=hit(expert.achievements).filter(w=>w.length<=8);
  const background=hit([expert.background]).filter(w=>w.length<=10);
  const named=!!expert.name && text.includes(expert.name.toLowerCase());
  const specialties=hit(expert.specialties).filter(w=>!core.includes(w) && !tags.includes(w));
  let score=domainScore*0.3 + core.length*0.05 + review.length*0.04 + tags.length*0.08
    + achievements.length*0.04 + background.length*0.06 + specialties.length*0.08 + (named ? 0.3 : 0);
  const reasons:string[]=[];
  if (domainScore) reasons.push('领域匹配('+expert.domain+')');
  if (named) reasons.push('姓名命中');
  for (const [label,words] of [['核心思想',core],['专长',[...tags,...specialties]],['评审维度',review],['成就',achievements],['背景',background]] as const)
    if (words.length) reasons.push(label+'命中 '+words.slice(0,2).join('、'));
  if (score>0 && preferSenior && expert.level==='senior') {score+=0.1;reasons.push('特级专家');}
  score*=0.8+expert.acceptance*0.2;
  if (!core.length && !named && !tags.length && !specialties.length) score*=domainScore ? (expert.core.length ? 0.4 : 1) : 0.2;
  return {expert,score:Math.min(score,1),reason:reasons.slice(0,3).join('、')};
}

export function matchDiscussion(catalog:Candidate[],text:string,options:DiscussionOptions={}) {
  const lower=text.toLowerCase(), topK=options.topK??5;
  const domains=new Map(classifyExpertDomains(text).map(d=>[d.code,d.score]));
  const ranked=catalog.filter(e=>e.level!=='universal' && (!options.angleFilter || e.angle===options.angleFilter)
    && (!options.domainFilter || e.code===options.domainFilter || e.code.startsWith(options.domainFilter+'.')))
    .map(e=>scoreCandidate(e,lower,domains.get(e.code.split('.')[0])??0,options.preferSenior??true))
    .filter(r=>r.score>0).sort((a,b)=>b.score-a.score || a.expert.id.localeCompare(b.expert.id));
  const angles=new Set<string>(), selected=new Set<typeof ranked[number]>();
  for (const r of ranked.slice(0,topK*2)) {
    if (selected.size>=topK) break;
    if (r.expert.angle && !angles.has(r.expert.angle)) {
      angles.add(r.expert.angle); selected.add(r);
    } else if (!selected.size) selected.add(r);
  }
  for (const r of ranked) {
    if (selected.size>=topK) break;
    selected.add(r);
  }
  return [...selected].map(({expert:e,score,reason})=>({id:e.id,name:e.name,level:e.level,domain:e.domain,
    title:e.title,score:Math.round(score*100)/100,reason,core:e.core.slice(0,3)}));
}

export function expertStats(catalog:Candidate[]) {
  const groups=new Map<string,{name:string;count:number}>();
  for (const expert of catalog) {
    const group=groups.get(expert.code) ?? {name:expert.domain,count:0};
    group.count++;
    groups.set(expert.code,group);
  }
  return {total:catalog.length,seniors:catalog.filter(e=>e.level==='senior').length,domains:groups.size,
    byDomain:Object.fromEntries(groups)};
}
