// LongitudinalView — 纵向视图 · 跨会议
// 原型来源：/tmp/mn-proto/longitudinal.jsx

import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Avatar, Chip, MonoMeta, MockBadge } from './_atoms';
import { DimShell, CalloutCard, RegenerateOverlay } from './_axisShared';
import { AxisRegeneratePanel } from './AxisRegeneratePanel';
import { P } from './_fixtures';
import { sourceParticipant } from './_participantRefs';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useMeetingScope } from './_scopeContext';
import { useForceMock } from './_mockToggle';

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

function BeliefDrift({ scopeId }: { scopeId: string }) {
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

      <div style={{ background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '18px' }}>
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

// 返回 null：形态不识别 → 保留 mock
// 返回对象（含空 nodes）：形态合法 → 切换到 API · 渲染空树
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
  if (Array.isArray(obj.nodes)) {
    const rawNodes = obj.nodes as any[];
    if (rawNodes.length === 0) {
      return { root: { id: '__empty__', label: '暂无决策链路' }, nodes: [] };
    }
    const pendingIds = (obj.pending as string[] | undefined) ?? [];
    const currentId = obj.current as string | undefined;
    const rootRaw = rawNodes.find((n: any) => !n.parent) ?? rawNodes[0];
    const allMapped = rawNodes.map((n: any) => remapApiTreeNode(n, currentId, pendingIds));
    // DB 数据质量问题：多个节点 current=true 时，只保留最新一条（按 date 降序）
    const currentNodes = allMapped.filter(n => n.current);
    if (currentNodes.length > 1) {
      const latestCurrent = [...currentNodes].sort((a, b) =>
        (b.date ?? '').localeCompare(a.date ?? ''),
      )[0];
      allMapped.forEach(n => { if (n.current && n.id !== latestCurrent.id) n.current = false; });
    }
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
  const [tree, setTree] = useState<TreeData>(DECISION_TREE_DATA);
  const [isMock, setIsMock] = useState(true);
  useEffect(() => {
    if (forceMock) { setTree(DECISION_TREE_DATA); setIsMock(true); return; }
    let cancelled = false;
    meetingNotesApi.getLongitudinal(scopeId, 'decision_tree')
      .then((r) => {
        if (cancelled) return;
        const adapted = adaptDecisionTree(r);
        if (adapted) setTree(adapted);
        setIsMock(false);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [scopeId, forceMock]);

  const allNodes = [tree.root, ...tree.nodes];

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
  const depth: Record<string, number> = { [tree.root.id]: 0 };
  const bfsQ = [tree.root.id];
  while (bfsQ.length) {
    const cur = bfsQ.shift()!;
    (children[cur] ?? []).forEach(c => { depth[c] = (depth[cur] ?? 0) + 1; bfsQ.push(c); });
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

  const rootLabel = tree.root.label && tree.root.id !== '__empty__' ? tree.root.label : '';

  return (
    <div style={{ padding: embedded ? 0 : '22px 32px 36px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: '0 0 4px' }}>
          项目决策树{rootLabel ? ` · ${rootLabel}` : ''}
        </h3>
        {isMock && <MockBadge />}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 18, maxWidth: 700 }}>
        每个节点是一次会议上的分岔决定。红点 = 当前待决节点。整棵树可时间回溯。
      </div>
      <div style={{ background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '18px', overflowX: 'auto', overflowY: 'auto', maxHeight: 640 }}>
        <svg width={W} height={H} style={{ display: 'block', minWidth: W }}>
          {tree.nodes.map(n => {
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
        const cur = allNodes.find(n => (n as { current?: boolean }).current);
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
  const [isMock, setIsMock] = useState(true);
  useEffect(() => {
    if (forceMock) { setRows(MODEL_HITRATE); setIsMock(true); return; }
    let cancelled = false;
    meetingNotesApi.getScopeMentalModelHitRate(scopeId)
      .then((r) => {
        if (cancelled) return;
        const items = r?.items ?? [];
        const mapped: MMRow[] = items.map((m) => ({
          id: 'MM-' + m.id.slice(0, 6).toUpperCase(),
          name: m.model_name,
          invoked: Number(m.invocations ?? 0),
          hits: Number(m.hits ?? 0),
          hitrate: Number(m.hit_rate ?? 0),
          byTopExpert: '—',
          warn: m.flag === 'downweight',
        }));
        setRows(mapped);
        setIsMock(false);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [scopeId, forceMock]);

  return (
    <div style={{ padding: '22px 32px 36px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: '0 0 4px' }}>
          心智模型命中率 · 反向校准专家库
        </h3>
        {isMock && <MockBadge />}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 22, maxWidth: 720 }}>
        6 个月内所有会议的模型激活 × 后验命中。这张表用于<b>反向修正专家池</b> —— 命中率长期低于 65% 的模型，
        会被系统降低匹配权重。
      </div>
      <div style={{
        display: 'grid', gridTemplateColumns: '180px 80px 1fr 100px 120px',
        padding: '10px 14px', fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-4)',
        letterSpacing: 0.3, textTransform: 'uppercase', borderBottom: '1px solid var(--line-2)',
      }}>
        <span>模型</span><span>激活</span><span>命中率</span><span>命中</span><span>主要专家</span>
      </div>
      {rows.map((m, i) => (
        <div key={m.id} style={{
          display: 'grid', gridTemplateColumns: '180px 80px 1fr 100px 120px',
          alignItems: 'center', gap: 10, padding: '14px 14px',
          borderBottom: '1px solid var(--line-2)',
          background: i % 2 === 0 ? 'var(--paper-2)' : 'var(--paper)',
        }}>
          <div>
            <MonoMeta style={{ fontSize: 9.5 }}>{m.id}</MonoMeta>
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
          <MonoMeta style={{ fontSize: 11 }}>{m.byTopExpert}</MonoMeta>
        </div>
      ))}
      <div style={{ marginTop: 18, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <CalloutCard title="建议 · 反身性模型降权" tone="accent">
          反身性（MM-03）命中率仅 0.58，持续 3 个月低于阈值。
          系统建议在匹配 E11-03 (叙事追踪者) 时，自动降低反身性权重至 0.7。
        </CalloutCard>
        <CalloutCard title="最强信号 · 基础利率">
          MM-02 命中率 0.91，6 个月稳定。E07-18 (基础利率检察官) 应被优先匹配到所有
          含「这次不一样」表述的会议。
        </CalloutCard>
      </div>
    </div>
  );
}

// ── R3-A · 健康度趋势分屏 ──────────────────────────────────────────────────
// 吸收原 /meeting/axes/meta 的全局视角：
//   - 决策质量分布：scope 内所有 meeting 的 mn_decision_quality.overall 箱线/分布
//   - 必要性饼图：mn_meeting_necessity.verdict 三类按月分布
//   - 情绪/张力双折线：affect curve peak + tension intensity 时序
// 第一版 lite：聚合接口尚未上线，用占位卡片 + 跳生成中心引导
function MeetingHealthTrend({ scopeId }: { scopeId: string }) {
  return (
    <div style={{ padding: '28px 32px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, marginBottom: 18 }}>
        <div style={{ fontFamily: 'var(--serif)', fontSize: 22, fontWeight: 600, color: 'var(--ink)' }}>
          会议健康度趋势
        </div>
        <div style={{ fontSize: 11, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>
          scope = <code>{scopeId.slice(0, 8)}…</code> · R3-A 改动一
        </div>
      </div>
      <div style={{
        background: 'var(--paper-2)', border: '1px solid var(--line-2)',
        borderRadius: 8, padding: '20px 24px', marginBottom: 18, fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.7,
      }}>
        会议本身（meta 轴）的全局视角已并入此分屏。单场会议的体征数据仍可在
        <code style={{ margin: '0 4px', color: 'var(--ink)' }}>/meeting/:id/{`{a,b,c}`}</code>
        顶部 4 徽章访问 — A/B/C 三视图各自吸收了一部分（决策质量进 A、必要性 + 张力进 B、情绪曲线进 C）。
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 14 }}>
        {[
          { title: '决策质量分布', sub: '本 scope 所有 meeting 的 overall 箱线', src: 'mn_decision_quality' },
          { title: '必要性饼图（按月）', sub: 'async_ok / partial / needed', src: 'mn_meeting_necessity' },
          { title: '情绪峰值时序', sub: 'affect_curve.samples max |valence|', src: 'mn_affect_curve' },
          { title: '张力强度时序', sub: 'mn_tensions.intensity per meeting', src: 'mn_tensions' },
        ].map((card) => (
          <div key={card.title} style={{
            background: 'var(--paper)', border: '1px dashed var(--line-2)',
            borderRadius: 6, padding: '24px 18px',
          }}>
            <div style={{ fontFamily: 'var(--serif)', fontSize: 15, fontWeight: 600, color: 'var(--ink)', marginBottom: 4 }}>
              {card.title}
            </div>
            <div style={{ fontSize: 11, color: 'var(--ink-3)', marginBottom: 16 }}>{card.sub}</div>
            <div style={{
              fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--ink-3)',
              background: 'var(--paper-2)', padding: '8px 12px', borderRadius: 4,
            }}>
              source: {card.src} · 待聚合接口上线
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Main export ──────────────────────────────────────────────────────────────

export function LongitudinalView() {
  // R3-A · ?tab=health 由 /meeting/axes/meta 重定向带过来；初始 tab 从 URL 读
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') || 'drift';
  const [tab, setTabState] = useState(initialTab);
  const setTab = (next: string) => {
    setTabState(next);
    // 只在切换到非默认 tab 时写 URL，保持原有 ?tab=drift 不脏
    const sp = new URLSearchParams(searchParams);
    if (next === 'drift') sp.delete('tab');
    else sp.set('tab', next);
    setSearchParams(sp, { replace: true });
  };
  const [regenOpen, setRegenOpen] = useState(false);
  const scope = useMeetingScope();
  const scopeId = scope.effectiveScopeId;
  const forceMock = useForceMock();
  const [headerMock, setHeaderMock] = useState(true);
  useEffect(() => {
    if (forceMock) { setHeaderMock(true); return; }
    if (tab === 'health') { setHeaderMock(true); return; } // health 用 mn_runs 聚合，先 mock
    let cancelled = false;
    const kind = tab === 'drift' ? 'belief_drift' : tab === 'tree' ? 'decision_tree' : 'model_hit_rate';
    meetingNotesApi.getLongitudinal(scopeId, kind)
      .then((r) => { if (!cancelled && r && Object.keys(r).length > 0) setHeaderMock(false); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [scopeId, tab, forceMock]);
  const tabs = [
    { id: 'drift',   label: '信念漂移',       sub: '同一人在同一议题上随时间的判断变化', icon: 'arrow' as const },
    { id: 'tree',    label: '决策树',         sub: '项目的所有分岔点与未来待决',          icon: 'git' as const },
    { id: 'hitrate', label: '心智模型命中率', sub: '反向校准专家库',                       icon: 'target' as const },
    // R3-A · 健康度分屏：吸收原 /meeting/axes/meta 的全局视角（决策质量分布、必要性饼图、情绪/张力趋势）
    { id: 'health',  label: '健康度',         sub: '决策质量 / 必要性 / 情绪 / 张力 跨会趋势', icon: 'target' as const },
  ];
  return (
    <>
      <DimShell axis="纵向视图 · 跨会议" tabs={tabs} tab={tab} setTab={setTab} onOpenRegenerate={() => setRegenOpen(true)} mock={tab === 'drift' ? forceMock : headerMock}>
        {tab === 'drift'   && <BeliefDrift scopeId={scopeId} />}
        {tab === 'tree'    && <DecisionTree scopeId={scopeId} />}
        {tab === 'hitrate' && <ModelHitrate scopeId={scopeId} />}
        {tab === 'health'  && <MeetingHealthTrend scopeId={scopeId} />}
      </DimShell>
      <RegenerateOverlay open={regenOpen} onClose={() => setRegenOpen(false)}>
        <AxisRegeneratePanel initialAxis="knowledge" onClose={() => setRegenOpen(false)} />
      </RegenerateOverlay>
    </>
  );
}

export default LongitudinalView;
