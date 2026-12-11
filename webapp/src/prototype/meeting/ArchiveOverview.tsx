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
  intervalSeconds: number;
  bridge: { state: string; message: string; upstreamUrl: string };
  watcher: { loaded: boolean; running: boolean; lastExitStatus: number | null };
  local: { available: boolean; error?: string; files?: number; pending?: number; retrying?: number; baseline?: number; accepted?: number; reused?: number; updatedAt?: string | null };
  counts: Record<string, number>;
  trackedMeetings: number;
  meetings: { id: string; title: string; state: string | null; finishedAt: string | null }[];
}
const when = (value?: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Australia/Sydney' }) : '尚无记录';
const states: Record<string, string> = { queued: '排队', running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消' };
const card = { border: '1px solid var(--line-2)', borderRadius: 8, padding: 18, lineHeight: 1.8 };

export function ArchiveOverviewView({ data }: { data: MeetingArchiveStatus }) {
  const l = data.local;
  return <section aria-label="会议原件流转总览">
    <h3 style={{ marginTop: 0 }}>会议原件流转</h3>
    <p style={{ color: 'var(--ink-3)', fontSize: 13 }}>数据时间 {when(data.generatedAt)}（悉尼）。监听清单按来源目录统计，会议与解析状态按当前工作区筛选。</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
      <article style={card}><h4>服务器原件 → 本机镜像</h4>
        <p>vm46 的归档来源同步到本机归档镜像。</p>
        <Link to={data.bridge.upstreamUrl}>查看原件同步记录</Link>
        <p role="status" style={{ color: data.bridge.state === 'configured' ? '#15803d' : '#b45309' }}>{data.bridge.message}</p>
      </article>
      <article style={card}><h4>会议目录 → 去重导入</h4>
        <p style={{ overflowWrap: 'anywhere' }}>{data.directory}</p>
        <p>每 {data.intervalSeconds} 秒扫描。任务{data.watcher.loaded ? '已加载' : '未加载'}，{data.watcher.running ? '正在扫描' : '当前未运行'}，最近退出码 {data.watcher.lastExitStatus ?? '未知'}。</p>
        {l.available ? <>
          <p>清单文件 {l.files} · 待处理 {l.pending} · 其中待重试 {l.retrying}</p>
          <p>初始基线指纹 {l.baseline} · 已提交解析 {l.accepted} · 复用已有会议 {l.reused}</p>
          <p>清单最近变动 {when(l.updatedAt)}</p>
        </> : <p role="alert">{l.error}</p>}
        <p style={{ color: 'var(--ink-3)', fontSize: 12 }}>相同文件指纹复用回执。基线资料保留原有结果。清单变动时间无法代表最近扫描时间，当前监听器未记录每轮心跳。</p>
      </article>
      <article style={card}><h4>导入会议 → 解析结果</h4>
        <p>当前工作区关联 {data.trackedMeetings} 场会议。</p>
        <p>{Object.entries(states).map(([key, name]) => `${name} ${data.counts[key] ?? 0}`).join(' · ')}</p>
        <p style={{ fontSize: 12 }}>按监听回执关联会议的最近一次全量解析统计。初始基线没有关联回执，未纳入此处数量。</p>
        <Link to="/meeting/generation-center?tab=queue">查看解析队列</Link>{' · '}<Link to="/meeting/library">打开会议库</Link>
      </article>
    </div>
    <h4>最近导入的会议</h4>
    {data.meetings.length === 0 ? <p>当前工作区尚无监听器关联的会议。</p> : <ul>{data.meetings.map(m => <li key={m.id} style={{ marginBottom: 10 }}>
      <Link to={`/meeting/${m.id}/a`}>{m.title}</Link>{' · '}{m.state ? states[m.state] ?? m.state : '尚无解析记录'}{' · '}{when(m.finishedAt)}
    </li>)}</ul>}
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
    <button type="button" disabled={isLoading || refreshing} onClick={refresh} style={{ float: 'right' }}>{isLoading || refreshing ? '刷新中…' : '刷新'}</button>
    {isLoading && <p>读取会议原件运行状态…</p>}
    {error && <p role="alert">读取失败，请确认超级管理员权限后重试。</p>}
    {data?.configured === false ? <p>{data.message}</p> : data && <ArchiveOverviewView data={data} />}
  </div>;
}
