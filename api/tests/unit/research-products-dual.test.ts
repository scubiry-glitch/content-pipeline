import { buildTopicsHtml } from '../../src/modules/research-products/topicsReportHtml.js';
import { expect, it, vi } from 'vitest';
import { discoverConcerns, type Signal } from '../../src/modules/research-products/concerns.js';
import { runTopicPipeline } from '../../src/modules/research-products/topicPipeline.js';
import { configSchema, initialProducts, topicsSchema } from '../../src/modules/research-products/contracts.js';
import type { Run } from '../../src/modules/research-products/store.js';

const cutoff = '2026-12-12T23:00:00Z';
const topics = ['代发业务考核','宠物卡','消费贷'];
const rows = topics.map((text,i): Signal => ({ id:String(i), workspace:'w',kind:'question',text:text+' 私密123该如何改？',title:'内部会议',meeting:'m'+i,canonical:'m'+i,occurred:'2026-12-11' }));
const concerns = discoverConcerns('w',cutoff,rows);
const run = () => ({ workspace_id:'w',issue_date:'2026-12-13',kind:'topics',input:{config:{...initialProducts('99wiki').learning,requireInternalForHot:false,minHotSources:1},cutoff,concerns,evidence:[],history:[]} }) as unknown as Run;
const noCall = vi.fn(async () => {throw Error('unexpected');});
const local = {ws:'w',tx:noCall,gather:noCall,model:noCall};
it('无新闻时独立生成两条，保留出处且不外发',async()=>{
  const r=run();
  const out=await runTopicPipeline(r,local);
  expect(noCall).not.toHaveBeenCalled();
  expect(topicsSchema.parse(out).topics).toHaveLength(2);
  expect(out.funnel).toMatchObject({selected:2,candidates:3,rejectedCount:1});
  expect(out.topics[0].concern.reference).not.toContain('私密');
  expect(r.input.evidence?.map(e=>e.id)).toContain(out.topics[0].evidenceIds[0]);
});
it('关闭内部发现时不以已有线索替代缺失的公开证据', async () => {
  const r = run();
  r.input.config = configSchema.parse({ ...r.input.config, internalDiscovery: false });
  await expect(runTopicPipeline(r, local)).rejects.toThrow('本期证据为空');
  expect(r.input.concerns).toEqual(concerns);
});
it('内外共振合并，外部三类和内部两个席位独立，原文不进模型或检索',async()=>{
  const r=run();
  const ids=[1,2,3].map(i=>'00000000-0000-4000-8000-00000000000'+i);
  const cs=['当期高热','加速趋势','前瞻'].map((tier,i)=>({key:['代发业务考核','资产管理变化','人口结构变化'][i],title:'行业观察的最新情况'+i,tier,mechanism:'行业机制变动',keywords:['行业'],preliminaryIds:[ids[i]]}));
  r.input.evidence=ids.map((id,i)=>({id,title:'行业材料',quote:'2026-12-01 规模10，2026-12-12 规模20',origin:'public',channel:'公开',sourceId:id,sourceUrl:'https://test/'+i,confidentiality:'public',observedAt:cutoff,verification:'single'} as any));
  const model=vi.fn(async (_t:string,_i:string,data:any)=>data.candidate?{topic:{...data.candidate,incremental:'本期新公告',
    trend:data.candidate.tier==='加速趋势'?{metric:'规模',points:[
      {day:'2026-12-01',excerpt:'2026-12-01 规模10',evidenceId:ids[1]},
      {day:'2026-12-12',excerpt:'2026-12-12 规模20',evidenceId:ids[1]},
    ]}:undefined,
    forecast:data.candidate.tier==='前瞻'?{months:6,signal:'扩大试点',disproof:'停止试点',reviewOn:'2027-01-10'}:undefined,
    responsible:'经营',action:'对照',evidenceIds:data.candidate.preliminaryIds,gates:Object.fromEntries(Array.from({length:8},(_,i)=>['T'+(i+1),{status:'pass',reason:'证据'}])),scores:{density:6,momentum:6,importance:6,actionability:6,weighted:6},density:{N:0,S:1,L:0,R:0}}}:{candidates:cs});
  const gather=vi.fn(async()=>[]);
  const out=await runTopicPipeline(r,{...local,model,gather});
  const external = run();
  external.input.config = configSchema.parse({ ...external.input.config, internalDiscovery: false });
  external.input.evidence = r.input.evidence!.filter(e => e.sourceId);
  const preview = await runTopicPipeline(external, { ...local, model, gather });
  expect(preview.topics.map(t => t.tier)).toEqual(cs.map(c => c.tier));
  expect(preview.topics.every(t => !t.concern)).toBe(true);
  expect(preview.candidateGaps.join('')).not.toContain('内部关切');
  const html = buildTopicsHtml(r, out);
  for (const label of ['基线','后续观测','规模10','规模20','复查日 2027-01-10','扩大试点','停止试点'])
    expect(html).toContain(label);
  expect(out.topics).toHaveLength(5);
  expect(out.topics[0].concern.kind).toBe('决策缺口');
  expect(out.topics[0].concern.reconsider).toContain('留存');
  expect(out.topics[0].density.N).toBe(1);
  expect(out.funnel.candidates).toBe(out.funnel.selected+out.funnel.rejectedCount);
  expect(JSON.stringify([model.mock.calls,gather.mock.calls])).not.toContain('私密');
});
it('相同问题无新增资料时不重提',async()=>{
  const r=run();
  r.input.history=concerns.map(c=>({key:c.key,title:'前期',mechanism:'历史',date:'2026-12-12'}));
  const out=await runTopicPipeline(r,local);
  expect(out.topics).toEqual([]);
});
it('外部模型失败时保留本地议题并记录缺口',async()=>{
  const r=run();
  r.input.evidence=[{sourceId:'url',confidentiality:'public',channel:'公开',observedAt:cutoff} as any];
  const out=await runTopicPipeline(r,{...local,model:async()=>{throw Error('failed')}});
  expect(out.topics).toHaveLength(2);
  expect(out.candidateGaps.join('')).toContain('外部');
});
it('选中外部题也不能将同一报告的内部议题原文带进深挖',async()=>{
  const { studyInput } = await import('../../src/modules/research-products/dualTrack.js');
  const r=run();
  const out=await runTopicPipeline(r,local);
  const input=studyInput(r.input,out.topics[0]);
  expect(JSON.stringify(input)).not.toContain('私密');
  expect(input.config.channels).toEqual([out.topics[0].concern.reference]);
  expect(input.evidence).toBeUndefined();
});
it('内部议题新证据早于人工处置时点时不得重开',async()=>{
  const r=run();
  r.input.concernActions=Object.fromEntries(concerns.map(c=>[c.key,{action:'dismiss',at:'2026-12-12T10:00:00Z'}]));
  const result=await runTopicPipeline(r,local);
  expect(result.topics).toHaveLength(0);
});
it('显示本地日期、独立来源和足以改变动作的反证，保留原有通用检索问题', async () => {
  const r = run();
  r.input.concerns = discoverConcerns('w', cutoff, [
    { ...rows[0], text: '审批通过率应否调整', occurred: '2026-12-11T21:00:00Z' },
    { ...rows[1], text: '审批通过率如何调整', occurred: '2026-12-10' },
  ]);
  const out = await runTopicPipeline(r, local);
  const c = topicsSchema.parse(out).topics[0].concern!;
  expect(c.reference).toBe(r.input.concerns[0].reference);
  expect(c.whyNow).toContain('2026-12-12');
  expect(c.whyNow).toContain('2 份');
  expect(c.reconsider).toContain('逾期');
  const html = buildTopicsHtml(r, out);
  expect(html).toContain(c.reconsider);
  expect(html).toContain(c.whyNow);
});

