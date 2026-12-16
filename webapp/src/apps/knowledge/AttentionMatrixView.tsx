import { ContentSkeleton } from '../../shared/LoadingFrame';
// webapp/src/apps/knowledge/AttentionMatrixView.tsx
// A3.8 战略注意力矩阵：方向 → 故事线 × 最近 N 周。
// - 顶部四块：近 30 天证据有多少没挂上线、热点、冷却、休眠
// - 矩阵格子是该周的来源节点数，底下一条细条显示决议 / 承诺 / 待检验 / 判断 / 素材构成
// - 点格子或行尾「全部」下钻到证据；判定规则以后端为准，页面只展示
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ceoPlanningLink, nodeLink, storyLink } from '../../shared/appLinks';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import {
  ATTENTION_TIER_RANGES,
  FLAG_LABEL,
  MIX_SEGMENTS,
  TREND_LABEL,
  attentionHeat,
  attentionTier,
  isSingleLineGroup,
  lastActiveText,
  mixSegments,
  share,
  weekHeaders,
  type AttentionData,
  type AttentionEvidence,
  type AttentionFlag,
  type AttentionGroup,
  type AttentionLine,
  type AttentionMix,
  type AttentionStats,
  type AttentionTarget,
} from './attentionModel';
import { knowledgeApi } from './knowledgeApi';

const KIND_LABEL: Record<string, string> = {
  document: '文档',
  meeting_question: '会议问题',
  discussion: '群讨论',
  meeting_signal: '会议信号',
};
const SIGNAL_LABEL: Record<string, string> = {
  decision: '决议',
  commitment: '承诺',
  assumption: '假设',
  tension: '张力',
  judgment: '判断',
  counterfactual: '反事实',
};

const FLAG_STYLE: Record<AttentionFlag, CSSProperties> = {
  hot: { color: 'var(--kb-accent, #C25E3B)', background: 'var(--kb-accent-soft, #F6E6DE)' },
  cooling: { color: 'var(--kb-amber, #B87B22)', background: 'var(--kb-amber-soft, #F6ECD9)' },
  dormant: { color: 'var(--kb-ink-3, #6B7782)', background: 'var(--kb-surface-2, #F7F4EC)' },
  date_anomaly: { color: 'var(--kb-rose, #B93B3B)', background: 'var(--kb-rose-soft, #F6E0E0)' },
};

const cellBase: CSSProperties = {
  padding: 0,
  borderBottom: '1px solid var(--kb-line-soft, #eef0f2)',
  textAlign: 'center',
  minWidth: 34,
  height: 34,
};
const stickyName: CSSProperties = {
  position: 'sticky',
  left: 0,
  zIndex: 1,
  background: 'var(--kb-surface, #ffffff)',
  textAlign: 'left',
  padding: '6px 10px',
  borderBottom: '1px solid var(--kb-line-soft, #eef0f2)',
  minWidth: 200,
  maxWidth: 260,
};
const numCell: CSSProperties = {
  padding: '6px 8px',
  borderBottom: '1px solid var(--kb-line-soft, #eef0f2)',
  textAlign: 'right',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};

export interface AttentionMatrixViewProps {
  data: AttentionData;
  collapsed: ReadonlySet<string>;
  onToggleGroup: (groupKey: string) => void;
  selected: AttentionTarget | null;
  onSelect: (target: AttentionTarget) => void;
  scopeId?: string;
}

