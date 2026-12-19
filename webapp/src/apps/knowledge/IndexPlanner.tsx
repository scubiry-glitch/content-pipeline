import { PlanSources } from './PlanSources';
import { useState, useRef, useEffect } from 'react';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { Link } from 'react-router-dom';
import type { GraphContext } from './graphApi';
import { angleHref, sourceStoryHref } from './angleApi';
import { IndexPlanReview } from './IndexPlanReview';
import {
  planRequest,
  category,
  modes,
  type Mode,
  type Catalog,
  type Proposal,
  type Operation,
  type Result,
} from './indexPlanApi';
import './index-planner.css';

export function IndexPlanner({
  ctx,
  refresh,
  seed,
}: {
  ctx: GraphContext;
  refresh: () => void;
  seed?: { id: string };
}) {
  const actor = useOptionalAuth()?.user?.id;
  const reviewKey = actor && JSON.stringify(['kb-index-review', actor, ctx.workspaceId, ctx.scopeId]);
  const [due, remind] = useState(() => {
    try {
      const last = reviewKey && localStorage.getItem(reviewKey);
      return !!last && Date.now() - Number(last) >= 7 * 86400000;
    } catch {
      return false;
    }
  });
  const [applying, setApplying] = useState(false);
  const [open, expand] = useState(false);
  const [data, setData] = useState<Catalog>();
  const [selected, select] = useState<number[]>([]);
  const [mode, choose] = useState<Mode>('pin');
  const [title, rename] = useState('');
  const [group, setGroup] = useState('');
  const [terms, setTerms] = useState('');
  const [target, setTarget] = useState(0);
  const [consent, confirm] = useState(false);
  const [busy, working] = useState(false);
  const [error, report] = useState('');
  const [plan, setPlan] = useState<Proposal>();
  const [previous, compare] = useState<Operation[]>([]);
  const [results, finish] = useState<Result[]>();
  const [version, bump] = useState(0);
  const request = useRef<AbortController>();
  const root = useRef<HTMLElement>(null);
  const review = useRef<HTMLDivElement>(null);
  const pending = useRef<string>();
  const stop = () => {
    request.current?.abort();
    working(false);
  };
  useEffect(() => () => request.current?.abort(), []);
  function clear() {
    setPlan(undefined);
    compare([]);
    finish(undefined);
    report('');
    confirm(false);
  }
  function change(ids: number[]) {
    clear();
    select(ids);
    setTarget(0);
  }
  async function run(fn: (signal: AbortSignal) => Promise<void>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    working(true);
    report('');
    try {
      await fn(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) report(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      if (request.current === controller) working(false);
    }
  }
  function load() {
    change([]);
    setData(undefined);
    rename('');
    setGroup('');
    setTerms('');
    choose('pin');
    return run(async (signal) => {
      const next = await planRequest<Catalog>(ctx, signal);
      if (signal.aborted) return;
      setData(next);
      const item = next.items.find((i) => i.kind === 'angle' && i.key === pending.current);
      if (item) select([item.id]);
      pending.current = undefined;
    });
  }
  useEffect(() => {
    if (!seed) return;
    if (applying) return;
    if (busy) stop();
    expand(true);
    root.current?.scrollIntoView?.({ block: 'start' });
    if (!data || results) {
      pending.current = seed.id;
      void load();
      return;
    }
    const item = data.items.find((i) => i.kind === 'angle' && i.key === seed.id);
    if (item && !selected.includes(item.id) && selected.length < 40) change([...selected, item.id]);
  }, [seed]);
  const toggle = () => {
    expand(!open);
    if (!open && !data && !busy) return load();
  };
  const items = data?.items ?? [];
  const included = items.filter((i) => selected.includes(i.id));
  const packet = selected.length
    ? items.filter((i) => i.indexed || selected.includes(i.id))
    : (data?.material?.details ?? items);
  const titles = selected.length ? [] : (data?.material?.titles ?? []);
  const preview = (ops: Operation[]) => generate('preview', { operations: ops });
  const suggest = (feedback = '') =>
    generate('suggest', { selected, confirmed: consent, feedback, previous: plan?.operations ?? [] });
  function generate(action: string, body: object) {
    return run(async (signal) => {
      const result = await planRequest<Proposal>(ctx, signal, action, { revision: data!.revision, ...body });
      if (signal.aborted) return;
      if (action === 'suggest' && reviewKey) {
        remind(false);
        try {
          localStorage.setItem(reviewKey, String(Date.now()));
        } catch {
          /* Storage is optional. */
        }
      }
      compare(plan?.operations ?? []);
      setPlan(result);
      bump((v) => v + 1);
      requestAnimationFrameSafe(() => review.current?.scrollIntoView?.({ block: 'start' }));
    });
  }
  function apply() {
    setApplying(true);
    return run(async (signal) => {
      const { revision, operations, check } = plan!;
      const response = await planRequest<{ results: Result[] }>(ctx, signal, 'apply', {
        revision,
        operations,
        check,
        confirmed: true,
      });
      if (!signal.aborted) {
        finish(response.results);
        confirm(false);
        refresh();
      }
    }).finally(() => setApplying(false));
  }
  const named = mode === 'create' || mode === 'pin' || mode === 'split';
  const branch = mode === 'split';
  const grouped = mode === 'create' || branch;
  const words = terms
    .split(/[，,、]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const name =
    title.trim() ||
    included
      .map((i) => i.title)
      .join(' · ')
      .slice(0, 80);
  const manual: Operation = {
    mode,
    sources: selected,
    ...(named ? { title: name } : {}),
    ...(grouped && group.trim() ? { group: group.trim() } : {}),
    ...(branch ? { terms: words } : {}),
    ...(mode === 'merge' ? { target } : {}),
  };
  const valid =
    selected.length &&
    (!named || name.length >= 2) &&
    (!branch || (words.length && words.length <= 8 && words.every((t) => t.length >= 2 && t.length <= 32))) &&
    (mode !== 'merge' || target) &&
    (mode !== 'archive' || included.every((i) => i.indexed));
  return (
    <section ref={root} className="kb-index-planner">
      <button className="kb-plan-toggle" aria-expanded={open} onClick={toggle}>
        多选合并与 AI 索引规划
      </button>
      {due && <small>距上次 AI 规划已满一周，可结合新会议重新核对目录。</small>}
      {open && (
        <>
          {results ? (
            <div className="kb-plan-head" role="status">
              <strong>方案已应用</strong>
              {results.map((r, i) =>
                r.key || r.id ? (
                  <Link
                    key={i}
                    to={r.key ? sourceStoryHref(r.key, ctx.scopeId) : angleHref(r.id!, ctx.scopeId)}
                  >
                    {plan!.rows[i].card.label} ↗
                  </Link>
                ) : r.archived ? (
                  <span key={i}>已移出 {r.archived} 条索引</span>
                ) : null,
              )}
              <button onClick={load}>继续整理</button>
            </div>
          ) : (
            data && (
              <div className="kb-plan-compose">
                <PlanSources items={items} selected={selected} busy={busy} change={change} />
                <fieldset disabled={busy}>
                  <legend>整理方式</legend>
                  <select
                    aria-label="操作"
                    value={mode}
                    onChange={(e) => {
                      choose(e.target.value as Mode);
                      setPlan(undefined);
                    }}
                  >
                    {(Object.keys(modes) as Mode[])
                      .filter((m) => m === 'pin' || (data.admin && m !== 'keep'))
                      .map((m) => (
                        <option key={m} value={m}>
                          {modes[m]}
                        </option>
                      ))}
                  </select>
                  {named && (
                    <input
                      aria-label="名称"
                      placeholder={name || '组合名称'}
                      value={title}
                      maxLength={80}
                      onChange={(e) => {
                        rename(e.target.value);
                        setPlan(undefined);
                      }}
                    />
                  )}
                  {grouped && (
                    <input
                      aria-label="二级目录"
                      placeholder="二级目录（可选）"
                      value={group}
                      maxLength={60}
                      onChange={(e) => {
                        setGroup(e.target.value);
                        setPlan(undefined);
                      }}
                    />
                  )}
                  {branch && (
                    <input
                      aria-label="分支词组"
                      placeholder="标题包含任一词组，用逗号分开"
                      value={terms}
                      onChange={(e) => {
                        setTerms(e.target.value);
                        setPlan(undefined);
                      }}
                    />
                  )}
                  {mode === 'merge' && (
                    <select
                      aria-label="目标索引"
                      value={target}
                      onChange={(e) => {
                        setTarget(Number(e.target.value));
                        setPlan(undefined);
                      }}
                    >
                      <option value={0}>选择归并目标</option>
                      {items
                        .filter((i) => i.indexed && !selected.includes(i.id))
                        .map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.title} · {i.count} 条
                          </option>
                        ))}
                    </select>
                  )}
                  {mode === 'archive' && <small>仅可移出已有索引，原线和证据保留。</small>}
                  <button disabled={!valid} onClick={() => preview([manual])}>
                    {mode === 'archive' ? '预览移出' : '合并试读'}
                  </button>
                  {data.enabled && items.length > 0 && (
                    <>
                      <details>
                        <summary>核对 AI 材料 · {packet.length + titles.length} 项</summary>
                        <p>
                          {selected.length
                            ? '包含勾选来源和可归并的现有索引。'
                            : '未勾选时按当前范围的完整目录规划。搜索只筛选列表。'}
                        </p>
                        <ol>
                          {packet.map((i) => (
                            <li key={i.id}>
                              #{i.id} {i.title} · {category(i)} · {i.subject} {i.group} · {i.count} 条 ·{' '}
                              {i.earlier && <small>早期 · {i.earlier}</small>}
                              {i.last} {i.example}
                              {i.sharedWith && (
                                <small>
                                  共用证据 ·{' '}
                                  {i.sharedWith.map((t) => '#' + t.id + ' ' + t.count + ' 条').join('、')}
                                </small>
                              )}
                            </li>
                          ))}
                        </ol>
                        {!!titles.length && (
                          <details>
                            <summary>另有 {titles.length} 条仅提供编号与标题节选</summary>
                            {titles.map(([id, t]) => (
                              <p key={id}>
                                #{id} {t}
                              </p>
                            ))}
                          </details>
                        )}
                      </details>
                      <label>
                        <input
                          aria-label="同意发送规划材料"
                          type="checkbox"
                          checked={consent}
                          onChange={(e) => confirm(e.target.checked)}
                        />{' '}
                        同意通过「问」的 Claude CLI 发送上述材料、选择、上轮方案和本轮回答。
                      </label>
                      <button className="kb-plan-primary" disabled={!consent} onClick={() => suggest()}>
                        AI 推荐索引方案
                      </button>
                    </>
                  )}
                </fieldset>
              </div>
            )
          )}
          {busy && (
            <p role="status">
              {applying ? (
                '正在应用方案…'
              ) : (
                <>
                  正在核对材料… <button onClick={stop}>停止</button>
                </>
              )}
            </p>
          )}
          {error && (
            <p role="alert">
              {error} <button onClick={load}>刷新目录</button>
            </p>
          )}
          <div ref={review}>
            {plan && !results && (
              <IndexPlanReview
                key={version}
                ctx={ctx}
                items={items}
                plan={plan}
                busy={busy}
                consent={consent}
                previous={previous}
                revise={suggest}
                preview={preview}
                apply={apply}
                stop={stop}
                error={error}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
function requestAnimationFrameSafe(f: () => void) {
  if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(f);
}
