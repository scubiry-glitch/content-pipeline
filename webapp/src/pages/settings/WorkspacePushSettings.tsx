import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { authClient } from '../../api/client';

type Delivery = { id: string; state: string; errorCode: string | null; finishedAt: string | null };
type PushView = { enabled: boolean; configured: boolean; revision: number; label: string; publicBaseUrl: string; destination: string | null; deliveries: Delivery[] };
const labels: Record<string,string> = { pending:'待发送',sending:'发送中',sent:'已送达',failed:'发送失败',blocked:'需要保密确认',uncertain:'送达状态待确认',cancelled:'配置或会议已变更' };

export function WorkspacePushSettings({workspaceId,canEdit}:{workspaceId:string;canEdit:boolean}) {
  const endpoint='/v1/meeting-notes/workspaces/'+workspaceId+'/push';
  const [view,setView]=useState<PushView|null>(null),[enabled,setEnabled]=useState(false),[label,setLabel]=useState('会议解析通知');
  const [base,setBase]=useState('https://mf.renos.life'),[hook,setHook]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const load=useCallback(async()=>{
    const v=await authClient.get(endpoint) as unknown as PushView;
    setView(v);setEnabled(v.enabled);setLabel(v.label);setBase(v.publicBaseUrl);
  },[endpoint]);
  useEffect(()=>{setView(null);setHook('');setMessage('');void load().catch(()=>setMessage('推送配置读取失败'));},[load]);
  const save=async(e:FormEvent)=>{
    e.preventDefault();if(!view)return;setBusy(true);setMessage('');
    try{
      await authClient.put(endpoint,{revision:view.revision,enabled,label,publicBaseUrl:base,...(hook.trim()?{webhookUrl:hook.trim()}:{})});
      setHook('');await load();setMessage('推送位置已保存');
    }catch(e:any){setMessage(e?.response?.data?.message||'保存失败');}finally{setBusy(false);}
  };
  const test=async()=>{
    setBusy(true);setMessage('');
    try{
      const r=await authClient.post(endpoint+'/test',{requestId:crypto.randomUUID()}) as unknown as {delivery:Delivery};
      await load();setMessage(r.delivery.state==='sent'?'测试通知已送达飞书':labels[r.delivery.state]||'请查看推送记录');
    }catch(e:any){setMessage(e?.response?.data?.message||'测试失败');}finally{setBusy(false);}
  };
  return <section aria-label="会议解析推送" style={{marginTop:24,padding:16,background:'white',border:'1px solid #e2e8f0',borderRadius:8}}>
    <h2 style={{fontSize:16,margin:'0 0 10px'}}>会议解析推送</h2>
    <p style={{fontSize:13,color:'#64748b'}}>会议解析完成后，向本工作区配置的飞书群发送摘要和详情按钮。按钮打开本场会议的免登录只读分享页，持有链接即可查看。</p>
    {!view?<p>{message||'加载中…'}</p>:<>
      <form onSubmit={save} style={{display:'grid',gap:12}}>
        <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)} disabled={!canEdit||busy}/> 自动推送解析完成通知</label>
        <label>推送位置名称<input aria-label="推送位置名称" value={label} onChange={e=>setLabel(e.target.value)} disabled={!canEdit||busy} style={field}/></label>
        <label>飞书机器人 Webhook<input type="password" autoComplete="new-password" aria-label="飞书机器人 Webhook" value={hook} onChange={e=>setHook(e.target.value)} placeholder={view.configured?'已配置，留空保留原地址':'https://open.feishu.cn/open-apis/bot/v2/hook/…'} disabled={!canEdit||busy} style={field}/></label>
        <label>会议详情站点<input aria-label="会议详情站点" value={base} onChange={e=>setBase(e.target.value)} disabled={!canEdit||busy} style={field}/></label>
        <div style={{display:'flex',gap:10}}>
          <button type="submit" disabled={!canEdit||busy}>保存推送位置</button>
          <button type="button" disabled={!canEdit||busy||!view.configured} onClick={()=>void test()}>用最近完成会议发送测试</button>
        </div>
      </form>
      {message&&<p role="status">{message}</p>}
      {view.deliveries.length>0&&<ul>{view.deliveries.slice(0,5).map(d=><li key={d.id}>{labels[d.state]||d.state}{d.finishedAt?' · '+new Date(d.finishedAt).toLocaleString():''}</li>)}</ul>}
      {!canEdit&&<p>仅工作区所有者和管理员可修改推送位置。</p>}
    </>}
  </section>;
}
const field={display:'block',width:'100%',boxSizing:'border-box' as const,padding:'8px 10px',border:'1px solid #cbd5e1',borderRadius:6,marginTop:4};
