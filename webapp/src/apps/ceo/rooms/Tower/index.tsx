import { RoomDetails } from '../_shared/RoomHeroShared';
// Tower 房间 · 协调 主壳
// 6 个 block (深绿色主题)
// 来源: 07-archive/会议纪要 (20260501)/tower.html

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CommitmentKanban } from './CommitmentKanban';
import { RhythmPulse } from './RhythmPulse';
import { DeficitAlert } from './DeficitAlert';
import { RhythmsTabs } from './RhythmsTabs';
import { DelayShape } from './DelayShape';
import { useGlobalScope, GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { EmptyHint, FreshnessBadge, PlanningTriageLink } from '../_shared/DataState';
import { timePanelsEnabled, visiblePanels } from '../_shared/roomPanels';

interface DashboardData {
  metric: { label: string; value: string; delta: string };
  /** null = 无样本或查询失败，后端已把 metric.value 置为 '—' */
  responsibilityClarity: number | null;
  topBlockers: Array<{ name: string; days: number; text: string; warn: boolean }>;
  /** 卡点总数：首屏最多列 5 条 */
  blockerTotal?: number;
  /** true = 卡点查询失败，必须显示「查不到」，不能渲染成「没有卡点」 */
  blockersDegraded?: boolean;
}

interface PostMeetingApi {
  last_meeting: { id: string; title: string; date: string; duration_min: number | null } | null;
  unresolved_items: Array<{ id: string; what: string; raised_by: string | null; owner_name: string | null; since_days: number }>;
}

export function Tower() {
  const navigate = useNavigate();
  // P1 去伪：透支预警依赖日历（无来源）默认隐藏；编号按可见面板重排
  const showTime = timePanelsEnabled(import.meta.env);
  const mark = Object.fromEntries(visiblePanels([
    { key: 'kanban', title: '' }, { key: 'blocker', title: '' }, { key: 'post', title: '' },
    { key: 'pulse', title: '' }, { key: 'deficit', title: '', time: true }, { key: 'rhythms', title: '' },
  ], showTime).map((x) => [x.key, x.mark])) as Record<string, string | undefined>;
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [postMeeting, setPostMeeting] = useState<PostMeetingApi | null>(null);
  // 区分「加载中 / 查询失败 / 有数据」，不再用演示数据顶替
  const [postMeetingState, setPostMeetingState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');

  const loadTower = useCallback(() => {
    const q = buildScopeQuery(scopeIds);
    Promise.all([
      fetch(`/api/v1/ceo/tower/dashboard${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/tower/post-meeting${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([d, pm]) => {
      if (d) setDash(d);
      setPostMeeting(pm as PostMeetingApi | null);
      setPostMeetingState(pm ? 'ready' : 'failed');
    }).catch(() => setPostMeetingState('failed'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  useEffect(() => {
    loadTower();
  }, [loadTower]);

  return (
    <div
      className="ceo-room"
      style={{
        minHeight: '100%',
        background: '#0A1410',
        color: '#E8EFF2',
        position: 'relative',
        fontFamily: 'var(--sans)',
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '18px 36px',
          borderBottom: '1px solid rgba(95,163,158,0.2)',
          background: 'rgba(10,20,16,0.85)',
          position: 'sticky',
          top: 0,
          zIndex: 5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: '50%',
              border: '1.5px solid #5FA39E',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 20,
              background: 'rgba(95,163,158,0.06)',
              boxShadow: '0 0 18px rgba(95,163,158,0.2) inset',
            }}
          >
            🎯
          </div>
          <div>
            <h1
              style={{
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                fontWeight: 600,
                fontSize: 22,
                margin: 0,
                color: '#E8EFF2',
              }}
            >
              Tower
            </h1>
            <div
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                letterSpacing: '0.3em',
                color: '#5FA39E',
                textTransform: 'uppercase',
                marginTop: 2,
              }}
            >
              internal · 协调 · 塔
            </div>
          </div>
        </div>

        <div
          style={{
            flex: 1,
            textAlign: 'center',
            fontFamily: 'var(--serif)',
            fontStyle: 'italic',
            fontSize: 14.5,
            color: 'rgba(232,239,242,0.7)',
            padding: '0 30px',
          }}
        >
          "谁欠谁什么? 卡在哪?"
          <FreshnessBadge room="tower" />
          {dash && (
            <span
              style={{
                marginLeft: 12,
                fontFamily: 'var(--mono)',
                fontStyle: 'normal',
                fontSize: 11,
                padding: '3px 9px',
                background: 'rgba(95,163,158,0.18)',
                borderRadius: 99,
                color: '#5FA39E',
              }}
            >
              {dash.metric?.label ?? ''} {dash.metric?.value ?? ''}
            </span>
          )}
        </div>

        <button
          onClick={() => navigate('/ceo/internal/ceo')}
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.18em',
            color: 'rgba(232,239,242,0.7)',
            textTransform: 'uppercase',
            padding: '7px 14px',
            border: '1px solid rgba(95,163,158,0.4)',
            borderRadius: 3,
            background: 'rgba(95,163,158,0.05)',
            cursor: 'pointer',
          }}
        >
          ← 回到 CEO 主页
        </button>
      </header>

      <GlobalScopeFilter />

      <main
        style={{
          display: 'grid',
          gridTemplateColumns: '1.5fr 1fr',
          gap: 20,
          padding: '24px 36px 50px',
          maxWidth: 1480,
          margin: '0 auto',
        }}
      >
        <Block num="⓪ delay shape" title="拖延的形状 · 逾期不是随机的" meta="根据承诺账本 · 每周更新" spanFull>
          <DelayShape />
        </Block>

        <RoomDetails label="承诺看板与团队节奏">
          <Block num={`${mark.kanban} commitment kanban`} title="承诺看板 · 谁欠谁什么" meta="默认近 60 天活跃 · 支持就地办结/排期/作废" spanFull>
            <PlanningTriageLink />
            <CommitmentKanban onChanged={loadTower} />
          </Block>

          <Block
            num={`${mark.blocker} blocker radar`}
            title="卡点雷达 · 超期/无人接"
            meta={
              dash?.blockersDegraded
                ? '查询失败'
                : (dash?.blockerTotal ?? 0) > (dash?.topBlockers.length ?? 0)
                ? `${dash?.topBlockers.length ?? 0} / 共 ${dash?.blockerTotal} 个红点`
                : `${dash?.topBlockers.length ?? 0} 个红点`
            }
          >
            <BlockerList items={dash?.topBlockers ?? []} degraded={dash?.blockersDegraded ?? false} />
          </Block>

          <Block num={`${mark.post} post-meeting card`} title="会后 10 分钟卡 · 上次未关闭项" meta={postMeeting?.last_meeting?.title ?? '近期无会议'}>
            <PostMeetingCard api={postMeeting} state={postMeetingState} />
          </Block>

          <Block num={`${mark.pulse} rhythm pulse`} title="节奏脉搏 · 这周对吗" meta="滚动 8 周">
            <RhythmPulse />
          </Block>

          {mark.deficit && (
            <Block num={`${mark.deficit} deficit alert`} title="透支预警 · 个人精力预算" meta="本周 · 估算（未接日历）">
              <DeficitAlert />
            </Block>
          )}

          <Block num={`${mark.rhythms} rhythms`} title="节奏视图" meta={showTime ? '团队 / 个人 双 tab' : '团队'} spanFull>
            <RhythmsTabs showPersonal={showTime} />
          </Block>
        </RoomDetails>
      </main>
    </div>
  );
}

function BlockerList({
  items,
  degraded,
}: {
  items: Array<{ name: string; days: number; text: string; warn: boolean }>;
  degraded: boolean;
}) {
  // G-T2：查不到 ≠ 没有。失败时不能渲染「承诺均在掌控中」这种反事实安慰
  if (degraded) {
    return <Placeholder>卡点查询失败，先看承诺看板。这不代表当前没有卡点。</Placeholder>;
  }
  if (items.length === 0) {
    return (
      <Placeholder>
        当前无超期卡点。承诺均在掌控中。
      </Placeholder>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {items.map((b, i) => (
        <div
          key={i}
          style={{
            padding: '10px 12px',
            background: b.warn ? 'rgba(196,155,77,0.08)' : 'rgba(196,106,80,0.08)',
            border: `1px solid ${b.warn ? 'rgba(196,155,77,0.4)' : 'rgba(196,106,80,0.4)'}`,
            borderLeft: `3px solid ${b.warn ? '#C49B4D' : '#C46A50'}`,
            borderRadius: '0 3px 3px 0',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              marginBottom: 4,
            }}
          >
            <span style={{ fontFamily: 'var(--serif)', fontSize: 13, color: '#E8EFF2', fontStyle: 'italic' }}>
              {b.name}
            </span>
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 10,
                color: b.warn ? '#FFD9A0' : '#FFB89A',
                fontWeight: 600,
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {b.days} 天
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: 'rgba(232,239,242,0.7)', lineHeight: 1.55 }}>{b.text}</div>
        </div>
      ))}
    </div>
  );
}

interface PostMeetingApi {
  last_meeting: { id: string; title: string; date: string; duration_min: number | null } | null;
  unresolved_items: Array<{ id: string; what: string; raised_by: string | null; owner_name: string | null; since_days: number }>;
}

function PostMeetingCard({ api, state }: { api: PostMeetingApi | null; state: 'loading' | 'ready' | 'failed' }) {
  if (state === 'loading') return <EmptyHint>加载中…</EmptyHint>;
  if (state === 'failed' || !api) return <EmptyHint>会后 10 分钟卡查询失败，请稍后重试</EmptyHint>;

  const meeting = api.last_meeting;
  const items = api.unresolved_items ?? [];
  if (!meeting) {
    return <EmptyHint>近 30 天无录入会议</EmptyHint>;
  }
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(232,239,242,0.5)', padding: '6px 0', borderBottom: '1px solid rgba(95,163,158,0.18)', marginBottom: 10 }}>
        <span>
          <b style={{ color: '#5FA39E' }}>{meeting.title}</b> · {meeting.date?.slice(5, 10)} · {meeting.duration_min ?? '?'} min
        </span>
        <span>{items.length} 项未闭</span>
      </div>
      {items.length === 0 && <div style={{ fontSize: 12, color: 'rgba(232,239,242,0.45)', fontStyle: 'italic' }}>无未关闭项</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.slice(0, 5).map((it) => {
          const due = it.since_days >= 7;
          return (
            <div key={it.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0', fontSize: 12.5, color: 'rgba(232,239,242,0.85)' }}>
              <span style={{ width: 12, height: 12, marginTop: 3, borderRadius: 3, border: due ? '1.5px solid #C49B4D' : '1.5px solid rgba(95,163,158,0.4)', flexShrink: 0 }} />
              <div style={{ flex: 1, lineHeight: 1.5 }}>
                {it.what}
                <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: due ? '#C49B4D' : 'rgba(232,239,242,0.5)', marginTop: 2, letterSpacing: 0.2 }}>
                  RSP: {it.owner_name ?? it.raised_by ?? '?'} · {it.since_days} 天前
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface BlockProps {
  num: string;
  title: string;
  meta?: string;
  spanFull?: boolean;
  children: React.ReactNode;
}

function Block({ num, title, meta, spanFull, children }: BlockProps) {
  return (
    <section
      className="ceo-room-block"
      style={{
        background: 'rgba(0,0,0,0.25)',
        border: '1px solid rgba(95,163,158,0.18)',
        borderRadius: 4,
        padding: '22px 24px',
        gridColumn: spanFull ? '1 / -1' : undefined,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 12,
          marginBottom: 14,
          paddingBottom: 10,
          borderBottom: '1px solid rgba(95,163,158,0.18)',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 10,
            letterSpacing: '0.2em',
            color: '#5FA39E',
            textTransform: 'uppercase',
          }}
        >
          {num}
        </span>
        <span
          style={{
            fontFamily: 'var(--serif)',
            fontStyle: 'italic',
            fontSize: 18,
            fontWeight: 600,
            color: '#E8EFF2',
            flex: 1,
          }}
        >
          {title}
        </span>
        {meta && (
          <span
            style={{
              fontFamily: 'var(--mono)',
              fontSize: 10,
              color: 'rgba(232,239,242,0.4)',
              letterSpacing: '0.1em',
            }}
          >
            {meta}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        padding: '20px 18px',
        background: 'rgba(95,163,158,0.05)',
        border: '1px dashed rgba(95,163,158,0.3)',
        borderRadius: 4,
        fontFamily: 'var(--serif)',
        fontStyle: 'italic',
        fontSize: 13,
        color: 'rgba(232,239,242,0.6)',
        lineHeight: 1.7,
      }}
    >
      {children}
    </div>
  );
}

export default Tower;
