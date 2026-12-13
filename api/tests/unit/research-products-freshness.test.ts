import {expect,it,vi} from 'vitest';
import { verifiedResearchSearch, freshnessGap } from '../../src/modules/research-products/publicSearch.js';

it('首选服务失败时仍强制只用真实检索，未配置备用服务时保留失败',async()=>{
  const search=vi.fn(async()=>{throw Error('down')});
  const searchWithDeepSeek=vi.fn(async()=>[{title:'真实材料'}]);
  const service={search,searchWithDeepSeek} as any;
  const hits=await verifiedResearchSearch(service,'行业公开新闻',true);
  expect(hits[0].title).toBe('真实材料');
  expect(searchWithDeepSeek).toHaveBeenCalledWith(expect.objectContaining({verifiedSearchOnly:true,query:'行业公开新闻'}),10);
  await expect(verifiedResearchSearch(service,'行业公开新闻',false)).rejects.toThrow('down');
});
it('不把旧证据、未来材料或本地文档当作近三日新闻',()=>{
  const cutoff='2026-12-13T00:00:00Z';
  const e=(observedAt:string,sourceId:string|null='p')=>({observedAt,sourceId});
  expect(freshnessGap([e('2026-12-08'),e('2026-12-14'),e('2026-12-12',null)],cutoff)).toContain('72');
  expect(freshnessGap([e('2026-12-12')],cutoff)).toBeUndefined();
});
