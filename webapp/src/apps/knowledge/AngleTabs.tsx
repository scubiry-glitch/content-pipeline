import { AngleScores, ScoreOrder, sortAngles, type AngleSort } from './AngleScores';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ReviewAngles } from './ReviewAngles';
import { Plus, SlidersHorizontal, X } from 'lucide-react';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import {
  angleApi,
  angleHref,
  graphAngleHref,
  sourceStoryHref,
  type Action,
  type Angle,
  type Catalog,
  type Citation,
} from './angleApi';
import type { GraphContext } from './graphApi';
import type { Card } from './storiesApi';
import { graphHref } from './storylineNavigation';
import './angles.css';

function Original({ at, children }: { at: Citation; children: string }) {
  return (
    <Link to={meetingTranscriptTurnLink(at.meetingId, at.turn)}>
      {children} #{at.turn}
    </Link>
  );
}
export function AngleEvidence({ angle, card, scopeId }: { angle: Angle; card: Card; scopeId?: string }) {
  const matches = card.angleMatches;
  if (!matches?.length) return <p className="kb-angle-outside">这条故事线不在当前视角内。</p>;
  if (angle.kind !== 'business' && !angle.anchor)
    return <p className="kb-angle-outside">按「{angle.title}」归类，未推断责任关系。</p>;
  return (
    <details className="kb-angle-why">
      <summary>
        与「{angle.title}」相关的 {matches.length} 条依据
      </summary>
      {angle.question && <p>{angle.question}</p>}
      {angle.anchor && <Original at={angle.anchor}>原决定</Original>}
      <ol className="kb-angle-facts">
        {matches.map((m, i) => (
          <li key={i}>
            {card.key?.startsWith('angle:') && (
              <Link to={sourceStoryHref(m.key, scopeId)}>原线 · {m.label}</Link>
            )}{' '}
            {m.text}{' '}
            {m.citation && <Original at={m.citation}>{(m.at?.slice(0, 10) ?? '') + ' 原话'}</Original>}
          </li>
        ))}
      </ol>
      <AngleScores angle={angle} />
    </details>
  );
}

