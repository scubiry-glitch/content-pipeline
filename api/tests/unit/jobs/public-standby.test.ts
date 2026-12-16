import {expect,it,vi} from 'vitest';
import {publicDrafts} from '../../../src/modules/content-library/moments/publicStandby.js';
const source={sourceId:'doc',sourceType:'document' as const,sourceAt:null,sourceRevision:'r',sourceTitle:'omit',passages:[{text:'测试公开段落',turn:null}]};
it('vm46 only receives public document passages after durable approval',async()=>{
  const query=vi.fn(async()=>({rows:[{id:'doc',revision:'r'}]}));
  const exchange=vi.fn(async (_:string)=>[null]);
  await expect(publicDrafts({query},'ws',[{...source,sourceType:'meeting'}],exchange)).rejects.toThrow();
  expect(exchange).not.toHaveBeenCalled();
  await publicDrafts({query},'ws',[source],exchange);
  expect(exchange).toHaveBeenCalledWith(JSON.stringify([source.passages]));
  expect(query).toHaveBeenCalledTimes(2);
});
it('does not send a source whose visibility or revision changed', async()=>{
  const exchange=vi.fn(async()=>[null]);
  await expect(publicDrafts({query:vi.fn(async()=>({rows:[]}))},'ws',[source],exchange)).rejects.toThrow('private-source');
  expect(exchange).not.toHaveBeenCalled();
});
