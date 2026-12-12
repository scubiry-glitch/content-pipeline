// AxisRegeneratePanel — 轴内快捷重算浮层
// 原型来源：/tmp/mn-proto/axis-regenerate.jsx AxisRegeneratePanel

import { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useIsMobile } from '../../shared/useIsMobile';
import { Icon, Chip, MonoMeta, SectionLabel } from './_atoms';
import { meetingNotesApi, type MeetingRunMode } from '../../api/meetingNotes';
import { useMeetingScope } from './_scopeContext';
import { axisPeopleLink, axisProjectsLink, axisKnowledgeLink } from '../../shared/appLinks';
import { AXIS_REGISTRY, ALL_AXES } from '../../shared/axisRegistry';

// 生成模式的展示元信息（label / 简介），按 axis_recompute.modes 顺序渲染
const MODE_META: Record<MeetingRunMode, { label: string; desc: string }> = {
  'multi-axis': {
    label: '多轴循环',
    desc: '按选中的分析项分别调用模型，适合局部更新。',
  },
  'claude-cli': {
    label: 'Claude CLI 一次性',
    desc: '使用 Claude CLI，需要可用的执行环境和配额。',
  },
  'api-oneshot': {
    label: 'API Oneshot',
    desc: '通过已配置的模型服务生成分析结果。',
  },
  staged: {
    label: '分层流水线（staged）',
    desc: '对一场会议分阶段抽取、对齐和校验，更新全部分析项。',
  },
};

const RECOMPUTE_MODES = Object.keys(MODE_META) as MeetingRunMode[];

function isRecomputeMode(mode: unknown): mode is MeetingRunMode {
  return typeof mode === 'string' && Object.prototype.hasOwnProperty.call(MODE_META, mode);
}

// P1：把后端 4xx 的 code 翻成给用户看的中文文案
function mapEnqueueError(raw: string): string {
  // raw 形如：POST /runs → 400 [INSUFFICIENT_TRANSCRIPT]: scope 下 ... 字符...
  if (raw.includes('[SCOPE_ID_REQUIRED]')) {
    return '入队失败：请在右上角重新选择项目、相关方或主题。';
  }
  if (raw.includes('[EMPTY_SCOPE]')) {
    return '入队失败：当前范围还没有会议。请先到会议库绑定至少一场会议。';
  }
  if (raw.includes('[INSUFFICIENT_TRANSCRIPT]')) {
    return `入队失败：scope 下会议的 transcript 总字数不足，LLM 跑出来会是空集（直接覆盖原数据更危险）。请先把 transcript 文本上传到 assets.content。\n\n${raw}`;
  }
  if (raw.includes('[UNKNOWN_SUBDIMS]')) {
    return `入队失败：选中的子维度后端不识别。请刷新前端代码（通常是 proto 用了过期的短 id）。\n\n${raw}`;
  }
  return `入队失败：${raw}`;
}

// ── Sub-dim 元数据（cost / depsOn） ───────────────────────────────────────────
// 派生数据：sub_dim 列表与 label 全部来自 shared/axisRegistry.ts → AXIS_REGISTRY
// （后端 api/src/modules/meeting-notes/axes/registry.ts AXIS_SUBDIMS 镜像）。
// 仅 cost / depsOn 是 panel 自身的展示元数据，按 sub_id 维护一张表。
type Cost = 'low' | 'medium' | 'high';
const SUB_META: Record<string, { cost: Cost; depsOn: string[] }> = {
  // people
  commitments:         { cost: 'medium', depsOn: ['commitment_trace', 'track_record_verify'] },
  role_trajectory:     { cost: 'low',    depsOn: ['evidence_anchored'] },
  speech_quality:      { cost: 'low',    depsOn: ['rubric_anchored_output'] },
  silence_signal:      { cost: 'medium', depsOn: ['failure_check'] },
  // projects
  decision_provenance: { cost: 'high',   depsOn: ['knowledge_grounded', 'evidence_anchored'] },
  assumptions:         { cost: 'medium', depsOn: ['contradictions_surface'] },
  open_questions:      { cost: 'low',    depsOn: ['chronic_question_surface'] },
  risk_heat:           { cost: 'medium', depsOn: ['calibrated_confidence'] },
  // knowledge
  reusable_judgments:  { cost: 'medium', depsOn: ['knowledge_grounded'] },
  mental_models:       { cost: 'high',   depsOn: ['model_hitrate_audit'] },
  cognitive_biases:    { cost: 'medium', depsOn: ['drift_detect'] },
  counterfactuals:     { cost: 'high',   depsOn: ['contradictions_surface', 'debate'] },
  evidence_grading:    { cost: 'low',    depsOn: ['evidence_anchored'] },
  model_hitrate:       { cost: 'medium', depsOn: ['mental_models'] },
  consensus_track:     { cost: 'medium', depsOn: ['reusable_judgments', 'cognitive_biases'] },
  concept_drift:       { cost: 'medium', depsOn: ['reusable_judgments'] },
  topic_lineage:       { cost: 'medium', depsOn: ['reusable_judgments'] },
  external_experts:    { cost: 'low',    depsOn: [] },
  // meta
  decision_quality:    { cost: 'low',    depsOn: ['rubric_anchored_output'] },
  meeting_necessity:   { cost: 'low',    depsOn: ['failure_check'] },
  affect_curve:        { cost: 'medium', depsOn: ['evidence_anchored'] },
  // tension
  intra_meeting:       { cost: 'medium', depsOn: ['contradictions_surface'] },
};

