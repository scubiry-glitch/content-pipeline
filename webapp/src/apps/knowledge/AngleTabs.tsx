import { AngleScores, ScoreOrder, sortAngles, type AngleSort } from './AngleScores';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ReviewAngles } from './ReviewAngles';
import { Plus, SlidersHorizontal, X } from 'lucide-react';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { angleApi, angleHref, type Action, type Angle, type Catalog, type Citation } from './angleApi';
import type { GraphContext } from './graphApi';
import type { Card } from './storiesApi';
import './angles.css';

function Original({ at, children }: { at: Citation; children: string }) {
  return (
    <Link to={meetingTranscriptTurnLink(at.meetingId, at.turn)}>
      {children} #{at.turn}
    </Link>
  );
}
export function AngleEvidence({ angle, card }: { angle: Angle; card: Card }) {
  return (
    <div className="kb-angle-why">
      {!card.angleMatches ? (
        '此线不在当前视角结果中'
      ) : (
        <>
          <strong>{angle.title}</strong>
          {angle.kind === 'business' ? (
            <>
              <span>{angle.question ? '模型建议关注 · ' + angle.question : '当前证据未经模型复核。'}</span>
              <AngleScores angle={angle} />
              <div className="kb-angle-label">{card.label} · 仅展示本线命中事实</div>
              <ol className="kb-angle-facts">
                {card.angleMatches.map((m, i) => (
                  <li key={i}>
                    {m.text}{' '}
                    {m.citation && (
                      <Original at={m.citation}>{(m.at?.slice(0, 10) ?? '') + ' 原话'}</Original>
                    )}
                  </li>
                ))}
              </ol>
            </>
          ) : angle.anchor ? (
            <>
              <Original at={angle.anchor}>原决定</Original>
              {card.angleMatches.map(
                (m, i) =>
                  m.citation && (
                    <Original key={i} at={m.citation}>
                      {(m.at?.slice(0, 10) ?? '') + ' 原话'}
                    </Original>
                  ),
              )}
            </>
          ) : (
            <span>按目录归类展示，未推断责任关系</span>
          )}
        </>
      )}
    </div>
  );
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
    return () => window.removeEventListener('focus', load);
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
function Picker({ model, scopeId }: { model: Controls; scopeId?: string }) {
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
      {data.suggestions.length === 0 ? (
        <small>暂无新的长期视角，可展开关联线索或按主体、议题查看。</small>
      ) : (
        <small>
          {data.reviewed
            ? '模型筛选 · 已核对跨会证据范围，业务判断仍需确认'
            : '跨会候选 · 同一项目的多场会议反复涉及，尚未经过模型复核'}
        </small>
      )}
      {[...data.suggestions, ...(data.history ?? []), ...(data.setAside ?? [])].some((a) => a.scores) && (
        <ScoreOrder value={order} change={setOrder} />
      )}
      {sortAngles(data.suggestions, order).map((a) => (
        <article key={a.id}>
          <Link to={angleHref(a.id, scopeId)}>{a.title}</Link>
          <div>
            {a.kind === 'business' ? (
              <>
                {a.question && <div>{a.question}</div>}
                {a.meetings + ' 场独立会议 · ' + a.count + ' 条线 · ' + a.facts + ' 条事实'}
                {a.examples[0]?.at && ' · 最近 ' + a.examples[0].at.slice(0, 10)}
                {a.meetings === 2 && <small> · 持续性待验证</small>}
              </>
            ) : (
              a.count + ' 条线有直接依据'
            )}{' '}
            {a.anchor && <Original at={a.anchor}>原决定</Original>}
          </div>
          <AngleScores angle={a} order={order} />
          {a.examples.map((m) => (
            <div key={m.key}>
              {m.text ?? m.label} {m.citation && <Original at={m.citation}>原话</Original>}
            </div>
          ))}
          <footer>
            <Link to={angleHref(a.id, scopeId)}>试读</Link>
            <button
              disabled={busy}
              onClick={async () => {
                if (await apply({ action: 'pin', id: a.id })) navigate(angleHref(a.id, scopeId));
              }}
            >
              固定到故事线
            </button>
            <button disabled={busy} onClick={() => apply({ action: 'ignore', id: a.id, version: a.version })}>
              忽略本次
            </button>
          </footer>
        </article>
      ))}
      {data.reviewDisabled && <small>当前工作区未开放模型复核，仍可试读和固定跨会候选。</small>}
      {!!data.setAside?.length && (
        <details>
          <summary>本次复核未入选 · {data.setAside.length}</summary>
          {sortAngles(data.setAside, order).map((a) => (
            <article key={a.id}>
              <Link to={angleHref(a.id, scopeId)}>{a.title}</Link>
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
              <Link to={angleHref(a.id, scopeId)}>{a.title}</Link>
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
              <Link to={angleHref(a.id, scopeId)}>{a.title}</Link>
              <div>
                {a.count} 条线 · {a.anchor && <Original at={a.anchor}>原决定</Original>}
              </div>
              <footer>
                <Link to={angleHref(a.id, scopeId)}>查看关联</Link>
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
            <Link key={g.id} to={angleHref(g.id, scopeId)}>
              {g.title} · {g.count}
            </Link>
          ))}
        </div>
      </details>
    </div>
  );
}
export function GraphSuggestions({ ctx, open }: { ctx: GraphContext; open: boolean }) {
  const [expanded, expand] = useState(open);
  const model = useAngles(ctx, '', expanded);
  return (
    <details className="kb-angle-panel" open={expanded} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        发现视角{' '}
        {model.data
          ? '· ' + model.data.suggestions.length + (model.data.reviewed ? ' 条建议' : ' 个跨会候选')
          : ' '}
      </summary>
      {expanded && <Picker model={model} scopeId={ctx.scopeId} />}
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
  const [pickerOpened, opened] = useState(false);
  const model = useAngles(ctx, current, true, !pickerOpened && !current);
  const { data, apply, error, retry, busy } = model;
  const manage = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const pins = data?.pins ?? [],
    i = pins.findIndex((p) => p.id === current);
  const selected = i >= 0 ? pins[i] : data?.current;
  const [name, setName] = useState('');
  const visible = pins.slice(0, 3);
  if (selected && !visible.includes(selected)) visible.push(selected);
  async function act(action: Action) {
    if (!(await apply(action))) return;
    if (action.action === 'pin') manage.current?.close();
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
      {current && i < 0 && selected && (
        <button disabled={busy} onClick={() => act({ action: 'pin', id: current })}>
          固定
        </button>
      )}
      <button
        className="kb-angle-add"
        title={error || '添加或管理视角'}
        onClick={() => {
          opened(true);
          manage.current?.showModal();
        }}
      >
        {current ? <SlidersHorizontal size={15} /> : <Plus size={16} />}
        {error ? '重试视角' : pins.length > 3 ? '更多视角' : current ? '管理视角' : '添加视角'}
      </button>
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
            <h3>图谱建议</h3>
            <Picker model={model} scopeId={scopeId} />
          </>
        )}
      </dialog>
    </>
  );
}
