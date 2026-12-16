import {it,expect} from 'vitest';
import { groupNews, trackDaily } from '../../src/modules/research-products/newsEvents.js';
import type {Daily, Evidence} from '../../src/modules/research-products/contracts.js';
const fact='截至12月10日，9家消费金融机构挂牌不良贷款，未偿本金合计超过116亿元。';
const title='消费金融机构挂牌不良贷款超116亿元';
const ev=(id:string,t=title,text=fact)=>({id,title:t,sourceId:id,quote:text,observedAt:'2026-12-15T00:00:00Z',confidentiality:'public',verification:'pending',sourceUrl:'https://example.test/'+id}) as Evidence;
it('同稿和轻微改写归到同一事件，保留出处并优先原始材料',()=>{
  const groups=groupNews([ev('1'),{...ev('2','多家消费金融机构挂牌不良贷款超116亿元 - 财经网'),verification:'single'},ev('3','今日关注 | 消金不良资产转让')]);
  expect(groups).toHaveLength(1);
  expect(groups[0].map(e=>e.id)).toEqual(['2','1','3']);
});
it('成交、流拍、数字调整、同标题不同机构以及内部原文不拼接',()=>{
  const items=[ev('1'),ev('2',title.replace('挂牌','成交'),fact.replace('挂牌','成交')),
    ev('3',title.replace('挂牌','流拍'),fact.replace('挂牌','流拍')),
    ev('4',title,fact.replace('116','117')),ev('5',title,'本月甲银行信用卡业务启动新政策'),
    {...ev('6'),confidentiality:'internal' as const}];
  expect(groupNews(items).map(g=>g.map(e=>e.id))).toEqual([['1'],['2'],['3'],['4'],['5']]);
});
it('跨期同一事实降为追踪，更新数字可以重新进入今日，合并引文且不丢来源',()=>{
  const item=(id:string,text=fact)=>({title, fact:text,evidenceIds:[id],interpretation:'判断'});
  const d:Daily={date:'2026-12-16',dateNote:'',keyData:[],gaps:[],insights:[],
    sections:[{title:'今日',items:[item('1'),item('2'),item('3',fact.replace('116','119'))]}]};
  const result=trackDaily(d,[fact]);
  expect(result.sections[0].items.map(i=>i.evidenceIds)).toEqual([['3']]);
  expect(result.sections[1].title).toContain('追踪');
  expect(result.sections[1].items[0].evidenceIds).toEqual(['1','2']);
});
it('同一事件补充新数字列为跟踪更新，挂牌转成交仍属新进展',()=>{
  const old='截至11月3日，九家测试机构挂牌资产超过128亿元，当天累计挂牌62亿元。';
  const update='截至11月3日，九家测试机构已挂牌资产超过128亿元，当天挂牌62亿元，新增期限数据为6个月。';
  const d:Daily={date:'2026-11-06',dateNote:'',keyData:[],gaps:[],insights:[],
    sections:[{title:'今天',items:[update,update.replaceAll('挂牌','成交')].map(fact=>({title:'资产转让',fact,interpretation:'判断',evidenceIds:['1']}))}]};
  const result=trackDaily(d,[old]);
  expect(result.sections.map(s=>s.title)).toEqual(['今天','追踪更新（有新增信息）']);
  expect(result.sections[1].items[0].fact).toBe(update);
});
it('同样模板中不同银行的公告不合并',()=>{
  const text='宣布调整个人银行卡积分规则并按月更新';
  expect(groupNews([ev('a','甲银行积分调整','甲银行'+text),ev('b','乙银行积分调整','乙银行'+text)])).toHaveLength(2);
});
