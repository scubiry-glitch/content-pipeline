import { StorylineFocus } from '../../apps/knowledge/StorylineFocus';
import { StorylineBoard, boardLink } from '../../apps/knowledge/StorylineBoard';
// LongitudinalView — 纵向视图 · 跨会议
// 原型来源：/tmp/mn-proto/longitudinal.jsx

import { lazy, Suspense, useState, useEffect } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Avatar, Chip, MonoMeta, MockBadge } from './_atoms';
import { DimShell, CalloutCard } from './_axisShared';
import { P } from './_fixtures';
import { sourceParticipant } from './_participantRefs';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useMeetingScope } from './_scopeContext';
import { useForceMock } from './_mockToggle';

import { EVOLUTION_TABS } from '../../apps/meeting/axisTabs';

const TopicBriefsView = lazy(() => import('../../apps/meeting/topics/TopicBriefsView')
  .then(m => ({ default: m.TopicBriefsView })));

// ── Mock data ────────────────────────────────────────────────────────────────

const BELIEF_DRIFT = {
  who: 'p1',
  topic: '单笔投资上限',
  points: [
    { meeting: 'M-2025-11', date: '2025-11-12', value: '$40M', confidence: 0.65, note: '保守期' },
    { meeting: 'M-2026-01', date: '2026-01-09', value: '$50M', confidence: 0.7,  note: 'Q4 退出回款' },
    { meeting: 'M-2026-02', date: '2026-02-22', value: '$65M', confidence: 0.72, note: 'LP 加仓意向' },
    { meeting: 'M-2026-03', date: '2026-03-28', value: '$80M', confidence: 0.6,  note: '看到头部 deal 规模' },
    { meeting: 'M-2026-04', date: '2026-04-11', value: '$60M', confidence: 0.78, note: '妥协至决议值' },
  ],
};

const DECISION_TREE_DATA = {
  root: { id: 'R', label: 'AI 基础设施方向', meeting: 'M-2025-11', date: '2025-11' },
  nodes: [
    { id: 'N1', parent: 'R',  branch: '训练层 vs 推理层', decided: '两端布局',        meeting: 'M-2025-12', date: '2025-12', current: false, pending: false },
    { id: 'N2', parent: 'N1', branch: '团队 ramp-up',    decided: '招 2 位 PM',       meeting: 'M-2026-01', date: '2026-01', current: false, pending: false },
    { id: 'N3', parent: 'N1', branch: '渠道选择',        decided: 'subadvisor 结构',  meeting: 'M-2026-03', date: '2026-03', current: false, pending: false },
    { id: 'N4', parent: 'N1', branch: '权重再平衡',      decided: '精选推理层 · 上限 6000 万', meeting: 'M-2026-04', date: '2026-04', current: true, pending: false },
    { id: 'N5', parent: 'N4', branch: 'LP 沟通',        decided: '待定',             meeting: 'next',      date: '',       current: false, pending: true },
  ],
};

const MODEL_HITRATE = [
  { id: 'MM-01', name: '二阶效应',      invoked: 47, hits: 39, hitrate: 0.83, byTopExpert: 'E09-09', warn: false },
  { id: 'MM-02', name: '基础利率',      invoked: 33, hits: 30, hitrate: 0.91, byTopExpert: 'E07-18', warn: false },
  { id: 'MM-04', name: '瓶颈分析',      invoked: 28, hits: 22, hitrate: 0.79, byTopExpert: 'E04-12', warn: false },
  { id: 'MM-03', name: '反身性',        invoked: 24, hits: 14, hitrate: 0.58, byTopExpert: 'E11-03', warn: true  },
  { id: 'MM-06', name: "Wright's Law",  invoked: 12, hits: 10, hitrate: 0.83, byTopExpert: 'E04-12', warn: false },
  { id: 'MM-07', name: '叙事周期',      invoked: 18, hits: 11, hitrate: 0.61, byTopExpert: 'E11-03', warn: false },
];

// ── Sub-components ───────────────────────────────────────────────────────────

interface DriftPoint { meeting: string; date: string; value: string; confidence: number; note: string; }
interface DriftData { who: string; topic: string; points: DriftPoint[]; band?: { min: number; max: number }; confidenceTrace?: number[]; }

