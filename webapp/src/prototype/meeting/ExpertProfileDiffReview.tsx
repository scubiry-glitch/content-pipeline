// ExpertProfileDiffReview — 更新已有专家档案时的前后对比与逐项保留选择器。
// 新建专家走直接确认；更新专家时展示每项旧版 vs 新版差异，并允许逐项决定「保留旧版」或「采用新版」。

import { useState } from 'react';

export type ExpertDiffChoice = 'old' | 'new';

export type ExpertDiffFieldKey =
  | 'domain'
  | 'profile'
  | 'philosophy'
  | 'persona_core'
  | 'cognition'
  | 'voice_bounds'
  | 'method'
  | 'emm'
  | 'rubrics'
  | 'signature_phrases'
  | 'anti_patterns';

export type ExpertFieldChoices = Record<ExpertDiffFieldKey, ExpertDiffChoice>;

export interface ExpertProfileSnapshot {
  expert_id: string;
  name: string;
  domain: string[];
  persona: any;
  method: any;
  emm: { critical_factors: string[]; factor_hierarchy: Record<string, number>; veto_rules: string[] };
  output_schema: { format: string; sections: any[]; rubrics: { dimension: string; levels: any[] }[] };
  signature_phrases: string[];
  anti_patterns: string[];
  display_metadata: any;
}

interface FieldSpec {
  key: ExpertDiffFieldKey;
  label: string;
  extract: (p: ExpertProfileSnapshot) => unknown;
  isEmpty: (v: unknown) => boolean;
  render: (v: unknown) => string[];
}

function asList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

function asObj(v: unknown): Record<string, any> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {};
}

const FIELD_SPECS: FieldSpec[] = [
  {
    key: 'domain',
    label: '领域标签（domain）',
    extract: (p) => asList(p.domain),
    isEmpty: (v) => asList(v).length === 0,
    render: (v) => asList(v),
  },
  {
    key: 'profile',
    label: '身份简介（头衔 / 背景 / 性格）',
    extract: (p) => {
      const pr = asObj(p.display_metadata?.profile);
      return { title: pr.title || '', background: pr.background || '', personality: pr.personality || '' };
    },
    isEmpty: (v) => { const o = asObj(v); return !o.title && !o.background && !o.personality; },
    render: (v) => {
      const o = asObj(v);
      return [
        o.title ? `头衔：${o.title}` : '',
        o.background ? `背景：${o.background}` : '',
        o.personality ? `性格：${o.personality}` : '',
      ].filter(Boolean);
    },
  },
  {
    key: 'philosophy',
    label: '核心理念与语录（philosophy）',
    extract: (p) => {
      const ph = asObj(p.display_metadata?.philosophy);
      return { core: asList(ph.core), quotes: asList(ph.quotes) };
    },
    isEmpty: (v) => { const o = asObj(v); return asList(o.core).length === 0 && asList(o.quotes).length === 0; },
    render: (v) => {
      const o = asObj(v);
      return [
        ...asList(o.core).map((c) => `原则：${c}`),
        ...asList(o.quotes).map((q) => `语录：「${q}」`),
      ];
    },
  },
  {
    key: 'persona_core',
    label: '思考风格 / 沟通调性 / 价值偏好',
    extract: (p) => ({
      style: p.persona?.style || '',
      tone: p.persona?.tone || '',
      bias: asList(p.persona?.bias),
    }),
    isEmpty: (v) => { const o = asObj(v); return !o.style && !o.tone && asList(o.bias).length === 0; },
    render: (v) => {
      const o = asObj(v);
      return [
        o.style ? `思考风格：${o.style}` : '',
        o.tone ? `沟通调性：${o.tone}` : '',
        asList(o.bias).length ? `价值偏好：${asList(o.bias).join(' · ')}` : '',
      ].filter(Boolean);
    },
  },
  {
    key: 'cognition',
    label: '心智模型与启发式规则（cognition）',
    extract: (p) => asObj(p.persona?.cognition),
    isEmpty: (v) => {
      const o = asObj(v);
      return !o.decisionStyle && !o.riskAttitude && !(Array.isArray(o.mentalModels) && o.mentalModels.length) && !(Array.isArray(o.heuristics) && o.heuristics.length);
    },
    render: (v) => {
      const o = asObj(v);
      const out: string[] = [];
      if (o.decisionStyle) out.push(`决策风格：${o.decisionStyle}`);
      if (o.riskAttitude) out.push(`风险态度：${o.riskAttitude}`);
      if (o.timeHorizon) out.push(`时间视野：${o.timeHorizon}`);
      if (Array.isArray(o.mentalModels)) {
        for (const m of o.mentalModels) {
          if (m?.name) out.push(`🧠 ${m.name}${m.summary ? `：${m.summary}` : ''}`);
        }
      }
      if (Array.isArray(o.heuristics)) {
        for (const h of o.heuristics) {
          if (h?.trigger || h?.rule) out.push(`⚡ ${h.trigger ?? ''} → ${h.rule ?? ''}`);
        }
      }
      return out;
    },
  },
  {
    key: 'voice_bounds',
    label: '异议/赞赏风格与适用边界',
    extract: (p) => ({ voice: asObj(p.persona?.voice), blindSpots: asObj(p.persona?.blindSpots) }),
    isEmpty: (v) => {
      const o = asObj(v);
      const voice = asObj(o.voice);
      const bs = asObj(o.blindSpots);
      return !voice.disagreementStyle && !voice.praiseStyle && asList(bs.explicitLimitations).length === 0;
    },
    render: (v) => {
      const o = asObj(v);
      const voice = asObj(o.voice);
      const bs = asObj(o.blindSpots);
      return [
        voice.disagreementStyle ? `异议方式：${voice.disagreementStyle}` : '',
        voice.praiseStyle ? `赞赏方式：${voice.praiseStyle}` : '',
        ...asList(bs.explicitLimitations).map((l) => `互补需求：${l}`),
      ].filter(Boolean);
    },
  },
  {
    key: 'method',
    label: '分析方法论与推进步骤（method）',
    extract: (p) => asObj(p.method),
    isEmpty: (v) => {
      const o = asObj(v);
      return asList(o.frameworks).length === 0 && !o.reasoning && asList(o.analysis_steps).length === 0;
    },
    render: (v) => {
      const o = asObj(v);
      return [
        asList(o.frameworks).length ? `框架：${asList(o.frameworks).join(' / ')}` : '',
        o.reasoning ? `推理路径：${o.reasoning}` : '',
        asList(o.analysis_steps).length ? `步骤：${asList(o.analysis_steps).join(' → ')}` : '',
      ].filter(Boolean);
    },
  },
  {
    key: 'emm',
    label: 'EMM 关键变量与一票否决规则',
    extract: (p) => p.emm ?? { critical_factors: [], factor_hierarchy: {}, veto_rules: [] },
    isEmpty: (v) => {
      const o = asObj(v);
      return asList(o.critical_factors).length === 0 && asList(o.veto_rules).length === 0;
    },
    render: (v) => {
      const o = asObj(v);
      return [
        asList(o.critical_factors).length ? `关键变量：${asList(o.critical_factors).join(' · ')}` : '',
        ...asList(o.veto_rules).map((r) => `🚫 ${r}`),
      ].filter(Boolean);
    },
  },
  {
    key: 'rubrics',
    label: '评审量表维度（rubrics）',
    extract: (p) => Array.isArray(p.output_schema?.rubrics) ? p.output_schema.rubrics : [],
    isEmpty: (v) => !Array.isArray(v) || v.length === 0,
    render: (v) => (Array.isArray(v) ? v : []).map((r: any) =>
      `📋 ${r?.dimension ?? '未命名维度'}（${Array.isArray(r?.levels) ? r.levels.length : 0} 档）`,
    ),
  },
  {
    key: 'signature_phrases',
    label: '代表性原话（signature_phrases）',
    extract: (p) => asList(p.signature_phrases),
    isEmpty: (v) => asList(v).length === 0,
    render: (v) => asList(v).map((q) => `“${q}”`),
  },
  {
    key: 'anti_patterns',
    label: '反模式 / 不会做的事（anti_patterns）',
    extract: (p) => asList(p.anti_patterns),
    isEmpty: (v) => asList(v).length === 0,
    render: (v) => asList(v),
  },
];

