import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { knowledgeRequest, type PivotSource } from './knowledgeApi';
import { storiesApi, storyLink, sourceLabels } from './storiesApi';
import {
  WorkspaceBoard,
  boardUrl,
  useBoard,
  useChanges,
  Pager,
  pageSize,
  tierLabel,
  type BoardContext,
} from './OperationsControls';
import { Pending } from './useKnowledgeRead';
import { DocLink } from './StoryViews';
import { DiscussionAnalysis } from './DiscussionAnalysis';
type Line = { key: string; label: string };
type Node = {
  id: string;
  kind: PivotSource;
  title: string;
  at: string | null;
  signalTier: string | null;
  pinned: boolean;
  lineKeys: string[];
  subjects: string[];
  facets: string[];
  reviewReason: string | null;
};
type Docs = { data: { items: Node[]; total: number; lines: Line[]; editable: boolean } };
type Evidence = {
  data: {
    node: Node;
    lines: (Line & { subjects: string[] })[];
    choices: Line[];
    editable: boolean;
    summary: string;
    upstream: { id: string; label: string }[];
    points: { unit: string; index: number; text: string }[];
    analysis: {
      fiveW2H: Record<string, string>;
      consensus: string[];
      divergence: string[];
      tensions: string[];
      claims: { claim: string; status: string; evidence: string }[];
    };
  };
};
export function nodeLink(id: string, kind: PivotSource, scopeId?: string) {
  const q = new URLSearchParams({ kind });
  if (scopeId) q.set('scopeId', scopeId);
  return '/knowledge/nodes/' + encodeURIComponent(id) + '?' + q;
}
function pin(ctx: BoardContext, n: Node) {
  return knowledgeRequest(boardUrl('documents/' + encodeURIComponent(n.id) + '/pin', ctx), 'PATCH', undefined, {
    pinned: !n.pinned,
  });
}
function Documents(ctx: BoardContext) {
  const [search, setSearch] = useState(''),
    [tier, setTier] = useState(''),
    [membership, setMembership] = useState(''),
    [pinned, setPinned] = useState(''),
    [group, setGroup] = useState('tier'),
    [offset, setOffset] = useState(0);
  const changes = useChanges(),
    result = useBoard<Docs>(
      boardUrl('documents', ctx, { q: search, tier, membership, pinned, limit: pageSize, offset }),
      changes.revision,
    ),
    data = result?.data?.data;
  const grouped = new Map<string, Node[]>(),
    labels = new Map(data?.lines.map((l) => [l.key, l.label]));
  for (const n of data?.items ?? []) {
    const keys = group === 'tier' ? [tierLabel(n.signalTier)] : group === 'line' ? n.lineKeys : n.subjects;
    for (const key of new Set(keys.length ? keys : [''])) grouped.set(key, [...(grouped.get(key) ?? []), n]);
  }
  return (
    <main className="story-page">
      <h1>文档节点</h1>
      <div className="story-filters">
        <label>
          搜索文档{' '}
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
          />
        </label>
        <label>
          信号{' '}
          <select
            value={tier}
            onChange={(e) => {
              setTier(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">全部</option>
            {['high', 'mid', 'low'].map((k) => (
              <option key={k} value={k}>
                {tierLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <label>
          归属{' '}
          <select
            value={membership}
            onChange={(e) => {
              setMembership(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">全部</option>
            <option value="assigned">已有故事线</option>
            <option value="unassigned">待归属</option>
          </select>
        </label>
        <label>
          关键标记{' '}
          <select
            value={pinned}
            onChange={(e) => {
              setPinned(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">全部</option>
            <option value="true">关键</option>
            <option value="false">普通</option>
          </select>
        </label>
        <label>
          本页分组{' '}
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="tier">信号层级</option>
            <option value="line">故事线</option>
            <option value="subject">主体</option>
          </select>
        </label>
      </div>
      <p role="status">{changes.message}</p>
      {!data ? (
        <Pending error={result?.error} />
      ) : (
        <>
          <p>共 {data.total} 份可见文档</p>
          {[...grouped].map(([key, items]) => (
            <section className="story-topic" key={key}>
              <h2>{(group === 'line' ? labels.get(key) : key) || '待归属'}</h2>
              <ul>
                {items.map((n) => (
                  <li key={n.id}>
                    <Link to={nodeLink(n.id, n.kind, ctx.scopeId)}>{n.title}</Link>{' '}
                    <button disabled={changes.busy} onClick={() => changes.save(() => pin(ctx, n))}>
                      {n.pinned ? '取消关键' : '设为关键'}
                    </button>
                    {n.lineKeys.map((k) => (
                      <div key={k}>
                        <Link to={storyLink(k, ctx)}>{labels.get(k) ?? k}</Link>
                        {data.editable && (
                          <button
                            disabled={changes.busy}
                            onClick={() =>
                              changes.save(() =>
                                storiesApi.save(ctx, k, 'members', {
                                  kind: 'document',
                                  id: n.id,
                                  included: false,
                                }),
                              )
                            }
                          >
                            从此线移出
                          </button>
                        )}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <Pager offset={offset} more={offset + pageSize < data.total} onChange={setOffset} />
        </>
      )}
    </main>
  );
}
export const DocumentsPage = () => <WorkspaceBoard scoped view={Documents} />;
function Details(ctx: BoardContext & { id: string; kind: PivotSource }) {
  const changes = useChanges(),
    [target, setTarget] = useState('');
  const result = useBoard<Evidence>(
      boardUrl('nodes/' + encodeURIComponent(ctx.id) + '/evidence', ctx, { kind: ctx.kind }),
      changes.revision,
    ),
    data = result?.data?.data;
  if (!data) return <Pending error={result?.error} />;
  const n = data.node,
    a = data.analysis,
    available = data.choices.filter((l) => !n.lineKeys.includes(l.key)),
    next = available.find((l) => l.key === target)?.key ?? available[0]?.key;
  const dimensions: Record<string, string> = {
    who: '参与方',
    what: '事项',
    when: '时间',
    where: '地点',
    why: '原因',
    how: '方式',
    howMuch: '规模',
  };
  return (
    <main className="story-page">
      <header>
        <small>
          {sourceLabels[n.kind]} · {tierLabel(n.signalTier)}信号
        </small>
        <h1>{n.title}</h1>
        <p>
          {n.at?.slice(0, 10) ?? '日期未记录'} · {n.id}
        </p>
      </header>
      <section className="story-topic">
        <h2>原始信息与上游来源</h2>
        {n.kind === 'document' && <DocLink id={n.id} title="打开素材原文" />}
        {data.summary && <p>{data.summary}</p>}
        {data.points.map((p, i) => (
          <blockquote key={i}>
            {p.text}
            <footer>
              {{ paragraph: '段落', page: '页', slide: '幻灯片' }[p.unit] ?? p.unit} {p.index}
            </footer>
          </blockquote>
        ))}
        {data.upstream.length ? (
          <ul>
            {data.upstream.map((r) => (
              <li key={r.id}>
                {r.label}
                {r.label !== r.id && <small>{r.id}</small>}
              </li>
            ))}
          </ul>
        ) : (
          <p>暂无上游记录</p>
        )}
      </section>
      {n.kind === 'discussion' && <DiscussionAnalysis ctx={ctx} id={n.id} />}
      <section className="story-topic">
        <h2>分析综合</h2>
        {Object.keys(a.fiveW2H).length ? (
          <dl>
            {Object.entries(a.fiveW2H).map(([k, v]) => (
              <div key={k}>
                <dt>{dimensions[k] ?? k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>暂无 5W2H 记录</p>
        )}
        <h3>共识与分歧</h3>
        {!a.consensus.length && !a.divergence.length && !a.tensions.length && <p>暂无记录</p>}
        {[
          ...a.consensus.map((s) => '共识 · ' + s),
          ...a.divergence.map((s) => '分歧 · ' + s),
          ...a.tensions.map((s) => '张力 · ' + s),
        ].map((v, i) => (
          <p key={i}>{v}</p>
        ))}
        <h3>事实核查</h3>
        {a.claims.length ? (
          a.claims.map((c, i) => (
            <p key={i}>
              {c.claim} · {c.status}
              {c.evidence && ' · ' + c.evidence}
            </p>
          ))
        ) : (
          <p>暂无主张及核查记录</p>
        )}
      </section>
      <section className="story-topic">
        <h2>节点关系图</h2>
        {!data.lines.length && <p>待归属</p>}
        <ul className="node-relations" aria-label="节点所属故事线及其主体">
          {data.lines.map((l) => (
            <li key={l.key}>
              <Link to={storyLink(l.key, ctx)}>{l.label}</Link>
              {l.subjects.length > 0 && (
                <ul aria-label="归属主体">
                  {l.subjects.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              )}
              {data.editable && (
                <button
                  disabled={changes.busy}
                  onClick={() =>
                    changes.save(() =>
                      storiesApi.save(ctx, l.key, 'members', { kind: n.kind, id: n.id, included: false }),
                    )
                  }
                >
                  从此线移出
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="story-topic">
        <h2>人工调整</h2>
        {n.kind === 'document' && (
          <button disabled={changes.busy} onClick={() => changes.save(() => pin(ctx, n))}>
            {n.pinned ? '取消关键' : '设为关键'}
          </button>
        )}
        {data.editable && next ? (
          <>
            <label>
              加入故事线{' '}
              <select value={next} onChange={(e) => setTarget(e.target.value)}>
                {available.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={changes.busy}
              onClick={() =>
                changes.save(() =>
                  storiesApi.save(ctx, next, 'members', { kind: n.kind, id: n.id, included: true }),
                )
              }
            >
              确认纳入
            </button>
          </>
        ) : (
          <p>{data.editable ? '暂无其他可加入的故事线' : '当前库尚未启用成员调整'}</p>
        )}
        <p role="status">{changes.message}</p>
      </section>
    </main>
  );
}
function SelectedNode(ctx: BoardContext) {
  const { id } = useParams(),
    [params] = useSearchParams(),
    kind = params.get('kind');
  return id && kind && Object.hasOwn(sourceLabels, kind) ? (
    <Details key={kind + ':' + id} {...ctx} id={id} kind={kind as PivotSource} />
  ) : (
    <p role="alert">请选择节点的来源类型</p>
  );
}
export const NodePage = () => <WorkspaceBoard scoped view={SelectedNode} />;
