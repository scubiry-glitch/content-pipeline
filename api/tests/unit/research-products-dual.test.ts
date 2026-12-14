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
