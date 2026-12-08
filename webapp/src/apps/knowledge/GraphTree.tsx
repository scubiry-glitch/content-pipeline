import { Link } from 'react-router-dom';
import { storyLink } from './storiesApi';
import { useCallback, useState } from 'react';
import {
  graphApi,
  growthNames,
  type Graph,
  type GraphLine,
  type GraphContext,
  type GraphEdit,
  type Growth,
} from './graphApi';
import { Pending, useRead } from './useKnowledgeRead';

type Action = (e: GraphEdit) => void;
const axes: Record<string, string> = { knowledge: '知识', projects: '项目', people: '人物' };
const kinds = { document: '文档', meeting_question: '会议问题', discussion: '讨论' };
function Members({ ctx, lineKey }: { ctx: GraphContext; lineKey: string }) {
  const read = useCallback((signal: AbortSignal) => graphApi.members(ctx, lineKey, signal), [ctx, lineKey]);
  const result = useRead(read);
  if (!result?.data) return <Pending error={result?.error} />;
  return (
    <ul aria-label="成员">
      {result.data.data.members.map((m) => (
        <li key={JSON.stringify([m.kind, m.id])}>
          {m.title || m.id} <small>{kinds[m.kind]}</small>
        </li>
      ))}
    </ul>
  );
}

function Line({ line, graph, ctx, edit }: { line: GraphLine; graph: Graph; ctx: GraphContext; edit: Action }) {
  const [expanded, setExpanded] = useState(false);
  const peers = line.splitPeers.map((id) => graph.lines.find((l) => l.key === id)?.label ?? id);
  return (
    <li className="graph-line">
      <div>
        <strong><Link to={storyLink(line.key, ctx)}>{line.label}</Link></strong> <span>{line.flags.map((f) => growthNames[f]).join('、')}</span>
      </div>
      <p>{[...line.dirtyReasons, ...line.content.reasons].join('；') || '内容达标'}</p>
      {peers.length > 0 && <p>待核对的相似线 · {peers.join('、')}</p>}
      {line.okrMatches.length > 0 && (
        <p>候选关键结果 · {[...new Set(line.okrMatches.flatMap((m) => m.krIds))].join('、')}</p>
      )}
      <button
        type="button"
        aria-label={(expanded ? '收起成员 ' : '展开成员 ') + line.label}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? '收起成员' : '查看成员'}（{line.memberCount}）
      </button>
      {graph.editing.moveLine && (
        <button
          type="button"
          aria-label={'移线 ' + line.label}
          onClick={() => edit({ kind: 'subject', id: line.key, label: line.label })}
        >
          移线
        </button>
      )}
      {expanded && <Members ctx={ctx} lineKey={line.key} />}
    </li>
  );
}
function Subject({
  id,
  name,
  lines,
  graph,
  ctx,
  edit,
}: {
  id: string | null;
  name: string;
  lines: GraphLine[];
  graph: Graph;
  ctx: GraphContext;
  edit: Action;
}) {
  const groups = [...graph.groups, { id: null, name: '未挂载概念', axis: '' }];
  const topicNames = new Map(graph.topics.map((t) => [t.id, t.label]));
  return (
    <li>
      <details open>
        <summary>
          {name} <small>{lines.length} 条线</small>
        </summary>
        {id && (
          <div className="graph-actions">
            <button
              type="button"
              aria-label={'改名 ' + name}
              onClick={() => edit({ kind: 'name', id, label: name })}
            >
              主体改名
            </button>
            {graph.editing.moveDomain && (
              <button
                type="button"
                aria-label={'移领域 ' + name}
                onClick={() => edit({ kind: 'domain', id, label: name })}
              >
                移领域
              </button>
            )}
          </div>
        )}
        <ul>
          {groups.map((g) => {
            const items = lines.filter((l) => (g.id ? l.groupIds.includes(g.id) : !l.groupIds.length));
            if (!items.length) return null;
            const topics = new Map<string | null, GraphLine[]>();
            for (const l of items) {
              const group = topics.get(l.topicId) ?? [];
              group.push(l);
              topics.set(l.topicId, group);
            }
            return (
              <li key={g.id ?? ''}>
                <details open>
                  <summary>
                    {g.name} <small>{axes[g.axis]}</small>
                  </summary>
                  <ul>
                    {[...topics].map(([topic, group]) => (
                      <li key={topic ?? ''}>
                        <details open>
                          <summary>{topic ? (topicNames.get(topic) ?? topic) : '未挂议题'}</summary>
                          <ul>
                            {group.map((l) => (
                              <Line key={l.key} line={l} graph={graph} ctx={ctx} edit={edit} />
                            ))}
                          </ul>
                        </details>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      </details>
    </li>
  );
}

export function GraphTree({
  graph,
  ctx,
  filter,
  edit,
}: {
  graph: Graph;
  ctx: GraphContext;
  filter: Growth | '';
  edit: Action;
}) {
  const visible = filter ? graph.lines.filter((l) => l.flags.includes(filter)) : graph.lines;
  if (!visible.length)
    return <p role="status">{filter ? '当前诊断下没有故事线。' : '当前范围还没有故事线。'}</p>;
  const known = new Set(graph.domains.flatMap((d) => d.subjectIds));
  const domains = [
    ...graph.domains,
    { id: '', name: '未归领域', subjectIds: graph.subjects.filter((s) => !known.has(s.id)).map((s) => s.id) },
  ];
  const names = new Map(graph.subjects.map((s) => [s.id, s.name]));
  return (
    <ul className="graph-tree" aria-label="知识图谱树">
      {domains.map((d) => {
        const owners: (string | null)[] = [...d.subjectIds];
        if (!d.id) owners.push(null);
        const branches = owners
          .map((id) => ({
            id,
            lines: visible.filter((l) => (id ? l.subjectIds.includes(id) : !l.subjectIds.length)),
          }))
          .filter((b) => b.lines.length);
        if (!branches.length) return null;
        return (
          <li key={d.id}>
            <details open>
              <summary>{d.name}</summary>
              <ul>
                {branches.map((b) => (
                  <Subject
                    key={b.id ?? ''}
                    id={b.id}
                    name={b.id ? (names.get(b.id) ?? b.id) : '待归属主体'}
                    lines={b.lines}
                    graph={graph}
                    ctx={ctx}
                    edit={edit}
                  />
                ))}
              </ul>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
