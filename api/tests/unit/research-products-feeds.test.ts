import { expect, it, vi } from 'vitest';
import { scanFeeds, financeChannels, createFeedPoller } from '../../src/modules/research-products/financeFeeds.js';
const now = new Date('2026-12-16T00:00:00Z');
const pbc = '/goutongjiaoliu/113456/113469/2026121514500148849/index.html';
const xml = (url:string, title='银行发布消费信贷公告') => `<rss version="2.0"><channel><title>测试</title>
  <item><title>${title}</title><link>${url}</link><description>公开资料</description>
  <pubDate>Tue, 15 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
const read = vi.fn(async (url:string) => {
  if (url.endsWith(pbc)) return '<table scope="zkhlAisiteArticleContent">导航</table><div id="zoom"><p>央行公开政策全文供核对。</p></div>';
  if (url.includes('pbc.gov.cn')) return [pbc,'https://other.test/1','//other.test/x'].map(path =>
    `<td><a href="${path}">银行政策发布</a></font><span>2026-12-15</span></td>`).join('');
  if (url.includes('boc.cn')) return '<li><a href="./202612/t20261217_25709222.html">未来公告</a><span>[ 2026-12-17 ]</span></li>';
  if (url.includes('chinanews')) return xml('https://www.chinanews.com.cn/cj/2026/12-15/123.shtml');
  throw Error('offline');
});
it('直采固定地址，跳过跨站和未来稿，保留失败来源，摘要不冒充原文',async()=>{
  const r=await scanFeeds(now, read);
  expect(r.items.map(e=>e.entry.title).sort()).toEqual(['银行政策发布','银行发布消费信贷公告'].sort());
  expect(r.items.find(e=>e.publication.url.endsWith(pbc))?.entry).toMatchObject({verification:'single',quote:'央行公开政策全文供核对。'});
  expect(r.items.find(e=>e.entry.title.includes('消费'))?.entry.verification).toBe('pending');
  expect(r.gaps.join('')).toContain('香港');
  expect(JSON.stringify(read.mock.calls)).not.toContain('other.test');
});
it('行业扩展仅在明确开启的常规报期启用',()=>{
  expect(financeChannels('study',true)).toEqual([]);
  expect(financeChannels('topics',false)).toEqual([]);
  expect(financeChannels('daily',true).join('')).toContain('信用卡');
  expect(financeChannels('topics',true).join('')).toContain('金融科技');
});
it('订阅按工作区启用，禁用不采集，轮询不会重复处理同一时段',async()=>{
  const poll = createFeedPoller();
  const scan=vi.fn(async()=>({items:[],gaps:[]}));
  const tx=async (ws:string,fn:any)=>fn({query:async (_sql:string,args:unknown[])=>{
    expect(args[0]).toBe(ws);
    return { rows: ws==='enabled' ? [{product:'learning'}] : [] };
  }});
  await poll(tx,'other',now,scan);
  expect(scan).not.toHaveBeenCalled();
  await poll(tx,'enabled',now,scan);
  await poll(tx,'enabled',now,scan);
  expect(scan).toHaveBeenCalledTimes(1);
});
