// webapp/src/apps/knowledge/GraphTreeView.tsx
// 纯展示层：8 类生长诊断条 + 领域/主体/故事线层级树 + 改主体/移领域/移线触发按钮
import React, { useMemo, useState } from 'react';
import { timelineMembers, type GraphMember } from './graphApi';
import { groupDiagnostics, inlineFlags, isAbnormalLine, type DiagnosticChip as DiagnosticChipModel } from './graphDiagnostics';
import {
  DIAGNOSTIC_BY_KEY,
  type DiagnosticFlag,
  type GraphLineSummary,
  type GraphTreeSubjectNode,
  type KnowledgeGraphData,
  type KnowledgeGraphTree,
} from './graphModel';
import { sourceLabels } from './storiesApi';

export interface ExpandedLineMembersState {
  loading: boolean;
  members?: GraphMember[];
  error?: string;
}

export interface GraphTreeViewProps {
  graph: KnowledgeGraphData;
  tree: KnowledgeGraphTree;
  activeDiagnostic: DiagnosticFlag | 'all';
  onSelectDiagnostic: (flag: DiagnosticFlag | 'all') => void;
  /** 是否处于筛选态（诊断或搜索）；默认无筛选视图下淡出无异常行 */
  filtered?: boolean;
  onRenameSubject: (subject: GraphTreeSubjectNode) => void;
  onMoveSubjectDomain: (subject: GraphTreeSubjectNode, currentDomainId: string) => void;
  onMoveStoryline: (line: GraphLineSummary) => void;
  onMoveStorylineSubject?: (line: GraphLineSummary) => void;
  onOpenStoryline?: (lineKey: string) => void;
  expandedLineMembers?: Record<string, ExpandedLineMembersState>;
  onToggleLineMembers?: (lineKey: string) => void;
  onOpenNode?: (kind: string, id: string) => void;
}

const TONE_STYLE: Record<'info' | 'ok' | 'muted' | 'warn' | 'accent', { bg: string; fg: string; bd: string }> = {
  info: { bg: 'var(--kb-accent-soft, #eff6ff)', fg: 'var(--kb-accent, #1d4ed8)', bd: 'var(--kb-accent-soft, #bfdbfe)' },
  ok: { bg: 'var(--kb-sage-soft, #ecfdf5)', fg: 'var(--kb-sage, #047857)', bd: 'var(--kb-sage-soft, #a7f3d0)' },
  muted: { bg: 'var(--kb-surface-2, #f3f4f6)', fg: 'var(--kb-ink-2, #4b5563)', bd: 'var(--kb-ink-4, #d1d5db)' },
  warn: { bg: 'var(--kb-amber-soft, #fffbeb)', fg: 'var(--kb-amber, #b45309)', bd: 'var(--kb-amber-soft, #fde68a)' },
  accent: { bg: 'var(--kb-indigo-soft, #f5f3ff)', fg: 'var(--kb-indigo, #6d28d9)', bd: 'var(--kb-indigo-soft, #ddd6fe)' },
};

