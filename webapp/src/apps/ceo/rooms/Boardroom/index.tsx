import { RoomDetails, RoomHeadlineStrip } from '../_shared/RoomHeroShared';
// Boardroom 房间 · 董事会厅 主壳
// 6 个 block 网格布局 (暗色金线主题)

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConcernAnnotationsTabs } from './ConcernAnnotationsTabs';
import { BriefPanel } from './BriefPanel';
import { BringList } from './BringList';
import { PromiseTable } from './PromiseTable';

import { RebuttalRehearsal } from './RebuttalRehearsal';
import { ConsistencyAudit } from './ConsistencyAudit';
import { SaidRealityTimeline } from './SaidRealityTimeline';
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

        {/* P6.12 图优先：结论横条 → 口径 vs 现实时间线 → 审查详情 */}
        <RoomHeadlineStrip slug="boardroom" detailsId="consistency-audit" />

        <SaidRealityTimeline
          render={(chart) => (
            <Block num="① said vs reality" title="口径 vs 现实 · 说的和做的隔了多久" meta="每处对不上的口径一行 · 点圆点看来源" spanFull>
              {chart}
            </Block>
          )}
        />

        <Block
          id="consistency-audit"
          num="⓪ consistency audit"
          title="口径一致性审查 · 前后哪里对不上"
          meta="全工作区（不随范围筛选变化）· 决策沿革 × 董事关切 × 上次简报 · 输入变化时更新（7 天内最多一次）"
          spanFull
        >
          <ConsistencyAudit headlineAbove />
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

        <RoomDetails label="带什么清单、该交代的承诺、质疑声音与历史简报">
          <Block
            num="② bring list"
            title="带什么 · 下次董事会的一页清单"
            meta="由口径审查 + 该交代的承诺直接拼成 · 不调模型 · 打开即最新"
            spanFull
          >
            <BringList />
            <details style={{ marginTop: 14 }}>
              <summary style={{ cursor: 'pointer', fontFamily: 'var(--mono)', fontSize: 10.5, letterSpacing: '0.14em', color: 'rgba(240,232,214,0.6)', textTransform: 'uppercase' }}>
                历史简报 · 预读包目录 / 一页纸 / 历史场次
              </summary>
              <div style={{ marginTop: 12 }}>
                <BriefPanel />
              </div>
            </details>
          </Block>

          <Block
            num="④ promise tracking"
            title="该向董事会交代的承诺"
            meta="董事承担的 + 已逾期的（与塔台同一判定，7 天宽限）· 其余在塔台承诺看板"
            spanFull
          >
            <PlanningTriageLink />
            <PromiseTable />
          </Block>

          <ConcernsBlock />
        </RoomDetails>
      </main>
    </div>
  );
}

/**
 * ①③ 质疑声音（P6.12）：一条董事关切都没有时缩成一行，只留入口，不再占半屏空白；
 * 点开或有关切时显示完整面板。关切计数读失败时按完整面板显示（不把「读不到」当成「没有」）。
 */
function ConcernsBlock() {
  const [state, setState] = useState<'loading' | 'empty' | 'full'>('loading');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/boardroom/concerns?includeResolved=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { total?: number; counts?: { pending?: number; answered?: number; superseded?: number } | null } | null) => {
        if (cancelled) return;
        if (!d || !d.counts) return setState('full');
        const n = Number(d.counts.pending ?? 0) + Number(d.counts.answered ?? 0) + Number(d.counts.superseded ?? 0) + Number(d.total ?? 0);
        setState(n === 0 ? 'empty' : 'full');
      })
      .catch(() => { if (!cancelled) setState('full'); });
    return () => { cancelled = true; };
  }, []);
  if (state === 'loading') return null;
  if (state === 'empty' && !open) {
    return (
      <div className="ceo-room-block" style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 14px', padding: '12px 24px', border: '1px dashed rgba(212,168,75,0.25)', borderRadius: 4 }}>
        <span style={{ fontFamily: 'var(--mono)', fontSize: 10, letterSpacing: '0.2em', color: '#D4A84B', textTransform: 'uppercase' }}>①③ concerns</span>
        <span style={{ fontSize: 13, color: 'rgba(240,232,214,0.7)', flex: '1 1 260px' }}>质疑声音 · 还没有董事关切</span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{ padding: '5px 12px', fontSize: 12, color: '#D4A84B', background: 'transparent', border: '1px solid rgba(212,168,75,0.45)', borderRadius: 3, cursor: 'pointer' }}
        >
          维护董事 / 汇报对象、看外脑批注
        </button>
      </div>
    );
  }
  return (
    <Block
      num="①③ concerns & annotations"
      title="质疑声音 · 董事关切 / 外脑批注"
      meta="同一件事的两个来源 · 未选中的 tab 不挂载、不发请求"
      spanFull
    >
      <ConcernAnnotationsTabs />
    </Block>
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

function Block({ num, title, meta, tall, spanFull, id, children }: BlockProps) {
  return (
    <section
      id={id}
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
          flexWrap: 'wrap',
          gap: '4px 12px',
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
            flex: '1 1 auto',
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