function adaptBeliefDrift(row: any, names: Map<string, string>): DriftData | null {
  if (!row || !Array.isArray(row.points)) return null;
  const ref = String(row.person_id ?? row.personId ?? row.who ?? '');
  const who = sourceParticipant(names.get(ref) || row.person_name || ref).name;
  const topic = String(row.topic ?? row.topic_id ?? '议题待确认');
  const points: DriftPoint[] = row.points.flatMap((point: any) => {
    if (!point || point.value == null || !Number.isFinite(Number(point.value))) return [];
    return [{
      meeting: String(point.meeting_id ?? point.meetingId ?? point.meeting ?? ''),
      date: String(point.date ?? ''), value: String(point.value),
      confidence: Number(point.confidence) || 0, note: String(point.note ?? ''),
    }];
  });
  return points.length ? { who, topic, points, band: row.band } : null;
}

export function BeliefDrift({ scopeId }: { scopeId: string }) {
  const navigate = useNavigate();
  const forceMock = useForceMock();
  const [live, setLive] = useState<{ scopeId: string; rows: DriftData[]; failed?: boolean } | null>(null);
  const [selected, setSelected] = useState(0);
  useEffect(() => {
    if (forceMock || !scopeId) return;
    let active = true;
    Promise.all([
      meetingNotesApi.getLongitudinal(scopeId, 'belief_drift'),
      meetingNotesApi.listScopePeople(scopeId).catch(() => ({ items: [] })),
    ]).then(([response, people]) => {
      if (!active) return;
      const names = new Map<string, string>();
      for (const person of people.items) names.set(person.id, person.canonical_name);
      const rows = (Array.isArray(response) ? response : [response])
        .map(row => adaptBeliefDrift(row, names)).filter((row): row is DriftData => row !== null);
      setLive({ scopeId, rows });
      setSelected(0);
    }).catch(() => { if (active) setLive({ scopeId, rows: [], failed: true }); });
    return () => { active = false; };
  }, [scopeId, forceMock]);

  const rows = live?.scopeId === scopeId ? live.rows : [];
  const d: DriftData | undefined = forceMock ? BELIEF_DRIFT : (rows[selected] ?? rows[0]);
  if (!d) {
    const message = !scopeId ? '请选择会议范围。' : live?.scopeId !== scopeId ? '正在读取信念变化…'
      : live.failed ? '信念变化读取失败。' : '当前范围暂无有据可查的信念变化。';
    return <p role="status" style={{ padding: '22px 32px' }}>{message}</p>;
  }
  const p = forceMock ? P(d.who) : sourceParticipant(d.who);
  const W = 820, H = 260, PAD = 60;
  const vals = d.points.map(pt => parseFloat(pt.value.replace(/[^0-9.-]/g, '')));
  const vMin = forceMock ? 30 : Math.min(d.band?.min ?? -1, ...vals);
  const vMax = forceMock ? 90 : Math.max(d.band?.max ?? 1, ...vals);
  const ticks = forceMock ? [30, 50, 70, 90] : [vMin, (vMin + vMax) / 2, vMax];
  const xFor = (i: number) => PAD + (i / Math.max(1, d.points.length - 1)) * (W - PAD * 2);
  const yFor = (v: number) => H - PAD - ((v - vMin) / (vMax - vMin)) * (H - PAD * 1.5);

  return (
    <div style={{ padding: '22px 32px 36px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
        <Avatar p={p} size={30} />
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: 0 }}>
          {p.name} · 信念漂移
        </h3>
        <Chip tone="ghost">议题: {d.topic}</Chip>
        {forceMock && <MockBadge />}
        {!forceMock && rows.length > 1 && (
          <select aria-label="人物与议题" value={selected} onChange={e => setSelected(Number(e.target.value))}>
            {rows.map((r, i) => <option key={i} value={i}>{r.who} · {r.topic}</option>)}
          </select>
        )}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 18, maxWidth: 700 }}>
        {forceMock ? '5 场会议跨 5 个月' : `来自 ${new Set(d.points.map(pt => pt.meeting).filter(Boolean)).size} 场会议 · 立场强度`}
      </div>

      <div style={{ background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '18px', overflowX: 'auto' }}>
        <svg width={W} height={H} style={{ display: 'block' }}>
          {ticks.map(v => (
            <g key={v}>
              <line x1={PAD} x2={W - PAD / 2} y1={yFor(v)} y2={yFor(v)} stroke="var(--line-2)" strokeDasharray="2 4" />
              <text x={PAD - 6} y={yFor(v) + 3} fontSize="9.5" fontFamily="var(--mono)" fill="var(--ink-4)" textAnchor="end">{forceMock ? `$${v}M` : v.toFixed(1)}</text>
            </g>
          ))}
          <path
            d={[
              'M', xFor(0), yFor(vals[0]) - d.points[0].confidence * 20,
              ...d.points.slice(1).map((pt, i) => `L ${xFor(i + 1)} ${yFor(vals[i + 1]) - pt.confidence * 20}`),
              ...d.points.slice().reverse().map((pt, j) => {
                const i = d.points.length - 1 - j;
                return `L ${xFor(i)} ${yFor(vals[i]) + pt.confidence * 20}`;
              }),
              'Z',
            ].join(' ')}
            fill="oklch(0.75 0.1 40 / 0.15)" stroke="none"
          />
          <path
            d={d.points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yFor(vals[i])}`).join(' ')}
            fill="none" stroke="var(--accent)" strokeWidth="2"
          />
          {d.points.map((pt, i) => (
            <g key={i} onClick={() => pt.meeting && navigate(`/meeting/${encodeURIComponent(pt.meeting)}/a`)} style={{ cursor: 'pointer' }}>
              <circle cx={xFor(i)} cy={yFor(vals[i])} r={i === d.points.length - 1 ? 7 : 5}
                fill={i === d.points.length - 1 ? 'var(--accent)' : 'var(--paper)'}
                stroke="var(--accent)" strokeWidth={2}>
                <title>点击查看 {pt.meeting}</title>
              </circle>
              <text x={xFor(i)} y={yFor(vals[i]) - 16} textAnchor="middle" fontFamily="var(--serif)" fontSize="12" fontWeight="600" fill="var(--ink)">
                {pt.value}
              </text>
              <text x={xFor(i)} y={H - 24} textAnchor="middle" fontFamily="var(--mono)" fontSize="9.5" fill="var(--ink-3)">
                {pt.date.slice(5)}
              </text>
              <text x={xFor(i)} y={H - 10} textAnchor="middle" fontFamily="var(--sans)" fontSize="10" fill="var(--ink-4)">
                {pt.note}
              </text>
            </g>
          ))}
        </svg>
      </div>

      {forceMock && <div style={{ marginTop: 18, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <CalloutCard title="观察 · 锚定的真实价格">
          陈汀在讨论中反复漂向 $70-80M，最终落在 $60M。
          真实心理均衡值约 <b>$65M</b>，这与 LP 的隐含偏好非常接近。下次决议前参考这个值。
        </CalloutCard>
        <CalloutCard title="置信度轨迹" tone="accent">
          在 M-2026-03 置信度骤降（0.6）—— 正是从 $65M 跳到 $80M 的那次。
          <i>置信度下降 + 判断变激进</i> 通常是警示信号。
        </CalloutCard>
      </div>}
    </div>
  );
}

interface TreeNode { id: string; parent?: string; branch?: string; label?: string; decided?: string; meeting?: string; date?: string; current?: boolean; pending?: boolean; }
interface TreeData { root: TreeNode; nodes: TreeNode[]; }

function remapApiTreeNode(n: any, currentId?: string, pendingIds?: string[]): TreeNode {
  return {
    id: n.id,
    parent: n.parent ?? undefined,
    branch: n.title ?? n.branch,
    label: n.title ?? n.label,
    decided: n.decided === true ? '已决' : typeof n.decided === 'string' ? n.decided : undefined,
    meeting: n.meeting_id ?? n.meeting,
    date: n.date ? String(n.date).slice(0, 7) : undefined,
    current: n.current ?? n.id === currentId,
    pending: n.pending ?? (pendingIds ?? []).includes(n.id),
  };
}

function adaptDecisionTree(r: unknown): TreeData | null {
  if (!r || typeof r !== 'object') return null;
  const obj = r as Record<string, unknown>;
  // New shape: { nodes: [...], edges: [...], current?, pending?: [...] }
  // Also handles decisionTreeBuilder shape: { rootDecisionId, nodes, computedAt }
  if (Array.isArray(obj.nodes) && !obj.root) {
    const rawNodes = obj.nodes as any[];
    if (rawNodes.length === 0) {
      return null;
    }
    const pendingIds = (obj.pending as string[] | undefined) ?? [];
    const currentId = obj.current as string | undefined;
    const rootRaw = rawNodes.find((n: any) => !n.parent) ?? rawNodes[0];
    const allMapped = rawNodes.map((n: any) => remapApiTreeNode(n, currentId, pendingIds));
    const root = allMapped.find(n => n.id === rootRaw.id) ?? allMapped[0];
    const rest = allMapped.filter(n => n.id !== root.id);
    return { root, nodes: rest };
  }
  // Legacy shape: { root, nodes }
  if (obj.root && Array.isArray(obj.nodes)) {
    return { root: obj.root as TreeNode, nodes: obj.nodes as TreeNode[] };
  }
  return null;
}

export function DecisionTree({ scopeId, embedded = false }: { scopeId: string; embedded?: boolean }) {
  const forceMock = useForceMock();
  const [tree, setTree] = useState<TreeData | null | undefined>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (forceMock) return;
    let cancelled = false;
    meetingNotesApi.getLongitudinal(scopeId, 'decision_tree')
      .then(r => { if (!cancelled) setTree(adaptDecisionTree(r)); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [scopeId, forceMock]);

  if (failed) return <p style={{ padding: 24 }} role="alert">决策树读取失败。</p>;
  const data: TreeData | undefined | null = forceMock ? DECISION_TREE_DATA : tree;
  if (!data) return <p style={{ padding: 24 }} role="status">{tree === undefined ? '正在读取决策树…' : '当前范围暂无决策树。'}</p>;
  const allNodes = [data.root, ...data.nodes];

  // ── 动态树形布局（纵向：根在上，时间向下）────────────────────────────────────
  // 1. 构建 parent→children 映射
  const children: Record<string, string[]> = {};
  allNodes.forEach(n => {
    const parent = (n as TreeNode).parent;
    if (parent) {
      if (!children[parent]) children[parent] = [];
      children[parent].push(n.id);
    }
  });
  // 2. BFS 分配深度（y 轴，从上往下）
  const depth: Record<string, number> = { [data.root.id]: 0 };
  const nodeIds = new Set(allNodes.map(node => node.id));
  const bfsQ = allNodes.filter(n => !n.parent || !nodeIds.has(n.parent)).map(n => n.id);
  if (!bfsQ.length) bfsQ.push(data.root.id);
  bfsQ.forEach(id => { depth[id] = 0; });
  while (bfsQ.length) {
    const cur = bfsQ.shift()!;
    (children[cur] ?? []).forEach(c => { if (depth[c] != null) return; depth[c] = (depth[cur] ?? 0) + 1; bfsQ.push(c); });
  }
  // 3. 按深度分组
  const byDepth: Record<number, string[]> = {};
  allNodes.forEach(n => {
    const d = depth[n.id] ?? 0;
    if (!byDepth[d]) byDepth[d] = [];
    byDepth[d].push(n.id);
  });
  const maxDepth = Math.max(...Object.keys(byDepth).map(Number));
  const maxCount = Math.max(...Object.values(byDepth).map(a => a.length));
  const NODE_W = 220, NODE_H = 52, X_GAP = 260, Y_GAP = 96;
  const colsW = maxCount * X_GAP + NODE_W;
  const W = Math.max(colsW + 40, 300);
  const H = (maxDepth + 1) * Y_GAP + NODE_H + 60;
  const centerX = W / 2;
  const pos: Record<string, { x: number; y: number }> = {};
  Object.entries(byDepth).forEach(([d, ids]) => {
    const depth_num = Number(d);
    ids.forEach((id, i) => {
      pos[id] = {
        x: centerX + (i - (ids.length - 1) / 2) * X_GAP,
        y: 50 + depth_num * Y_GAP,
      };
    });
  });

  const rootLabel = data.root.label;

  return (
    <div style={{ padding: embedded ? 0 : '22px 32px 36px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: '0 0 4px' }}>
          决策树{rootLabel ? ` · ${rootLabel}` : ''}
        </h3>
        {forceMock && <MockBadge />}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 18, maxWidth: 700 }}>
        圆点标记当前决策。连线可能按时间顺序生成，具体依据请核对来源会议。
      </div>
      <div style={{ background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '18px', overflowX: 'auto', overflowY: 'auto', maxHeight: 640 }}>
        <svg width={W} height={H} style={{ display: 'block', minWidth: W }}>
          {data.nodes.map(n => {
            if (!n.parent) return null;
            const p1 = pos[n.parent], p2 = pos[n.id];
            if (!p1 || !p2) return null;
            const cy1 = p1.y + NODE_H / 2, cy2 = p2.y - NODE_H / 2;
            const mid = (cy1 + cy2) / 2;
            return (
              <path key={n.id}
                d={`M ${p1.x} ${cy1} C ${p1.x} ${mid}, ${p2.x} ${mid}, ${p2.x} ${cy2}`}
                fill="none" stroke={n.pending ? 'var(--accent)' : 'var(--ink-3)'}
                strokeWidth="1.4" strokeDasharray={n.pending ? '4 3' : ''} opacity="0.55"
              />
            );
          })}
          {allNodes.map(n => {
            const p = pos[n.id];
            const { current, pending } = (n as { current?: boolean; pending?: boolean });
            const hw = NODE_W / 2, hh = NODE_H / 2;
            return (
              <g key={n.id}>
                <title>{n.branch || n.label}</title>
                <rect x={p.x - hw} y={p.y - hh} width={NODE_W} height={NODE_H} rx={5}
                  fill={current ? 'var(--accent-soft)' : 'var(--paper)'}
                  stroke={current ? 'oklch(0.6 0.13 40)' : pending ? 'var(--accent)' : 'var(--line-2)'}
                  strokeDasharray={pending ? '4 3' : ''}
                  strokeWidth={current ? 1.5 : 1} />
                <text x={p.x} y={p.y - 10} textAnchor="middle" fontFamily="var(--mono)" fontSize="9" fill="var(--ink-4)">
                  {(() => {
                    const d = ((n as { date?: string }).date || '').slice(0, 7);
                    return d;
                  })()}
                </text>
                <text x={p.x} y={p.y + 5} textAnchor="middle" fontFamily="var(--serif)" fontSize="11.5" fontWeight="600" fill="var(--ink)">
                  {(() => { const t = (n as { branch?: string }).branch || (n as { label?: string }).label || ''; return t.length > 18 ? t.slice(0, 17) + '…' : t; })()}
                </text>
                {current && <circle cx={p.x + hw - 8} cy={p.y - hh + 8} r={5} fill="var(--accent)" stroke="var(--paper)" strokeWidth={2} />}
              </g>
            );
          })}
        </svg>
      </div>
      {(() => {
        const current = allNodes.filter(n => n.current);
        const cur = current.length === 1 ? current[0] : null;
        if (!cur) return null;
        const branch = (cur as { branch?: string }).branch || (cur as { label?: string }).label || '';
        const date = (cur as { date?: string }).date || '';
        return (
          <div style={{ marginTop: 16, fontSize: 12, color: 'var(--ink-3)' }}>
            <b style={{ color: 'var(--ink)' }}>当前节点</b>: {date && `${date} · `}「{branch}」
          </div>
        );
      })()}
    </div>
  );
}

type MMRow = typeof MODEL_HITRATE[number];

function ModelHitrate({ scopeId }: { scopeId: string }) {
  const forceMock = useForceMock();
  const [rows, setRows] = useState<MMRow[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    if (forceMock) { setRows(MODEL_HITRATE); setStatus('ready'); return; }
    let cancelled = false;
    meetingNotesApi.getScopeMentalModelHitRate(scopeId)
      .then((r) => {
        if (cancelled) return;
        const items = r?.items ?? [];
        const mapped: MMRow[] = items.map((m) => ({
          id: m.id,
          name: m.model_name,
          invoked: Number(m.invocations ?? 0),
          hits: Number(m.hits ?? 0),
          hitrate: Number(m.hit_rate ?? 0),
          byTopExpert: '—',
          warn: m.flag === 'downweight',
        }));
        setRows(mapped);
        setStatus('ready');
      })
      .catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, [scopeId, forceMock]);

  if (status === 'error') return <p style={{ padding: 24 }} role="alert">模型命中率读取失败。</p>;
  if (!rows.length) return <p style={{ padding: 24 }} role="status">{status === 'loading' ? '正在读取模型命中率…' : '当前范围暂无模型命中记录。'}</p>;
  return (
    <div style={{ padding: '22px 32px 36px', overflowX: 'auto' }}>
      <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: '0 0 12px' }}>
        心智模型命中率
      </h3>
      <div style={{
        display: 'grid', gridTemplateColumns: 'minmax(130px, 1fr) 70px 2fr 90px', minWidth: 520,
        padding: '10px 14px', fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-4)',
        letterSpacing: 0.3, textTransform: 'uppercase', borderBottom: '1px solid var(--line-2)',
      }}>
        <span>模型</span><span>激活</span><span>命中率</span><span>命中</span>
      </div>
      {rows.map((m, i) => (
        <div key={m.id} style={{
          display: 'grid', gridTemplateColumns: 'minmax(130px, 1fr) 70px 2fr 90px', minWidth: 520,
          alignItems: 'center', gap: 10, padding: '14px 14px',
          borderBottom: '1px solid var(--line-2)',
          background: i % 2 === 0 ? 'var(--paper-2)' : 'var(--paper)',
        }}>
          <div>
            {forceMock && <MonoMeta style={{ fontSize: 9.5 }}>{m.id}</MonoMeta>}
            <div style={{ fontFamily: 'var(--serif)', fontSize: 13.5, fontWeight: 600, marginTop: 3 }}>{m.name}</div>
            {m.warn && <Chip tone="accent" style={{ marginTop: 6 }}>建议降权</Chip>}
          </div>
          <div style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em' }}>{m.invoked}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, height: 5, background: 'var(--line-2)', borderRadius: 2, overflow: 'hidden' }}>
              <div style={{
                width: `${m.hitrate * 100}%`, height: '100%',
                background: m.hitrate > 0.8 ? 'oklch(0.6 0.1 140)' : m.hitrate > 0.65 ? 'var(--amber)' : 'var(--accent)',
              }} />
            </div>
            <MonoMeta style={{ fontSize: 11.5, color: 'var(--ink)', fontWeight: 600, minWidth: 40, textAlign: 'right' }}>
              {(m.hitrate * 100).toFixed(0)}%
            </MonoMeta>
          </div>
          <MonoMeta>{m.hits} / {m.invoked}</MonoMeta>
        </div>
      ))}
    </div>
  );
}

export function LongitudinalView() {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const scopeId = useMeetingScope().effectiveScopeId;
  const forceMock = useForceMock();
  const rawTopics = scopeId && (
    <Suspense fallback={<p role="status">正在读取议题…</p>}>
      <TopicBriefsView targetKind="scope" targetId={scopeId} />
    </Suspense>
  );
  const tabs = EVOLUTION_TABS;
  const tab = pathname === '/meeting/scopes' ? 'topics'
    : tabs.find(item => item.id === params.get('tab'))?.id ?? tabs[0].id;
  function setTab(next: string) {
    const updated = new URLSearchParams(params);
    updated.delete('from');
    updated.set('tab', next);
    navigate({ pathname: next === 'topics' ? '/meeting/scopes' : '/meeting/longitudinal', search: updated.toString() });
  }
  return (
    <DimShell workspaceTopics={!params.has('scopeId')} axis="纵向视图 · 跨会议" tabs={tabs} tab={tab} setTab={setTab} mock={forceMock}>
      {(params.get('from') === 'meta' || params.get('tab') === 'health') &&
        <p role="status" style={{ padding: '12px 20px', fontSize: 14, lineHeight: 1.6 }}>
          暂无跨会议的质量汇总。要核对单场会议，请打开该会议的「核」页查看质量。
        </p>}
      {tab === 'topics' && (scopeId || !params.has('scopeId')) && (
        <section style={{ maxWidth: 1040, margin: '0 auto', padding: 'clamp(16px, 3vw, 36px)' }}>
          {params.get('view') === 'execution' ? <StorylineBoard view="meeting" scopeId={scopeId || undefined}/> :
            scopeId && !forceMock && !params.has('view') && !params.has('source') ? (
              <StorylineFocus view="meeting" scopeId={scopeId} fallback={rawTopics} />
            ) : <>
          {scopeId && <Link className="sl-open" to={'/meeting/scopes?'+new URLSearchParams({scopeId,tab:'topics'})}>返回跨会重点</Link>}
          <Link className="sl-open" to={boardLink('meeting', new URLSearchParams({source:'meeting'}))}>查看所有可见会议的故事线</Link>
          {scopeId && <>
          <Link className="sl-open" to={boardLink('meeting', new URLSearchParams({...Object.fromEntries(params),scopeId}))}>按故事线查看执行与变化</Link>
          {rawTopics}</>}</>}
        </section>
      )}
      {tab === 'drift' && <BeliefDrift scopeId={scopeId} />}
      {tab === 'tree' && <DecisionTree scopeId={scopeId} />}
      {tab === 'hitrate' && <ModelHitrate scopeId={scopeId} />}
    </DimShell>
  );
}

export default LongitudinalView;
