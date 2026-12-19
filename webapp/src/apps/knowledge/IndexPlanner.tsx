import { PlanAdvice, usePlanPreferences } from './PlanAdvice';
import { PlanSources } from './PlanSources';
import { useState, useRef, useEffect } from 'react';
import type { GraphContext } from './graphApi';
import { IndexPlanReview, PlanOutcome } from './IndexPlanReview';
import {
  planRequest,
  type Strategy,
  type Study,
  modes,
  type Mode,
  type Catalog,
  type Proposal,
  type Operation,
  type Result,
} from './indexPlanApi';
import './index-planner.css';

type PlanSeed = { id: string; kind?: 'line' };
function findSource(items: Catalog['items'], seed: PlanSeed) {
  return items.find(item => seed.kind === 'line'
    ? item.kind === 'line' && item.key === seed.id
    : item.lineId === seed.id || (item.kind === 'angle' && item.key === seed.id));
}

export function IndexPlanner({
  ctx,
  refresh,
  seed,
}: {
  ctx: GraphContext;
  refresh: () => void;
  seed?: PlanSeed;
}) {
  const { strategy, saveStrategy, canRemember, due, reviewed } = usePlanPreferences(ctx);
  const [study, setStudy] = useState<Study>();
  const [alternate, setAlternate] = useState<Proposal>();
  const [prompt, setPrompt] = useState<object>();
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
  const pending = useRef<PlanSeed>();
  const stop = () => {
    request.current?.abort();
    working(false);
  };
  useEffect(() => () => request.current?.abort(), []);
  function clear() {
    setStudy(undefined);
    setAlternate(undefined);
    setPrompt(undefined);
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
      const wanted = pending.current;
      const item =
        wanted && findSource(next.items, wanted);
      if (wanted && !item) {
        setData(undefined);
        report('当前范围无法规划这条线索，请返回图谱重新选择。');
      }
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
      pending.current = seed;
      void load();
      return;
    }
    const item = findSource(data.items, seed);
    if (!item) {
      clear();
      setData(undefined);
      report('当前范围无法规划这条线索');
      return;
    }
    if (!selected.includes(item.id) && selected.length < 40) change([...selected, item.id]);
  }, [seed]);
  const toggle = () => {
    expand(!open);
    if (!open && !data && !busy) return load();
  };
  const items = data?.items ?? [];
  const included = items.filter((i) => selected.includes(i.id));
  function chooseStrategy(value: Strategy) {
    saveStrategy(value);
    confirm(false);
    setPrompt(undefined);
  }
  function inspect(ids: number[]) {
    if (!ids.length) {
      setStudy(undefined);
      confirm(false);
      setPrompt(undefined);
      return;
    }
    return run(async (signal) => {
      const next = await planRequest<Study>(ctx, signal, 'study', {
        revision: data!.revision,
        selected,
        study: ids,
      });
      if (signal.aborted) return;
      setStudy(next);
      confirm(false);
      setPrompt(undefined);
      root.current?.scrollIntoView?.({ block: 'start' });
    });
  }
  const preview = (ops: Operation[]) => generate('preview', { operations: ops });
  const suggest = (feedback = '') =>
    generate('suggest', {
      selected,
      confirmed: consent,
      strategy,
      feedback,
      alternative: feedback ? alternate?.operations : undefined,
      previous: feedback ? (plan?.operations ?? []) : [],
      study: study?.rows.map((r) => r.id) ?? [],
      studyCheck: study?.check,
    });
  const repeat = () =>
    generate('suggest', { ...prompt, reference: plan!.operations, inputHash: plan!.inputHash }, true);
  function swap() {
    if (!alternate || !plan) return;
    compare(plan.operations);
    setAlternate(plan);
    setPlan(alternate);
    bump((v) => v + 1);
  }
  function generate(action: string, body: object, independent = false) {
    return run(async (signal) => {
      const result = await planRequest<Proposal>(ctx, signal, action, { revision: data!.revision, ...body });
      if (signal.aborted) return;
      if (action === 'suggest') reviewed();
      setPrompt(action === 'suggest' && !independent ? body : undefined);
      setAlternate(independent && plan ? { ...plan, comparison: result.priorComparison } : undefined);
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
            <PlanOutcome ctx={ctx} plan={plan!} results={results} load={load} />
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
                    <PlanAdvice
                      data={data}
                      selected={selected}
                      strategy={strategy}
                      choose={chooseStrategy}
                      consent={consent}
                      confirm={confirm}
                      suggest={() => suggest()}
                      study={study}
                      inspect={inspect}
                      requested={plan?.investigate ?? []}
                    />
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
                repeat={consent && prompt ? repeat : undefined}
                swap={alternate ? swap : undefined}
                remember={canRemember ? chooseStrategy : undefined}
                study={inspect}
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
