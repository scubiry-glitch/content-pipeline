// Compass 房间 · 方向罗盘 主壳
// 7 个 block 网格布局
// 来源: 07-archive/会议纪要 (20260501)/compass.html

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ceoApi, buildScopeQuery } from '../../../../prototype/ceo/_apiAdapters';
import { useGlobalScope, GlobalScopeFilter } from '../../../../prototype/ceo/shared/GlobalScopeFilter';
import { Astrolabe } from './Astrolabe';
import { TimePie } from './TimePie';
import { DriftRadar } from './DriftRadar';
import { ProjectAtlasCard } from './ProjectAtlasCard';
import { StrategicEchoSankey } from './StrategicEchoSankey';
import { OnePagerPaper } from './OnePagerPaper';
import { ArchivesTabs } from './ArchivesTabs';
import { SayDoAudit } from './SayDoAudit';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';
import { FreshnessBadge, EmptyHint } from '../_shared/DataState';
import { fractionToPercent } from '../_shared/freshnessMath';

interface AstroApi { stars: Array<{ id: string; name: string; kind: 'main'|'branch'|'drift'; alignment_score: number | null; cx: number; cy: number; r: number }>; }
interface PieApi { totalHours: number; segments: Array<{ kind: string; label: string; hours: number; pct: number; color: string }>; verdict: string; }
interface DriftApi { items: Array<{ name: string; drift_pct: number; weeks_off_ic: number; text: string; severity: 'danger'|'warn'|'info' }> }
interface AtlasApi { active?: number; danger?: number; warn?: number; healthy?: number; counts?: { active: number; danger: number; warn: number; healthy: number } }

