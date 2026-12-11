import { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useBoard } from './OperationsControls';
import type { ExternalSchedules } from '../../../../api/src/kernel/operations/externalSchedules';

const time = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Australia/Sydney' }) : '未提供';
const labels: Record<string, string> = { succeeded: '执行成功', failed: '执行失败', running: '执行中', idle: '等待触发', unloaded: '未加载', unknown: '未知', recorded: '已有回执', partial: '含失败项' };
function schedule(value: string) {
  try {
    const j = JSON.parse(value);
    if (j.type === 'fixed_time') return `每日 ${j.timeOfDay}${j.weekdays ? '（指定星期）' : ''}`;
    if (j.type === 'interval') return `每 ${j.everyMs / 60000} 分钟`;
  } catch { /* launchd intervals are already readable */ }
  return value;
}
export function ExternalSchedulesView({ data }: { data: ExternalSchedules }) {
  const [source, setSource] = useState('');
  const items = data.tasks.filter(t => !source || t.source === source);
  return <section className="story-topic">
    <h2>跨来源定时任务</h2>
    <p>悉尼时间 · 读取于 {time(data.observedAt)}。本机与 T3 任务为全局管理视图，下方后台运行记录按所选工作区筛选。</p>
    <label>调度来源 <select value={source} onChange={e => setSource(e.target.value)}><option value="">全部</option><option value="t3">T3 计划任务</option><option value="launchd">本机 launchd</option></select></label>
    {data.errors.map((e, i) => <p role="alert" key={i}>{e}</p>)}
    <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', textAlign: 'left', lineHeight: 1.7 }}><thead><tr><th>任务</th><th>来源</th><th>启用</th><th>频率</th><th>状态</th><th>最近触发</th><th>下次触发</th></tr></thead><tbody>
      {items.map(t => <tr key={t.id}><td style={{ overflowWrap: 'anywhere', maxWidth: 320 }}>{t.title}</td><td>{t.source}</td><td>{t.enabled ? '是' : '否'}</td><td>{schedule(t.schedule)}</td><td>{labels[t.status] ?? t.status}{t.lastExitStatus != null ? `（退出码 ${t.lastExitStatus}）` : ''}</td><td>{time(t.lastRunAt)}</td><td>{time(t.nextRunAt)}</td></tr>)}
    </tbody></table></div>
    <p>调度执行状态与文章质检结论分别记录。launchd 未提供最近／下次触发时间时显示「未提供」。</p>
    <h3>归档批次最近回执</h3>
    {data.receipts.map(r => <article key={r.id}><strong>{r.title}</strong> · {time(r.at)} · {labels[r.status] ?? r.status}<p>{Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(' · ')}</p></article>)}
  </section>;
}
function LoadedSchedules({ revision }: { revision: number }) {
  const result = useBoard<ExternalSchedules>('/knowledge/scheduler/overview', revision);
  if (result?.error) return <p role="alert">全局调度状态读取失败。</p>;
  return result?.data ? <ExternalSchedulesView data={result.data} /> : <p>读取跨来源调度…</p>;
}

export function ExternalSchedulesSection({ revision }: { revision: number }) {
  const { user } = useAuth();
  return user?.isSuperAdmin ? <LoadedSchedules revision={revision} /> : null;
}
