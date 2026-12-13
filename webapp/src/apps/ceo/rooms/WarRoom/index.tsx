import { RoomHeader } from '../_shared/RoomHeader';
import { RoomDetails, RoomHeadlineStrip } from '../_shared/RoomHeroShared';
// War Room 房间 · 团队战情 主壳
// 4 block (深红主题) - formation / sandbox / conflict thermo / formation analysis tabs
// 来源: 07-archive/会议纪要 (20260501)/war-room.html

import { useEffect, useState } from 'react';
import { FormationMap } from './FormationMap';
import { SandboxList } from './SandboxList';
import { ConflictThermo } from './ConflictThermo';
import { FormationAnalysis } from './FormationAnalysis';
import { Premortem } from './Premortem';
import { useGlobalScope, GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';

interface DashboardData {
  metric: { label: string; value: string; delta: string };
  formationHealth: number;
  conflictKinds: { build: number; destructive: number; silent: number; total: number };
  conflictTemp: number;
  verdict: string;
}

export function WarRoom() {
  const [dash, setDash] = useState<DashboardData | null>(null);
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/ceo/war-room/dashboard${buildScopeQuery(scopeIds)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setDash(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  return (
    <div
      className="ceo-room"
      style={{
        minHeight: '100%',
        background: '#1A0E0E',
        color: '#F5D9D9',
        fontFamily: 'var(--sans)',
      }}
    >
      <RoomHeader slug="war-room">
        {dash && (
          <span>
            {dash.metric?.label ?? ''} {dash.metric?.value ?? ''}
          </span>
        )}
      </RoomHeader>

      <GlobalScopeFilter />

      <main
        style={{
          display: 'grid',
          gridTemplateColumns: '1.2fr 1fr',
          gap: 20,
          padding: '24px var(--ui-gutter, 32px) 50px',
          maxWidth: 1480,
          margin: '0 auto',
        }}
      >
        {/* P6.11 图优先：结论横条 → 阵型图（旁边兵棋推演、冲突温度计）→ 风险预演详情 */}
        <RoomHeadlineStrip slug="war-room" detailsId="premortem" />

        <Block num="① formation" title="阵型图 · 作战桌俯视" meta="最新阵型快照" tall>
          <FormationMap />
        </Block>

        <Block num="② sandbox" title="兵棋推演入口" meta="辅助决策 · 非预言">
          <SandboxList />
        </Block>

        <Block num="③ conflict temp" title="冲突温度计" meta="本月 · 4 周">
          <ConflictThermo
            total={dash?.conflictKinds.total}
            build={dash?.conflictKinds.build}
            destructive={dash?.conflictKinds.destructive}
            silent={dash?.conflictKinds.silent}
            verdict={dash?.verdict}
            temp={dash?.conflictTemp}
          />
        </Block>

        <Block num="⓪ premortem" title="风险预演 · 假设 6 个月后受挫" meta="被否方案 × 团队冲突 × 异常沉默 · 输入变化时更新（7 天内最多一次）" id="premortem" spanFull>
          <Premortem headlineAbove />
        </Block>

        <RoomDetails label="阵型分析">

          <Block num="④⑤ diagnose · spark" title="阵型分析" spanFull>
            <FormationAnalysis />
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
  tall?: boolean;
  spanFull?: boolean;
  /** 锚点（结论横条「看审查 ↓」跳转用） */
  id?: string;
  children: React.ReactNode;
}

function Block({ num, title, meta, tall, spanFull, children, id }: BlockProps) {
  return (
    <section
      id={id}
      className="ceo-room-block"
      style={{
        background: 'rgba(0,0,0,0.25)',
        border: '1px solid rgba(214,69,69,0.18)',
        borderRadius: 'var(--ui-panel-radius, 12px)',
        padding: '20px 22px',
        gridRow: tall ? 'span 2' : undefined,
        gridColumn: spanFull ? '1 / -1' : undefined,
        minHeight: tall ? 580 : undefined,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 12,
          marginBottom: 14,
          paddingBottom: 10,
          borderBottom: '1px solid rgba(214,69,69,0.18)',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 10,
            letterSpacing: '0.2em',
            color: '#D64545',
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
            color: '#F5D9D9',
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
              color: 'rgba(245,217,217,0.4)',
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

export default WarRoom;
