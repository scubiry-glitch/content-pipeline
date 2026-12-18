import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WritingStatus } from '../src/pages/settings/WorkerSettings';
vi.mock('../src/api/client',()=>({default:{}}));
it('区分 Mini 接管、模型重试和实际采用',()=>{
  const html=renderToStaticMarkup(<WritingStatus writing={{
    courier:true,inbox:false,approved:true,mini:true,cooling:true,claimFailed:false,route:'local-mac',
    counts:{policy:5,written:3,local:1,retry:4,backup:2,lost:0,late:0,reasons:{angle_copy:2}},partial:false
  }}/>);
  for (const label of ['local-mac','冷却中','75%','照搬模板','Mini 写回 2','未外发 5']) expect(html).toContain(label);
});
it('缺失心跳时不虚报在线或成功率',()=>{
  const html=renderToStaticMarkup(<WritingStatus writing={null}/>);
  expect(html).toContain('未收到');
  expect(html).not.toContain('%');
});
