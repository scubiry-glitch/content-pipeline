import './ArchiveOverview.css';
import { useState } from 'react';
import useSWR from 'swr';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { meetingNotesApi } from '../../api/meetingNotes';

export interface MeetingArchiveStatus {
  configured?: boolean;
  message?: string;
  generatedAt: string;
  directory: string;
  upstream?: { server: string; sourceDirectory: string; mirrorDirectory: string };
  intervalSeconds: number;
  bridge: { state: string; message: string; upstreamUrl: string; at?: string; counts?: Record<string, number> };
  watcher: { loaded: boolean; running: boolean; lastExitStatus: number | null };
  local: { available: boolean; error?: string; files?: number; pending?: number; retrying?: number; baseline?: number; accepted?: number; reused?: number; updatedAt?: string | null };
  counts: Record<string, number>;
  trackedMeetings: number;
  meetings: { id: string; title: string; state: string | null; finishedAt: string | null }[];
}
const when = (value?: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Australia/Sydney' }) : '尚无记录';
const states: Record<string, string> = { queued: '排队', running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消' };
function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="archive-stat-row"><span>{label}</span><strong>{value}</strong></div>;
}
export function ArchiveOverviewView({ data }: { data: MeetingArchiveStatus }) {
  const l = data.local;
  const transferred = (data.bridge.counts?.copied ?? 0) + (data.bridge.counts?.already_copied ?? 0);
  return <section className="meeting-archive" aria-label="会议原件流转总览">
    <div className="archive-heading"><div><h3>会议原件流转</h3><p className="archive-caption">更新于 {when(data.generatedAt)}（悉尼）· 按当前工作区查看</p></div></div>
    <div className="archive-stage-grid">
      <article className="archive-stage"><h4>服务器原件 → 本机镜像</h4>
        <Line label="服务器" value={data.upstream?.server ?? 'vm46'} />
        <div className="archive-path-label">原件目录</div><code className="archive-path">{data.upstream?.sourceDirectory ?? '未提供'}</code>
        <div className="archive-path-label">本机镜像</div><code className="archive-path">{data.upstream?.mirrorDirectory ?? '未提供'}</code>
        <div style={{ marginTop: 14 }}><Line label="转存到会议目录" value={<span className={`archive-status ${data.bridge.state === 'configured' ? '' : 'warn'}`}>{data.bridge.state === 'configured' ? '已接通' : '需检查'}</span>} /></div>
        {data.bridge.at && <><Line label="最近转存" value={when(data.bridge.at)} /><Line label="本轮转存原件" value={transferred} /></>}
        {data.bridge.state !== 'configured' && <p className="archive-alert" role="status">{data.bridge.message}</p>}
        <div className="archive-links"><Link to={data.bridge.upstreamUrl}>查看原件同步记录 →</Link></div>
      </article>
      <article className="archive-stage"><h4>会议目录 → 去重导入</h4>
        <div className="archive-path-label">监听目录</div><code className="archive-path">{data.directory}</code>
        <div style={{ marginTop: 14 }}><Line label="扫描频率" value={`每 ${data.intervalSeconds} 秒`} /><Line label="监听任务" value={<span className={`archive-status ${data.watcher.loaded ? '' : 'warn'}`}>{data.watcher.loaded ? data.watcher.running ? '正在扫描' : '已加载' : '未加载'}</span>} /><Line label="最近退出码" value={data.watcher.lastExitStatus ?? '未知'} /></div>
        {l.available ? <><Line label="清单文件" value={l.files} /><Line label="待处理 / 其中待重试" value={`${l.pending} / ${l.retrying}`} /><Line label="初始基线指纹" value={l.baseline} /><Line label="已提交解析 / 复用会议" value={`${l.accepted} / ${l.reused}`} /><Line label="清单最近变动" value={when(l.updatedAt)} /></> : <p role="alert" className="archive-alert">{l.error}</p>}
        <p className="archive-note">相同指纹复用回执，保留已有分析。清单变动时间无法代表最近扫描时间，监听器尚无每轮心跳。</p>
      </article>
      <article className="archive-stage"><h4>导入会议 → 解析结果</h4>
        <Line label="已关联会议" value={`${data.trackedMeetings} 场`} />
        {Object.entries(states).map(([key, name]) => <Line key={key} label={name} value={data.counts[key] ?? 0} />)}
        <p className="archive-note">统计监听回执关联会议的最近一次全量解析。初始基线没有关联回执，未纳入此处数量。</p>
        <div className="archive-links"><Link to="/meeting/generation-center?tab=queue">解析队列 →</Link><Link to="/meeting/library">会议库 →</Link></div>
      </article>
    </div>
    <div className="archive-meetings"><h4>最近导入的会议</h4>
      {data.meetings.length === 0 ? <p className="archive-empty">当前工作区尚无监听器关联的会议。</p> : data.meetings.map(m => <div className="archive-meeting-row" key={m.id}>
        <Link to={`/meeting/${m.id}/a`}>{m.title}</Link><span className={`archive-status ${m.state === 'failed' ? 'error' : m.state === 'succeeded' ? '' : 'warn'}`}>{m.state ? states[m.state] ?? m.state : '无解析记录'}</span><time>{when(m.finishedAt)}</time>
      </div>)}
    </div>
  </section>;
}

export function ArchiveOverview() {
  const { user, currentWorkspace } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const { data, error, isLoading, mutate } = useSWR(user?.isSuperAdmin && currentWorkspace ? ['meeting-archive-status', currentWorkspace.id] : null, () => meetingNotesApi.archiveStatus(), { refreshInterval: 60000 });
  async function refresh() {
    setRefreshing(true);
    try { await mutate(); } finally { setRefreshing(false); }
  }
  if (!user?.isSuperAdmin) return <p>会议原件运行状况需要超级管理员权限。</p>;
  if (!currentWorkspace) return <p>请先选择工作区。</p>;
  return <div>
    <div className="archive-toolbar"><button type="button" disabled={isLoading || refreshing} onClick={refresh}>{isLoading || refreshing ? '刷新中…' : '刷新'}</button></div>
    {isLoading && <p>读取会议原件运行状态…</p>}
    {error && <p role="alert">读取失败，请确认超级管理员权限后重试。</p>}
    {data?.configured === false ? <p>{data.message}</p> : data && <ArchiveOverviewView data={data} />}
  </div>;
}