/** 纯渲染：给定数据画出摘要与矩阵，不发请求。 */
export function AttentionMatrixView({ data, collapsed, onToggleGroup, selected, onSelect, scopeId }: AttentionMatrixViewProps) {
  const headers = weekHeaders(data.weeks);
  if (data.groups.length === 0) {
    return (
      <div style={{ padding: 24, textAlign: 'center', color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>
        当前范围还没有故事线，暂无可统计的注意力分布。
      </div>
    );
  }
  const isSel = (t: AttentionTarget | null) =>
    t !== null &&
    selected !== null &&
    selected.kind === t.kind &&
    selected.week === t.week &&
    (t.kind === 'line' ? selected.kind === 'line' && selected.key === t.key : t.kind === 'group' ? selected.kind === 'group' && selected.id === t.id : true);

  const weekCells = (stats: AttentionStats, mixes: AttentionMix[] | null, target: (week: number) => AttentionTarget | null) =>
    stats.weekly.map((count, i) => {
      const t = target(i);
      const segs = mixes ? mixSegments(mixes[i]) : [];
      return (
        <td key={i} style={{ ...cellBase, background: attentionHeat(count) }}>
          {count > 0 && t === null ? (
            <span style={{ fontSize: 12, color: 'var(--kb-ink-2, #374151)' }}>{count}</span>
          ) : count > 0 && t !== null ? (
            <button
              type="button"
              onClick={() => onSelect(t)}
              title={`${headers[i].title}：${count} 条${segs.length ? '（' + segs.map((s) => `${s.label} ${s.count}`).join('，') + '）' : ''}`}
              aria-pressed={isSel(t)}
              style={{
                width: '100%',
                height: 34,
                border: isSel(t) ? '2px solid var(--kb-ink, #1B242B)' : '0',
                background: 'transparent',
                cursor: 'pointer',
                padding: '2px 3px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: 2,
                color: attentionTier(count) >= 4 ? 'var(--kb-ink, #1B242B)' : 'var(--kb-ink-2, #374151)',
                fontSize: 12,
                fontVariantNumeric: 'tabular-nums',
                fontWeight: attentionTier(count) >= 3 ? 600 : 400,
              }}
            >
              <span>{count}</span>
              {segs.length > 0 && <MixBar segments={segs} height={3} />}
            </button>
          ) : (
            <span style={{ color: 'var(--kb-ink-4, #9ca3af)', fontSize: 11 }}>·</span>
          )}
        </td>
      );
    });

  const tailCells = (s: AttentionStats, flags: AttentionFlag[], all: AttentionTarget | null, note?: string) => (
    <>
      <td style={numCell}>
        <strong>{s.last30}</strong>
        <span style={{ color: 'var(--kb-ink-4, #9ca3af)', fontSize: 11 }}> / {s.prev30}</span>
      </td>
      <td style={{ ...numCell, textAlign: 'center' }} title={TREND_LABEL[s.trend].text}>
        <span
          style={{
            color:
              s.trend === 'rising'
                ? 'var(--kb-sage, #4F7A65)'
                : s.trend === 'falling'
                  ? 'var(--kb-amber, #B87B22)'
                  : 'var(--kb-ink-4, #9ca3af)',
            fontWeight: 600,
          }}
        >
          {TREND_LABEL[s.trend].glyph} {TREND_LABEL[s.trend].text}
        </span>
      </td>
      <td style={numCell}>{lastActiveText(s.daysSinceLast)}</td>
      <td style={{ ...numCell, textAlign: 'left' }}>
        <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
          {flags.map((f) => (
            <Chip key={f} style={FLAG_STYLE[f]}>
              {FLAG_LABEL[f]}
            </Chip>
          ))}
          {note && <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{note}</span>}
          {all ? (
            <button
              type="button"
              onClick={() => onSelect(all)}
              style={{ fontSize: 11, border: 0, background: 'transparent', color: 'var(--kb-accent, #C25E3B)', cursor: 'pointer', padding: 0 }}
            >
              全部 {s.total}
            </button>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>共 {s.total}</span>
          )}
        </span>
      </td>
    </>
  );

  const lineRow = (l: AttentionLine, indent: boolean, groupName?: string) => (
    <tr key={l.key}>
      <th scope="row" style={{ ...stickyName, paddingLeft: indent ? 26 : 10, fontWeight: 400 }}>
        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Link to={storyLink(l.key, { scopeId })} style={{ color: 'var(--kb-ink, #1B242B)', textDecoration: 'none' }} title={l.goal ?? l.label}>
            {groupName && groupName !== l.label && (
              <span style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12 }}>{groupName} · </span>
            )}
            {l.label}
          </Link>
          {l.dimension && <Chip style={{ color: 'var(--kb-ink-3, #6b7280)', background: 'var(--kb-surface-2, #F7F4EC)' }}>{l.dimension}</Chip>}
          {l.okr && <Chip style={{ color: 'var(--kb-indigo, #395B8A)', background: 'var(--kb-indigo-soft, #E3EAF4)' }}>OKR</Chip>}
        </span>
      </th>
      {weekCells(l, l.mix, (week) => ({ kind: 'line', key: l.key, label: l.label, week }))}
      {tailCells(l, l.flags, { kind: 'line', key: l.key, label: l.label, week: null })}
    </tr>
  );

  const groupRows = (g: AttentionGroup) => {
    if (isSingleLineGroup(g)) return [lineRow(g.lines[0], false, g.name)];
    const key = g.id ?? '__ungrouped__';
    const open = !collapsed.has(key);
    // 「未分组」没有分组 id，汇总行只显示数字，下钻请点具体的线。
    const target = (week: number | null): AttentionTarget | null => (g.id ? { kind: 'group', id: g.id, label: g.name, week } : null);
    return [
      <tr key={'g-' + key} style={{ background: 'var(--kb-surface-2, #F7F4EC)' }}>
        <th scope="row" style={{ ...stickyName, background: 'var(--kb-surface-2, #F7F4EC)' }}>
          <button
            type="button"
            onClick={() => onToggleGroup(key)}
            aria-expanded={open}
            style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0, font: 'inherit', fontWeight: 600, color: 'var(--kb-ink, #1B242B)' }}
          >
            {open ? '▾' : '▸'} {g.name}
            <span style={{ color: 'var(--kb-ink-3, #6b7280)', fontWeight: 400, fontSize: 12 }}> · {g.lines.length} 条线</span>
          </button>
        </th>
        {weekCells(g, null, (week) => target(week))}
        {tailCells(g, [], target(null), g.flagged > 0 ? `${g.flagged} 条线需关注` : undefined)}
      </tr>,
      ...(open ? g.lines.map((l) => lineRow(l, true)) : []),
    ];
  };

  const u = data.unrouted;
  return (
    <div>
      <AttentionSummary data={data} onSelect={onSelect} />
      <div style={{ overflowX: 'auto', border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8, background: 'var(--kb-surface, #ffffff)' }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 13, width: '100%' }}>
          <thead>
            <tr>
              <th style={{ ...stickyName, verticalAlign: 'bottom', color: 'var(--kb-ink-3, #6b7280)', fontWeight: 500, fontSize: 12 }}>
                方向 / 故事线
              </th>
              {headers.map((h, i) => (
                <th key={i} title={h.title} style={{ padding: '4px 2px', fontSize: 11, fontWeight: 500, color: 'var(--kb-ink-3, #6b7280)', borderBottom: '1px solid var(--kb-line, #e5e7eb)', textAlign: 'center' }}>
                  <div style={{ minHeight: 14, color: 'var(--kb-ink-2, #374151)' }}>{h.top}</div>
                  <div>{h.day}</div>
                </th>
              ))}
              {['近30天 / 前30天', '趋势', '最后活跃', '标记'].map((h) => (
                <th key={h} style={{ padding: '4px 8px', fontSize: 12, fontWeight: 500, color: 'var(--kb-ink-3, #6b7280)', borderBottom: '1px solid var(--kb-line, #e5e7eb)', textAlign: 'right', verticalAlign: 'bottom', whiteSpace: 'nowrap' }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.groups.flatMap(groupRows)}
            <tr style={{ background: 'var(--kb-rose-soft, #F6E0E0)' }}>
              <th scope="row" style={{ ...stickyName, background: 'var(--kb-rose-soft, #F6E0E0)' }}>
                <span style={{ fontWeight: 600 }}>未挂线材料</span>
                <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>不属于任何故事线</div>
              </th>
              {weekCells(u, null, (week) => ({ kind: 'unrouted', label: '未挂线材料', week }))}
              {tailCells(u, [], { kind: 'unrouted', label: '未挂线材料', week: null })}
            </tr>
          </tbody>
        </table>
      </div>
      <Legend data={data} />
    </div>
  );
}

function AttentionSummary({ data, onSelect }: { data: AttentionData; onSelect: (t: AttentionTarget) => void }) {
  const { routed, unrouted } = data.summary.last30;
  const pct = share(unrouted, routed + unrouted);
  const names = (list: Array<{ key: string; label: string }>) =>
    list.length === 0 ? (
      <span style={{ color: 'var(--kb-ink-4, #9ca3af)' }}>无</span>
    ) : (
      list.map((l, i) => (
        <span key={l.key}>
          {i > 0 && '、'}
          <button
            type="button"
            onClick={() => onSelect({ kind: 'line', key: l.key, label: l.label, week: null })}
            style={{ border: 0, background: 'transparent', padding: 0, cursor: 'pointer', color: 'inherit', font: 'inherit', textDecoration: 'underline dotted' }}
          >
            {l.label}
          </button>
        </span>
      ))
    );
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, marginBottom: 12 }}>
      <Tile
        title="近 30 天的新证据"
        value={`${pct}% 未挂线`}
        tone={pct >= 50 ? 'rose' : 'ink'}
      >
        已挂线 {routed} 条，未挂线 {unrouted} 条。未挂线的材料不进任何故事线，这部分注意力在规划里看不到。
        <div style={{ marginTop: 4 }}>
          {mixSegments(data.unrouted.recentMix).length > 0 && (
            <>近 90 天未挂线：{mixSegments(data.unrouted.recentMix).map((s) => `${s.label} ${s.count}`).join('，')}</>
          )}
        </div>
      </Tile>
      <Tile title="热点" value={String(data.summary.hot.length)} tone="accent">
        近 30 天最多的前 {data.rules.hotTop} 条（至少 {data.rules.hotMinLast30} 条）：{names(data.summary.hot)}
      </Tile>
      <Tile title="冷却" value={String(data.summary.cooling.length)} tone="amber">
        累计 ≥{data.rules.coolingMinTotal} 条、近 30 天为 0：{names(data.summary.cooling)}
      </Tile>
      <Tile title="休眠" value={String(data.summary.dormant.length)} tone="ink">
        超过 {data.rules.dormantDays} 天没有新证据：{names(data.summary.dormant)}
      </Tile>
    </div>
  );
}

