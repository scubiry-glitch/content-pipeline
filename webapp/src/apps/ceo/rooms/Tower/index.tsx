import { RoomDetails, RoomHeadlineStrip } from '../_shared/RoomHeroShared';
// Tower 房间 · 协调 主壳
// 6 个 block (深绿色主题)
// 来源: 07-archive/会议纪要 (20260501)/tower.html

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CommitmentKanban } from './CommitmentKanban';
import { CommitmentFunnel } from './CommitmentFunnel';
import { DeficitAlert } from './DeficitAlert';
import { CommitmentFlow } from './CommitmentFlow';
import { PersonalRhythm } from './PersonalRhythm';
import { DelayShape } from './DelayShape';
import { useGlobalScope, GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { FreshnessBadge, PlanningTriageLink } from '../_shared/DataState';
import { timePanelsEnabled, visiblePanels } from '../_shared/roomPanels';

interface DashboardData {
  metric: { label: string; value: string; delta: string };
  /** null = 无样本或查询失败，后端已把 metric.value 置为 '—' */
  responsibilityClarity: number | null;
}

export function Tower() {
  const navigate = useNavigate();
  // P1 去伪：透支预警依赖日历（无来源）默认隐藏；编号按可见面板重排
  const showTime = timePanelsEnabled(import.meta.env);
  const mark = Object.fromEntries(visiblePanels([
    { key: 'funnel', title: '' }, { key: 'kanban', title: '' },
    { key: 'deficit', title: '', time: true }, { key: 'rhythms', title: '' },
  ], showTime).map((x) => [x.key, x.mark])) as Record<string, string | undefined>;
  const [dash, setDash] = useState<DashboardData | null>(null);
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');

  const loadTower = useCallback(() => {
    const q = buildScopeQuery(scopeIds);
    fetch(`/api/v1/ceo/tower/dashboard${q}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setDash(d);
      })
      .catch(() => {});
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
        {/* P6.13 图优先：结论横条 → 承诺漏斗 → 拖延的形状详情（节奏脉搏讲的是 CEO 时间分配，已搬到方向房间） */}
        <RoomHeadlineStrip slug="tower" detailsId="delay-shape" />

        <Block num={`${mark.funnel} commitment funnel`} title="承诺漏斗 · 卡在哪一步" meta="承诺账本实时 · 与拖延的形状同一口径" spanFull>
          <CommitmentFunnel />
        </Block>

        <Block num="⓪ delay shape" title="拖延的形状 · 逾期不是随机的" meta="根据承诺账本 · 承诺变化时更新（7 天内最多一次）" id="delay-shape" spanFull>
          <DelayShape headlineAbove />
        </Block>

        <RoomDetails label="承诺看板与承诺进出">
          <Block num={`${mark.kanban} commitment kanban`} title="承诺看板 · 谁欠谁什么" meta="默认近 60 天活跃 · 支持就地办结/排期/作废" spanFull>
            <PlanningTriageLink />
            <CommitmentKanban onChanged={loadTower} />
          </Block>

          {mark.deficit && (
            <Block num={`${mark.deficit} deficit alert`} title="透支预警 · 个人精力预算" meta="本周 · 估算（未接日历）" spanFull>
              <DeficitAlert />
            </Block>
          )}

          {/* P6.13：原「节奏视图」7×24 热力图按钟点画，但会议与截止日只有日期 → 换成承诺进出 */}
          <Block num={`${mark.rhythms} commitment flow`} title="承诺进出 · 在消化还是越堆越多" meta="星期 × 周日历 · 近 26 周 · 会上新增 vs 到期（办结 / 逾期）· 只用日期" spanFull>
            <CommitmentFlow />
          </Block>

          {showTime && (
            <Block num={`${mark.rhythms}′ personal rhythm`} title="个人节奏" meta="依赖日历" spanFull>
              <PersonalRhythm />
            </Block>
          )}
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
  /** 锚点（结论横条「看审查 ↓」跳转用） */
  id?: string;
  children: React.ReactNode;
}

function Block({ num, title, meta, spanFull, children, id }: BlockProps) {
  return (
    <section
      id={id}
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
