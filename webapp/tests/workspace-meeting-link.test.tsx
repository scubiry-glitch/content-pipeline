import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({switchWorkspace:vi.fn(),allowed:true}));
vi.mock('../src/contexts/AuthContext',()=>({useAuth:()=>({loading:false,currentWorkspace:{id:'current'},workspaces:mocks.allowed?[{id:'target'}]:[],switchWorkspace:mocks.switchWorkspace})}));
import { WorkspaceMeetingLink } from '../src/apps/meeting/WorkspaceMeetingLink';
function Destination(){return <p data-testid="destination">{useLocation().pathname}</p>;}
beforeEach(()=>{mocks.switchWorkspace.mockReset();mocks.allowed=true;});
it('switches to an authorized workspace before opening its member-only meeting',async()=>{
  let finish!:()=>void;mocks.switchWorkspace.mockImplementation(()=>new Promise<void>(r=>{finish=r;}));
  let r:ReturnType<typeof create>;
  await act(async()=>{r=create(<MemoryRouter initialEntries={['/meeting/open/m1?workspaceId=target']}><Routes>
    <Route path="/meeting/open/:id" element={<WorkspaceMeetingLink/>}/><Route path="/meeting/:id/a" element={<Destination/>}/>
  </Routes></MemoryRouter>);});
  expect(mocks.switchWorkspace).toHaveBeenCalledWith('target');
  expect(r!.root.findAllByProps({'data-testid':'destination'})).toHaveLength(0);
  await act(async()=>{finish();});
  expect(r!.root.findByProps({'data-testid':'destination'}).children).toEqual(['/meeting/m1/a']);
});
it('does not switch workspaces or reveal a meeting to a nonmember',async()=>{
  mocks.allowed=false;let r:ReturnType<typeof create>;
  await act(async()=>{r=create(<MemoryRouter initialEntries={['/meeting/open/m1?workspaceId=target']}><Routes><Route path="/meeting/open/:id" element={<WorkspaceMeetingLink/>}/></Routes></MemoryRouter>);});
  expect(mocks.switchWorkspace).not.toHaveBeenCalled();
  expect(JSON.stringify(r!.toJSON())).toContain('尚未加入');
});
