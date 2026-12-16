import { expect, it, vi } from 'vitest';
import { newsHits, newsStats, nonNews, supplementNews } from '../../src/modules/research-products/newsIntake.js';
const cutoff = '2026-12-16T00:00:00Z';
const hit = (title: string, url = 'https://example.test/news', hours = 4) => ({
  url, title, publishedAt:new Date(Date.parse(cutoff)-hours*3600000).toISOString(), snippet:'新闻内容', source:'测试', relevance:1,
});
it('过滤静态目录、日历和产品营销页，保留有明确变更的公告',()=>{
  for (const t of ['日历网','2026年12月日历表','今天是什么节日','政策_中国政府网','中信途牛信用卡_中信银行信用卡中心','中国银行网站_银行卡_信用卡产品','中信银行东方航空联名卡','缤纷优惠 选你所爱 - 在线申请','某银行白金卡首刷享壕礼'])
    expect(nonNews(t),t).toBe(true);
  for(const t of ['央行发布政策调整通知','东方航空联名卡里程累积规则调整','节日消费数据发布','某银行首次发行联名卡'])
    expect(nonNews(t),t).toBe(false);
});
it('按截止时间过滤旧稿和未来稿，保留趋势窗口，优先新稿并移除跟踪参数重复项',()=>{
  const rows=[hit('旧稿','https://example.test/old',200),hit('变更','https://example.test/news?utm_source=a',15),hit('变更'),hit('未来','https://example.test/f',-1),hit('日历网')];
  expect(newsHits(rows,cutoff,7)).toEqual([rows[2]]);
  expect(newsHits(rows,cutoff,30)).toEqual([rows[2],rows[0]]);
});
it('缺新稿时只补一次，不让备用失败丢掉原有背景材料', async()=>{
  const old=hit('背景','https://example.test/a',60);
  const fresh=hit('新公告');
  const query=vi.fn(async()=>[fresh]);
  expect(await supplementNews([old],cutoff,7,query)).toEqual([fresh,old]);
  expect(await supplementNews([fresh],cutoff,7,query)).toEqual([fresh]);
  expect(query).toHaveBeenCalledTimes(1);
  expect(await supplementNews([old],cutoff,7,async()=>{throw Error('down')})).toEqual([old]);
});
it('按链接去重，分开统计近一天、三天与同标题线索，排除内部材料',()=>{
  const e=(u:string,h:number)=>({sourceId:u,sourceUrl:u,title:'同一公告',observedAt:hit('标题',u,h).publishedAt});
  expect(newsStats([e('https://a.test',2),e('https://a.test',2),e('https://b.test',5),e('https://c.test',48),e('',1)],cutoff))
    .toEqual({links24:2,links72:3,titles24:1});
});

const search = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/webSearch.js', () => ({ getWebSearchService: () => ({search}) }));

it('日报跳过日历并补查一天，已确认的内部对标不改写查询',async()=>{
  const {collect}=await import('../../src/modules/research-products/worker.js');
  const config={channels:['当日农历 节日','公开测试方向'],lookbackDays:7,timezone:'Asia/Shanghai'};
  const tx=vi.fn(async()=>{ throw Error('无合格结果时不入库'); });
  search.mockResolvedValue([hit('日历网','https://example.test/calendar',900)]);
  const daily={kind:'daily',product:'credit-daily',input:{cutoff,config}};
  await collect('ws',daily as any,tx);
  expect(search).toHaveBeenCalledTimes(2);
  expect(search.mock.calls[1][0]).toMatchObject({filters:{dateRange:'day'},maxResults:20,verifiedSearchOnly:true});
  expect(tx).not.toHaveBeenCalled();
  search.mockClear();
  await collect('ws',{kind:'study',product:'learning',input:{cutoff,publicBenchmark:true,
    config:{...config,channels:['原确认问题']}}} as any,tx);
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0][0].query).toBe('原确认问题');
});
