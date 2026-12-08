import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useWorkspaceContext, ViewMetaBar } from '../../shared';
import { TimelineAxis } from './TimelineAxis';
import { TimelineRules } from './TimelineRules';
import { DiscussionChains } from './DiscussionChains';
import { timelineApi } from './timelineApi';
import { sourceLabels, type StoryContext } from './storiesApi';
import type { PivotSource } from './knowledgeApi';
import { Pending, useRead } from './useKnowledgeRead';
import './timeline.css';

function Axis({ ctx }: { ctx: StoryContext }) {
  const read = useCallback((s: AbortSignal) => timelineApi.axis(ctx, s), [ctx]),
    result = useRead(read);
  return result?.data ? (
    <>
      <ViewMetaBar meta={result.data.meta} compact />
      <TimelineAxis data={result.data.data} ctx={ctx} />
    </>
  ) : (
    <Pending error={result?.error} />
  );
}
const tabs = { axis: '时间轴', chains: '讨论时间链', rules: '自动规则' };
type Tab = keyof typeof tabs;
export function WorkspaceTimelinePage() {
  const { workspaceId, loading } = useWorkspaceContext(),
    [params, setParams] = useSearchParams();
  const raw = params.get('view') ?? '',
    tab = Object.hasOwn(tabs, raw) ? (raw as Tab) : 'axis';
  const scopeId = params.get('scopeId') || undefined,
    kind = params.get('source') ?? '';
  const source = Object.hasOwn(sourceLabels, kind) ? (kind as PivotSource) : undefined;
  const ctx = useMemo(
    () => (workspaceId ? { workspaceId, scopeId, source } : null),
    [workspaceId, scopeId, source],
  );
  function select(t: Tab, discussion?: string, rule?: string) {
    const p = new URLSearchParams(params);
    p.set('view', t);
    if (rule) p.set('rule', rule);
    else p.delete('rule');
    if (discussion) p.set('discussion', discussion);
    else p.delete('discussion');
    setParams(p);
  }
  return (
    <div className="time-page">
      <h1>时间轴与时间链</h1>
      {loading ? (
        <Pending />
      ) : !ctx ? (
        <p role="status">请选择工作区。</p>
      ) : (
        <div key={JSON.stringify(ctx)}>
          <nav className="axis-controls" aria-label="时间视图">
            {Object.entries(tabs).map(([k, v]) => (
              <button
                key={k}
                aria-label={v}
                aria-pressed={tab === k}
                type="button"
                onClick={() => select(k as Tab)}
              >
                {v}
              </button>
            ))}
          </nav>
          {tab === 'axis' ? (
            <>
              <label>
                来源类型{' '}
                <select
                  value={source ?? ''}
                  onChange={(e) => {
                    const p = new URLSearchParams(params);
                    if (e.target.value) p.set('source', e.target.value);
                    else p.delete('source');
                    setParams(p);
                  }}
                >
                  <option value="">全部</option>
                  {Object.entries(sourceLabels).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <Axis ctx={ctx} />
            </>
          ) : tab === 'chains' ? (
            <>
              {params.has('discussion') && (
                <button type="button" onClick={() => select('chains')}>
                  查看全部讨论
                </button>
              )}
              <DiscussionChains
                ctx={ctx}
                selectedId={params.get('discussion')}
                ruleId={params.get('rule') ?? ''}
                selectRule={(id) => select('chains', undefined, id)}
              />
            </>
          ) : (
            <TimelineRules
              ctx={ctx}
              openChain={(id) => select('chains', id)}
              openRule={(id) => select('chains', undefined, id)}
            />
          )}
        </div>
      )}
    </div>
  );
}
