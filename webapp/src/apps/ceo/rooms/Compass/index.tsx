import { RoomDetails } from '../_shared/RoomHeroShared';
// Compass 房间 · 方向罗盘 主壳
// 专注「方向对不对」：言行对账+主线维护、战略星盘、四段时间饼、近 4 周漂移雷达、Project Atlas、战略回响。
// 董事会简报（一页纸摘要与历史档案）已归位至 Boardroom，此处仅留入口链接。

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { buildScopeQuery } from '../../_apiAdapters';
import { useGlobalScope, GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { Astrolabe } from './Astrolabe';
import { TimePie } from './TimePie';
import { DriftRadar, type DriftRadarCard } from './DriftRadar';
import { ProjectAtlasCard } from './ProjectAtlasCard';
import { StrategicEchoSankey } from './StrategicEchoSankey';
import { SayDoAudit } from './SayDoAudit';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';
import { FreshnessBadge, EmptyHint } from '../_shared/DataState';
import { fractionToPercent } from '../_shared/freshnessMath';

interface AstroApi { stars: Array<{ id: string; name: string; kind: 'main'|'branch'|'drift'; alignment_score: number | null; cx: number; cy: number; r: number }>; }
interface PieApi {
  windowLabel?: string;
  meetingCount?: number;
  totalHours: number;
  segments: Array<{ kind: string; label: string; hours: number; pct: number; color: string }>;
  verdict: string;
}
interface DriftApi {
  items: Array<{ id?: string; name: string; drift_pct: number; weeks_off_ic: number; text: string; severity: 'danger'|'warn'|'info'; updatedAt?: string | null }>;
  historicalItems?: Array<{ id?: string; name: string; drift_pct: number; weeks_off_ic: number; text: string; severity: 'danger'|'warn'|'info'; updatedAt?: string | null }>;
}
interface AtlasApi { active?: number; danger?: number; warn?: number; healthy?: number; counts?: { active: number; danger: number; warn: number; healthy: number }; meta?: { total: number; danger: number; warn: number; healthy: number } }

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

  const loadAll = useCallback(() => {
    if (forceMock) {
      setLoading(false);
      return;
    }
    const q = buildScopeQuery(scopeIds);
    Promise.all([
      fetch(`/api/v1/ceo/compass/dashboard${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/compass/astrolabe${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/compass/time-pie${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/compass/drift-radar${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/compass/atlas${q}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([dash, astro, pie, drift, atlas]) => {
      if (dash?.alignmentScore != null) setAlignment(dash.alignmentScore);
      if (astro) setAstroData(astro as AstroApi);
      if (pie) setPieData(pie as PieApi);
      if (drift) setDriftData(drift as DriftApi);
      if (atlas) setAtlasData(atlas as AtlasApi);
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleArchiveDrift = async (id: string) => {
    await fetch(`/api/v1/ceo/compass/lines/${encodeURIComponent(id)}/archive`, { method: 'POST' });
    loadAll();
  };

  // ─── adapters: API → view shape ───────────────────────────────
  const astroNodes = (() => {
    if (forceMock || !astroData?.stars || astroData.stars.length === 0) return undefined;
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
      total: Number(pieData.totalHours.toFixed(1)),
      main: fractionToPercent(find('main')),
      branch: fractionToPercent(find('branch')),
      firefighting: fractionToPercent(find('firefighting')),
      unmapped: fractionToPercent(find('unmapped')),
      windowLabel: pieData.windowLabel ?? '本周',
      warning: pieData.verdict || '',
    };
  })();
  const mapDriftCard = (d: DriftApi['items'][number]): DriftRadarCard => ({
    id: d.id,
    name: d.name,
    delta: `对齐 ${Math.round((d.drift_pct ?? 0) * 100)}% ${d.severity === 'danger' ? '↑' : d.severity === 'warn' ? '→' : '↓'}`,
    text: d.text,
    warn: d.severity !== 'danger',
    updatedAt: d.updatedAt ?? null,
  });
  const driftCards = (() => {
    if (forceMock || !driftData?.items) return undefined;
    return driftData.items.slice(0, 6).map(mapDriftCard);
  })();
  const historicalDriftCards = (() => {
    if (forceMock || !driftData?.historicalItems) return [];
    return driftData.historicalItems.map(mapDriftCard);
  })();
  const atlasStats = (() => {
    if (forceMock || !atlasData) return undefined;
    const c = atlasData.counts ?? atlasData.meta ?? atlasData;
    return {
      active: Number((c as any).active ?? (c as any).total ?? 0),
      danger: Number((c as any).danger ?? 0),
      warn: Number((c as any).warn ?? 0),
      healthy: Number((c as any).healthy ?? 0),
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
              对齐度 {Math.round(alignment * 100)} 分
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

      <GlobalScopeFilter theme="light" />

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
        {/* ⓪ 言行对账 + 主线维护 */}
        <Block num="⓪ say ↔ do" title="言行对账 · 你说的 vs 你做的" meta="对照战略主线与会议时间" spanFull>
          <SayDoAudit onLinesChanged={loadAll} />
        </Block>

        <RoomDetails label="战略星盘、时间分配与项目档案">
          {/* ① 战略星盘 */}
          <Block num="① astrolabe" title="战略星盘 · 主线 / 支线 / 漂移" meta="指针 = 本周注意力实际朝向" tall>
            {forceMock || astroNodes ? <Astrolabe nodes={astroNodes} /> : <EmptyHint style={{ height: 480, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{loading ? '加载中…' : '暂无战略主线数据'}</EmptyHint>}
            <Legend />
          </Block>

          {/* ② 时间分配饼（含未归入主线 + 周初自动回退近 7 天） */}
          <Block
            num="② time pie"
            title="时间分配 · 战略主线 vs 救火 vs 未归属"
            meta={
              piePropsApi
                ? `${piePropsApi.windowLabel} · ${piePropsApi.total}h 实测`
                : forceMock
                ? '本周 · 示例'
                : '近 7 天 · 无记录'
            }
          >
            {forceMock || piePropsApi ? <TimePie {...(piePropsApi ?? {})} /> : <EmptyHint>{loading ? '加载中…' : '近 7 天还没有会议时长记录'}</EmptyHint>}
          </Block>

          {/* ③ 漂移雷达（只展示近 4 周更新过的漂移，旧条目折叠收起） */}
          <Block num="③ drift radar" title="近期漂移 · 近 4 周偏离了哪些主线" meta="仅近 4 周 · 旧记录可归档">
            {forceMock ? (
              <DriftRadar />
            ) : loading ? (
              <EmptyHint>加载中…</EmptyHint>
            ) : (
              <DriftRadar
                cards={driftCards ?? []}
                historicalCards={historicalDriftCards}
                onArchive={handleArchiveDrift}
              />
            )}
          </Block>

          {/* ④ Project Atlas */}
          <ProjectAtlasCard stats={forceMock ? undefined : (atlasStats ?? { active: 0, danger: 0, warn: 0, healthy: 0 })} />

          {/* ⑤ 战略回响 Sankey — 接 ceo_strategic_echos 真数据 */}
          <Block num="⑤ strategic echo" title="战略回响 · 假设 ↔ 现实" meta="hypothesis ↔ fact ↔ fate" spanFull>
            <StrategicEchoSankey />
          </Block>

          {/* 一页纸摘要与历史档案已归位至董事会厅，此处只留直达链接 */}
          <section
            style={{
              gridColumn: '1 / -1',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 16,
              padding: '14px 20px',
              background: '#FAF7F0',
              border: '1px dashed #C8BCA8',
              borderRadius: 4,
            }}
          >
            <div style={{ fontSize: 13, color: 'rgba(26,46,61,0.72)' }}>
              <strong style={{ color: '#1A2E3D' }}>董事会简报（一页纸摘要与历史档案）</strong>
              已归位至董事会厅，罗盘只专注「方向对不对」与战略主线维护。
            </div>
            <button
              type="button"
              onClick={() => navigate('/ceo/internal/ceo/boardroom')}
              style={{
                padding: '6px 14px',
                border: '1px solid #3E6E8C',
                background: '#fff',
                color: '#3E6E8C',
                borderRadius: 3,
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              前往董事会厅查看 →
            </button>
          </section>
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