export function buildDefaultFieldChoices(
  existing: ExpertProfileSnapshot,
  incoming: ExpertProfileSnapshot,
): ExpertFieldChoices {
  const choices = {} as ExpertFieldChoices;
  for (const spec of FIELD_SPECS) {
    const oldVal = spec.extract(existing);
    const newVal = spec.extract(incoming);
    const oldEmpty = spec.isEmpty(oldVal);
    const newEmpty = spec.isEmpty(newVal);
    // 新版为空而旧版有值时默认保旧，防止意外清空
    choices[spec.key] = !oldEmpty && newEmpty ? 'old' : 'new';
  }
  return choices;
}

export function ExpertProfileDiffReview({
  existing,
  incoming,
  choices,
  onChange,
}: {
  existing: ExpertProfileSnapshot;
  incoming: ExpertProfileSnapshot;
  choices: ExpertFieldChoices;
  onChange: (next: ExpertFieldChoices) => void;
}) {
  const [showUnchanged, setShowUnchanged] = useState(false);

  const items = FIELD_SPECS.map((spec) => {
    const oldVal = spec.extract(existing);
    const newVal = spec.extract(incoming);
    const oldLines = spec.render(oldVal);
    const newLines = spec.render(newVal);
    const oldEmpty = spec.isEmpty(oldVal);
    const newEmpty = spec.isEmpty(newVal);
    const changed = JSON.stringify(oldLines) !== JSON.stringify(newLines);
    const tag = !changed ? '无变化' : oldEmpty && !newEmpty ? '新增补充' : !oldEmpty && newEmpty ? '新版缺失' : '有变化';
    return { spec, oldLines, newLines, oldEmpty, newEmpty, changed, tag };
  });

  const changedCount = items.filter((i) => i.changed).length;
  const visible = showUnchanged ? items : items.filter((i) => i.changed);

  const setAll = (mode: 'new' | 'old' | 'fill_missing') => {
    const next = { ...choices };
    for (const item of items) {
      if (mode === 'new') next[item.spec.key] = 'new';
      else if (mode === 'old') next[item.spec.key] = 'old';
      else next[item.spec.key] = item.oldEmpty && !item.newEmpty ? 'new' : 'old';
    }
    onChange(next);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 10 }}>
      <div style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        padding: '8px 10px', borderRadius: 4,
        background: 'var(--paper)', border: '1px solid var(--line)', fontSize: 11.5,
      }}>
        <span style={{ color: 'var(--ink-2)', fontWeight: 500 }}>
          逐项对比更新：共 {items.length} 项，其中 <b>{changedCount}</b> 项有变化
        </span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button type="button" onClick={() => setAll('new')} style={miniBtnStyle}>全部用新版</button>
          <button type="button" onClick={() => setAll('fill_missing')} style={miniBtnStyle}>仅补空缺项</button>
          <button type="button" onClick={() => setAll('old')} style={miniBtnStyle}>全部保旧版</button>
          <button type="button" onClick={() => setShowUnchanged((v) => !v)} style={miniBtnStyle}>
            {showUnchanged ? `仅看变化 (${changedCount})` : `看全部 (${items.length})`}
          </button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--ink-3)', background: 'var(--paper)', borderRadius: 4, border: '1px solid var(--line-2)' }}>
          新旧档案关键字段无显著差异。
        </div>
      ) : (
        visible.map((item) => {
          const picked = choices[item.spec.key] ?? 'new';
          return (
            <div key={item.spec.key} style={{
              border: '1px solid var(--line)', borderRadius: 6, background: 'var(--paper)', overflow: 'hidden',
            }}>
              <div style={{
                display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                padding: '7px 10px', background: 'var(--paper-2)', borderBottom: '1px solid var(--line-2)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>
                  <span>{item.spec.label}</span>
                  <span style={{
                    fontSize: 10.5, fontWeight: 500, padding: '1px 6px', borderRadius: 999,
                    background: item.tag === '新增补充' ? '#dcfce7' : item.tag === '新版缺失' ? '#fee2e2' : item.changed ? '#fef3c7' : '#e5e7eb',
                    color: item.tag === '新增补充' ? '#166534' : item.tag === '新版缺失' ? '#991b1b' : item.changed ? '#92400e' : '#4b5563',
                  }}>{item.tag}</span>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => onChange({ ...choices, [item.spec.key]: 'old' })}
                    aria-pressed={picked === 'old'}
                    style={choiceBtnStyle(picked === 'old')}
                  >保留旧版</button>
                  <button
                    type="button"
                    onClick={() => onChange({ ...choices, [item.spec.key]: 'new' })}
                    aria-pressed={picked === 'new'}
                    style={choiceBtnStyle(picked === 'new')}
                  >采用新版</button>
                </div>
              </div>
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 0,
              }}>
                <div style={{
                  padding: '8px 10px',
                  borderRight: '1px solid var(--line-2)',
                  background: picked === 'old' ? 'rgba(16, 185, 129, 0.06)' : 'transparent',
                  opacity: picked === 'old' ? 1 : 0.65,
                }}>
                  <div style={{ fontSize: 10.5, fontFamily: 'var(--mono)', color: 'var(--ink-3)', marginBottom: 4 }}>
                    旧版（当前库中）{picked === 'old' ? ' · ✓ 已选' : ''}
                  </div>
                  <LinesView lines={item.oldLines} />
                </div>
                <div style={{
                  padding: '8px 10px',
                  background: picked === 'new' ? 'rgba(16, 185, 129, 0.06)' : 'transparent',
                  opacity: picked === 'new' ? 1 : 0.65,
                }}>
                  <div style={{ fontSize: 10.5, fontFamily: 'var(--mono)', color: 'var(--ink-3)', marginBottom: 4 }}>
                    新版（本次生成）{picked === 'new' ? ' · ✓ 已选' : ''}
                  </div>
                  <LinesView lines={item.newLines} />
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

function LinesView({ lines }: { lines: string[] }) {
  if (lines.length === 0) {
    return <div style={{ fontSize: 11.5, color: 'var(--ink-4, #94a3b8)' }}>（空）</div>;
  }
  return (
    <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {lines.map((line, i) => (
        <li key={i} style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
          {line}
        </li>
      ))}
    </ul>
  );
}

const miniBtnStyle: React.CSSProperties = {
  padding: '3px 8px',
  borderRadius: 4,
  fontSize: 11,
  cursor: 'pointer',
  border: '1px solid var(--line)',
  background: 'var(--paper-2)',
  color: 'var(--ink-2)',
};

function choiceBtnStyle(active: boolean): React.CSSProperties {
  return {
    padding: '3px 9px',
    borderRadius: 4,
    fontSize: 11,
    cursor: 'pointer',
    fontWeight: active ? 600 : 400,
    border: `1px solid ${active ? '#1A1410' : 'var(--line)'}`,
    background: active ? '#1A1410' : 'var(--paper)',
    color: active ? '#F0E8D6' : 'var(--ink-2)',
  };
}
