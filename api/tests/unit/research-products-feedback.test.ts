import { expect,it,vi } from 'vitest';
import { recordFeedback } from '../../src/modules/research-products/feedback.js';
it('当前工作区锁定成品，拒绝不存在的题目，重复操作不追加记录',async()=>{
  const r = { kind:'topics',state:'ready',result:{topics:[{key:'one'}]},decisions:[] as any[] };
  const query=vi.fn(async(sql:string,args:any[])=>{
    expect(args.slice(0,2)).toEqual(['ws','id']);
    if(sql.startsWith('UPDATE')) r.decisions.push(...JSON.parse(args[2]));
    return {rows:[r]};
  });
  const set=(key:string)=>recordFeedback({query} as any,'ws','id',key,'watch','actor');
  await expect(set('missing')).rejects.toThrow();
  await set('one'); await set('one');
  expect(r.decisions).toHaveLength(1);
  expect(r.decisions[0].action).toBe('watch');
});
