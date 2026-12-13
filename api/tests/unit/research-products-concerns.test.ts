import { it, expect } from 'vitest';
import { discoverConcerns, type Signal } from '../../src/modules/research-products/concerns.js';
const cutoff = '2026-12-13T06:00:00Z';
const row: Signal = { workspace:'w', id:'1', meeting:'a', canonical:'a', kind:'question', text:'代发业务如何考核有效户？', title:'代发业务会议', occurred:'2026-12-11T00:00:00Z' };
const find = (...items: Signal[]) => discoverConcerns('w', cutoff, items);
it('跨区、晚录入旧会、未来和自产报告不能成题', () => {
  expect(find({...row,workspace:'x'}, {...row,occurred:'2026-08-01'}, {...row,occurred:'2026-12-15'}, {...row,title:'深度学习选题 研究漏斗'})).toEqual([]);
});
it('同场只算一次，跨场重复才升级为热点', () => {
  const second = {...row,id:'2',meeting:'b'};
  expect(find(row,second)[0]).toMatchObject({kind:'决策缺口', sources:[{id:'1'}]});
  expect(find(row,{...second,canonical:'b'})[0]).toMatchObject({kind:'内部热点',sources:[{id:'1'},{id:'2'}]});
});
it('只采纳同场有两方原话的分歧，不拼接不同场景的高低判断', () => {
  const t = {...row,kind:'tension' as const};
  expect(find(t,{...t,meeting:'b',text:'审批通过率低'})).toEqual([]);
  expect(find({...t,sides:['只看户数','也要看留存']} )[0].kind).toBe('内部矛盾');
  expect(find({...t,occurred:'2026-11-01',sides:['只看户数','也要看留存']})).toEqual([]);
});
it('无外部新闻也提出可对标的问题，不复制内部敏感信息到检索建议', () => {
  const c = find({...row,text:'代发业务内部标记A123如何考核？'})[0];
  expect(c.reference).toContain('代发');
  expect(c.reference).not.toContain('A123');
});
it('同属代发但准入和有效户考核属于两项决策，不能叠加热度',()=>{
  const items=find({...row,text:'财政支付及工资代发合作是否可行？'},
    {...row,id:'2',canonical:'b',meeting:'b',text:'代发有效户的考核如何确定？'});
  expect(items.map(c=>c.kind)).toEqual(['决策缺口','决策缺口']);
  expect(items.find(c=>c.sources[0].id==='1')?.reference).toContain('财政');
  expect(items.find(c=>c.sources[0].id==='2')?.reference).toContain('有效');
});
it('不同决策不会因为业务名相同成为跨会热点',()=>{
  const items=find({...row,text:'工资代发业务切入，谨慎推进',kind:'decision'},
    {...row,id:'2',canonical:'b',meeting:'b',text:'代发有效户口径如何确定？'});
  expect(items).toHaveLength(1);
  expect(items[0].kind).toBe('决策缺口');
});
it('拓客职责划分与具体客户切入策略不能算同一决策',()=>{
  expect(find({...row,text:'代发业务如何切入？'},{...row,id:'2',canonical:'b',meeting:'b',text:'代发拓客权责如何划分？'}).every(c=>c.kind!=='内部热点')).toBe(true);
});