function Tile({ title, value, tone, children }: { title: string; value: string; tone: 'rose' | 'accent' | 'amber' | 'ink'; children: ReactNode }) {
  const color = {
    rose: 'var(--kb-rose, #B93B3B)',
    accent: 'var(--kb-accent, #C25E3B)',
    amber: 'var(--kb-amber, #B87B22)',
    ink: 'var(--kb-ink, #1B242B)',
  }[tone];
  return (
    <section style={{ border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8, padding: '10px 12px', background: 'var(--kb-surface, #ffffff)' }}>
      <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>{title}</div>
      <div style={{ fontSize: 22, fontWeight: 600, color, margin: '2px 0 4px' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #374151)', lineHeight: 1.6 }}>{children}</div>
    </section>
  );
}

function Legend({ data }: { data: AttentionData }) {
  return (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 8 }}>
      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
        每周条数
        {ATTENTION_TIER_RANGES.map((r, i) => (
          <span key={r} style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}>
            <span style={{ width: 12, height: 12, borderRadius: 2, background: attentionHeat([1, 3, 10, 30][i]), border: '1px solid var(--kb-line, #e5e7eb)' }} />
            {r}
          </span>
        ))}
      </span>
      <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        构成
        {MIX_SEGMENTS.map((s) => (
          <span key={s.id} style={{ display: 'inline-flex', gap: 3, alignItems: 'center' }}>
            <span style={{ width: 10, height: 4, borderRadius: 1, background: s.color }} />
            {s.label}
          </span>
        ))}
      </span>
      <span>
        周一起算，最后一列是本周（{data.weeks.at(-1)?.start} 起）。同一材料在一个格子里只算一次。
      </span>
    </div>
  );
}