it('通报口径优先于消费贷词汇，本地参照不算已引用，不导出内部原话',async()=>{
  const r=run();
  r.input.concerns=discoverConcerns('w',cutoff,[{...rows[0],text:'私密123 消费贷与信用卡的经营通报口径如何统一？'}]);
  const evidence=(n:number, title:string)=>({
    id:'00000000-0000-4000-8000-00000000000'+n, title, quote:title, sourceId:'s'+n, sourceUrl:'https://example.test/'+n,
    verification:'single', confidentiality:'public',channel:'公开',observedAt:cutoff,
  } as any);
  r.input.evidence=[evidence(1,'某银行统一客户清单与考核归属的办法'),evidence(2,'消费贷获客成本下调'),
    {...evidence(3,'某银行统一客户清单与考核归属的办法'),confidentiality:'internal'},
    {...evidence(4,'某银行统一客户清单与考核归属的办法'),observedAt:'2026-12-16'}];
  const out=await runTopicPipeline(r,{...local,model:async()=>{throw Error('offline')}});
  const t=topicsSchema.parse(out).topics[0];
  expect(t.concern?.reference).toContain('通报');
  expect(t.concern?.reference).not.toMatch(/私密|123|获客成本/);
  expect(t.concern?.reconsider).toContain('重复');
  expect(t.concern?.leads).toEqual([r.input.evidence![0].id]);
  expect(t.evidenceIds).not.toContain(r.input.evidence![0].id);
  expect(t.density?.S).toBe(0);
  expect(buildTopicsHtml(r,out)).toContain('本地对标线索');
});
it.each([
  ['高价值客群拓展目标与分支机构奖励不符','激励'],
  ['公务卡能否替代商务卡功能？','报销'],
  ['助贷转自营消费贷如何评估渠道成本？','获客成本'],
  ['机关食堂虚拟饭卡如何接入财政直付？','清算'],
])('保留具体决策方向 %s', (text,term)=>{
  expect(discoverConcerns('w',cutoff,[{...rows[0],text}])[0].reference).toContain(term);
});

