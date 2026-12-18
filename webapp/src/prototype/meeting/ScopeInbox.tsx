import { ReviewQueues } from './ReviewQueues';
import { ScopeFollow } from './ScopeFollow';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useRead } from '../../apps/knowledge/useKnowledgeRead';
import { meetingNotesApi as api, type ScopeAction, type ScopeDecision } from '../../api/meetingNotes';
import { meetingDetailLink, meetingTranscriptTurnLink } from '../../shared/appLinks';

import { useViewCache } from '../../shared/viewCache';
import { ReplaceGroup } from './SuggestionReview';
import { Chip, MonoMeta } from './_atoms';
import './ScopeInbox.css';
import './ScopeInline.css';

const labels = {
  needs_review: '待处理',
  analysis_attention: '分析异常',
  missing_project: '缺项目',
  missing_client: '缺相关方',
  pending: '有待审建议',
  no_project_candidate: '项目无待审建议',
  conflict: '有冲突',
  deferred: '已暂缓',
  complete: '已齐全',
  all: '全部',
};
const kinds = { project: '项目', client: '相关方' };
const states = {
  succeeded: '已分析',
  queued: '排队中',
  running: '分析中',
  missing: '未运行',
  failed: '分析失败',
  cancelled: '分析已取消',
};
const actions = { accept: '采纳', reject: '驳回', assign: '手选', replace: '改选', defer: '暂缓', resume: '恢复' };
type Attempt = { key: string; body: ScopeDecision };