function MixBar({ segments, height }: { segments: Array<{ id: string; color: string; count: number }>; height: number }) {
  const total = segments.reduce((n, s) => n + s.count, 0);
  return (
    <span aria-hidden style={{ display: 'flex', height, width: '100%', borderRadius: 1, overflow: 'hidden' }}>
      {segments.map((s) => (
        <span key={s.id} style={{ width: `${(s.count / total) * 100}%`, background: s.color }} />
      ))}
    </span>
  );
}

function Chip({ children, style }: { children: ReactNode; style: CSSProperties }) {
  return <span style={{ fontSize: 11, padding: '0 6px', borderRadius: 999, lineHeight: '18px', whiteSpace: 'nowrap', ...style }}>{children}</span>;
}

export function AttentionEvidencePanel({
  target,
  data,
  evidence,
  loading,
  error,
  onClose,
  scopeId,
}: {
  target: AttentionTarget;
  data: AttentionData;
  evidence: AttentionEvidence | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  scopeId?: string;
}) {
  const week = target.week === null ? null : data.weeks[target.week];
  return (
    <section
      aria-label="注意力下钻"
      style={{ marginTop: 12, padding: '12px 14px', border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8, background: 'var(--kb-surface, #ffffff)', fontSize: 13 }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', flexWrap: 'wrap', marginBottom: 8 }}>
        <div>
          <strong>{target.label}</strong>
          <span style={{ color: 'var(--kb-ink-3, #6b7280)', marginLeft: 8 }}>{week ? `${week.start} – ${week.end}` : '全部时间'}</span>
          {evidence && <span style={{ marginLeft: 8, color: 'var(--kb-accent, #C25E3B)', fontWeight: 600 }}>{evidence.total} 条</span>}
          {target.kind === 'line' && (
            <Link to={storyLink(target.key, { scopeId })} style={{ marginLeft: 10 }}>
              打开故事线 →
            </Link>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          style={{ fontSize: 12, padding: '3px 8px', borderRadius: 4, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)', cursor: 'pointer' }}
        >
          关闭
        </button>
      </div>
      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)' }}>加载失败：{error}</div>}
      {loading && !evidence && <div style={{ color: 'var(--kb-ink-3, #6b7280)' }}>加载中…</div>}
      {evidence && evidence.items.length === 0 && <div style={{ color: 'var(--kb-ink-3, #6b7280)' }}>这段时间没有证据。</div>}
      {evidence && evidence.items.length > 0 && (
        <>
          <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
            {evidence.items.map((n) => (
              <li key={n.kind + n.id}>
                <span style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 12, marginRight: 6 }}>
                  {n.at ? n.at.slice(0, 10) : '无日期'} · {n.signalType ? SIGNAL_LABEL[n.signalType] ?? n.signalType : KIND_LABEL[n.kind] ?? n.kind}
                </span>
                <Link to={nodeLink(n.id, n.kind, scopeId)}>{n.title || '（无标题）'}</Link>
              </li>
            ))}
          </ul>
          {evidence.total > evidence.items.length && (
            <div style={{ marginTop: 6, color: 'var(--kb-ink-3, #6b7280)', fontSize: 12 }}>
              只列出最近 {evidence.items.length} 条。
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** 容器：读取 /knowledge/attention 并管理下钻。 */
export function AttentionMatrixPanel({ workspaceId, scopeId }: { workspaceId: string | null | undefined; scopeId?: string }) {
  const [data, setData] = useState<AttentionData | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<AttentionTarget | null>(null);
  const [evidence, setEvidence] = useState<AttentionEvidence | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelected(null);
    knowledgeApi
      .getAttention({ scopeId })
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (cancelled) return;
        setData(null);
        setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, scopeId]);

  useEffect(() => {
    if (!selected || !data) return;
    let cancelled = false;
    setEvidence(null);
    setEvidenceError(null);
    setEvidenceLoading(true);
    knowledgeApi
      .getAttentionEvidence(selected, selected.week === null ? null : data.weeks[selected.week], scopeId)
      .then((res) => {
        if (!cancelled) setEvidence(res.data);
      })
      .catch((e) => {
        if (!cancelled) setEvidenceError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setEvidenceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, data, scopeId]);

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0, maxWidth: 760 }}>
          每个方向、每条故事线最近 {data?.weeks.length ?? 12} 周各有多少新证据：看注意力花在哪、哪些方向在冷却。
          KR 是否有线覆盖、目标进展请看{' '}
          <Link to={ceoPlanningLink()}>CEO 规划台</Link>（OKR 覆盖度、目标看板）。
        </p>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/attention']} compact />
      </div>
      {error && (
        <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', padding: '10px 12px', background: 'var(--kb-rose-soft, #fef2f2)', borderRadius: 8, marginBottom: 12 }}>
          加载注意力矩阵失败：{error}
        </div>
      )}
      {loading && !data && <ContentSkeleton variant="list" rows={6} label="正在加载注意力矩阵…" showBar />}
      {data && (
        <>
          <AttentionMatrixView
            data={data}
            collapsed={collapsed}
            onToggleGroup={toggle}
            selected={selected}
            onSelect={setSelected}
            scopeId={scopeId}
          />
          {selected && (
            <AttentionEvidencePanel
              target={selected}
              data={data}
              evidence={evidence}
              loading={evidenceLoading}
              error={evidenceError}
              onClose={() => setSelected(null)}
              scopeId={scopeId}
            />
          )}
        </>
      )}
    </div>
  );
}