// 重算 panel 视图：把 meta/tension 子维度 merge 进 people/projects（UI-only 重映射，
// 不改 registry 也不改后端 sub_dim 归属 —— 后端 mn_runs.axis 仍按真实 axis 写入）。
//
// 设计依据：R3-D 已经把 meta 轴的轴入口取消，单场体征下沉到 A/B/C 视图；
// "会议本身"和"张力"作为独立 axis card 在重算面板里产生认知负担。归并方案：
//   decision_quality / meeting_necessity → projects（决策与必要性归项目维度）
//   affect_curve / intra_meeting         → people  （情绪与张力归人物维度）
const PANEL_DISPLAY_AXIS: Record<string, 'people' | 'projects' | 'knowledge'> = {
  decision_quality:  'projects',
  meeting_necessity: 'projects',
  affect_curve:      'people',
  intra_meeting:     'people',
};

const PANEL_AXES = ['people', 'projects', 'knowledge'] as const;
type PanelAxis = typeof PANEL_AXES[number];

// AXIS_SUB 派生：subs 来自 registry，cost/depsOn 来自 SUB_META
// 这样新增 sub_dim 只需在 SUB_META 加一行 + registry 已有即可（registry 是 SSoT）
const AXIS_SUB: Record<string, {
  label: string;
  color: string;
  subs: { id: string; label: string; cost: Cost; depsOn: string[]; sourceAxis?: string }[];
}> = (() => {
  const out: Record<string, {
    label: string;
    color: string;
    subs: { id: string; label: string; cost: Cost; depsOn: string[]; sourceAxis?: string }[];
  }> = {};
  for (const axisId of PANEL_AXES) {
    const meta = AXIS_REGISTRY[axisId];
    out[axisId] = { label: meta.label, color: meta.color, subs: [] };
  }
  for (const axisId of ALL_AXES) {
    const axisMeta = AXIS_REGISTRY[axisId];
    for (const sd of axisMeta.subDims) {
      const target: PanelAxis = PANEL_DISPLAY_AXIS[sd.id]
        ?? (PANEL_AXES.includes(axisId as PanelAxis) ? (axisId as PanelAxis) : 'projects');
      out[target].subs.push({
        id: sd.id,
        label: sd.label,
        cost: SUB_META[sd.id]?.cost ?? 'medium',
        depsOn: SUB_META[sd.id]?.depsOn ?? [],
        // 标记原归属轴：来自 meta/tension 时给"→ tab"附近显示一个小标签
        sourceAxis: axisId !== target ? axisId : undefined,
      });
    }
  }
  return out;
})();

const COST_TABLE = {
  low:    { tok: '~4k',  time: '20-40s' },
  medium: { tok: '~12k', time: '1-2m'   },
  high:   { tok: '~30k', time: '3-6m'   },
} as const;

// ── sub_dim → 主驱动 tab（用于"重算后会刷哪些 tab"提示） ───────────────────
// 当 sub_dim 与 tab 不在同一 axis 时（如 cognitive_biases 在 people/盲区档案），
// 跨轴透明化展示给用户，避免"勾这个 sub 怎么没刷新这个轴"的困惑。
export type AffectedTab = { axis: string; tabLabel: string; note?: string };
export const SUB_AFFECTS: Record<string, AffectedTab[]> = {
  // people
  commitments:         [
    { axis: 'people',   tabLabel: '承诺与兑现' },
    { axis: 'projects', tabLabel: '责任盘点', note: '派生' },
  ],
  role_trajectory:     [{ axis: 'people', tabLabel: '角色画像演化' }],
  speech_quality:      [{ axis: 'people', tabLabel: '发言质量' }],
  silence_signal:      [{ axis: 'people', tabLabel: '沉默信号' }],
  // projects
  decision_provenance: [{ axis: 'projects', tabLabel: '决策溯源' }],
  assumptions:         [{ axis: 'knowledge', tabLabel: '假设清单' }],
  open_questions:      [{ axis: 'projects', tabLabel: '未决问题' }],
  risk_heat:           [{ axis: 'projects', tabLabel: '风险跟进' }],
  // knowledge
  reusable_judgments:  [{ axis: 'knowledge', tabLabel: '判断与认知' }],
  mental_models:       [{ axis: 'knowledge', tabLabel: '心智模型 · 上半段' }],
  cognitive_biases:    [{ axis: 'people',    tabLabel: '盲区档案', note: '跨轴搬家' }],
  counterfactuals:     [{ axis: 'knowledge', tabLabel: '反事实 / 未走的路' }],
  evidence_grading:    [{ axis: 'knowledge', tabLabel: '证据层级' }],
  model_hitrate:       [{ axis: 'knowledge', tabLabel: '心智模型 · 命中率（下半段）' }],
  consensus_track:     [{ axis: 'knowledge', tabLabel: '共识与分歧' }],
  concept_drift:       [{ axis: 'knowledge', tabLabel: '概念辨析' }],
  topic_lineage:       [{ axis: 'knowledge', tabLabel: '议题谱系与健康' }],
  external_experts:    [{ axis: 'knowledge', tabLabel: '外脑批注' }],
  // meta
  decision_quality:    [
    { axis: 'meta', tabLabel: '决策质量' },
    { axis: 'a',    tabLabel: 'A 视图末段质量审计', note: '吸收' },
  ],
  meeting_necessity:   [
    { axis: 'meta', tabLabel: '会议必要性' },
    { axis: 'b',    tabLabel: 'B 视图 CostAndTension 卡', note: '吸收' },
  ],
  affect_curve:        [
    { axis: 'meta', tabLabel: '情绪温度' },
    { axis: 'c',    tabLabel: 'C 视图情绪温度曲线 tab', note: '吸收' },
  ],
  // tension（无独立轴视图，挂 B 视图）
  intra_meeting:       [{ axis: 'b', tabLabel: 'B 视图 dim=tension' }],
};