export function ReviewPanel({ id, onChange, inline = false }: { id: string; onChange: () => void; inline?: boolean }) {
  const [revision, reload] = useState(0);
  const result = useRead(useCallback((signal: AbortSignal) => api.scopeReview(id, signal), [id, revision]));
  const data = result?.data?.data;
  const [attempt, retryHints] = useState(0);
  const missing =
    data &&
    (['project', 'client'] as const).some(
      (kind) =>
        !data.deferredKinds.includes(kind) &&
        ![...data.bindings, ...data.suggestions].some((b) => b.kind === kind),
    );
  const hints = useRead(
    useCallback(
      async (signal: AbortSignal) => (missing ? api.scopeRecommendations(id, signal) : undefined),
      [id, missing, data?.reviewVersion, revision, attempt],
    ),
  );
  const [editing, edit] = useState<ScopeAction>();
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<Attempt>();
  const [messages, report] = useState<string[]>([]);
  const [warning, warn] = useState('');
  function refresh() {
    edit(undefined);
    reload((n) => n + 1);
  }
  async function submit({ body, key }: Attempt) {
    setBusy(true);
    warn('');
    setRetry(undefined);
    try {
      const { data: receipt } = await api.scopeDecision(id, body, key);
      const names = receipt.bindings.filter((b) => b.kind === body.kind).map((b) => b.name);
      report((list) => [
        ...list,
        kinds[body.kind] + '已' + actions[body.action] + (names.length ? ' · ' + names.join('、') : ''),
      ]);
      refresh();
      onChange();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (!status || status >= 500 || status === 408) {
        setRetry({ body, key });
        warn('未收到确认，请重试本次操作。');
      } else {
        warn(status === 409 ? '归属或依据已变化，请重新核对。' : '操作未生效，请检查权限和目标。');
        refresh();
      }
    } finally {
      setBusy(false);
    }
  }
  function perform(a: ScopeAction, scopeId?: string, name?: string) {
    if (!data || busy) return;
    const body: ScopeDecision = { ...a, reviewVersion: data.reviewVersion, scopeId };
    const chosen = data.suggestions.find((s) => s.id === a.suggestionId);
    const project = data.bindings.find((b) => b.kind === 'project');
    if (
      project &&
      a.kind === 'project' &&
      ['assign', 'accept', 'replace'].includes(a.action) &&
      project.scopeId !== (scopeId ?? chosen?.scopeId)
    ) {
      if (!window.confirm('将项目从「' + project.name + '」改为「' + (name ?? chosen?.name) + '」？')) return;
      body.expectedProjectId = project.scopeId;
    }
    void submit({ body, key: crypto.randomUUID() });
  }
  function controls(kind: ScopeAction['kind'], suggestionId?: string) {
    return data?.allowedActions
      .filter((a) => a.kind === kind && a.suggestionId === suggestionId)
      .map((a) => (
        <button
          key={a.action}
          data-action={a.action}
          onClick={() => (a.action === 'replace' || a.action === 'assign' ? edit(a) : perform(a))}
        >
          {actions[a.action]}
          {!suggestionId ? kinds[kind] : ''}
        </button>
      ));
  }
  return (
    <section className="sr-review">
      {messages.length > 0 && (
        <div role="status">
          {messages.map((m, i) => (
            <p key={i}>{m}</p>
          ))}
          <small>故事线可能稍后更新，可重新读取核对。</small>
        </div>
      )}
      {warning && (
        <p role="alert">
          {warning}
          {retry && (
            <button disabled={busy} onClick={() => submit(retry)}>
              重试原操作
            </button>
          )}
        </p>
      )}
      {!data ? (
        result?.error ? (
          <p role="alert">
            审核资料不可用。<button onClick={refresh}>重新读取</button>
          </p>
        ) : (
          <p>正在读取归属…</p>
        )
      ) : (
        <>
          {!inline && <h3>{data.meeting.title || '未命名会议'}</h3>}
          <p className="sr-analysis">
            <span>{states[data.analysis.state]}
            {data.analysis.stale ? ' · 旧结果已过期' : ''}</span>
            {!inline && <> · <Link to={meetingDetailLink(id)}>会议详情</Link> · </>}
            <Link to={meetingTranscriptTurnLink(id)}>查看原文</Link>
          </p>
          {!!data.conflicts.length && <p role="alert">存在归属冲突，请先核对分组或人工排除记录。</p>}
          {!data.allowedActions.length && <p>当前仅可查看归属。</p>}
          {result.data?.meta.display_state === 'degraded' && <p>部分依据无法定位，请重新核实。</p>}
          <fieldset disabled={busy || !!retry}>
            {(['project', 'client'] as const).map((kind) => {
              const bound = data.bindings.filter((b) => b.kind === kind);
              const candidates = data.suggestions.filter((s) => s.kind === kind);
              const needsHint = !bound.length && !candidates.length && !data.deferredKinds.includes(kind);
              const fresh = hints?.data?.data;
              const stale = fresh && fresh.reviewVersion !== data.reviewVersion;
              const options = needsHint && !stale ? (fresh?.items.filter((r) => r.kind === kind) ?? []) : [];
              const pending = candidates.length + options.length;
              const deferred = data.deferredKinds.includes(kind);
              return (
                <section key={kind} className="sr-group">
                  <h4>
                    {kinds[kind]}
                    {inline ? (
                      <>
                        {deferred && <Chip tone="ghost">已暂缓</Chip>}
                        {!!bound.length && <Chip tone="teal">已归属</Chip>}
                        {!!pending && <Chip tone="amber">{pending} 项待核实</Chip>}
                        {!pending && !bound.length && !deferred && <Chip tone="ghost">未归属</Chip>}
                      </>
                    ) : deferred ? ' · 已暂缓' : ''}
                  </h4>
                  {bound.map((b) => (
                    <p key={b.scopeId} className="sr-binding">
                      <span>{b.name}</span>{inline ? null : ' · '}
                      <span>{{ manual: '人工确认', automatic: '自动归属', unknown: '来源未记录' }[b.origin]}
                      {b.locked ? ' · 已锁定' : ''}</span>{' '}
                      <Link to={'/kb/storylines?view=execution&scopeId=' + encodeURIComponent(b.scopeId)}>
                        查看故事线
                      </Link>
                    </p>
                  ))}
                  {needsHint &&
                    !options.length &&
                    (!hints ? (
                      <p role="status">正在计算自动建议…</p>
                    ) : stale ? (
                      <p>
                        归属已变化。<button onClick={refresh}>重新读取</button>
                      </p>
                    ) : hints.error ? (
                      <p role="alert">
                        自动建议暂不可用。<button onClick={() => retryHints((n) => n + 1)}>重试</button>
                      </p>
                    ) : (
                      <p>
                        {fresh?.state === 'paused'
                          ? '当前范围未开放自动建议。'
                          : '暂无足够依据推荐，可手选或暂缓。'}
                      </p>
                    ))}
                  {options.map((o) => (
                    <article key={o.scopeId}>
                      <div className="sr-candidate">
                        <strong>{o.name}</strong>{' '}
                        {inline ? <MonoMeta>自动建议 · 第 {o.rank} 位</MonoMeta> : <small>自动建议 · 第 {o.rank} 位 · 待核实</small>}
                      </div>
                      <p>{o.reasons.join('、')}</p>
                      {o.sources.map((source, i) => (
                        <Link key={source} to={meetingTranscriptTurnLink(source)}>
                          {source === id ? '本场原文' : '关联会议 ' + (i + 1)}
                        </Link>
                      ))}
                      {data.allowedActions.some((a) => a.kind === kind && a.action === 'assign') && (
                        <div>
                          <button data-action="accept" onClick={() => perform({ kind, action: 'assign' }, o.scopeId, o.name)}>
                            确认归属
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                  {candidates.map((s) => (
                    <article key={s.id}>
                      <div className="sr-candidate">
                        <strong>{s.name}</strong>{' '}
                        {inline ? <MonoMeta>自动建议 · 第 {s.rank} 位 · 排序分 {s.score.toFixed(2)}</MonoMeta>
                          : <small>自动建议 · 第 {s.rank} 位 · 排序分 {s.score.toFixed(2)} · 待核实</small>}
                      </div>
                      <p>{s.reasons.map((r) => r.text).join('、') || '缺少可核实的理由'}</p>
                      {data.evidence
                        .filter((e) => s.evidenceIds.includes(e.id))
                        .map((e, i) => (
                          <Link key={e.id} to={meetingTranscriptTurnLink(e.meetingId, e.anchors[0])}>
                            {e.excerpt ?? (e.meetingId === id ? '本场原文' : '关联会议 ' + (i + 1))}
                            {!e.anchors.length ? '（无精确引文）' : ''}
                          </Link>
                        ))}
                      <div>{controls(kind, s.id)}</div>
                    </article>
                  ))}
                  <div className="sr-group-actions">{controls(kind)}</div>
                  {editing?.kind === kind && (
                    <ReplaceGroup
                      key={editing.suggestionId ?? kind}
                      row={{ kind, scopeId: candidates.find((s) => s.id === editing.suggestionId)?.scopeId ?? '' }}
                      busy={busy}
                      onCancel={() => edit(undefined)}
                      onSave={(scopeId, name) => perform(editing, scopeId, name)}
                    />
                  )}
                </section>
              );
            })}
          </fieldset>
          <ScopeFollow key={data.reviewVersion} id={id} />
        </>
      )}
    </section>
  );
}

function Dialog({ children, close }: { children: React.ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog aria-label="归属审核" className="sr-dialog sr-surface" ref={ref} onCancel={close}>
      <header>
        <strong>归属审核</strong>
        <button onClick={close}>关闭</button>
      </header>
      {children}
    </dialog>
  );
}

function Inbox({ id, onChange, revision }: { id?: string; onChange?: () => void; revision?: number }) {
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<string>();
  const [tab, setTab] = useState<'meetings' | 'bulk' | 'new'>('meetings');
  const [filter, choose] = useState('needs_review');
  const [q, search] = useState('');
  const [offset, page] = useState(0);
  const [tick, reload] = useState(0);
  const cache = useViewCache();
  const result = useRead(
    useCallback(
      async (signal: AbortSignal) => (id ? Promise.resolve(undefined) : api.scopeInbox(filter, q, offset, signal)),
      [id, filter, q, offset, tick, revision],
    ),
  );
  const data = result?.data?.data;
  function changed() {
    cache?.invalidate('meeting:library:');
    cache?.invalidate('meeting:detail:');
    reload((n) => n + 1);
    onChange?.();
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('mn-scope-changed'));
  }
  if (id) {
    return (
      <div className="sr-inline sr-surface">
        <ReviewPanel inline id={id} onChange={changed} />
      </div>
    );
  }
  return (
    <>
      <button className="sr-entry" onClick={() => setOpen(true)}>
        归属审核{data ? ' · ' + data.counts.needs_review + ' 场待处理' : ''}
      </button>
      {open && (
        <Dialog
          close={() => {
            setOpen(false);
            select(undefined);
          }}
        >
          <nav className="sr-tabs" aria-label="审核方式">
            {(['meetings', 'bulk', 'new'] as const).map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  setTab(t);
                  select(undefined);
                }}
              >
                {{ meetings: '按会议', bulk: '批量处理', new: '新分组' }[t]}
              </button>
            ))}
          </nav>
          {tab !== 'meetings' ? (
            <ReviewQueues tab={tab} onChange={changed} />
          ) : selected ? (
            <>
              <button onClick={() => select(undefined)}>← 返回收件箱</button>
              <ReviewPanel key={selected} id={selected} onChange={changed} />
            </>
          ) : (
            <>
              <p>按会议计数，筛选项可重叠。打开会议后自动补充缺少的建议，确认前不会写入。</p>
              <input
                type="search"
                placeholder="搜索会议标题"
                aria-label="搜索会议标题"
                maxLength={200}
                value={q}
                onChange={(e) => {
                  search(e.target.value);
                  page(0);
                }}
              />
              <nav>
                {Object.entries(labels).map(([key, label]) => (
                  <button
                    key={key}
                    aria-pressed={key === filter}
                    onClick={() => {
                      choose(key);
                      page(0);
                    }}
                  >
                    {label} {data?.counts[key] ?? '–'}
                  </button>
                ))}
              </nav>
              {result?.error ? (
                <p role="alert">
                  收件箱暂时不可用。<button onClick={() => reload((n) => n + 1)}>重试</button>
                </p>
              ) : !data ? (
                <p>正在读取…</p>
              ) : (
                <>
                  {!data.total && <p>当前筛选下没有会议。</p>}
                  {data.items.map((m) => (
                    <button className="sr-row" key={m.meetingId} onClick={() => select(m.meetingId)}>
                      <strong>{m.title || '未命名会议'}</strong>
                      <small>
                        {m.meetingDate} · {states[m.analysis.state]}
                        {m.analysis.stale ? '（旧结果已过期）' : ''}
                        {m.flags.includes('conflict') ? ' · 有冲突' : ''}
                      </small>
                      {!!m.recommended?.length && (
                        <strong>
                          建议 · {m.recommended.map((c) => kinds[c.kind] + '「' + c.name + '」').join(' · ')}
                        </strong>
                      )}
                      <span>
                        {m.project?.name ?? (m.flags.includes('missing_project') ? '缺项目' : '项目待核对')} ·{' '}
                        {m.clients.map((c) => c.name).join('、') || '缺相关方'} ·{' '}
                        {m.pending.project + m.pending.client} 条待审建议{' '}
                        {m.deferredKinds.map((k) => kinds[k] + '已暂缓').join('、')}
                      </span>
                    </button>
                  ))}
                  <footer>
                    <button disabled={!offset} onClick={() => page(offset - 25)}>
                      上一页
                    </button>
                    共 {data.total} 场
                    <button disabled={offset + 25 >= data.total} onClick={() => page(offset + 25)}>
                      下一页
                    </button>
                  </footer>
                </>
              )}
            </>
          )}
        </Dialog>
      )}
    </>
  );
}
export function ScopeInbox(props: Parameters<typeof Inbox>[0]) {
  const cache = useViewCache();
  return <Inbox key={[cache?.scopeKey, props.id].join('/')} {...props} />;
}
