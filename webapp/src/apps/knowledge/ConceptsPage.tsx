import { describeRouteTerms, type RouteTerms } from './routeTerms';
import { useState } from 'react';
import { WorkspaceBoard, boardUrl, useBoard, useChanges, type BoardContext } from './OperationsControls';
import { knowledgeRequest } from './knowledgeApi';
import { Pending } from './useKnowledgeRead';
const axes = { people: '人物轴', projects: '项目轴', knowledge: '知识轴', topic: '议题概念' };
type Axis = keyof typeof axes;
type Entry = {
  id: string;
  name: string;
  kind: 'topic' | 'axis';
  axis: Exclude<Axis, 'topic'> | null;
  parentId: string | null;
};
type Rule = {
  id: string;
  topicId: string;
  label: string;
  priority: number;
  subjectsAny: string[];
  bindings?: RouteTerms['bindings'];
  matchAny: string[];
  excludeAny?: string[];
  goal?: string;
};
type Catalog = { entries: Entry[]; mounts: { topic_id: string; node_id: string }[]; rules: Rule[] };
function Concepts(ctx: BoardContext) {
  const changes = useChanges(),
    read = useBoard<Catalog>(boardUrl('concepts', ctx), changes.revision),
    data = read?.data;
  const [axis, setAxis] = useState<Axis>('topic'),
    [term, setTerm] = useState(''),
    [selected, setSelected] = useState(''),
    [rename, setRename] = useState(''),
    [newName, setNewName] = useState(''),
    [node, setNode] = useState(''),
    [parent, setParent] = useState('');
  const rows = data?.entries.filter((e) => (e.axis ?? 'topic') === axis) ?? [],
    visible = rows.filter((e) => e.name.toLowerCase().includes(term.toLowerCase()));
  const target = visible.find((e) => e.id === selected) ?? visible[0],
    byId = new Map(data?.entries.map((e) => [e.id, e]));
  const attached = new Set(data?.mounts.filter((m) => m.topic_id === target?.id).map((m) => m.node_id)),
    choices = data?.entries.filter((e) => e.kind === 'axis' && !attached.has(e.id)) ?? [],
    next = choices.find((e) => e.id === node)?.id ?? choices[0]?.id;
  const write = (path: string, method: 'POST' | 'PATCH', body: object) =>
    knowledgeRequest(boardUrl('concepts' + path, ctx), method, undefined, body);
  return (
    <main className="story-page">
      <h1>路由与概念管理</h1>
      <div className="story-tabs">
        {Object.entries(axes).map(([k, label]) => (
          <button
            key={k}
            aria-pressed={axis === k}
            onClick={() => {
              setAxis(k as Axis);
              setSelected('');
              setParent('');
              setRename('');
              setTerm('');
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <label>
        查找概念{' '}
        <input
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
            setRename('');
          }}
        />
      </label>
      {!data ? (
        <Pending error={read?.error} />
      ) : (
        <>
          <section className="story-topic">
            <h2>
              {axes[axis]}（{rows.length}）
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void changes.save(async () => {
                  const added = (await write(
                    '',
                    'POST',
                    axis === 'topic'
                      ? { kind: 'topic', name: newName }
                      : { kind: 'axis', axis, name: newName, ...(parent ? { parentId: parent } : {}) },
                  )) as { id: string };
                  setNewName('');
                  setTerm('');
                  setSelected(added.id);
                  setRename('');
                });
              }}
            >
              <label>
                新概念名称{' '}
                <input required maxLength={250} value={newName} onChange={(e) => setNewName(e.target.value)} />
              </label>
              {axis !== 'topic' && (
                <label>
                  上级{' '}
                  <select value={parent} onChange={(e) => setParent(e.target.value)}>
                    <option value="">轴根</option>
                    {rows.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button disabled={changes.busy || !newName.trim()}>新增概念</button>
            </form>
            {target ? (
              <>
                <label>
                  选择概念{' '}
                  <select
                    value={target.id}
                    onChange={(e) => {
                      setSelected(e.target.value);
                      setRename('');
                    }}
                  >
                    {visible.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.parentId ? (byId.get(e.parentId)?.name ?? '上级') + ' / ' : ''}
                        {e.name}
                      </option>
                    ))}
                  </select>
                </label>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void changes.save(async () => {
                      await write('/' + target.id, 'PATCH', { name: rename });
                      setRename('');
                      setSelected(target.id);
                    });
                  }}
                >
                  <label>
                    新名称{' '}
                    <input
                      value={rename}
                      required
                      maxLength={250}
                      onChange={(e) => setRename(e.target.value)}
                    />
                  </label>
                  <button disabled={!rename.trim() || changes.busy}>保存名称</button>
                </form>
                {axis === 'topic' && (
                  <>
                    <h3>已挂载的三轴概念</h3>
                    {[...attached].map((id) => (
                      <p key={id}>
                        {byId.get(id)?.name}
                        <button
                          disabled={changes.busy}
                          onClick={() =>
                            changes.save(() =>
                              write('/' + target.id + '/mounts', 'PATCH', { nodeId: id, active: false }),
                            )
                          }
                        >
                          移出挂载
                        </button>
                      </p>
                    ))}
                    {!attached.size && <p>暂无挂载</p>}
                    {next && (
                      <>
                        <label>
                          挂载到{' '}
                          <select value={next} onChange={(e) => setNode(e.target.value)}>
                            {choices.map((e) => (
                              <option key={e.id} value={e.id}>
                                {axes[e.axis!]} / {e.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          disabled={changes.busy}
                          onClick={() =>
                            changes.save(() =>
                              write('/' + target.id + '/mounts', 'PATCH', { nodeId: next, active: true }),
                            )
                          }
                        >
                          确认挂载
                        </button>
                      </>
                    )}
                  </>
                )}
              </>
            ) : (
              <p>暂无匹配概念</p>
            )}
          </section>
          <section className="story-topic">
            <h2>已确认路由（{data.rules.length}）</h2>
            {data.rules.length ? (
              <ul>
                {data.rules.map((r) => (
                  <li key={r.id}>
                    <details>
                      <summary>
                        {r.label} · {describeRouteTerms(r)}
                      </summary>
                      <p>
                        优先级 {r.priority} · 匹配 {(r.matchAny ?? []).join('、') || '无'}
                      </p>
                      {r.excludeAny?.length ? <p>排除 {r.excludeAny.join('、')}</p> : null}
                      {r.goal && <p>目标 · {r.goal}</p>}
                    </details>
                  </li>
                ))}
              </ul>
            ) : (
              <p>暂无确认路由</p>
            )}
          </section>
        </>
      )}
      <p role="status">{changes.message}</p>
    </main>
  );
}
export const ConceptsPage = () => <WorkspaceBoard view={Concepts} />;
