import { useEffect, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { PRISM_ROOMS, findRoomBySlug, type PrismRoom } from './shared/PrismRegistry';
import { WorkspaceObjectives } from './shared/WorkspaceObjectives';
import { RoomVisual } from './shared/RoomVisual';
import { useCeoDirty, CeoDirtyBadge } from './shared/CeoDirtyBar';
import { PULSE_SOURCE_LABEL, STALE_DAYS, ageDays, agendaState, fetchRoomsPulse, priorityRoom, prismPoints, type RoomsPulse } from './shared/roomPulse';
import { AgendaButton } from './rooms/_shared/RoomHeroShared';
import type { CeoDirtyItem } from '../../api/ceoDirty';
import './ceoHome.css';

const HOME = '/ceo/internal/ceo';

export function CEOHomePane() {
  const [pulse, setPulse] = useState<RoomsPulse | null>(null);
  const [revision, setRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [runIds, setRunIds] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const { items } = useCeoDirty();

  useEffect(() => {
    const controller = new AbortController();
    fetchRoomsPulse(controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setPulse(data);
      setError(false);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => {
    if (!runIds.length) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const res = await fetch('/api/v1/ceo/brain/tasks?ids=' + runIds.join(',') + '&limit=6', { signal: controller.signal });
        if (!res.ok) throw new Error('无法读取任务进度');
        const { items } = await res.json() as { items: { id: string; state: string; metadata?: { ceoResult?: { skipped?: boolean; reason?: string } } }[] };
        if (controller.signal.aborted) return;
        const done = items.filter(r => ['failed', 'succeeded', 'cancelled'].includes(r.state));
        if (done.length === runIds.length) {
          const failed = done.filter(r => r.state !== 'succeeded').length;
          const missing = done.filter(r => r.metadata?.ceoResult?.reason === 'missing_inputs').length;
          const skipped = done.filter(r => r.metadata?.ceoResult?.skipped).length;
          setNotice(`已更新 ${done.length - failed - skipped} 个房间，${skipped - missing} 个输入无变化，${missing} 个待补资料，${failed} 个失败。`);
          setRefreshing(false);
          setRunIds([]);
          setRevision(n => n + 1);
          return;
        }
        setNotice(`已结束 ${done.length} / ${runIds.length} 个任务`);
      } catch {
        if (controller.signal.aborted) return;
        setNotice('暂时无法读取进度，正在重连…');
      }
      timer = setTimeout(poll, 1800);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [runIds]);

  async function refresh() {
    setRefreshing(true);
    setNotice('');
    try {
      const res = await fetch('/api/v1/ceo/rooms/pulse/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: false }),
      });
      const result = await res.json();
      if (!res.ok || !result.ok) throw new Error();
      setRunIds(result.items.filter((r: { runId?: string }) => r.runId).map((r: { runId: string }) => r.runId));
      setNotice(`已提交 ${result.enqueued} 个房间的更新请求`);
    } catch {
      setNotice('更新请求失败，请稍后重试');
      setRefreshing(false);
    }
  }

  const priority = pulse && priorityRoom(pulse);
  const failedRooms = pulse ? PRISM_ROOMS.filter(r => pulse.rooms[r.slug]?.loadFailed) : [];
  const failedParts = [
    ...failedRooms.map(r => r.label),
    ...(pulse?.failedSources ?? []).map(s => PULSE_SOURCE_LABEL[s]),
  ];
  const planningFailed = Boolean(pulse?.failedSources?.includes('planning'));
  return <main className="ceo-home">
    <header className="ceo-home-header">
      <h1>CEO 主页</h1>
      <nav aria-label="主页操作">
        <Link to={HOME + '/planning'}>本周议程{pulse && ` · ${planningFailed ? '—' : pulse.plannedCount} 项`} →</Link>
        <button type="button" onClick={refresh} disabled={refreshing}>{refreshing ? '正在更新…' : '刷新六室'}</button>
      </nav>
    </header>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">房间概览暂时无法读取。 <button onClick={() => setRevision(n => n + 1)}>重试</button></p>}
    {pulse && !error && failedParts.length > 0 && <p role="alert">
      {failedParts.join('、')}读取失败，下面只显示读到的部分{planningFailed && '；已办结标记可能缺失'}。
      <button onClick={() => setRevision(n => n + 1)}>重试</button>
    </p>}
    {pulse && !error && failedRooms.length === 0 && Object.values(pulse.rooms).every(room => !room?.rowId) && <div className="ceo-workspace-start">
      <p>六室尚未生成分析报告。可以先从本工作区的目标建立主线，再用会议记录对账。</p>
      <WorkspaceObjectives />
    </div>}
    {priority && <Link className="ceo-priority" to={HOME + '/' + priority.room}>
      <span>今日先看 <b>{findRoomBySlug(priority.room)?.label}</b></span>
      <strong>{priority.topQuestion || priority.headline}</strong><span aria-hidden="true">→</span>
    </Link>}
    {pulse && !error && !priority && Object.values(pulse.rooms).some(r => r?.headline) && <p className="ceo-priority-none">
      今天没有需要先看的房间：现有结论都已办结、超过 {STALE_DAYS} 天未更新，或读取失败。
    </p>}
    <div className="ceo-home-grid">
      {PRISM_ROOMS.map(room => <RoomCard key={room.id} room={room} pulse={pulse} dirty={items}
        prismFailed={Boolean(pulse?.failedSources?.includes('prisms'))}
        onSaved={() => setRevision(n => n + 1)} />)}
    </div>
    <footer><Link to={HOME + '/panorama'}>查看全景画板 →</Link>
      {pulse?.prismComputedAt && <time dateTime={pulse.prismComputedAt}>评分更新于 {new Date(pulse.prismComputedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>}
    </footer>
  </main>;
}

function RoomCard({ room, pulse, dirty, prismFailed, onSaved }: { room: PrismRoom; pulse: RoomsPulse | null; dirty: CeoDirtyItem[]; prismFailed: boolean; onSaved: () => void }) {
  const item = pulse?.rooms[room.slug];
  const points = prismPoints(item?.prismScore);
  const level = points === null ? 'unknown' : points < 40 ? 'low' : points < 70 ? 'mid' : 'high';
  const compass = room.slug === 'compass';
  return <article className="ceo-home-card" style={{
    '--room-tone': compass ? '#9EBDEF' : room.tone,
    backgroundColor: compass ? '#141B2F' : room.bg,
    color: compass ? '#E1E9FA' : room.ink,
  } as CSSProperties}>
    <RoomVisual kind={room.id} color="var(--room-tone)" />
    <header>
      <div><h2><Link to={HOME + '/' + room.slug}>{room.label}</Link></h2>
        <small>{room.room}{item?.featureName && ` · ${item.featureName}`}</small></div>
      <span className={'ceo-score ' + level} aria-label={points === null ? (prismFailed ? '评分读取失败' : '暂无评分') : `健康度 ${points} 分，满分 100 分`}>
        {points === null ? (prismFailed ? '评分读取失败' : '待评分') : <><b>{points}</b> 分</>}
      </span>
    </header>
    {item?.loadFailed
      ? <p className="ceo-room-headline" role="alert">结论读取失败，这不代表没有结论</p>
      : <p className="ceo-room-headline">{item?.headline || room.question}</p>}
    {item?.inputHint && <p>待补资料 · {item.inputHint}</p>}
    {item?.topQuestion && <p className="ceo-room-question">{item.topQuestion}</p>}
    <div className="ceo-card-footer">
      <div>
        {item?.headline && <span>{item.findingCount} 条发现{item.highSeverityCount > 0 && ` · ${item.highSeverityCount} 项高风险`}</span>}
        <CeoDirtyBadge room={room.slug} items={dirty} />
        {item?.degraded && <span title="模型生成失败，只保留了规则层结论">模型降级</span>}
        {item?.headline && item.stale
          ? <span className="ceo-stale">{ageDays(item.generatedAt) == null ? '更新时间不明' : `已 ${ageDays(item.generatedAt)} 天未更新`}</span>
          : item?.generatedAt && <time dateTime={item.generatedAt}>{new Date(item.generatedAt).toLocaleDateString('zh-CN', {month:'numeric', day:'numeric'})} 更新</time>}
      </div>
      {item && pulse && <AgendaButton key={item.agendaKey ?? item.rowId} item={item} state={agendaState(pulse, item)} onSaved={onSaved} />}
    </div>
  </article>;
}

export default CEOHomePane;
