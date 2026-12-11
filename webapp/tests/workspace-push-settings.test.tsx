import React from 'react';
import {act,create} from 'react-test-renderer';
import {beforeEach,expect,it,vi} from 'vitest';
const client=vi.hoisted(()=>({get:vi.fn(),put:vi.fn(),post:vi.fn()}));
vi.mock('../src/api/client',()=>({authClient:client}));
import {WorkspacePushSettings} from '../src/pages/settings/WorkspacePushSettings';
const view={enabled:true,configured:true,revision:3,label:'工作通知',publicBaseUrl:'https://mf.renos.life',destination:'飞书群机器人（已配置）',deliveries:[]};
beforeEach(()=>{client.get.mockReset().mockResolvedValue(view);client.put.mockReset().mockResolvedValue({});client.post.mockReset();});
it('preserves a saved credential when the password field is left blank',async()=>{
 let r:ReturnType<typeof create>;await act(async()=>{r=create(<WorkspacePushSettings workspaceId="w" canEdit/>);});
 await act(async()=>{await r!.root.findByType('form').props.onSubmit({preventDefault(){}});});
 const [url,payload]=client.put.mock.calls[0];
 expect(url).toBe('/v1/meeting-notes/workspaces/w/push');expect(payload).not.toHaveProperty('webhookUrl');expect(payload.revision).toBe(3);
 expect(client.post).not.toHaveBeenCalled();
});
it('keeps push configuration and the external test action disabled for members',async()=>{
 let r:ReturnType<typeof create>;await act(async()=>{r=create(<WorkspacePushSettings workspaceId="w" canEdit={false}/>);});
 expect(r!.root.findAllByType('input').every(n=>n.props.disabled)).toBe(true);
 expect(r!.root.findAllByType('button').every(n=>n.props.disabled)).toBe(true);
 expect(client.put).not.toHaveBeenCalled();expect(client.post).not.toHaveBeenCalled();
});
