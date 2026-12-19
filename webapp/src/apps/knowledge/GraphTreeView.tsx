// webapp/src/apps/knowledge/GraphTreeView.tsx
// 纯展示层：8 类生长诊断条 + 领域/主体/故事线层级树 + 改主体/移领域/移线触发按钮
import { useMemo, useState } from 'react';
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
import './graph-tree.css';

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
  compact?: boolean;
  showEditActions?: boolean;
  filtered?: boolean;
  onRenameSubject: (subject: GraphTreeSubjectNode) => void;
  onMoveSubjectDomain: (subject: GraphTreeSubjectNode, currentDomainId: string) => void;
  onIndex?:(line:GraphLineSummary,indexed:boolean)=>void;
  onMoveStoryline: (line: GraphLineSummary) => void;
  onMoveStorylineSubject?: (line: GraphLineSummary) => void;
  onOpenStoryline?: (lineKey: string) => void;
  expandedLineMembers?: Record<string, ExpandedLineMembersState>;
  onToggleLineMembers?: (lineKey: string) => void;
  onRetryLineMembers?: (lineKey: string) => void;
  onOpenNode?: (kind: string, id: string) => void;
}

/** 本地日历日 YYYY-MM-DD；无日期返回 null */
function localDay(at?: string | null): string | null {
  const d = at ? new Date(at) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function diagnosticLabel(key: DiagnosticFlag) {
  return key === 'dirty' ? '归属待核对' : DIAGNOSTIC_BY_KEY[key].label;
}

type FilterProps = Pick<GraphTreeViewProps, 'graph' | 'activeDiagnostic' | 'onSelectDiagnostic' | 'compact'>;

function GraphFilters({ graph, activeDiagnostic, onSelectDiagnostic, compact }: FilterProps) {
  const groups = useMemo(() => groupDiagnostics(graph), [graph]);
  const [extraOpen, setExtraOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(() => groups.status.chips.some(c => c.key === activeDiagnostic));
  const selectedExtra = [...groups.opportunity.chips, ...groups.status.chips].find(c => c.key === activeDiagnostic);
  const chip = (item: DiagnosticChipModel) => (
    <button
      key={item.key}
      type="button"
      aria-pressed={activeDiagnostic === item.key}
      data-diag={`${item.key}:${item.count}`}
      data-tone={item.tone}
      title={item.description}
      onClick={() => onSelectDiagnostic(item.key)}
    >
      {diagnosticLabel(item.key)} · {item.count}
    </button>
  );

  return (
    <div role="group" aria-label="生长诊断筛选" className="kb-graph-filters">
      <button type="button" aria-pressed={activeDiagnostic === 'all'} onClick={() => onSelectDiagnostic('all')}>
        全部（{graph.lines.length}）
      </button>
      {groups.attention.chips.length > 0 && (
        <div role="group" aria-label={groups.attention.label}>
          {!compact && <span>{groups.attention.label}</span>}
          {groups.attention.chips.map(chip)}
        </div>
      )}
      {compact && (
        <>
          {!extraOpen && selectedExtra && chip(selectedExtra)}
          <button type="button" aria-expanded={extraOpen} onClick={() => setExtraOpen(value => !value)}>
            {extraOpen ? '收起筛选' : '更多筛选'}
          </button>
        </>
      )}
      {(!compact || extraOpen) && (
        <>
          <div role="group" aria-label={groups.opportunity.label}>
            <span>{groups.opportunity.label}</span>
            {groups.opportunity.chips.map(chip)}
          </div>
          <div role="group" aria-label={groups.status.label}>
            {compact ? <span>{groups.status.label}</span> : (
              <button type="button" aria-expanded={statusOpen} onClick={() => setStatusOpen(value => !value)}>
                {groups.statusSummary}
              </button>
            )}
            {(compact || statusOpen) ? groups.status.chips.map(chip)
              : groups.status.chips.filter(c => c.key === activeDiagnostic).map(chip)}
          </div>
        </>
      )}
    </div>
  );
}

function MemberTimeline({ state, onOpenNode, retry }: {
  state: ExpandedLineMembersState;
  onOpenNode?: GraphTreeViewProps['onOpenNode'];
  retry?: () => void;
}) {
  if (state.loading) return <div role="status">正在加载故事线证据…</div>;
  if (state.error) {
    return (
      <div role="alert" className="kb-graph-warning">
        {state.error}
        {retry && <button type="button" onClick={retry}>重试</button>}
      </div>
    );
  }
  if (!state.members?.length) return <div role="status">当前范围内暂无可见证据。</div>;
  return (
    <ol className="kb-graph-timeline">
      {timelineMembers(state.members).map((member, i, all) => {
        const day = localDay(member.at);
        const showDay = i === 0 || localDay(all[i - 1].at) !== day;
        return (
          <li key={`${member.kind}:${member.id}`}>
            <time dateTime={member.at ?? undefined} data-repeat={!showDay}>
              {day ?? '无日期'}
            </time>
            <div>
              <span>{sourceLabels[member.kind] ?? member.kind}</span>
              {onOpenNode ? (
                <button type="button" className="kb-graph-link" onClick={() => onOpenNode(member.kind, member.id)}>
                  {member.title}
                </button>
              ) : member.title}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function GraphTreeView({
  graph,
  tree,
  activeDiagnostic,
  onSelectDiagnostic,
  filtered = false,
  compact = false,
  showEditActions = true,
  onRenameSubject,
  onMoveSubjectDomain,
  onIndex,
  onMoveStoryline,
  onMoveStorylineSubject,
  onOpenStoryline,
  expandedLineMembers,
  onToggleLineMembers,
  onRetryLineMembers,
  onOpenNode,
}: GraphTreeViewProps) {
  const topicLabels = useMemo(() => new Map(graph.topics.map(t => [t.id, t.label])), [graph]);
  return (
    <div className="kb-graph-tree">
      <GraphFilters graph={graph} activeDiagnostic={activeDiagnostic} onSelectDiagnostic={onSelectDiagnostic} compact={compact} />
      {tree.domains.length === 0 && (
        <div role="status" className="kb-empty">
          {filtered ? '当前条件下没有匹配的知识图谱节点。' : '当前工作区还没有图谱节点。'}
        </div>
      )}
      {tree.domains.map(domain => (
        <section key={domain.id} className="kb-graph-domain">
          <header>
            <h2>{domain.name}</h2>
            <span>{domain.subjects.length} 个主体 · {domain.lineCount} 条故事线</span>
          </header>
          {domain.subjects.map(subject => (
            <div key={subject.id} className="kb-graph-subject">
              <div className="kb-graph-subject-title">
                <h3>{subject.name}</h3>
                <span>{subject.lines.length} 条线</span>
                {showEditActions && !subject.unassigned && (
                  <div className="kb-graph-edit" role="group" aria-label={`编辑主体 ${subject.name}`}>
                    <button type="button" onClick={() => onRenameSubject(subject)}>改主体</button>
                    <button type="button" onClick={() => onMoveSubjectDomain(subject, domain.id)}>移领域</button>
                  </div>
                )}
              </div>
              <ul>
                {subject.lines.map(line => {
                  const expanded = expandedLineMembers?.[line.key];
                  const topic = line.topicId && topicLabels.get(line.topicId);
                  return (
                    <li key={line.key} className="kb-graph-line" data-attention={!filtered && isAbnormalLine(line)}>
                      <div className="kb-graph-row">
                        <div className="kb-graph-reading">
                          {onOpenStoryline ? (
                            <button type="button" className="kb-graph-link" onClick={() => onOpenStoryline(line.key)}>
                              {line.label}
                            </button>
                          ) : <strong>{line.label}</strong>}
                          {topic && <span className="kb-graph-topic">议题 · {topic}</span>}
                          {inlineFlags(line).map(flag => (
                            <span className="kb-pill kb-pill-amber" key={flag}>{diagnosticLabel(flag)}</span>
                          ))}
                          {!line.content.qualified && <span className="kb-pill kb-pill-amber">待补厚</span>}
                        </div>
                        <div className="kb-graph-controls">
                          <span>{line.memberCount} 份证据</span>
                          {graph.indexChoices?.[line.key]&&<span>{graph.indexChoices[line.key].indexed?'已入索引':'未入索引'} · {graph.indexChoices[line.key].reason}</span>}
                          {onToggleLineMembers && (
                            <button type="button" aria-expanded={!!expanded} onClick={() => onToggleLineMembers(line.key)}>
                              {expanded ? '收起证据' : '展开证据'}
                            </button>
                          )}
                          {showEditActions && (
                            <div className="kb-graph-edit" role="group" aria-label={`编辑故事线 ${line.label}`}>
                              {graph.canIndex&&onIndex&&graph.indexChoices?.[line.key]&&<button type="button" onClick={()=>onIndex(line,!graph.indexChoices![line.key].indexed)}>{graph.indexChoices[line.key].indexed?'退出索引':'加入索引'}</button>}
                              {onMoveStorylineSubject && graph.subjects.length > 0 && (
                                <button type="button" onClick={() => onMoveStorylineSubject(line)}>移到主体</button>
                              )}
                              <button type="button" onClick={() => onMoveStoryline(line)}>移线</button>
                            </div>
                          )}
                        </div>
                      </div>
                      {expanded && (
                        <MemberTimeline
                          state={expanded}
                          onOpenNode={onOpenNode}
                          retry={onRetryLineMembers && (() => { onRetryLineMembers(line.key); })}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
