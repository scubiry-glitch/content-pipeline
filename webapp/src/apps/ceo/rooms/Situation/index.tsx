import { RoomDetails } from '../_shared/RoomHeroShared';
// Situation 房间 · 各方 主壳 (navy + amber 主题)
// 来源: 07-archive/会议纪要 (20260501)/situation.html

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { StakeholderHeatmap } from './StakeholderHeatmap';
import { SignalWall } from './SignalWall';
import { RubricMatrix } from './RubricMatrix';
import { BlindspotRadar } from './BlindspotRadar';
import { useGlobalScope, GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { FreshnessBadge, LoadError, loadErrorText, readRoomJson } from '../_shared/DataState';

// 视野时序的三个时间窗（纯 UI tab，事件内容来自 /situation/horizon）
const HORIZON_TABS = [
  { id: 'now', label: '本周' },
  { id: 'q3', label: 'Q3 临近' },
  { id: 'long', label: '长尾' },
];

interface DashboardData {
  metric: { label: string; value: string; delta: string };
  coverage: { covered: number; total: number; missing: string[] };
  signalCount: number;
}

// API /situation/blindspots 返回 {items: [{name, narrative, severity, suggested_action, ...}]}
// fixture BLINDSPOTS 是 {kind, text}. 适配字段.
interface BlindspotApi { name?: string; kind?: string; narrative?: string; text?: string; severity?: string; suggested_action?: string }
interface HorizonEvent { date: string; kind: string; title: string }

const HORIZON_TAB_TO_RANGE: Record<string, 'near' | 'mid' | 'far'> = {
  now: 'near',
  q3: 'mid',
  long: 'far',
};

export function Situation() {
  const navigate = useNavigate();
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [blindspots, setBlindspots] = useState<BlindspotApi[] | null>(null);
  const [horizonEvents, setHorizonEvents] = useState<HorizonEvent[] | null>(null);
  const [horizon, setHorizon] = useState<string>(HORIZON_TABS[0].id);
  /** 读取失败原因：dashboard / blindspots / horizon。失败不得显示成"暂无"或"覆盖完整" */
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [alarmsOpen, setAlarmsOpen] = useState(false);
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');

  const loadSituation = useCallback(() => {
    const q = buildScopeQuery(scopeIds);
    Promise.allSettled([
      fetch(`/api/v1/ceo/situation/dashboard${q}`).then(readRoomJson),
      fetch(`/api/v1/ceo/situation/blindspots${q}`).then(readRoomJson),
    ]).then(([d, b]) => {
      setDash(d.status === 'fulfilled' ? d.value : null);
      setBlindspots(b.status === 'fulfilled' ? ((b.value?.items ?? []) as BlindspotApi[]) : null);
      setFailed((prev) => {
        const next = { ...prev };
        delete next.dashboard; delete next.blindspots;
        if (d.status === 'rejected') next.dashboard = loadErrorText(d.reason);
        if (b.status === 'rejected') next.blindspots = loadErrorText(b.reason);
        return next;
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  useEffect(() => {
    loadSituation();
  }, [loadSituation]);

  // 切换 horizon tab 时重新拉对应 range 的事件
  useEffect(() => {
    const range = HORIZON_TAB_TO_RANGE[horizon] ?? 'near';
    let cancelled = false;
    const sep = scopeIds.length === 0 ? '?' : '&';
    fetch(`/api/v1/ceo/situation/horizon${buildScopeQuery(scopeIds)}${sep}range=${range}`)
      .then(readRoomJson)
      .then((d) => {
        if (cancelled) return;
        setHorizonEvents((d?.events as HorizonEvent[]) ?? []);
        setFailed((prev) => { const next = { ...prev }; delete next.horizon; return next; });
      })
      .catch((e) => {
        if (cancelled) return;
        setHorizonEvents(null);
        setFailed((prev) => ({ ...prev, horizon: loadErrorText(e) }));
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, horizon]);

  return (
    <div
      className="ceo-room"
      style={{
        minHeight: '100%',
        background: '#0E1428',
        color: '#FDF3D4',
        fontFamily: 'var(--sans)',
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '18px 36px',
          borderBottom: '1px solid rgba(255,200,87,0.18)',
          background: 'rgba(14,20,40,0.85)',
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
              border: '1.5px solid #FFC857',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 20,
              background: 'rgba(255,200,87,0.05)',
              boxShadow: '0 0 18px rgba(255,200,87,0.2) inset',
            }}
          >
            🌐
          </div>
          <div>
            <h1
              style={{
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                fontWeight: 600,
                fontSize: 22,
                margin: 0,
                color: '#FDF3D4',
              }}
            >
              Situation
            </h1>
            <div
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                letterSpacing: '0.3em',
                color: '#FFC857',
                textTransform: 'uppercase',
                marginTop: 2,
              }}
            >
              internal · 各方 · 时局图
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
            color: 'rgba(253,243,212,0.7)',
            padding: '0 30px',
          }}
        >
          "外面在发生什么?"
          <FreshnessBadge room="situation" />
          {dash && (
            <span
              style={{
                marginLeft: 12,
                fontFamily: 'var(--mono)',
                fontStyle: 'normal',
                fontSize: 11,
                padding: '3px 9px',
                background: 'rgba(255,200,87,0.15)',
                borderRadius: 99,
                color: '#FFC857',
              }}
            >
              {dash.metric?.label ?? ''} {dash.metric?.value ?? ''}
              {dash.metric?.delta && dash.metric.delta !== '齐' && ` · ${dash.metric.delta}`}
            </span>
          )}
          {failed.dashboard && (
            <span role="alert" title={failed.dashboard} style={{ marginLeft: 12, fontFamily: 'var(--mono)', fontStyle: 'normal', fontSize: 11, color: '#E07A5F' }}>
              态势指标读取失败
            </span>
          )}
        </div>

        <button
          onClick={() => navigate('/ceo/internal/ceo')}
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.18em',
            color: 'rgba(253,243,212,0.7)',
            textTransform: 'uppercase',
            padding: '7px 14px',
            border: '1px solid rgba(255,200,87,0.4)',
            borderRadius: 3,
            background: 'rgba(255,200,87,0.05)',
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
          gridTemplateColumns: '1fr 1fr',
          gap: 20,
          padding: '24px 36px 50px',
          maxWidth: 1480,
          margin: '0 auto',
        }}
      >
        <Block num="⓪ blindspot radar" title="盲区雷达 · 外面有资料，会上没在看" meta="对照研报与近期会议 · 每周更新" spanFull>
          <BlindspotRadar />
        </Block>

        <RoomDetails label="相关方、外部信号与视野变化">
          <Block num="① stakeholder heat" title="利益相关方热力图 · 谁在升温" meta="根据会议与外部资料更新" spanFull>
            <StakeholderHeatmap onChanged={loadSituation} />
          </Block>

          <Block num="② signal wall" title="外部信号墙" meta={`会议外部信号 + 知识库研报 · ${dash ? dash.signalCount ?? 0 : '—'} 条`}>
            <SignalWall />
          </Block>

          <Block num="③ rubric matrix" title="综合与业务线评分" meta="5 维 · 点击行查看评分依据">
            <RubricMatrix />
          </Block>

          <section
            className="ceo-room-block"
            style={{
              background: 'rgba(0,0,0,0.22)',
              border: '1px solid rgba(255,200,87,0.16)',
              borderRadius: 4,
              padding: '14px 24px',
              gridColumn: '1 / -1',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 10, letterSpacing: '0.2em', color: '#FFC857', textTransform: 'uppercase' }}>
                ④ coverage alarms
              </span>
              <span style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 15, fontWeight: 600, color: '#FDF3D4', flex: 1 }}>
                规则型覆盖度补充警报
                <span style={{ fontFamily: 'var(--mono)', fontStyle: 'normal', fontSize: 10, color: 'rgba(253,243,212,0.5)', marginLeft: 10 }}>
                  与顶部 ⓪ 盲区雷达互补 · {blindspots ? blindspots.length : '—'} 条
                </span>
              </span>
              <button
                type="button"
                onClick={() => setAlarmsOpen((v) => !v)}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 10,
                  padding: '4px 10px',
                  border: '1px solid rgba(255,200,87,0.35)',
                  borderRadius: 3,
                  background: 'rgba(255,200,87,0.06)',
                  color: '#FFC857',
                  cursor: 'pointer',
                }}
              >
                {alarmsOpen ? '收起 ▲' : `展开明细 (${blindspots ? blindspots.length : '—'}) ▼`}
              </button>
            </div>
            {alarmsOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(255,200,87,0.14)' }}>
                {(blindspots ?? []).map((b: any, i) => {
                  // API 字段 {name, narrative, severity, suggested_action}
                  const head = String(b.kind ?? b.name ?? '');
                  const body = String(b.text ?? b.narrative ?? '');
                  const action = String(b.suggested_action ?? '');
                  return (
                    <div key={i} style={{ padding: '10px 12px', background: 'rgba(196,106,80,0.08)', border: '1px solid rgba(196,106,80,0.3)', borderLeft: '3px solid #C46A50', borderRadius: '0 3px 3px 0' }}>
                      <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#FFB89A', marginBottom: 4, letterSpacing: 0.2 }}>
                        ⚠️ {head}
                      </div>
                      <div style={{ fontSize: 12.5, color: 'rgba(253,243,212,0.85)', lineHeight: 1.5 }}>
                        {body}
                      </div>
                      {action && (
                        <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(255,184,154,0.7)', marginTop: 6, fontStyle: 'italic' }}>
                          → {action}
                        </div>
                      )}
                    </div>
                  );
                })}
                {failed.blindspots && (
                  <LoadError what="覆盖度警报" reason={failed.blindspots} onRetry={loadSituation} />
                )}
                {!failed.blindspots && blindspots && blindspots.length === 0 && (
                  <div style={{ padding: '12px', fontSize: 12, color: 'rgba(253,243,212,0.45)', fontStyle: 'italic', fontFamily: 'var(--serif)' }}>
                    暂无触发盲点 — coverage 完整、单点依赖低、判断量充足。
                  </div>
                )}
              </div>
            )}
          </section>

          {/* P3：外脑视角归入董事会「外脑批注」，态势只保留外部数据视图 */}

          <Block num="⑤ horizon" title="视野时序" meta="回看近 7 / 30 / 90 天信号" spanFull>
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              {HORIZON_TABS.map((t) => {
                const active = horizon === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setHorizon(t.id)}
                    style={{
                      padding: '6px 14px',
                      border: `1px solid ${active ? '#FFC857' : 'rgba(255,200,87,0.2)'}`,
                      background: active ? 'rgba(255,200,87,0.12)' : 'transparent',
                      color: active ? '#FFC857' : 'rgba(253,243,212,0.6)',
                      fontFamily: 'var(--serif)',
                      fontStyle: active ? 'normal' : 'italic',
                      fontSize: 12,
                      fontWeight: active ? 600 : 500,
                      borderRadius: 4,
                      cursor: 'pointer',
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(() => {
                if (failed.horizon) {
                  return <LoadError what="视野时序" reason={failed.horizon} />;
                }
                if (!horizonEvents || horizonEvents.length === 0) {
                  return (
                    <div style={{ padding: '12px', fontSize: 12, color: 'rgba(253,243,212,0.5)', fontFamily: 'var(--serif)', fontStyle: 'italic' }}>
                      暂无 {horizon === 'now' ? '本周' : horizon === 'q3' ? '近 30 天' : '90 天内'} 事件
                    </div>
                  );
                }
                return horizonEvents.map((e, i) => (
                  <div key={i} style={{ padding: '8px 12px', background: 'rgba(255,200,87,0.05)', borderLeft: '2px solid rgba(255,200,87,0.4)', fontSize: 12.5, color: 'rgba(253,243,212,0.85)', fontFamily: 'var(--serif)', fontStyle: 'italic' }}>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(255,200,87,0.7)', marginRight: 8 }}>
                      {(e.date ?? '').slice(0, 10)} · {e.kind}
                    </span>
                    {e.title}
                  </div>
                ));
              })()}
            </div>
          </Block>
        </RoomDetails>
      </main>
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
        border: '1px solid rgba(255,200,87,0.18)',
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
          borderBottom: '1px solid rgba(255,200,87,0.18)',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 10,
            letterSpacing: '0.2em',
            color: '#FFC857',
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
            color: '#FDF3D4',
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
              color: 'rgba(253,243,212,0.4)',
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
        background: 'rgba(255,200,87,0.05)',
        border: '1px dashed rgba(255,200,87,0.3)',
        borderRadius: 4,
        fontFamily: 'var(--serif)',
        fontStyle: 'italic',
        fontSize: 13,
        color: 'rgba(253,243,212,0.6)',
        lineHeight: 1.7,
      }}
    >
      {children}
    </div>
  );
}

export default Situation;
