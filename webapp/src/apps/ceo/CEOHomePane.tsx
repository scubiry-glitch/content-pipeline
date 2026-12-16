import { useEffect, useState, type CSSProperties } from 'react';
import { ArrowRight, ArrowUpRight, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PRISM_ROOMS, findRoomBySlug, type PrismRoom } from './shared/PrismRegistry';
import { WorkspaceObjectives } from './shared/WorkspaceObjectives';
import { RoomVisual } from './shared/RoomVisual';
import { useCeoDirty } from './shared/CeoDirtyBar';
import { PULSE_SOURCE_LABEL, STALE_DAYS, ageDays, fetchRoomsPulse, priorityRoom, prismPoints, roomStatus, type RoomsPulse } from './shared/roomPulse';
import type { CeoDirtyItem } from '../../api/ceoDirty';
import { useViewCache } from '../../shared/viewCache';
import { preloadCeoPath } from './preload';
import './ceoHome.css';

const HOME = '/ceo/internal/ceo';

export function CEOHomePane() {
  const viewCache = useViewCache();
  const [pulse, setPulse] = useState<RoomsPulse | null>(() => viewCache?.get<RoomsPulse>('ceo:pulse')?.data ?? null);
  const [revision, setRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [runIds, setRunIds] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const { items } = useCeoDirty();

  useEffect(() => {
    const controller = new AbortController();
    const hit = revision === 0 ? viewCache?.get<RoomsPulse>('ceo:pulse')?.data : undefined;
    fetchRoomsPulse(controller.signal).then(data => {
      if (controller.signal.aborted) return;
      viewCache?.set('ceo:pulse', data);
      setPulse(data);
      setError(false);
    }).catch(() => { if (!controller.signal.aborted && !hit) setError(true); });
    return () => controller.abort();
  }, [revision, viewCache]);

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
          viewCache?.invalidate('ceo:pulse');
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

  function retry() {
    setError(false);
    setRevision(n => n + 1);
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
      <h1>六室概览</h1>
      <nav aria-label="主页操作">
        <Link to={HOME + '/planning'}
          onMouseEnter={() => { void preloadCeoPath(HOME + '/planning'); }}
          onFocus={() => { void preloadCeoPath(HOME + '/planning'); }}>
          本周议程{pulse && ` · ${planningFailed ? '—' : pulse.plannedCount} 项`} <ArrowRight size={15} aria-hidden="true" />
        </Link>
        <button type="button" onClick={refresh} disabled={refreshing}><RefreshCw size={14} aria-hidden="true" />{refreshing ? '正在更新…' : '刷新六室'}</button>
      </nav>
    </header>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">房间概览暂时无法读取。 <button onClick={retry}>重试</button></p>}
    {pulse && !error && failedParts.length > 0 && <p role="alert">
      {failedParts.join('、')}暂时无法读取{planningFailed && '；已办结标记可能缺失'}。
      <button onClick={retry}>重试</button>
    </p>}
    {pulse && !error && failedRooms.length === 0 && Object.values(pulse.rooms).every(room => !room?.rowId) && <div className="ceo-workspace-start">
      <p>六室还没有分析报告。先添加目标，再结合会议记录查看进展。</p>
      <WorkspaceObjectives />
    </div>}
    {priority && <Link className="ceo-priority mf-fade-in" to={HOME + '/' + priority.room}
      onMouseEnter={() => { void preloadCeoPath(HOME + '/' + priority.room); }}
      onFocus={() => { void preloadCeoPath(HOME + '/' + priority.room); }}>
      <span>今日先看 <b>{findRoomBySlug(priority.room)?.label}</b></span>
      <strong>{priority.topQuestion || priority.headline}</strong><ArrowRight size={17} aria-hidden="true" />
    </Link>}
    {pulse && !error && !priority && Object.values(pulse.rooms).some(r => r?.headline) && <p className="ceo-priority-none">
      今天暂无优先事项。已办结、超过 {STALE_DAYS} 天未更新或读取失败的报告不参与推荐。
    </p>}
    <div className="ceo-home-grid" aria-busy={!pulse && !error}>
      {PRISM_ROOMS.map(room => <RoomCard key={room.id} room={room} pulse={pulse} dirty={items} unavailable={error}
        prismFailed={Boolean(pulse?.failedSources?.includes('prisms'))} />)}
    </div>
    <footer><Link to={HOME + '/panorama'}
      onMouseEnter={() => { void preloadCeoPath(HOME + '/panorama'); }}
      onFocus={() => { void preloadCeoPath(HOME + '/panorama'); }}>查看全景画板 <ArrowUpRight size={15} aria-hidden="true" /></Link>
      {pulse?.prismComputedAt && <time dateTime={pulse.prismComputedAt}>评分更新于 {new Date(pulse.prismComputedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>}
    </footer>
  </main>;
}

/**
 * 首页卡片只给三样东西（G-H4 / D-H5）：一句结论、一个状态、更新时间。
 * 健康分放到房名悬停提示；追问在"今日先看"里；纳入议程在房间 hero 与规划台里。
 */
function RoomCard({ room, pulse, dirty, prismFailed, unavailable }: { room: PrismRoom; unavailable: boolean; pulse: RoomsPulse | null; dirty: CeoDirtyItem[]; prismFailed: boolean }) {
  const item = pulse?.rooms[room.slug];
  const points = prismPoints(item?.prismScore);
  const status = pulse ? roomStatus(item, pulse) : { tone: 'quiet', label: unavailable ? '暂时不可用' : '读取中…' };
  const scoreHint = !pulse ? status.label : points === null ? (prismFailed ? '健康分读取失败' : '暂无健康分') : `健康分 ${points} / 100`;
  const conclusion = item?.loadFailed
    ? '暂时无法读取结论，请稍后重试。'
    : item?.headline || (item?.inputHint ? `待补资料：${item.inputHint}` : room.question);
  const age = ageDays(item?.generatedAt);
  const dirtyCount = dirty.filter(d => d.room === room.slug).length;
  const timeNotes = [item?.degraded && '模型降级', dirtyCount > 0 && '资料已更新，待重新分析'].filter(Boolean).join(' · ');
  return <article className="ceo-home-card" style={{
    '--room-tone': room.tone,
  } as CSSProperties}>
    <RoomVisual kind={room.id} color="var(--room-tone)" size={104} />
    <header>
      <h2><Link to={HOME + '/' + room.slug}
        onMouseEnter={() => { void preloadCeoPath(HOME + '/' + room.slug); }}
        onFocus={() => { void preloadCeoPath(HOME + '/' + room.slug); }}
        title={`${room.room}${item?.featureName ? ' · ' + item.featureName : ''} · ${scoreHint}`}>{room.label}</Link></h2>
      <span className={'ceo-room-status ' + status.tone} role={status.tone === 'alert' ? 'alert' : undefined}>{status.label}</span>
    </header>
    {!pulse && !unavailable ? (
      <div className="mf-loading-shell" aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
        <div className="mf-skel-block mf-skel-line" style={{ width: '88%', height: 14 }} />
        <div className="mf-skel-block mf-skel-line" style={{ width: '62%', height: 12 }} />
      </div>
    ) : (
      <p className={item?.headline ? "ceo-room-headline mf-fade-in" : "ceo-room-headline hint"}>{conclusion}</p>
    )}
    <div className="ceo-card-footer">
      {item?.headline && item.stale
        ? <span className="ceo-stale">{age == null ? '更新时间不明' : `已 ${age} 天未更新`}{timeNotes && ` · ${timeNotes}`}</span>
        : item?.generatedAt
          ? <time dateTime={item.generatedAt}>{new Date(item.generatedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} 更新{timeNotes && ` · ${timeNotes}`}</time>
          : timeNotes && <span>{timeNotes}</span>}
    </div>
  </article>;
}

export default CEOHomePane;