// 跨模块 tab：数据来源不在 meeting-notes 重算职责内（CEO 模块维护），
// panel 不暴露重算选项，但顶部 banner 透明化告诉用户这些 tab 该去哪儿刷新。
const CROSS_MODULE_TABS: Array<{ axisLabel: string; tabLabel: string; source: string }> = [
  { axisLabel: '人物', tabLabel: '阵型',     source: 'CEO War Room' },
  { axisLabel: '项目', tabLabel: '对外影响', source: 'CEO Situation' },
];

export const AXIS_SHORT_LABEL: Record<string, string> = {
  people: '人物', projects: '项目', knowledge: '知识', meta: 'meta', tension: '张力',
  a: 'A 视图', b: 'B 视图', c: 'C 视图',
};

// 轴 tab → 主驱动 sub_dim：用户从某 tab 点 ↻ 重算时，panel 自动定位到
// 正确的 axis 并预勾选这些 sub。空 subs 表示该 tab 不在本面板重算
// 职责内（跨模块 / 纯 UI tab），打开后保持空选让用户自己勾或关闭。
type TabPreset = { axis: string; subs: string[] };
const TAB_TO_SUBS: Record<string, Record<string, TabPreset>> = {
  people: {
    commitments:  { axis: 'people',    subs: ['commitments'] },
    trajectory:   { axis: 'people',    subs: ['role_trajectory'] },
    speech:       { axis: 'people',    subs: ['speech_quality'] },
    silence:      { axis: 'people',    subs: ['silence_signal'] },
    belief:       { axis: 'people',    subs: ['commitments'] },          // 派生自 commitments
    formation:    { axis: 'people',    subs: [] },                       // 跨模块（CEO War Room）
    blind_spots:  { axis: 'knowledge', subs: ['cognitive_biases'] },     // 跨轴搬家
    manage:       { axis: 'people',    subs: [] },                       // 纯 UI 管理
  },
  projects: {
    provenance:     { axis: 'projects', subs: ['decision_provenance'] },
    questions:      { axis: 'projects', subs: ['open_questions'] },
    risks:          { axis: 'projects', subs: ['risk_heat'] },
    responsibility: { axis: 'people',   subs: ['commitments'] },         // 跨轴派生
    stakeholders:   { axis: 'projects', subs: [] },                      // 跨模块（CEO Situation）
  },
  knowledge: {
    assumptions:     { axis: 'projects',  subs: ['assumptions'] },
    cognition:       { axis: 'knowledge', subs: ['reusable_judgments'] },
    mental_models:   { axis: 'knowledge', subs: ['mental_models', 'model_hitrate'] },  // 合并段
    evidence:        { axis: 'knowledge', subs: ['evidence_grading'] },
    counterfactuals: { axis: 'knowledge', subs: ['counterfactuals'] },
    consensus:       { axis: 'knowledge', subs: ['consensus_track'] },
    concept:         { axis: 'knowledge', subs: ['concept_drift'] },
    lineage:         { axis: 'knowledge', subs: ['topic_lineage'] },
    external:        { axis: 'knowledge', subs: ['external_experts'] },
  },
  // R5 · 重算面板把 meta/tension subs merge 到 people/projects 后，meta 轴 tab
  // 通过 PANEL_DISPLAY_AXIS 指向合并后的 axis（legacy AxisMeta 仍走 currentTab 联动）
  meta: {
    quality:    { axis: 'projects', subs: ['decision_quality'] },
    necessity:  { axis: 'projects', subs: ['meeting_necessity'] },
    emotion:    { axis: 'people',   subs: ['affect_curve'] },
  },
};

// 用重算预选表反查结果页，入口名称变化不会影响原有任务。
export function analysisResultLink(sub: string, scopeId?: string | null) {
  const axis = SUB_AFFECTS[sub]?.[0]?.axis;
  if (axis !== 'people' && axis !== 'projects' && axis !== 'knowledge') return null;
  const tab = Object.keys(TAB_TO_SUBS[axis]).find(id => TAB_TO_SUBS[axis][id].subs.includes(sub));
  const link = { people: axisPeopleLink, projects: axisProjectsLink, knowledge: axisKnowledgeLink }[axis];
  return link(tab, scopeId);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function Stat({ label, v }: { label: string; v: string }) {
  return (
    <div>
      <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'var(--ink-4)', textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontFamily: 'var(--serif)', fontSize: 15, fontWeight: 600, marginTop: 2 }}>{v}</div>
    </div>
  );
}

const cardBase = {
  background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '14px 16px',
};

const linkBtnStyle: React.CSSProperties = {
  padding: '6px 12px', border: '1px solid var(--line)', background: 'var(--paper)',
  color: 'var(--ink-2)', borderRadius: 4, fontSize: 11.5, cursor: 'pointer',
};

// ── Main export ──────────────────────────────────────────────────────────────

interface PanelProps {
  initialAxis?: string;
  currentTab?: string;
  onClose?: () => void;
}

const scopeNames: Record<string, string> = { project: '项目', client: '相关方', topic: '主题' };

export function AxisRegeneratePanel(props: PanelProps = {}) {
  const { kindId, effectiveScopeId, label, loading, unavailable, failed } = useMeetingScope();
  const isLibrary = kindId === 'all';
  const valid = isLibrary ? !effectiveScopeId : ['project', 'client', 'topic'].includes(kindId) && !!effectiveScopeId;
  if (loading || unavailable || failed || !valid) {
    return <p role="alert" style={{ padding: 32 }}>会议范围尚未就绪或已失效，暂时无法重算。请重新选择范围。</p>;
  }
  // 范围变更时卸载旧表单，不能沿用前一范围的备份和二次确认。
  return <RegenerateForm key={JSON.stringify([kindId, effectiveScopeId, props.initialAxis, props.currentTab])}
    {...props} kind={isLibrary ? 'library' : kindId} id={effectiveScopeId} label={label} />;
}

