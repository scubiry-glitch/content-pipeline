import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import client from '../../api/client';
import './WorkerSettings.css';

type NodeInfo = {
  worker: string; instance: string; machine: string | null; build: string | null; features: string[];
  online: boolean; paused: boolean; capacity: number; free: number; heartbeat: string;
};
type Metric = {worker:string; total:number; succeeded:number; waitSec:number|null; runSec:number|null; takeovers:number};
type Panel = {
  metrics?: Metric[];
  workers: NodeInfo[];
  runs: {worker:string; module:string; state:string; total:number}[];
  tasks: {worker:string; task:string; outcome:string; leased:boolean; attempts:number}[];
  mailbox: {leased:number;due:number};
  writing?: {claimFailed:boolean;cooling:boolean;courier:boolean;inbox:boolean;approved:boolean;mini:boolean;route:string|null;partial:boolean;
    counts:{policy:number;written:number;local:number;backup:number;retry:number;lost:number;late:number;reasons:Record<string,number>}|null
  } | null;
};
const names: Record<string,string> = {
  meeting:'会议',ceo:'CEO',review:'质检',document:'公开文档',excerpt:'会议摘录',writing:'信笺写作',
  art:'配图',infographic:'信息图',enrich:'文档分析',mn:'会议',
};
const endpoint = '/meeting-notes/workers';
function Results({row}: {row?: Metric}) {
  if (!row) return <small>24 小时内暂无已结束任务</small>;
  const seconds=(n:number|null)=>n==null?'—':n+' 秒';
  return <dl className="worker-results">
    <div><dt>成功率</dt><dd>{Math.round(row.succeeded/row.total*1000)/10}% <small>({row.succeeded}/{row.total})</small></dd></div>
    <div><dt>平均排队</dt><dd>{seconds(row.waitSec)}</dd></div>
    <div><dt>平均执行</dt><dd>{seconds(row.runSec)}</dd></div>
    <div><dt>接管任务</dt><dd>{row.takeovers} 次</dd></div>
  </dl>;
}
const reasonNames: Record<string,string> = {
  expired:'任务过期','prompt-mismatch':'模板版本不符',title:'标题校验',body:'正文校验',scene:'画面描述',format:'输出格式',commentary:'评论原句',
  quote_copy:'复述原文',angle_copy:'照搬模板',model_error:'模型调用',empty:'空输出',policy:'未外发',
};
export function WritingStatus({writing:w}:Pick<Panel,'writing'>) {
  if (!w) return <p>未收到配文搬运服务的健康记录。</p>;
  const c=w.counts;
  const total=c ? c.written+c.local : 0;
  return <article className="pref-card pref-block">
    <header><b>信笺配文</b><span data-live={!!w.route}>{w.route ?? '暂无可用节点'}</span></header>
    <p>搬运服务 {w.courier?'正常':'心跳过期'} · 北京收件箱 {w.cooling?'模型调用冷却中':w.inbox?'正常':'不可用'} · Mini 备援 {w.mini?'已配置':'未就绪'}</p>
    {w.claimFailed && <p role="alert">领取配文任务失败，请核对调度状态。</p>}
    {!w.approved && <p role="alert">公开配文授权未就绪，暂停领取。</p>}
    {c && <><p>近 24 小时{w.partial?'（部分记录）':''} · 采用 {c.written} · 保留本地 {c.local} · 采用率 {total?Math.round(1000*c.written/total)/10+'%':'—'} · Mini 写回 {c.backup}</p>
      <p>未外发 {c.policy} · 重试 {c.retry} · 过期未收回 {c.lost} · 迟到 {c.late}</p>
      {Object.keys(c.reasons).length>0 && <small>按尝试计 · {Object.entries(c.reasons).map(([k,n])=>(reasonNames[k]??k)+' '+n).join(' · ')}</small>}</>}
    {!c && <small>统计暂不可用</small>}
  </article>;
}
export function WorkerSettings() {
  const [data,setData] = useState<Panel>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [refresh,setRefresh] = useState(0);
  useEffect(()=>{
    if(busy) return;
    const abort = new AbortController();
    const read = async()=>{
      try {
        const result = await client.get<Panel,Panel>(endpoint,{signal:abort.signal});
        if(!abort.signal.aborted){setData(result);setError('');}
      } catch {if(!abort.signal.aborted)setError('节点状态未更新，请检查连接。');}
    };
    void read();
    const timer = window.setInterval(read,30000);
    return ()=>{abort.abort();window.clearInterval(timer);};
  },[refresh,busy]);

  async function toggle({worker,instance,paused}:NodeInfo) {
    setBusy(true);
    try {
      setData(await client.post<Panel,Panel>(endpoint,{worker,instance,paused:!paused}));
    } catch {window.alert('未能更新节点。请核对最新实例状态后再试。');}
    finally {setBusy(false);}
  }
  return <section className="worker-settings">
    <header><h2>节点与调度</h2><button disabled={busy} onClick={()=>setRefresh(x=>x+1)}><RefreshCw size={14}/>刷新</button></header>
    <p>仅操作当前工作区。暂停后停止领取新任务，已开始的任务继续运行。每 30 秒更新。</p>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>正在读取节点…</p>}
    {data?.workers.length===0 && <p>工作区尚无注册节点。</p>}
    <p>最近 24 小时统计已结束的会议、CEO 和信息图任务。排队时间截至最后一次领取，接管按实际节点与已记录首选不一致计。数据库状态根据最近 90 秒的心跳写入判断。</p>
    {data && <WritingStatus writing={data.writing}/>}
    {data?.workers.map(w=>{
      const occupied=w.capacity-w.free;
      const jobs=data.runs.filter(r=>r.worker===w.worker).map(r=>(names[r.module]??r.module)+(r.state==='queued'?'排队':'运行')+' '+r.total);
      const tasks=data.tasks.filter(t=>t.worker===w.worker && (t.leased||t.outcome==='failed'||t.outcome==='retry'));
      return <article key={w.worker} className="pref-card pref-block">
        <header><b>{w.worker}</b><span data-live={w.online&&!w.paused}>{!w.online?'离线':w.paused?'已暂停':'在线'}</span></header>
        <small>{w.machine??'主机未上报'} · {w.build??'旧版本'} · {w.instance.slice(0,8)}</small>
        <p>{w.features.map(f=>names[f]??f).join(' · ')}{data.writing?.route===w.worker?' · 信笺写作（收件箱调度）':''}</p>
        {w.online && <div className="worker-cap"><progress max={w.capacity} value={occupied}/>占用 {occupied} / {w.capacity}</div>}
        <Results row={data.metrics?.find(m=>m.worker===w.worker)}/>
        <p>数据库心跳 · {error?'状态未知':w.online?'正常':'已过期'}</p>
        {jobs.length>0 && <p>{jobs.join(' · ')}</p>}
        {tasks.map(t=><p key={t.task}>{names[t.task]??t.task} · {t.leased?'运行中':t.outcome==='retry'?'等待重试':'失败'} · 已尝试 {t.attempts} 次</p>)}
        <footer><small>最近心跳 {new Date(w.heartbeat).toLocaleString()}</small>
          <button disabled={busy||!w.build||!!error} onClick={()=>toggle(w)}>{w.paused?'恢复接单':'暂停接单'}</button></footer>
      </article>;
    })}
    {data?.metrics?.filter(m=>!data.workers.some(w=>w.worker===m.worker)).map(m=>
      <article className="pref-card pref-block" key={m.worker}><b>{m.worker} · 未注册</b><Results row={m}/></article>)}
    {data && <p>信笺写作已领取 {data.mailbox.leased} 张，其中 {data.mailbox.due} 张租约到期。</p>}
  </section>;
}
