import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({switchWorkspace:vi.fn(),allowed:true,current:"current"}));
vi.mock('../src/contexts/AuthContext',()=>({useAuth:()=>({loading:false,currentWorkspace:{id:mocks.current},workspaces:mocks.allowed?[{id:'target'}]:[],switchWorkspace:mocks.switchWorkspace})}));
import { WorkspaceMeetingLink } from '../src/apps/meeting/WorkspaceMeetingLink';
function Destination(){return <p data-testid="destination">{useLocation().pathname}</p>;}
beforeEach(()=>{mocks.switchWorkspace.mockReset();mocks.allowed=true;mocks.current="current";});
it('switches to an authorized workspace before opening its member-only meeting',async()=>{
  let finish!:()=>void;mocks.switchWorkspace.mockImplementation(()=>new Promise<void>(r=>{finish=r;}));
  let r:ReturnType<typeof create>;
  await act(async()=>{r=create(<MemoryRouter initialEntries={['/meeting/open/m1?workspaceId=target']}><Routes>
    <Route path="/meeting/open/:id" element={<WorkspaceMeetingLink/>}/><Route path="/meeting/:id/a" element={<Destination/>}/>
  </Routes></MemoryRouter>);});
  expect(mocks.switchWorkspace).toHaveBeenCalledWith('target');
  expect(r!.root.findAllByProps({'data-testid':'destination'})).toHaveLength(0);
  await act(async()=>{mocks.current='target'; finish();});
  expect(r!.root.findByProps({'data-testid':'destination'}).children).toEqual(['/meeting/m1/a']);
});
it('does not switch workspaces or reveal a meeting to a nonmember',async()=>{
  mocks.allowed=false;let r:ReturnType<typeof create>;
  await act(async()=>{r=create(<MemoryRouter initialEntries={['/meeting/open/m1?workspaceId=target']}><Routes><Route path="/meeting/open/:id" element={<WorkspaceMeetingLink/>}/></Routes></MemoryRouter>);});
  expect(mocks.switchWorkspace).not.toHaveBeenCalled();
  expect(JSON.stringify(r!.toJSON())).toContain('尚未加入');
});

it('切换请求返回但会话仍在原工作区时，不应打开通知中的会议', async () => {
  mocks.switchWorkspace.mockResolvedValue(undefined);
  let view!: ReturnType<typeof create>;
  await act(async () => {
    view = create(<MemoryRouter initialEntries={['/meeting/open/m1?workspaceId=target']}><Routes>
      <Route path="/meeting/open/:id" element={<WorkspaceMeetingLink />} />
      <Route path="/meeting/:id/a" element={<Destination />} />
    </Routes></MemoryRouter>);
  });
  expect(view.root.findAllByProps({ 'data-testid': 'destination' })).toHaveLength(0);
  expect(JSON.stringify(view.toJSON())).toContain('无法切换');
  expect(mocks.switchWorkspace).toHaveBeenCalledTimes(1);
  act(() => view.unmount());
});