// 试读由视角本身提供成员集合。固定页签仍只保存视角，后续打开时随证据更新。
function previewHref(a: Angle, scopeId?: string) {
  return graphAngleHref(a.id, scopeId, a.kind === 'business' ? 'angle:' + a.id : undefined);
}
function useAngles(ctx: GraphContext, current: string, enabled = true, nav = false) {
  const [data, setData] = useState<Catalog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tick, refresh] = useState(0);
  const { workspaceId, scopeId } = ctx;
  useEffect(() => {
    if (!current || typeof window === 'undefined') return;
    const load = () => refresh((n) => n + 1);
    window.addEventListener('focus', load);
    window.addEventListener('kb-angle-edited', load);
    return () => {
      window.removeEventListener('focus', load);
      window.removeEventListener('kb-angle-edited', load);
    };
  }, [current]);
  useEffect(() => {
    if (!workspaceId || !enabled) return;
    setBusy(true);
    if (!nav && !current) setData(undefined);
    const c = new AbortController();
    setError('');
    angleApi({ workspaceId, scopeId })
      .read(current, c.signal, nav)
      .then((r) => {
        if (
          !Array.isArray(r.data?.pins) ||
          !Array.isArray(r.data?.groups) ||
          !Array.isArray(r.data?.suggestions)
        )
          throw Error();
        if (!c.signal.aborted) {
          setData(r.data);
          setBusy(false);
        }
      })
      .catch(() => {
        if (!c.signal.aborted) {
          setBusy(false);
          setData(undefined);
          setError('暂时无法读取视角');
        }
      });
    return () => c.abort();
  }, [workspaceId, scopeId, current, tick, enabled, nav]);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function apply(action: Action) {
    if (busy || !data) return false;
    setBusy(true);
    try {
      await angleApi(ctx).save(action, data.revision);
      if (!active.current) return false;
      refresh((n) => n + 1);
      return true;
    } catch {
      if (active.current) {
        setBusy(false);
        setError('未保存，请刷新后重试');
      }
      return false;
    }
  }
  return { ctx, data, busy, error, apply, retry: () => refresh((n) => n + 1) };
}
type Controls = ReturnType<typeof useAngles>;
function Picker({
  model,
  scopeId,
  onCombine,
}: {
  model: Controls;
  scopeId?: string;
  onCombine?: (id: string) => void;
}) {
  const { data, apply, error, busy, retry } = model;
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState<AngleSort>('original');
  const navigate = useNavigate();
  if (error)
    return (
      <span role="alert">
        {error} <button onClick={retry}>刷新</button>
      </span>
    );
  if (!data) return <span role="status">正在查找共同依据…</span>;
  const groups = data.groups.filter((g) => g.title.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="kb-angle-list">
      <div className="kb-angle-intro">
        <p>
          {data.suggestions.length === 0
            ? '暂时没有新推荐。可以按主体或议题查找故事线。'
            : '这些话题在多场会议中反复出现。试读将相关事实串成一条故事线，固定后可在故事线顶部继续跟进。'}
        </p>
        {[...data.suggestions, ...(data.history ?? []), ...(data.setAside ?? [])].some((a) => a.scores) && (
          <ScoreOrder value={order} change={setOrder} />
        )}
      </div>
      {sortAngles(data.suggestions, order).map((a) => {
        const href = previewHref(a, scopeId);
        const latest = a.examples[0];
        const sources = (
          <div className="kb-angle-sources">
            {a.anchor && <Original at={a.anchor}>原决定</Original>}
            {a.examples.map((m) => (
              <p key={m.key}>
                {m.text ?? m.label} {m.citation && <Original at={m.citation}>原话</Original>}
              </p>
            ))}
          </div>
        );
        return (
          <article className="kb-angle-suggestion" key={a.id}>
            <div className="kb-angle-copy">
              <h3>
                <Link to={href}>{a.title}</Link>
              </h3>
              <div className="kb-angle-meta">
                {a.kind === 'business'
                  ? a.meetings + ' 场独立会议 · ' + a.count + ' 条故事线'
                  : a.count + ' 条故事线有直接依据'}
                {latest?.at && ' · 最近讨论 ' + latest.at.slice(0, 10)}
              </div>
              {(a.question || latest?.text) && (
                <p className="kb-angle-excerpt">{a.question || latest?.text}</p>
              )}
            </div>
            <footer>
              {onCombine && a.kind === 'business' && (
                <button onClick={() => onCombine(a.id)}>加入合并</button>
              )}
              <Link className="kb-angle-read" to={href}>
                试读
              </Link>
              <button
                disabled={busy}
                onClick={async () => {
                  if (await apply({ action: 'pin', id: a.id })) navigate(angleHref(a.id, scopeId));
                }}
              >
                固定到故事线
              </button>
              <button
                disabled={busy}
                onClick={() => apply({ action: 'ignore', id: a.id, version: a.version })}
              >
                忽略本次
              </button>
            </footer>
            <AngleScores angle={a} order={order}>
              {a.kind === 'business' && (
                <p>
                  {a.facts} 条相关事实{a.meetings === 2 && ' · 持续性待验证'} ·{' '}
                  {data.reviewed ? '已由模型筛选，业务判断仍需确认' : '尚未经过模型复核'}
                </p>
              )}
              {sources}
            </AngleScores>
          </article>
        );
      })}
      {data.reviewDisabled && <small>当前工作区未开放模型复核，仍可试读和固定跨会候选。</small>}
      {!!data.setAside?.length && (
        <details>
          <summary>本次复核未入选 · {data.setAside.length}</summary>
          {sortAngles(data.setAside, order).map((a) => (
            <article key={a.id}>
              <Link to={previewHref(a, scopeId)}>{a.title}</Link>
              <AngleScores angle={a} order={order} />
            </article>
          ))}
        </details>
      )}
      {data.review && (
        <ReviewAngles key={data.review.revision} preview={data.review} ctx={model.ctx} refresh={retry} />
      )}
      {!!data.history?.length && (
        <details>
          <summary>历史议题 · {data.history.length}</summary>
          <p>距本范围最近一条有效项目事实已超过 30 天，仍可试读或固定。</p>
          {sortAngles(data.history, order).map((a) => (
            <article key={a.id}>
              <Link to={previewHref(a, scopeId)}>{a.title}</Link>
              <div>
                {a.meetings} 场独立会议 · {a.count} 条线 · {a.examples[0]?.at?.slice(0, 10)}
              </div>
              <AngleScores angle={a} order={order} />
            </article>
          ))}
        </details>
      )}
      {!!data.clues?.length && (
        <details>
          <summary>关联线索 · {data.clues.length}</summary>
          <p>多条线关联同一决定，尚不足以判断长期价值。</p>
          {data.clues.map((a) => (
            <article key={a.id}>
              <Link to={previewHref(a, scopeId)}>{a.title}</Link>
              <div>
                {a.count} 条线 · {a.anchor && <Original at={a.anchor}>原决定</Original>}
              </div>
              <footer>
                <Link to={graphAngleHref(a.id, scopeId)}>查看关联</Link>
                <button
                  disabled={busy}
                  onClick={() => apply({ action: 'ignore', id: a.id, version: a.version })}
                >
                  忽略本次
                </button>
              </footer>
            </article>
          ))}
        </details>
      )}
      <details open={!data.suggestions.length && !data.clues?.length && !data.history?.length}>
        <summary>按主体或议题查看 · {data.groups.length}</summary>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索主体或议题"
          aria-label="筛选自选视角"
        />
        <div className="kb-angle-groups">
          {groups.map((g) => (
            <Link key={g.id} to={graphAngleHref(g.id, scopeId)}>
              {g.title} · {g.count}
            </Link>
          ))}
        </div>
      </details>
    </div>
  );
}
export function GraphSuggestions({
  ctx,
  open,
  onCombine,
}: {
  ctx: GraphContext;
  open: boolean;
  onCombine?: (id: string) => void;
}) {
  const [expanded, expand] = useState(open);
  const model = useAngles(ctx, '', expanded);
  return (
    <details className="kb-angle-panel" open={expanded} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        发现视角{' '}
        {model.data
          ? '· ' + model.data.suggestions.length + (model.data.reviewed ? ' 条建议' : ' 个话题')
          : ' '}
      </summary>
      {expanded && <Picker onCombine={onCombine} model={model} scopeId={ctx.scopeId} />}
    </details>
  );
}
export function AngleTabs() {
  const auth = useOptionalAuth(),
    workspaceId = auth?.currentWorkspace?.id;
  const [p] = useSearchParams();
  const scopeId = p.get('scopeId') || undefined;
  const current = p.get('angle') ?? '';
  if (!workspaceId || auth?.via === 'api-key') return null;
  return (
    <Tabs
      key={JSON.stringify([auth?.user?.id, workspaceId, scopeId, current])}
      ctx={{ workspaceId, scopeId }}
      current={current}
    />
  );
}
function Tabs({ ctx, current }: { ctx: GraphContext; current: string }) {
  const { scopeId } = ctx;
  const model = useAngles(ctx, current, true, !current);
  const { data, apply, error, retry, busy } = model;
  const manage = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const pins = data?.pins ?? [],
    i = pins.findIndex((p) => p.id === current);
  const [name, setName] = useState('');
  const visible = pins.slice(0, 3);
  if (i >= 3) visible.push(pins[i]);
  async function act(action: Action) {
    if (!(await apply(action))) return;
    if (action.action === 'close' && action.id === current) navigate(angleHref('', scopeId));
  }
  return (
    <>
      {visible.map((p) => (
        <Link
          className="kb-angle-tab"
          key={p.id}
          title={p.title}
          to={angleHref(p.id, scopeId)}
          aria-current={p.id === current ? 'page' : undefined}
        >
          {p.title}
        </Link>
      ))}
      <Link className="kb-angle-add" to={graphHref('angles', scopeId)} title="从图谱添加视角" aria-label="从图谱添加视角">
        <Plus size={17} aria-hidden="true" />
      </Link>
      {(pins.length > 0 || error) && (
        <button type="button" className="kb-angle-add" aria-label="管理我的视角"
          title={error || '管理我的视角'} onClick={() => manage.current?.showModal()}>
          <SlidersHorizontal size={15} aria-hidden="true" />
          {error ? '重试视角' : pins.length > 3 ? '更多' : null}
        </button>
      )}
      <dialog
        ref={manage}
        onClick={(e) => {
          if ((e.target as Element).closest('a')) manage.current?.close();
        }}
        className="kb-angle-dialog"
        aria-label="管理故事线视角"
      >
        <div className="kb-angle-head">
          <strong>我的视角</strong>
          <button onClick={() => manage.current?.close()} aria-label="关闭管理">
            <X size={16} />
          </button>
        </div>
        {error ? (
          <p role="alert">
            {error} <button onClick={retry}>刷新</button>
          </p>
        ) : (
          <>
            {pins.map((p, j) => (
              <div className="kb-angle-pin" key={p.id}>
                <Link onClick={() => manage.current?.close()} to={angleHref(p.id, scopeId)}>
                  {p.title}
                </Link>
                {!p.unavailable && (
                  <>
                    <button disabled={busy || !j} onClick={() => act({ action: 'left', id: p.id })}>
                      左移
                    </button>
                    <button
                      disabled={busy || j === pins.length - 1}
                      onClick={() => act({ action: 'right', id: p.id })}
                    >
                      右移
                    </button>
                  </>
                )}
                <button disabled={busy} onClick={() => act({ action: 'close', id: p.id })}>
                  取消固定
                </button>
              </div>
            ))}
            {i >= 0 && !pins[i].unavailable && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act({ action: 'rename', id: current, name: name.trim() });
                  setName('');
                }}
              >
                <input
                  aria-label="当前页签名称"
                  maxLength={48}
                  placeholder={pins[i].title}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button disabled={busy || !name.trim()}>重命名当前页签</button>
              </form>
            )}
          </>
        )}
      </dialog>
    </>
  );
}

export function AnglePreviewBar({ ctx, current }: { ctx: GraphContext; current: string }) {
  const { data, error, retry, busy, apply } = useAngles(ctx, current);
  const navigate = useNavigate();
  const pinned = data?.pins.some(p => p.id === current && !p.unavailable);
  const target = angleHref(current, ctx.scopeId);
  return (
    <div className="kb-discovery-bar">
      <Link to={graphHref('angles', ctx.scopeId)}>返回视角</Link>
      {error ? <button type="button" onClick={retry}>{error}，重试</button> :
        pinned ? <Link to={target}>打开已固定的故事线</Link> :
        data?.current?.id === current && <button type="button" disabled={busy} onClick={async () => {
          if (await apply({ action: 'pin', id: current })) navigate(target);
        }}>固定到故事线</button>}
    </div>
  );
}