it('营销礼品清单与刷卡金奖励不是经营清单或员工激励，重复标题只显示一次',async()=>{
  const {publicLeads}=await import('../../src/modules/research-products/benchmark.js');
  const hit=(id:string,title:string)=>({id,title,quote:title,sourceId:id,sourceUrl:'https://test/'+id,observedAt:cutoff,confidentiality:'public'} as any);
  const pool=[
    hit('a','银行考核调整，礼品清单扩大'),
    hit('b','银行拓展客户并增加刷卡金激励'),
    hit('c','银行统一客户清单及业绩归属'),
    hit('d','银行统一客户清单及业绩归属'),
    hit('e','银行分行客户经理拓展高价值客群的绩效激励'),
  ];
  expect(publicLeads('经营通报口径',pool,cutoff,[])).toEqual(['c']);
  expect(publicLeads('客群拓展激励',pool,cutoff,[])).toEqual(['e']);
});

it('内部对标检索要求明确确认、有效身份和当前产品审批权限',async()=>{
  const {selectTopic}=await import('../../src/modules/research-products/store.js');
  const parent=run();
  parent.state='ready';
  parent.result=await runTopicPipeline(parent,local);
  const query=vi.fn(async (sql:string)=>{
    if (sql.includes('SELECT *,')) return {rows:[parent]};
    if (sql.includes('SELECT config,revision')) return {rows:[{config:{enabled:true,approverRoles:['owner']}}]};
    throw Error('未授权的后续操作');
  });
  const select=(id:string, role:string, confirmed:boolean)=>selectTopic({query} as any,'w','run',parent.result.topics[0].key,{id,role,confirmed});
  await expect(select('owner','owner',false)).rejects.toThrow('需确认');
  await expect(select(' ','owner',true)).rejects.toThrow('需确认');
  await expect(select('m','member',true)).rejects.toThrow('无外部对标检索权限');
});
it('更名或重分类不能凭相同出处重开，新增独立来源可重开',async()=>{
  const first=await runTopicPipeline(run(),local);
  const prior=first.topics[0];
  const original=concerns.find(c=>c.key===prior.key)!;
  const renamed={...original,key:'internal-new',subject:'新分类'};
  const next=run();
  next.input.concerns=[renamed];
  next.input.priorConcernIds=prior.concern.evidenceIds;
  const repeated=await runTopicPipeline(next,local);
  expect(repeated.topics).toHaveLength(0);
  expect(repeated.rejected[0].reason).toContain('出处');
  next.input.concerns=[{...renamed,sources:[{...original.sources[0],id:'new',canonical:'new',meeting:'new',occurred:'2026-12-12'},...original.sources]}];
  expect((await runTopicPipeline(next,local)).topics).toHaveLength(1);
});
