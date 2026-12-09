import React from 'react';
import type { StorylineAxisView } from './knowledgeApi';

// 三轴观察（ADR-006 身份统一阶段 4）：会议纪要 people / projects / knowledge 三轴，
// 快照摘要 + 线成员按轴归类。诚实设计：无数据的轴明确标注，不造假。
// 全部样式 inline + var(--kb-*) token，遵守 knowledge-studio.css 不改动约束。

const INK = 'var(--kb-ink, #2D2A24)';
const INK2 = 'var(--kb-ink-2, #6B675F)';
const INK3 = 'var(--kb-ink-3, #9B968C)';
const LINE_SOFT = 'var(--kb-line-soft, rgba(45,42,36,0.12))';
const AXIS_META: Record<string, { label: string; color: string; desc: string }> = {
  people: { label: '人员轴', color: 'var(--kb-indigo, #395B8A)', desc: '承诺 · 角色轨迹 · 发言质量' },
  projects: { label: '项目轴', color: 'var(--kb-amber, #B87B22)', desc: '风险 · 决策 · 假设 · 待决问题' },
  knowledge: { label: '知识轴', color: 'var(--kb-sage, #4F7A65)', desc: '可复用判断 · 心智模型 · 共识' },
};
const KIND_CN: Record<string, string> = {
  commitments: '承诺', speech_quality: '发言质量', role_trajectory: '角色轨迹', silence_signals: '沉默信号',
  risks: '风险', decisions: '决策', assumptions: '假设', open_questions: '待决问题',
  judgments: '判断', mental_models: '心智模型', counterfactuals: '反事实', evidence_grades: '证据分级', cognitive_biases: '认知偏差',
};

const axisCardStyle: React.CSSProperties = {
  border: `1px solid ${LINE_SOFT}`,
  borderRadius: 'var(--kb-radius, 10px)',
  padding: '12px 14px',
  flex: '1 1 0',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};
const axisTitleStyle = (color: string): React.CSSProperties => ({
  fontSize: 12,
  fontWeight: 700,
  color,
  letterSpacing: 0.4,
});
const itemTextStyle: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.55,
  color: INK,
  margin: 0,
};
const kindTagStyle: React.CSSProperties = {
  fontSize: 10,
  padding: '1px 6px',
  borderRadius: 999,
  border: `1px solid ${LINE_SOFT}`,
  color: INK2,
  background: 'var(--kb-card-2, rgba(45,42,36,0.03))',
  whiteSpace: 'nowrap',
};

function AxisSummaryCard({ axis, view }: { axis: 'people' | 'projects' | 'knowledge'; view: StorylineAxisView['axes']['people'] }) {
  const meta = AXIS_META[axis];
  const ready = view.status === 'ready' && view.summary && view.summary.items.length > 0;
  return (
    <div style={axisCardStyle}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={axisTitleStyle(meta.color)}>{meta.label}</span>
        {ready ? (
          <span style={{ fontSize: 11, color: INK3 }}>{view.summary!.total} 条聚合</span>
        ) : (
          <span style={{ fontSize: 11, color: INK3 }}>无数据</span>
        )}
        {view.versionLabel && (
          <span style={{ fontSize: 10, color: INK3, marginLeft: 'auto' }}>{view.versionLabel}</span>
        )}
      </div>
      <div style={{ fontSize: 10.5, color: INK3 }}>{meta.desc}</div>
      {ready ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {view.summary!.items.map((it, i) => (
            <li key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {typeof it.meta?.kind === 'string' && (
                  <span style={kindTagStyle}>{KIND_CN[it.meta.kind as string] ?? it.meta.kind}</span>
                )}
                {typeof it.meta?.severity === 'string' && (
                  <span style={{ fontSize: 10, color: it.meta.severity === 'critical' ? 'var(--kb-rose, #B91C1C)' : INK3 }}>
                    {it.meta.severity === 'critical' ? '严重' : it.meta.severity}
                  </span>
                )}
              </div>
              <p style={itemTextStyle}>{it.text}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p style={{ ...itemTextStyle, color: INK3, fontStyle: 'italic' }}>
          {axis === 'knowledge'
            ? '本线暂无知识轴聚合；可复用判断待会议流水线生成。'
            : '该轴在此范围尚无聚合快照。'}
        </p>
      )}
    </div>
  );
}

export function StorylineAxisPanel({ view }: { view: StorylineAxisView }) {
  const scopeLine = view.scopes.length > 0
    ? view.scopes.map((s) => `${s.name} · ${s.meetingCount} 会`).join(' / ')
    : null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 12, color: INK2, lineHeight: 1.5 }}>
        来自会议纪要三轴聚合
        {scopeLine && (
          <span style={{ color: INK3 }}>（线会议归属：{scopeLine}）</span>
        )}
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'stretch', flexWrap: 'wrap' }}>
        {(['people', 'projects', 'knowledge'] as const).map((axis) => (
          <AxisSummaryCard key={axis} axis={axis} view={view.axes[axis]} />
        ))}
      </div>

      {view.people.length > 0 && (
        <section>
          <div style={{ fontSize: 12, fontWeight: 600, color: INK, marginBottom: 6 }}>线内提问人（人员轴）</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {view.people.map((p) => (
              <span
                key={p.entryId ?? p.name}
                style={{
                  fontSize: 11.5, color: INK, padding: '3px 10px',
                  border: `1px solid ${LINE_SOFT}`, borderRadius: 999,
                  background: 'var(--kb-card, rgba(255,255,255,0.6))',
                }}
              >
                {p.name}
                <span style={{ color: INK3 }}> · {p.questionCount} 问</span>
              </span>
            ))}
          </div>
        </section>
      )}

      {view.questions.length > 0 && (
        <section>
          <div style={{ fontSize: 12, fontWeight: 600, color: INK, marginBottom: 6 }}>
            线相关待决问题（项目轴）
            <span style={{ fontWeight: 400, color: INK3, marginLeft: 6 }}>{view.questions.length} 条</span>
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
            {view.questions.slice(0, 8).map((q) => (
              <li key={q.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                <span style={kindTagStyle}>{q.category ?? '未分类'}</span>
                <p style={{ ...itemTextStyle, flex: 1, minWidth: 0 }}>
                  {q.text}
                  {q.ownerName && <span style={{ color: INK3 }}> · {q.ownerName}</span>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {view.knowledgeItems.length > 0 && (
        <section>
          <div style={{ fontSize: 12, fontWeight: 600, color: INK, marginBottom: 6 }}>
            线相关会议产出的判断（知识轴）
            <span style={{ fontWeight: 400, color: INK3, marginLeft: 6 }}>{view.knowledgeItems.length} 条</span>
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
            {view.knowledgeItems.slice(0, 6).map((k) => (
              <li key={k.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                {k.domain && <span style={kindTagStyle}>{k.domain}</span>}
                <p style={{ ...itemTextStyle, flex: 1, minWidth: 0 }}>
                  {k.text}
                  {k.authorName && <span style={{ color: INK3 }}> · {k.authorName}</span>}
                  {(k.reuseCount ?? 0) > 1 && <span style={{ color: 'var(--kb-sage, #4F7A65)' }}> · 复用 {k.reuseCount}</span>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