/** 本地日历日 YYYY-MM-DD；无日期返回 null */
function localDay(at?: string | null): string | null {
  const d = at ? new Date(at) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const btnStyle: React.CSSProperties = {
  fontSize: 12,
  padding: '2px 8px',
  borderRadius: 4,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink-2, #374151)',
  cursor: 'pointer',
};

function DiagnosticChipButton({
  chip,
  active,
  onSelect,
}: {
  chip: DiagnosticChipModel;
  active: boolean;
  onSelect: (flag: DiagnosticFlag) => void;
}) {
  const tone = TONE_STYLE[chip.tone];
  return (
    <button
      type="button"
      aria-pressed={active}
      data-diag={`${chip.key}:${chip.count}`}
      title={chip.description}
      onClick={() => onSelect(chip.key)}
      style={{
        padding: '5px 11px',
        borderRadius: 999,
        fontSize: 12,
        cursor: 'pointer',
        border: active ? `2px solid ${tone.fg}` : `1px solid ${tone.bd}`,
        background: tone.bg,
        color: tone.fg,
        fontWeight: active ? 700 : 500,
      }}
    >
      {chip.label} · {chip.count}
    </button>
  );
}

const groupStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' };
const groupLabelStyle: React.CSSProperties = { fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' };

export function GraphTreeView({
  graph,
  tree,
  activeDiagnostic,
  onSelectDiagnostic,
  filtered = false,
  onRenameSubject,
  onMoveSubjectDomain,
  onMoveStoryline,
  onMoveStorylineSubject,
  onOpenStoryline,
  expandedLineMembers,
  onToggleLineMembers,
  onOpenNode,
}: GraphTreeViewProps) {
  const topicLabels = new Map(graph.topics.map((t) => [t.id, t.label]));

  // 动作按钮默认淡出（opacity 0.25，仍可点按），行 hover 或键盘聚焦时才完全显形
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const revealed = (key: string) => hovered === key || focused === key;
  const actionBtn = (key: string): React.CSSProperties => ({ ...btnStyle, opacity: revealed(key) ? 1 : 0.25 });

  const groups = useMemo(() => groupDiagnostics(graph), [graph]);
  // 选中某个状态档时默认展开状态组，否则折叠成一颗 chip
  const [statusOpen, setStatusOpen] = useState(() => groups.status.chips.some((c) => c.key === activeDiagnostic));
  const statusActive = groups.status.chips.some((c) => c.key === activeDiagnostic);

  return (
    <div>
      {/* 生长诊断筛选条（只读诊断，不自动改动）：需要处理 → 机会 → 状态 */}
      <div role="group" aria-label="生长诊断筛选" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
        <button
          type="button"
          aria-pressed={activeDiagnostic === 'all'}
          onClick={() => onSelectDiagnostic('all')}
          style={{
            padding: '5px 11px',
            borderRadius: 999,
            fontSize: 12,
            cursor: 'pointer',
            border: activeDiagnostic === 'all' ? '1px solid var(--kb-accent, #1d4ed8)' : '1px solid var(--kb-line, #d1d5db)',
            background: activeDiagnostic === 'all' ? 'var(--kb-accent-soft, #eff6ff)' : 'var(--kb-surface, #fff)',
            color: activeDiagnostic === 'all' ? 'var(--kb-accent, #1d4ed8)' : 'var(--kb-ink-2, #374151)',
            fontWeight: activeDiagnostic === 'all' ? 700 : 500,
          }}
        >
          全部（{graph.lines.length}）
        </button>
        {groups.attention.chips.length > 0 && (
          <div role="group" aria-label={groups.attention.label} style={groupStyle}>
            <span style={groupLabelStyle}>{groups.attention.label}</span>
            {groups.attention.chips.map((chip) => (
              <DiagnosticChipButton
                key={chip.key}
                chip={chip}
                active={activeDiagnostic === chip.key}
                onSelect={onSelectDiagnostic}
              />
            ))}
          </div>
        )}
        <div role="group" aria-label={groups.opportunity.label} style={groupStyle}>
          <span style={groupLabelStyle}>{groups.opportunity.label}</span>
          {groups.opportunity.chips.map((chip) => (
            <DiagnosticChipButton
              key={chip.key}
              chip={chip}
              active={activeDiagnostic === chip.key}
              onSelect={onSelectDiagnostic}
            />
          ))}
        </div>
        <div role="group" aria-label={groups.status.label} style={groupStyle}>
          <button
            type="button"
            aria-expanded={statusOpen}
            onClick={() => setStatusOpen((open) => !open)}
            style={{
              padding: '5px 11px',
              borderRadius: 999,
              fontSize: 12,
              cursor: 'pointer',
              border: statusActive ? `2px solid ${TONE_STYLE.muted.fg}` : `1px solid ${TONE_STYLE.muted.bd}`,
              background: TONE_STYLE.muted.bg,
              color: TONE_STYLE.muted.fg,
              fontWeight: statusActive ? 700 : 500,
            }}
          >
            {groups.statusSummary} ▾
          </button>
          {statusOpen &&
            groups.status.chips.map((chip) => (
              <DiagnosticChipButton
                key={chip.key}
                chip={chip}
                active={activeDiagnostic === chip.key}
                onSelect={onSelectDiagnostic}
              />
            ))}
        </div>
      </div>

      {tree.domains.length === 0 ? (
        <div
          role="status"
          style={{
            color: 'var(--kb-ink-3, #6b7280)',
            fontSize: 13,
            border: '1px dashed var(--kb-line, #d1d5db)',
            borderRadius: 8,
            padding: 20,
            textAlign: 'center',
          }}
        >
          当前条件下没有匹配的知识图谱节点。
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {tree.domains.map((domain) => (
            <section
              key={domain.id}
              style={{ border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 10, overflow: 'hidden', background: 'var(--kb-surface, #fff)' }}
            >
              <header
                style={{
                  padding: '10px 14px',
                  background: domain.unassigned ? 'var(--kb-surface-2, #f9fafb)' : 'var(--kb-surface-2, #f8fafc)',
                  borderBottom: '1px solid var(--kb-line, #e5e7eb)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <strong style={{ fontSize: 15 }}>
                  {domain.name}
                </strong>
                <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                  {domain.subjects.length} 个主体 · {domain.lineCount} 条故事线
                </span>
              </header>

              <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                {domain.subjects.map((subject) => (
                  <div
                    key={subject.id}
                    style={{ borderLeft: '3px solid var(--kb-accent-soft, #dbeafe)', paddingLeft: 12 }}
                  >
                    <div
                      onMouseEnter={() => setHovered(`subject:${subject.id}`)}
                      onMouseLeave={() => setHovered(null)}
                      onFocus={() => setFocused(`subject:${subject.id}`)}
                      onBlur={() => setFocused(null)}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 14 }}>{subject.name}</span>
                      <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>({subject.lines.length} 条线)</span>
                      {!subject.unassigned && (
                        <>
                          <button type="button" style={actionBtn(`subject:${subject.id}`)} onClick={() => onRenameSubject(subject)}>
                            改主体
                          </button>
                          <button
                            type="button"
                            style={actionBtn(`subject:${subject.id}`)}
                            onClick={() => onMoveSubjectDomain(subject, domain.id)}
                          >
                            移领域
                          </button>
                        </>
                      )}
                    </div>

                    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {subject.lines.map((line) => {
                        const expanded = expandedLineMembers?.[line.key];
                        // 默认无筛选视图：异常行满色，其余淡出；筛选态下全部满色
                        const dimmed = !filtered && !isAbnormalLine(line) && !revealed(`line:${line.key}`);
                        return (
                          <li
                            key={line.key}
                            onMouseEnter={() => setHovered(`line:${line.key}`)}
                            onMouseLeave={() => setHovered(null)}
                            onFocus={() => setFocused(`line:${line.key}`)}
                            onBlur={() => setFocused(null)}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 8,
                              padding: '6px 10px',
                              borderRadius: 6,
                              background: 'var(--kb-surface-2, #f9fafb)',
                              border: '1px solid var(--kb-line-soft, #f3f4f6)',
                              fontSize: 13,
                              opacity: dimmed ? 0.55 : 1,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                {onOpenStoryline ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenStoryline(line.key)}
                                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}
                                  >
                                    {line.label}
                                  </button>
                                ) : (
                                  <span style={{ fontWeight: 600 }}>{line.label}</span>
                                )}
                                {line.topicId && topicLabels.get(line.topicId) && (
                                  <span style={{ fontSize: 11, color: 'var(--kb-ink-2, #4b5563)', background: 'var(--kb-line, #e5e7eb)', padding: '1px 6px', borderRadius: 4 }}>
                                    议题：{topicLabels.get(line.topicId)}
                                  </span>
                                )}
                                {inlineFlags(line).map((f) => {
                                  const t = TONE_STYLE.warn;
                                  return (
                                    <span
                                      key={f}
                                      style={{
                                        fontSize: 11,
                                        padding: '1px 6px',
                                        borderRadius: 999,
                                        background: t.bg,
                                        color: t.fg,
                                        border: `1px solid ${t.bd}`,
                                      }}
                                    >
                                      {DIAGNOSTIC_BY_KEY[f].label}
                                    </span>
                                  );
                                })}
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                                <span>{line.memberCount} 份证据</span>
                                {!line.content.qualified && (
                                  <span
                                    style={{
                                      fontSize: 11,
                                      padding: '1px 6px',
                                      borderRadius: 999,
                                      background: TONE_STYLE.warn.bg,
                                      color: TONE_STYLE.warn.fg,
                                      border: `1px solid ${TONE_STYLE.warn.bd}`,
                                    }}
                                  >
                                    待补厚
                                  </span>
                                )}
                                {onToggleLineMembers && (
                                  <button type="button" style={actionBtn(`line:${line.key}`)} onClick={() => onToggleLineMembers(line.key)}>
                                    {expanded ? '收起证据' : '展开证据'}
                                  </button>
                                )}
                                {onMoveStorylineSubject && graph.subjects.length > 0 && (
                                  <button type="button" style={actionBtn(`line:${line.key}`)} onClick={() => onMoveStorylineSubject(line)}>
                                    移到主体
                                  </button>
                                )}
                                <button type="button" style={actionBtn(`line:${line.key}`)} onClick={() => onMoveStoryline(line)}>
                                  移线
                                </button>
                              </div>
                            </div>

                            {expanded && (
                              <div
                                style={{
                                  paddingTop: 8,
                                  borderTop: '1px dashed var(--kb-line, #e5e7eb)',
                                  fontSize: 12,
                                }}
                              >
                                {expanded.loading && (
                                  <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>正在加载故事线证据成员…</span>
                                )}
                                {expanded.error && (
                                  <span role="alert" style={{ color: 'var(--kb-rose, #b91c1c)' }}>
                                    加载成员失败：{expanded.error}
                                  </span>
                                )}
                                {!expanded.loading && !expanded.error && (expanded.members?.length ?? 0) === 0 && (
                                  <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>当前范围下暂无可见证据成员。</span>
                                )}
                                {!expanded.loading && expanded.members && expanded.members.length > 0 && (
                                  <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                                    {timelineMembers(expanded.members).map((m, i, all) => {
                                      const day = localDay(m.at);
                                      const showDay = i === 0 || localDay(all[i - 1].at) !== day;
                                      const last = i === all.length - 1;
                                      return (
                                        <li key={`${m.kind}:${m.id}`} style={{ display: 'grid', gridTemplateColumns: '78px 1fr' }}>
                                          <time
                                            dateTime={m.at ?? undefined}
                                            style={{ fontSize: 11, lineHeight: '18px', color: 'var(--kb-ink-3, #6b7280)', fontVariantNumeric: 'tabular-nums', visibility: showDay ? 'visible' : 'hidden' }}
                                          >
                                            {day ?? '无日期'}
                                          </time>
                                          <div
                                            style={{
                                              position: 'relative',
                                              paddingLeft: 14,
                                              paddingBottom: last ? 0 : 6,
                                              borderLeft: last ? '1px solid transparent' : '1px solid var(--kb-line, #e5e7eb)',
                                              lineHeight: '18px',
                                            }}
                                          >
                                            <span
                                              aria-hidden
                                              style={{
                                                position: 'absolute',
                                                left: -4,
                                                top: 5,
                                                width: 7,
                                                height: 7,
                                                borderRadius: '50%',
                                                boxSizing: 'border-box',
                                                background: showDay && m.at ? 'var(--kb-sage, #047857)' : 'var(--kb-surface, #ffffff)',
                                                border: '1.5px solid ' + (m.at ? 'var(--kb-sage, #047857)' : 'var(--kb-ink-4, #d1d5db)'),
                                              }}
                                            />
                                            <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)', marginRight: 6 }}>
                                              [{sourceLabels[m.kind] ?? m.kind}]
                                            </span>
                                            {onOpenNode ? (
                                              <button
                                                type="button"
                                                onClick={() => onOpenNode(m.kind, m.id)}
                                                style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontSize: 12, textAlign: 'left' }}
                                              >
                                                {m.title}
                                              </button>
                                            ) : (
                                              <span>{m.title}</span>
                                            )}
                                          </div>
                                        </li>
                                      );
                                    })}
                                  </ol>
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