export function Compass() {
  const navigate = useNavigate();
  const forceMock = useForceMock();
  const [alignment, setAlignment] = useState<number | null>(null);
  const [astroData, setAstroData] = useState<AstroApi | null>(null);
  const [pieData, setPieData] = useState<PieApi | null>(null);
  const [driftData, setDriftData] = useState<DriftApi | null>(null);
  const [atlasData, setAtlasData] = useState<AtlasApi | null>(null);
  const [loading, setLoading] = useState(true);
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');

  useEffect(() => {
    if (forceMock) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const q = buildScopeQuery(scopeIds);
    Promise.all([
      fetch(`/api/v1/ceo/compass/dashboard${q}`).then((r) => r.json()).catch(() => null),
      fetch(`/api/v1/ceo/compass/astrolabe${q}`).then((r) => r.json()).catch(() => null),
      fetch(`/api/v1/ceo/compass/time-pie${q}`).then((r) => r.json()).catch(() => null),
      fetch(`/api/v1/ceo/compass/drift-radar${q}`).then((r) => r.json()).catch(() => null),
      fetch(`/api/v1/ceo/compass/atlas${q}`).then((r) => r.json()).catch(() => null),
    ]).then(([dash, astro, pie, drift, atlas]) => {
      if (cancelled) return;
      if (dash?.alignmentScore != null) setAlignment(dash.alignmentScore);
      if (astro) setAstroData(astro as AstroApi);
      if (pie) setPieData(pie as PieApi);
      if (drift) setDriftData(drift as DriftApi);
      if (atlas) setAtlasData(atlas as AtlasApi);
      setLoading(false);
    }).catch(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock]);

  // ─── adapters: API → fixture shape ───────────────────────────────
  const astroNodes = (() => {
    if (forceMock || !astroData?.stars || astroData.stars.length === 0) return undefined; // fixture default
    return astroData.stars.map((s) => ({
      name: s.name,
      kind: s.kind,
      share: Math.round((s.alignment_score ?? 0.5) * 100),
      cx: s.cx,
      cy: s.cy,
      r: s.r,
    }));
  })();
  const piePropsApi = (() => {
    if (forceMock || !pieData?.segments || !(pieData.totalHours > 0)) return undefined;
    const find = (kind: string) => pieData.segments.find((s) => s.kind === kind)?.pct ?? 0;
    return {
      total: Math.round(pieData.totalHours ?? 0),
      // 后端 pct 是 0–1 比例，这里转成 0–100（原先直接 round，导致每块只有 0 或 1）
      main: fractionToPercent(find('main')),
      branch: fractionToPercent(find('branch')),
      firefighting: fractionToPercent(find('firefighting')),
      warning: pieData.verdict || '',
    };
  })();
  const driftCards = (() => {
    if (forceMock || !driftData?.items) return undefined;
    return driftData.items.slice(0, 6).map((d) => ({
      name: d.name,
      delta: `${d.drift_pct >= 0 ? '+' : ''}${d.drift_pct.toFixed(0)}% ${d.severity === 'danger' ? '↑' : d.severity === 'warn' ? '→' : '↓'}`,
      text: d.text,
      warn: d.severity !== 'danger',
    }));
  })();
  const atlasStats = (() => {
    if (forceMock || !atlasData) return undefined;
    const c = atlasData.counts ?? atlasData;
    return {
      active: Number(c.active ?? 0),
      danger: Number(c.danger ?? 0),
      warn: Number(c.warn ?? 0),
      healthy: Number(c.healthy ?? 0),
    };
  })();

  return (
    <div
      style={{
        minHeight: '100%',
        background: '#F4F1EC',
        color: '#1A2E3D',
        position: 'relative',
        fontFamily: 'var(--sans)',
      }}
    >
      <div
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 1,
          backgroundImage:
            'radial-gradient(circle at 20% 10%, rgba(123,167,196,0.1), transparent 50%), radial-gradient(circle at 80% 90%, rgba(184,147,72,0.06), transparent 50%)',
        }}
      />

      {/* topbar */}
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '18px 36px',
          borderBottom: '1px solid #D8CFBF',
          background: 'rgba(250,247,240,0.7)',
          position: 'relative',
          zIndex: 5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: '50%',
              border: '1.5px solid #3E6E8C',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 20,
              background: '#fff',
              boxShadow: '0 0 18px rgba(62,110,140,0.15) inset',
            }}
          >
            🧭
          </div>
          <div>
            <h1
              style={{
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                fontWeight: 600,
                fontSize: 22,
                margin: 0,
                letterSpacing: '-0.005em',
              }}
            >
              Compass
            </h1>
            <div
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                letterSpacing: '0.3em',
                color: '#3E6E8C',
                textTransform: 'uppercase',
                marginTop: 2,
              }}
            >
              internal · 方向 · 罗盘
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
            color: 'rgba(26,46,61,0.62)',
            padding: '0 30px',
          }}
        >
          "我把时间花在战略主线上了吗 ?"
          <FreshnessBadge room="compass" />
          {!loading && alignment != null && (
            <span
              style={{
                marginLeft: 12,
                fontFamily: 'var(--mono)',
                fontStyle: 'normal',
                fontSize: 11,
                padding: '3px 9px',
                background: 'rgba(62,110,140,0.1)',
                borderRadius: 99,
                color: '#3E6E8C',
              }}
            >
              对齐度 {alignment.toFixed(2)}
            </span>
          )}
        </div>

        <button
          onClick={() => navigate('/ceo/internal/ceo')}
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.18em',
            color: 'rgba(26,46,61,0.62)',
            textTransform: 'uppercase',
            padding: '7px 14px',
            border: '1px solid #C8BCA8',
            borderRadius: 3,
            background: '#fff',
            cursor: 'pointer',
          }}
        >
          ← 回到 CEO 主页
        </button>
      </header>

      <GlobalScopeFilter />

      {/* main grid */}
      <main
        style={{
          position: 'relative',
          zIndex: 2,
          display: 'grid',
          gridTemplateColumns: '1.3fr 1fr',
          gap: 20,
          padding: '24px 36px 50px',
          maxWidth: 1480,
          margin: '0 auto',
        }}
      >
        {/* ⓪ 言行对账 — 房间标志 AI 功能：你说的主线 vs 你实际开的会 */}
        <Block num="⓪ say ↔ do" title="言行对账 · 你说的 vs 你做的" meta="模型归类会议 · 每周自动" spanFull>
          <SayDoAudit />
        </Block>

        {/* ① 战略星盘 */}
        <Block num="① astrolabe" title="战略星盘 · 主线 / 支线 / 漂移" meta="指针 = 本周注意力实际朝向" tall>
          {forceMock || astroNodes ? <Astrolabe nodes={astroNodes} /> : <EmptyHint style={{ height: 480, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{loading ? '加载中…' : '暂无战略主线数据'}</EmptyHint>}
          <Legend />
        </Block>

        {/* ② 时间分配饼 */}
        <Block num="② time pie" title="时间分配 · 战略主线 vs 救火" meta={piePropsApi ? `本周 · ${piePropsApi.total}h 实测` : forceMock ? '本周 · 示例' : '本周 · 无记录'}>
          {forceMock || piePropsApi ? <TimePie {...(piePropsApi ?? {})} /> : <EmptyHint>{loading ? '加载中…' : '本周还没有注意力分配记录'}</EmptyHint>}
        </Block>

        {/* ③ 漂移雷达 */}
        <Block num="③ drift radar" title="本周漂移 · 偏离了哪些主线" meta="基于 belief-drift 轴">
          {forceMock || (driftCards && driftCards.length > 0) ? <DriftRadar cards={driftCards} /> : <EmptyHint>{loading ? '加载中…' : '本周没有检测到漂移'}</EmptyHint>}
        </Block>

        {/* ④ Project Atlas */}
        <ProjectAtlasCard stats={forceMock ? undefined : (atlasStats ?? { active: 0, danger: 0, warn: 0, healthy: 0 })} />

        {/* ⑤ 战略回响 Sankey — 接 ceo_strategic_echos 真数据 */}
        <Block num="⑤ strategic echo" title="战略回响 · 假设 ↔ 现实" meta="hypothesis ↔ fact ↔ fate" spanFull>
          <StrategicEchoSankey />
        </Block>

        {/* ⑥ 一页纸摘要 — 接 ceo_briefs 最新一份 */}
        <Block num="⑥ one-pager" title="一页纸摘要" meta="ceo_briefs latest">
          <OnePagerPaper />
        </Block>

        {/* ⑦ Archives — 接 ceo_briefs 历史版本 */}
        <Block num="⑦ archives" title="历史档案" meta="按 board session" spanFull>
          <ArchivesTabs />
        </Block>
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
      style={{
        background: '#FAF7F0',
        border: '1px solid #D8CFBF',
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
          borderBottom: '1px solid #D8CFBF',
        }}
      >
        <span
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 10,
            letterSpacing: '0.2em',
            color: '#B89348',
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
            color: '#1A2E3D',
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
              color: 'rgba(26,46,61,0.4)',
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

function Legend() {
  return (
    <div
      style={{
        display: 'flex',
        gap: 18,
        marginTop: 14,
        flexWrap: 'wrap',
        fontFamily: 'var(--mono)',
        fontSize: 10,
        color: 'rgba(26,46,61,0.62)',
      }}
    >
      <div>
        <span
          style={{
            display: 'inline-block',
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: '#3E6E8C',
            marginRight: 6,
          }}
        />
        主线项目 (N 极)
      </div>
      <div>
        <span
          style={{
            display: 'inline-block',
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: '#B89348',
            marginRight: 6,
          }}
        />
        支线 (E/W)
      </div>
      <div>
        <span
          style={{
            display: 'inline-block',
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: 'rgba(176,90,74,0.5)',
            border: '1px dashed #B05A4A',
            marginRight: 6,
          }}
        />
        漂移 (S 极)
      </div>
    </div>
  );
}

export default Compass;
