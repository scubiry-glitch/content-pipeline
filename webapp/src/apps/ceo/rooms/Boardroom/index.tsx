import { RoomDetails } from '../_shared/RoomHeroShared';
// Boardroom 房间 · 董事会厅 主壳
// 6 个 block 网格布局 (暗色金线主题)

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConcernsRadar } from './ConcernsRadar';
import { BriefPanel } from './BriefPanel';
import { AnnotationsList } from './AnnotationsList';
import { PromiseTable } from './PromiseTable';

import { RebuttalRehearsal } from './RebuttalRehearsal';
import { ConsistencyAudit } from './ConsistencyAudit';
import { useSelectedScopes } from '../../shared/ScopePicker';
import { GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { FreshnessBadge, PlanningTriageLink } from '../_shared/DataState';

interface HeaderData {
  metric: { label: string; value: string; delta: string };
  forwardPct: number | null;
  /** ok = 有简报算出来了；empty = 没有简报；failed = 查询失败 */
  state: 'ok' | 'empty' | 'failed';
}

export function Boardroom() {
  const navigate = useNavigate();
  const [header, setHeader] = useState<HeaderData | null>(null);
  const scopeIds = useSelectedScopes();
  const scopesQuery = scopeIds.length > 0 ? `?scopes=${scopeIds.join(',')}` : '';

  useEffect(() => {
    let cancelled = false;
    // 页头只要一个数字：单独 /header，不再为它拉 /dashboard 全量（G-B5）
    fetch(`/api/v1/ceo/boardroom/header${scopesQuery}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        setHeader(d ?? { metric: { label: '前瞻占比', value: '—', delta: '查询失败' }, forwardPct: null, state: 'failed' });
      })
      .catch(() => {
        if (!cancelled) setHeader({ metric: { label: '前瞻占比', value: '—', delta: '查询失败' }, forwardPct: null, state: 'failed' });
      });
    return () => {
      cancelled = true;
    };
  }, [scopesQuery]);

  return (
    <div
      className="ceo-room"
      style={{
        minHeight: '100%',
        background: '#1A1410',
        color: '#F0E8D6',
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
          borderBottom: '1px solid rgba(212,168,75,0.18)',
          background: 'rgba(26,20,16,0.85)',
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
              border: '1.5px solid #D4A84B',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 20,
              background: 'rgba(212,168,75,0.06)',
              boxShadow: '0 0 18px rgba(212,168,75,0.18) inset',
            }}
          >
            🏛️
          </div>
          <div>
            <h1
              style={{
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                fontWeight: 600,
                fontSize: 22,
                margin: 0,
                color: '#F0E8D6',
              }}
            >
              Boardroom
            </h1>
            <div
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                letterSpacing: '0.3em',
                color: '#D4A84B',
                textTransform: 'uppercase',
                marginTop: 2,
              }}
            >
              internal · 董事会 · 厅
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
            color: 'rgba(240,232,214,0.7)',
            padding: '0 30px',
          }}
        >
          "下次董事会我要带什么 ?"
          <FreshnessBadge room="boardroom" />
          {header && (
            <span
              title={header.state === 'failed' ? '查询失败：数字不可用，不等于 0' : header.state === 'empty' ? '没有简报，无基线' : '最近一份简报里前瞻章节的页数占比'}
              style={{
                marginLeft: 12,
                fontFamily: 'var(--mono)',
                fontStyle: 'normal',
                fontSize: 11,
                padding: '3px 9px',
                background: header.state === 'ok' ? 'rgba(212,168,75,0.15)' : 'rgba(196,106,80,0.18)',
                borderRadius: 99,
                color: header.state === 'ok' ? '#D4A84B' : '#C46A50',
              }}
            >
              {header.metric?.label ?? ''} {header.metric?.value ?? ''}
              {header.state === 'failed' && ' · 查询失败'}
              {header.state === 'empty' && ' · 暂无简报'}
            </span>
          )}
        </div>

        <button
          onClick={() => navigate('/ceo/internal/ceo')}
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.18em',
            color: 'rgba(240,232,214,0.7)',
            textTransform: 'uppercase',
            padding: '7px 14px',
            border: '1px solid rgba(212,168,75,0.4)',
            borderRadius: 3,
            background: 'rgba(212,168,75,0.05)',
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
          gridTemplateColumns: '1.3fr 1fr',
          gap: 20,
          padding: '24px 36px 50px',
          maxWidth: 1480,
          margin: '0 auto',
        }}
      >
        {/* R3-7: scope filter 已上移到 WorldShell 全局栏 (顶部 ▸ 范围筛选) — 此处保留 hook 以读取选中 scopes */}

        <Block
          num="⓪ consistency audit"
          title="口径一致性审查 · 前后哪里对不上"
          meta="全工作区（不随范围筛选变化）· 决策沿革 × 董事关切 × 上次简报 · 每周自动"
          spanFull
        >
          <ConsistencyAudit />
          <details style={{ marginTop: 14 }}>
            <summary
              style={{
                cursor: 'pointer',
                fontFamily: 'var(--mono)',
                fontSize: 10.5,
                letterSpacing: '0.14em',
                color: 'rgba(240,232,214,0.6)',
                textTransform: 'uppercase',
              }}
            >
              反方演练 · 按需生成（与上面三个必答题不重复：这里练怎么答，不另列问题）
            </summary>
            <div style={{ marginTop: 12 }}>
              <RebuttalRehearsal />
            </div>
          </details>
        </Block>

        <RoomDetails label="董事关切、预读包与历史简报">
          <Block num="① concerns radar" title="董事关切雷达 · 每位董事最近 3 次提的问题" meta="滚动 90 天" tall>
            <ConcernsRadar />
          </Block>

          <Block num="③ external annotations" title="外脑批注 · 外部视角" meta="外部专家与观察者批注">
            <AnnotationsList />
          </Block>

          <Block
            num="④ promise tracking"
            title="董事会承诺 · 追踪"
            meta="与塔台同一份承诺账本 · 这里看谁答应了什么，逾期判定在塔台（7 天宽限）"
            spanFull
          >
            <PlanningTriageLink />
            <PromiseTable />
          </Block>

          <Block
            num="② brief · 预读包 / 一页纸 / 历史场次"
            title="董事会简报 · 一份数据三个视图"
            meta="一次 /briefs 供养目录与场次 · 一页纸切到该 tab 才拉"
            spanFull
          >
            <BriefPanel />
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
  children: React.ReactNode;
}

function Block({ num, title, meta, tall, spanFull, children }: BlockProps) {
  return (
    <section
      className="ceo-room-block"
      style={{
        background: 'rgba(0,0,0,0.25)',
        border: '1px solid rgba(212,168,75,0.18)',
        borderRadius: 4,
        padding: '22px 24px',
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
          borderBottom: '1px solid rgba(212,168,75,0.18)',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 10,
            letterSpacing: '0.2em',
            color: '#D4A84B',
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
            color: '#F0E8D6',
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
              color: 'rgba(240,232,214,0.4)',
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
        background: 'rgba(212,168,75,0.05)',
        border: '1px dashed rgba(212,168,75,0.3)',
        borderRadius: 4,
        fontFamily: 'var(--serif)',
        fontStyle: 'italic',
        fontSize: 13,
        color: 'rgba(240,232,214,0.6)',
        lineHeight: 1.7,
      }}
    >
      {children}
    </div>
  );
}

export default Boardroom;
