import { expect, it } from 'vitest';
import { classifyExpertDomains, matchDiscussion, expertStats, discussionProfile } from '../../src/modules/expert-library/discussionClassifier.js';

const profile = (id:string, angle:string, level='domain') => discussionProfile({
  expert_id:id,name:id,domain:['金融科技'],persona:{bias:['风险控制']},method:{},display_metadata:{
    level,domainCode:'E02',domainName:'金融科技',angle,profile:{title:'评审'},
    philosophy:{core:['信贷']},reviewDimensions:['银行'],acceptanceRate:0.8,
  },
});
it('文本分类支持一文多域，兼容中英文大小写，分值按最高命中归一化',()=>{
  const domains=classifyExpertDomains('人工智能 AI 与零售银行信贷风控、信用卡');
  expect(domains.map(d=>d.code)).toEqual(['E02','E07','E05']);
  expect(domains[0].score).toBe(1);
  expect(classifyExpertDomains('无对应词')).toEqual([]);
});
it('候选按相关性和视角去重排序，可筛选，通用专家只参与统计',()=>{
  const pool=[profile('E02-01','challenger'),profile('E02-02','challenger'),profile('E02-03','expander'),
    profile('S-01','synthesizer','senior'),profile('UNI-01','challenger','universal')];
  const got=matchDiscussion(pool,'银行信贷风控',{topK:3});
  expect(got).toHaveLength(3);
  expect(new Set(got.map(r=>pool.find(p=>p.id===r.id)?.angle)).size).toBe(3);
  expect(got.every(x=>x.level!=='universal' && x.score>0 && x.score<=1)).toBe(true);
  expect(matchDiscussion(pool,'信贷',{angleFilter:'expander'}).map(x=>x.id)).toEqual(['E02-03']);
  expect(matchDiscussion(pool.slice().reverse(),'银行信贷风控',{topK:3})).toEqual(got);
  expect(expertStats(pool)).toMatchObject({total:5,seniors:1,domains:1,byDomain:{E02:{count:5}}});
});
it('缺少展示字段的旧档案仍可根据本身专长匹配，空库统计为零',()=>{
  const old=discussionProfile({expert_id:'BK-1',name:'甲',domain:['房屋租赁'],persona:{bias:['长租']},method:{},display_metadata:{}});
  expect(matchDiscussion([old],'房屋租赁与长租').map(x=>x.id)).toEqual(['BK-1']);
  expect(expertStats([])).toEqual({total:0,seniors:0,domains:0,byDomain:{}});
});
it('特级身份只调整已有相关性的候选，同一个 115 编号不能给本地不同专长的专家加分',()=>{
  const senior=discussionProfile({expert_id:'S-14',name:'独立专家',domain:['消费零售'],
    display_metadata:{level:'senior',domainCode:'S',profile:{title:'消费品牌专家'}}});
  const banking=discussionProfile({expert_id:'E02-99',name:'甲',domain:['金融科技'],
    display_metadata:{level:'domain',domainCode:'E02',profile:{title:'信用卡风控专家'}}});
  expect(matchDiscussion([senior,banking],'银行信用卡风控').map(x=>x.id)).toEqual(['E02-99']);
  expect(matchDiscussion([senior,banking],'未涉及的议题')).toEqual([]);
  expect(matchDiscussion([senior,banking],'信用卡风控')[0].reason).toContain('风控');
});