function RegenerateForm({ initialAxis = 'knowledge', currentTab, onClose, kind, id, label }:
  PanelProps & { kind: string; id: string; label: string }) {
  const narrow = useIsMobile(900);
  // 如果调用方传了 currentTab，就用 TAB_TO_SUBS 表查"该 tab 由哪些 sub 驱动"
  // 跨轴 tab（blind_spots / responsibility）会切到 sub 实际所在的 axis
  const tabPreset = currentTab ? TAB_TO_SUBS[initialAxis]?.[currentTab] : undefined;
  // R5: meta/tension subs 已合并到 people/projects；initialAxis='meta' 或 'tension'
  // 时 panel 没有对应 axis card，回退到 'projects'。tabPreset 命中时优先用其 axis。
  const resolvedInitialAxis = (PANEL_AXES as readonly string[]).includes(initialAxis)
    ? initialAxis
    : 'projects';
  const [axis, setAxis] = useState(tabPreset?.axis ?? resolvedInitialAxis);
  const [selected, setSelected] = useState<string[]>(() => {
    // 优先：tabPreset 命中 → 只勾该 tab 的主驱动 sub
    if (tabPreset && tabPreset.subs.length > 0) return tabPreset.subs;
    // 退化：tabPreset 命中但 subs 为空（跨模块 / UI tab）→ 不预勾，让用户自选
    if (tabPreset) return [];
    // 无 currentTab：保持旧默认 — 全选 resolvedInitialAxis 的所有 sub
    const meta = AXIS_SUB[resolvedInitialAxis];
    return meta ? meta.subs.map((s) => s.id) : [];
  });
  const [preset, setPreset] = useState<'lite' | 'standard' | 'max'>('standard');
  const [scope, setScope] = useState(kind);
  const axisMeta = AXIS_SUB[axis];

  // mode 选择：从 /config/axis-recompute 拉默认值与可选项；按 axis 走 presets[axis].default_mode 覆盖
  const [modeConfig, setModeConfig] = useState<{
    default_mode: MeetingRunMode;
    modes: MeetingRunMode[];
    presets: Record<string, { default_mode?: MeetingRunMode }>;
  }>({ default_mode: 'multi-axis', modes: RECOMPUTE_MODES, presets: {} });
  const [mode, setMode] = useState<MeetingRunMode>('multi-axis');
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    let cancel = false;
    meetingNotesApi.getAxisRecomputeConfig()
      .then((cfg) => {
        if (cancel) return;
        const safeModes = (cfg.modes ?? RECOMPUTE_MODES).filter(isRecomputeMode);
        const safeDefault = isRecomputeMode(cfg.default_mode) ? cfg.default_mode : 'multi-axis';
        const safePresets: Record<string, { default_mode?: MeetingRunMode }> = {};
        for (const [k, v] of Object.entries(cfg.presets ?? {})) {
          const dm = v?.default_mode;
          if (isRecomputeMode(dm)) {
            safePresets[k] = { default_mode: dm };
          }
        }
        setModeConfig({ default_mode: safeDefault, modes: safeModes, presets: safePresets });
      })
      .catch(() => { /* fallback to local default */ })
      .finally(() => { if (!cancel) setConfigured(true); });
    return () => { cancel = true; };
  }, []);
  // 切轴时按 presets[axis].default_mode 重置 mode
  useEffect(() => {
    const preferred = modeConfig.presets[axis]?.default_mode ?? modeConfig.default_mode;
    if (modeConfig.modes.includes(preferred)) setMode(preferred);
  }, [axis, modeConfig]);

  const [meetingId, setMeetingId] = useState('');
  const [meetings, setMeetings] = useState<Array<{ id: string; title?: string }>>([]);
  const [meetingListStatus, setMeetingListStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const isStaged = mode === 'staged';
  const runScope = isStaged
    ? { kind: 'meeting', id: meetingId }
    : scope === 'library' ? { kind: 'library' } : { kind: scope, id };
  const meeting = meetings.find(item => item.id === meetingId);
  const scopeLabel = scope === 'library' ? '全库' : scopeNames[scope] + ' · ' + label;
  const centerParams = new URLSearchParams({ tab: 'queue', axis });
  if (!isStaged && runScope.id) centerParams.set('scopeId', runScope.id);
  const runAxis = isStaged ? 'all' : axis;
  const canSubmit = configured && modeConfig.modes.includes(mode) && (isStaged
    ? meetingListStatus === 'loaded' && !!meetingId && !!meeting
    : selected.length > 0);
  useEffect(() => {
    if (!isStaged) return;
    let cancelled = false;
    setMeetingListStatus('loading');
    meetingNotesApi.listMeetings({ limit: 200, status: 'active' })
      .then(({ items }) => {
        if (cancelled) return;
        setMeetings(items);
        setMeetingListStatus('loaded');
      })
      .catch(() => { if (!cancelled) setMeetingListStatus('error'); });
    return () => { cancelled = true; };
  }, [isStaged]);

  const total = selected.reduce((acc, id) => {
    const sub = axisMeta.subs.find(s => s.id === id);
    if (!sub) return acc;
    const tk = { low: 4, medium: 12, high: 30 }[sub.cost];
    return acc + tk * (preset === 'lite' ? 0.5 : preset === 'max' ? 2.5 : 1) * (scope === 'library' ? 3 : 1);
  }, 0);

  const toggle = (id: string) =>
    setSelected(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id]);

  const [submitting, setSubmitting] = useState(false);
  // 确认对话框：LLM 重算会 DELETE 现有 axis 数据后重写，是不可撤销的覆盖动作
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 二次确认输入框：用户必须键入 "重算" 才能解锁红色按钮
  const [confirmText, setConfirmText] = useState('');
  // 三道闸门 #2：复选框确认（必须在临时版本快照成功后才能勾）
  const [confirmCheck, setConfirmCheck] = useState(false);
  // 三道闸门 #1：弹窗一打开就自动 POST /versions 把当前数据快照为 vN
  // saved 后才允许勾选复选框 + 解锁红色按钮，相当于"先备份，后覆盖"。
  type SnapshotState =
    | { kind: 'idle' }
    | { kind: 'saving' }
    | { kind: 'saved'; versionLabel: string; versionId: string; meetingCount: number; warning?: string }
    | { kind: 'failed'; message: string };
  const [snapshot, setSnapshot] = useState<SnapshotState>({ kind: 'idle' });

  // 关闭后重新打开时，旧请求不能把新弹窗的备份标成已保存。
  const requestId = useRef(0);
  const target = JSON.stringify([runScope, runAxis, mode, preset, selected]);
  const [backupTarget, setBackupTarget] = useState('');
  const canConfirm = canSubmit && target === backupTarget && confirmOpen && !submitting
    && snapshot.kind === 'saved' && confirmCheck && confirmText.trim() === '重算';
  async function openConfirm() {
    if (!canSubmit || submitting || confirmOpen) return;
    const request = ++requestId.current;
    setBackupTarget(target);
    setConfirmText('');
    setConfirmCheck(false);
    setSnapshot({ kind: 'saving' });
    setConfirmOpen(true);
    try {
      const r = await meetingNotesApi.createVersion({
        scopeKind: runScope.kind,
        scopeId: runScope.id ?? null,
        axis: runAxis,
      });
      if (request !== requestId.current) return;
      if (!r.versionId || !r.versionLabel) throw new Error('未收到有效的备份版本');
      setSnapshot({
        kind: 'saved',
        versionLabel: r.versionLabel,
        versionId: r.versionId,
        meetingCount: r.meetingCount,
        warning: r.warning,
      });
    } catch (e) {
      if (request !== requestId.current) return;
      setSnapshot({
        kind: 'failed',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }
  async function handleEnqueue() {
    if (!canConfirm) return;
    setConfirmOpen(false);
    setSubmitting(true);
    try {
      // P1 闸门：必须显式传 scope.id（仅 library 例外）
      // jsonb_typeof 把 undefined 编码为缺字段；library 时不传 id，其它必传
      const r: { runId?: string } = await meetingNotesApi.enqueueRun({
        scope: runScope,
        axis: runAxis,
        subDims: isStaged ? undefined : selected,
        preset,
        mode,
        triggeredBy: 'axis-regenerate-panel',
      });
      setSubmitting(false);
      if (r?.runId) {
        // 入队成功 · 关闭浮层
        if (onClose) onClose();
      } else {
        alert('入队失败 · 后端未返回 runId');
      }
    } catch (e) {
      setSubmitting(false);
      // 解析后端 4xx 的 P1 闸门 code，给具体提示文案
      const raw = e instanceof Error ? e.message : String(e);
      const friendly = mapEnqueueError(raw);
      alert(friendly);
    }
  }

  return (
    <div style={{
      width: '100%', height: '100%', background: 'var(--paper-2)', padding: narrow ? '18px 14px' : '32px 28px',
      fontFamily: 'var(--sans)', color: 'var(--ink)', display: 'flex', flexDirection: 'column',
      overflow: 'hidden',
    }}>
      <h2 style={{ fontFamily: 'var(--serif)', fontWeight: 600, fontSize: narrow ? 20 : 24, margin: '0 32px 6px 0' }}>
        重算会议分析
      </h2>
      <p style={{ fontSize: 13, color: 'var(--ink-3)', margin: '0 0 16px', lineHeight: 1.55, overflowWrap: 'anywhere' }}>
        {isStaged ? '分层流水线将分析选中的单场会议。' : <>当前范围 <b>{scopeLabel}</b>。{tabPreset && (tabPreset.subs.length
          ? '已根据当前页面预选分析项。' : '当前页面由其他模块维护，请手动选择分析项。')}</>}
        提交前会先备份原有结果。
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: narrow ? 'minmax(0,1fr)' : 'minmax(0,1fr) 310px',
        gap: 18, flex: 1, overflow: narrow ? 'auto' : 'hidden', overflowWrap: 'anywhere' }}>
        {/* Main: axis picker + sub-dimension checklist */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, overflow: narrow ? 'visible' : 'auto' }}>
          <div>
            <SectionLabel>① 选择轴</SectionLabel>
            <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: `repeat(${PANEL_AXES.length},minmax(0,1fr))`, gap: 8 }}>
              {PANEL_AXES.map((id) => {
                const a = AXIS_SUB[id];
                const active = id === axis;
                return (
                  <button key={id} aria-pressed={active} onClick={() => { setAxis(id); setSelected([]); }} style={{
                    border: 0, cursor: 'pointer', padding: narrow ? '10px 6px' : '12px 14px', borderRadius: 7, textAlign: 'left',
                    background: 'var(--paper)',
                    boxShadow: active ? `inset 0 0 0 2px ${a.color}` : 'inset 0 0 0 1px var(--line-2)',
                    display: 'flex', flexDirection: 'column', gap: 4,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ width: 8, height: 8, borderRadius: 99, background: a.color }} />
                      <span style={{ fontFamily: 'var(--serif)', fontSize: 15, fontWeight: 600 }}>{a.label}</span>
                    </div>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)' }}>{a.subs.length} 项</span>
                  </button>
                );
              })}
            </div>
            {/* 跨模块 tab 透明化：人物/阵型 + 项目/对外影响 由 CEO 模块维护 */}
            <div style={{
              marginTop: 10, padding: '8px 12px',
              background: 'var(--paper-2)', border: '1px dashed var(--line-2)', borderRadius: 5,
              fontSize: 11.5, color: 'var(--ink-3)', lineHeight: 1.6,
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            }}>
              <Icon name="info" size={11} />
              <span>以下内容由其他模块更新</span>
              {CROSS_MODULE_TABS.map((t, i) => (
                <Chip key={i} tone="ghost" style={{ fontSize: 10.5 }}>
                  {t.axisLabel} · {t.tabLabel} ← {t.source}
                </Chip>
              ))}
            </div>
          </div>

          <div>
            <SectionLabel>② 选择分析项</SectionLabel>
            {isStaged ? <p style={{ fontSize: 13 }}>分层流水线会更新单场会议的全部分析项。</p> : <>
            <div style={{
              marginTop: 10, display: 'flex', flexDirection: 'column', gap: 5,
              border: '1px solid var(--line-2)', borderRadius: 8, overflow: 'hidden', background: 'var(--paper)',
            }}>
              {axisMeta.subs.map((sub, i) => {
                const on = selected.includes(sub.id);
                const cost = COST_TABLE[sub.cost];
                return (
                  <button key={sub.id} type="button" aria-label={sub.label} aria-pressed={on} onClick={() => toggle(sub.id)} style={{
                    border: 0, textAlign: 'left', color: 'var(--ink)', fontFamily: 'var(--sans)',
                    display: 'grid', gridTemplateColumns: narrow ? '20px minmax(0,1fr)' : '20px minmax(0,1fr) auto auto auto', gap: 8, alignItems: 'center',
                    padding: narrow ? '10px' : '12px', cursor: 'pointer',
                    background: on ? 'var(--accent-soft)' : 'transparent',
                    borderTop: i === 0 ? 'none' : '1px solid var(--line-2)',
                  }}>
                    <div style={{
                      width: 18, height: 18, borderRadius: 4,
                      background: on ? 'var(--accent)' : 'transparent',
                      border: on ? '1px solid var(--accent)' : '1px solid var(--line)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--paper)',
                    }}>
                      {on && <Icon name="check" size={11} />}
                    </div>
                    <div>
                      <div style={{ fontFamily: 'var(--serif)', fontSize: 14, fontWeight: on ? 600 : 500, display: 'flex', alignItems: 'center', gap: 6 }}>
                        {sub.label}
                        {sub.sourceAxis && (
                          <span title={`本质属于 ${AXIS_REGISTRY[sub.sourceAxis]?.label ?? sub.sourceAxis}`} style={{
                            fontFamily: 'var(--mono)', fontSize: 9.5, fontWeight: 500,
                            padding: '1px 5px', borderRadius: 3, color: 'var(--ink-3)',
                            background: 'var(--paper-2)', border: '1px solid var(--line-2)',
                            letterSpacing: '0.04em',
                          }}>← {AXIS_REGISTRY[sub.sourceAxis]?.label ?? sub.sourceAxis}</span>
                        )}
                      </div>
                      {SUB_AFFECTS[sub.id] && SUB_AFFECTS[sub.id].length > 0 && (
                        <div style={{
                          fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--ink-3)',
                          marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center',
                        }}>
                          <span style={{ color: 'var(--ink-4)' }}>更新</span>
                          {SUB_AFFECTS[sub.id].map((t, ti) => (
                            <span key={ti} style={{
                              background: 'var(--paper-2)', padding: '1px 6px', borderRadius: 3,
                              color: 'var(--ink-2)',
                            }}>
                              {AXIS_SHORT_LABEL[t.axis] ?? t.axis} · {t.tabLabel}
                              {t.note && (
                                <span style={{ marginLeft: 4, color: 'var(--ink-4)' }}>({t.note})</span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    {!narrow && <><span style={{
                      fontFamily: 'var(--mono)', fontSize: 10.5, padding: '2px 8px', borderRadius: 3,
                      background: sub.cost === 'high' ? 'var(--amber-soft)' : sub.cost === 'medium' ? 'var(--teal-soft)' : 'var(--paper-2)',
                      color: 'var(--ink-2)', justifySelf: 'start',
                    }}>{sub.cost}</span>
                    <MonoMeta>{cost.tok}</MonoMeta>
                    <MonoMeta>{cost.time}</MonoMeta></>}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button onClick={() => setSelected(axisMeta.subs.map(s => s.id))} style={linkBtnStyle}>全选</button>
              <button onClick={() => setSelected([])} style={linkBtnStyle}>清空</button>
            </div>
            </>}
          </div>
        </div>

        {/* Right: scope + preset + estimate */}
        <aside style={{ display: 'flex', flexDirection: 'column', gap: 14, overflow: narrow ? 'visible' : 'auto' }}>
          <div style={cardBase}>
            <SectionLabel>③ 重算范围</SectionLabel>
            {isStaged ? (
              <label style={{ display: 'grid', gap: 6, marginTop: 10, fontSize: 12 }}>
                本次分析的会议
                <select
                  value={meetingId}
                  onChange={(event) => setMeetingId(event.target.value)}
                  disabled={meetingListStatus !== 'loaded'}
                  style={{ ...linkBtnStyle, width: '100%', minWidth: 0 }}
                >
                  <option value="">
                    {{ loading: '加载会议…', loaded: meetings.length ? '请选择会议' : '暂无会议', error: '会议列表加载失败' }[meetingListStatus]}
                  </option>
                  {meetings.map((meeting) => (
                    <option key={meeting.id} value={meeting.id}>{meeting.title || meeting.id}</option>
                  ))}
                </select>
              </label>
            ) : <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {(kind === 'library' ? ['library'] : [kind, 'library']).map(option => {
                const active = option === scope;
                return (
                  <button key={option} aria-label={option === 'library' ? '全库' : scopeNames[option] + ' · ' + label}
                    aria-pressed={active} onClick={() => setScope(option)} style={{
                    border: 0, textAlign: 'left', cursor: 'pointer', padding: '10px 12px', borderRadius: 5,
                    background: active ? 'var(--paper-2)' : 'transparent',
                    boxShadow: active ? 'inset 0 0 0 1px var(--accent)' : 'inset 0 0 0 1px var(--line-2)',
                  }}>
                    <span style={{ fontSize: 13, fontWeight: active ? 600 : 500 }}>
                      {option === 'library' ? '全库' : scopeNames[option] + ' · ' + label}
                    </span>
                    <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 3 }}>
                      {option === 'library' ? '涉及当前工作区的全部会议，耗时和费用较高。' : '仅重算本分组关联的会议。'}
                    </div>
                  </button>
                );
              })}
            </div>}
          </div>

          <div style={cardBase}>
            <SectionLabel>④ Preset</SectionLabel>
            <div style={{ marginTop: 10, display: 'flex', gap: 4, background: 'var(--paper-2)', padding: 3, borderRadius: 6 }}>
              {(['lite', 'standard', 'max'] as const).map(p => {
                const active = p === preset;
                return (
                  <button key={p} onClick={() => setPreset(p)} style={{
                    flex: 1, border: 0, padding: '7px 6px', borderRadius: 4, cursor: 'pointer', fontSize: 12,
                    background: active ? 'var(--ink)' : 'transparent',
                    color: active ? 'var(--paper)' : 'var(--ink-2)',
                    fontFamily: 'var(--mono)', fontWeight: active ? 600 : 500,
                  }}>{p}</button>
                );
              })}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 8, lineHeight: 1.5 }}>
              {preset === 'lite'     && '只跑核心装饰器 · 快速刷新'}
              {preset === 'standard' && '默认 · 案例锚定 + 校准 + 知识接地'}
              {preset === 'max'      && '全装饰器堆叠 · 成本 ×2.5'}
            </div>
          </div>

          <div style={cardBase}>
            <SectionLabel>⑤ 生成模式</SectionLabel>
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {modeConfig.modes.map((m) => {
                const active = m === mode;
                const meta = MODE_META[m];
                return (
                  <button
                    key={m} aria-pressed={active}
                    onClick={() => setMode(m)}
                    style={{
                      border: 0, textAlign: 'left', cursor: 'pointer', padding: '10px 12px', borderRadius: 5,
                      background: active ? 'var(--paper-2)' : 'transparent',
                      boxShadow: active ? 'inset 0 0 0 1px var(--accent)' : 'inset 0 0 0 1px var(--line-2)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontFamily: 'var(--serif)', fontSize: 13, fontWeight: active ? 600 : 500 }}>
                        {meta.label}
                      </span>
                      <code style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)' }}>{m}</code>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 3, lineHeight: 1.5 }}>
                      {meta.desc}
                    </div>
                  </button>
                );
              })}
            </div>
            {!configured && <p role="status" style={{ fontSize: 12 }}>正在读取生成模式…</p>}
          </div>

          <div style={cardBase}>
            <SectionLabel>预估</SectionLabel>
            <div style={{
              marginTop: 10, padding: '14px 12px', background: 'var(--paper-2)', borderRadius: 6,
              display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10,
            }}>
              <Stat label="子维度" v={isStaged ? '全部' : `${selected.length} / ${axisMeta.subs.length}`} />
              <Stat label="tokens (估)" v={isStaged ? '—' : `${total.toFixed(0)}k`} />
              <Stat label="preset" v={preset} />
              <Stat label="范围" v={isStaged ? meeting?.title || meetingId || '待选择' : scopeLabel} />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
            <button style={linkBtnStyle} onClick={onClose} disabled={submitting}>取消</button>
            <button style={{
              flex: 1, padding: '11px 18px', border: '1px solid var(--ink)', background: 'var(--ink)',
              color: 'var(--paper)', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
              opacity: (!canSubmit || submitting) ? 0.4 : 1,
            }} disabled={!canSubmit || submitting} onClick={openConfirm}>
              {submitting ? '入队中…' : '备份并确认重算'}
            </button>
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--ink-3)', textAlign: 'center' }}>
            提交后可在<Link style={{ color: 'var(--accent)' }} to={'/meeting/generation-center?' + centerParams}>生成中心</Link>查看进度。
          </div>
        </aside>
      </div>

      {confirmOpen && (
        <div
          onClick={() => setConfirmOpen(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 200,
            background: 'rgba(0, 0, 0, 0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontFamily: 'var(--sans)',
          }}
        >
          <div role="alertdialog" aria-modal="true" aria-label="确认重算"
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--paper)', borderRadius: 10, maxWidth: 560, width: '90%',
              border: '2px solid #b91c1c', boxShadow: '0 24px 64px -16px rgba(0,0,0,0.4)',
              maxHeight: '92dvh', overflow: 'auto', overflowWrap: 'anywhere',
            }}
          >
            {/* Red banner header */}
            <div style={{
              background: '#fef2f2', borderBottom: '1px solid #fecaca',
              padding: '14px 22px', display: 'flex', alignItems: 'center', gap: 10,
            }}>
              <span style={{ fontSize: 22 }}>⚠️</span>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#991b1b', letterSpacing: '-0.005em' }}>
                  此操作会删除并覆盖现有数据
                </div>
                <div style={{ fontSize: 11.5, color: '#7f1d1d', fontFamily: 'var(--mono)', marginTop: 2 }}>
                  请核对会议范围和备份版本
                </div>
              </div>
            </div>

            <div style={{ padding: '18px 22px 6px', fontSize: 13, lineHeight: 1.65, color: 'var(--ink-2)' }}>
              {/* 闸门 #1：临时版本快照状态条（弹窗一打开自动 fire） */}
              {snapshot.kind === 'saving' && (
                <div style={{
                  marginBottom: 14, padding: '10px 12px', borderRadius: 6, fontSize: 12.5,
                  background: 'var(--paper-2)', color: 'var(--ink-2)',
                  border: '1px solid var(--line-2)', display: 'flex', alignItems: 'center', gap: 10,
                }}>
                  <span style={{ fontSize: 16 }}>⏳</span>
                  <span>正在备份{isStaged ? '单场会议' : axisMeta.label}的分析结果…</span>
                </div>
              )}
              {snapshot.kind === 'saved' && (
                <div style={{
                  marginBottom: 14, padding: '10px 12px', borderRadius: 6, fontSize: 12.5,
                  background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 16 }}>✓</span>
                    <span>
                      已快照为 <b>{snapshot.versionLabel}</b>
                      {' '}<code style={{ fontFamily: 'var(--mono)', fontSize: 11, color: '#047857' }}>
                        id={snapshot.versionId.slice(0, 8)}…
                      </code>
                      （包含 {snapshot.meetingCount} 场会议）
                    </span>
                  </div>
                  {snapshot.warning && (
                    <div style={{
                      marginTop: 6, padding: '6px 8px', borderRadius: 4,
                      background: '#fffbeb', color: '#92400e', fontSize: 11.5,
                      border: '1px solid #fde68a',
                    }}>
                      ⚠ {snapshot.warning}
                    </div>
                  )}
                </div>
              )}
              {snapshot.kind === 'failed' && (
                <div style={{
                  marginBottom: 14, padding: '10px 12px', borderRadius: 6, fontSize: 12.5,
                  background: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 16 }}>✗</span>
                    <span><b>临时版本快照失败</b>：{snapshot.message}</span>
                  </div>
                  <div style={{ fontSize: 11, marginTop: 4, color: '#7f1d1d' }}>
                    尚未提交重算，请关闭弹窗后重试。
                  </div>
                </div>
              )}

              {isStaged ? (
                <div style={{ marginBottom: 10 }}>
                  即将对 <b>{meeting?.title || meetingId}</b> 运行分层流水线并更新分析结果。
                </div>
              ) : <>
                <div style={{ marginBottom: 10 }}>
                  将对 <b>{scopeLabel}</b> 的 <b>{axisMeta.label}</b> 重算 {selected.length} 项。
                </div>
                <ul style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: 12.5 }}>
                  <li>重算将调用模型，预计消耗约 {total.toFixed(0)}k tokens。开始后不能自动回滚。</li>
                  <li>所选分析项会先删除旧记录再写入新结果。如果会议原文缺失，可能无法生成新结果。</li>
                  <li style={{ color: '#991b1b' }}>人工录入的分析记录也可能被永久覆盖。请确认已保留需要的数据。</li>
                </ul>
              </>}

              {/* 闸门 #2：复选框（仅快照成功后可勾） */}
              <label style={{
                display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, marginBottom: 10,
                cursor: snapshot.kind === 'saved' ? 'pointer' : 'not-allowed',
                opacity: snapshot.kind === 'saved' ? 1 : 0.5,
                color: 'var(--ink-2)',
              }}>
                <input
                  type="checkbox"
                  checked={confirmCheck}
                  disabled={snapshot.kind !== 'saved'}
                  onChange={(e) => setConfirmCheck(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>
                  我确认临时版本{' '}
                  <b>{snapshot.kind === 'saved' ? snapshot.versionLabel : '(未保存)'}</b>
                  {' '}已存档，可以覆盖现有数据
                </span>
              </label>

              {/* 闸门 #3：键入"重算"（仅复选框勾选后才能聚焦） */}
              <label style={{ display: 'block', fontSize: 12, color: 'var(--ink-2)', marginBottom: 6 }}>
                输入 <code style={{
                  fontFamily: 'var(--mono)', fontSize: 12, background: 'var(--paper-2)',
                  padding: '1px 6px', borderRadius: 3, color: '#991b1b',
                }}>重算</code> 以解锁继续按钮：
              </label>
              <input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                disabled={snapshot.kind !== 'saved' || !confirmCheck}
                placeholder={snapshot.kind === 'saved' && confirmCheck ? '重算' : '先勾选上方复选框'}
                style={{
                  width: '100%', padding: '8px 10px', border: '1px solid var(--line)',
                  borderRadius: 4, fontSize: 13, fontFamily: 'var(--sans)', boxSizing: 'border-box',
                  marginBottom: 14,
                  opacity: snapshot.kind === 'saved' && confirmCheck ? 1 : 0.5,
                }}
              />
            </div>

            <div style={{
              padding: '12px 22px 18px', display: 'flex', gap: 10, justifyContent: 'flex-end',
              borderTop: '1px solid var(--line-2)', background: 'var(--paper-2)',
            }}>
              <button
                onClick={() => setConfirmOpen(false)}
                style={{
                  padding: '8px 16px', border: '1px solid var(--line)', background: 'var(--paper)',
                  color: 'var(--ink-2)', borderRadius: 5, fontSize: 13, cursor: 'pointer',
                  fontFamily: 'var(--sans)',
                }}
              >
                取消重算
              </button>
              <button
                onClick={handleEnqueue}
                disabled={!canConfirm}
                style={{
                  padding: '8px 18px', border: '1px solid #991b1b',
                  background: canConfirm ? '#b91c1c' : '#fca5a5',
                  color: 'var(--paper)', borderRadius: 5, fontSize: 13, fontWeight: 600,
                  cursor: canConfirm ? 'pointer' : 'not-allowed',
                  fontFamily: 'var(--sans)', opacity: canConfirm ? 1 : 0.7,
                }}
              >
                确认重算
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default AxisRegeneratePanel;
