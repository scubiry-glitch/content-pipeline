import { labels } from './focusLabels';
import { useState } from 'react';
import { useOptionalAuth } from '../../contexts/AuthContext';
import type { GraphContext } from './graphApi';
import { category, focusName, strategies, type Catalog, type Strategy, type Study } from './indexPlanApi';

export function initialStrategy(key?: string): Strategy {
  try {
    const value = key && localStorage.getItem(key);
    if (value && Object.hasOwn(strategies, value)) return value as Strategy;
  } catch {
    /* Storage may be disabled. */
  }
  return 'directory';
}

export function PlanAdvice({
  data,
  selected,
  consent,
  confirm,
  suggest,
  strategy,
  choose,
  study,
  inspect,
  requested,
}: {
  data: Catalog;
  selected: number[];
  consent: boolean;
  confirm: (v: boolean) => void;
  suggest: () => void;
  strategy: Strategy;
  choose: (v: Strategy) => void;
  study?: Study;
  inspect: (ids: number[]) => void;
  requested: number[];
}) {
  const { items, profile } = data;
  const packet = selected.length
    ? items.filter((i) => i.indexed || selected.includes(i.id))
    : (data.material?.details ?? items);
  const titles = selected.length ? [] : (data.material?.titles ?? []);
  const ids = requested.length ? requested : selected;
  return (
    <>
      <label>
        目录偏好
        <select aria-label="目录偏好" value={strategy} onChange={(e) => choose(e.target.value as Strategy)}>
          {Object.entries(strategies).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      {profile && (
        <small>
          现有 {profile.indexed} 条索引，{profile.grouped} 条分布在 {profile.groups} 个二级目录，节点中位数{' '}
          {profile.medianNodes}。优先看跨会变化和持续事项。
        </small>
      )}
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
              #{i.id} {i.title} · {category(i)} · {i.subject} {i.group} · {i.count} 条 {focusName(i)}{' '}
              {i.meetings && i.meetings + ' 场'} {i.change && labels[i.change]}
              {i.focusEvidence && <small>相关事项 · {i.focusEvidence}</small>}
              {i.earlier && <small>早期 · {i.earlier}</small>}
              {i.last} {i.example}
              {i.sharedWith && (
                <small>
                  共用证据 · {i.sharedWith.map((t) => '#' + t.id + ' ' + t.count + ' 条').join('、')}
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
      {study ? (
        <div className="kb-plan-study">
          <strong>待发送的补读材料</strong>
          {study.rows.map((r) => (
            <details key={r.id} open>
              <summary>
                {items[r.id - 1].title} · {r.evidence.length} 条节点
              </summary>
              {r.evidence.map(([date, title], i) => (
                <p key={i}>
                  {date} {title}
                </p>
              ))}
            </details>
          ))}
          <button onClick={() => inspect([])}>撤下补读材料</button>
        </div>
      ) : (
        !!ids.length && (
          <button disabled={ids.length > 12} onClick={() => inspect(ids)}>
            {ids.length > 12
              ? '请选至多 12 项补读'
              : requested.length
                ? '查看 AI 请求补读的材料'
                : '补读所选来源的全部节点标题'}
          </button>
        )
      )}
      <label>
        <input
          aria-label="同意发送规划材料"
          type="checkbox"
          checked={consent}
          onChange={(e) => confirm(e.target.checked)}
        />{' '}
        同意通过「问」的 Claude CLI
        发送上述材料、目录偏好、选择、访谈时的上轮方案（含复核对照）和本轮回答。每次点击发送一次。
      </label>
      <button className="kb-plan-primary" disabled={!consent} onClick={suggest}>
        AI 推荐索引方案
      </button>
    </>
  );
}

export function usePlanPreferences(ctx: GraphContext) {
  const actor = useOptionalAuth()?.user?.id;
  const reviewKey = actor && JSON.stringify(['kb-index-review', actor, ctx.workspaceId, ctx.scopeId]);
  const prefKey = actor && JSON.stringify(['kb-plan-strategy', actor, ctx.workspaceId, ctx.scopeId]);
  const [strategy, setStrategy] = useState<Strategy>(() => initialStrategy(prefKey));
  const [due, remind] = useState(() => {
    try {
      const last = reviewKey && localStorage.getItem(reviewKey);
      return !!last && Date.now() - Number(last) >= 7 * 86400000;
    } catch {
      return false;
    }
  });

  function saveStrategy(value: Strategy) {
    setStrategy(value);
    if (prefKey)
      try {
        localStorage.setItem(prefKey, value);
      } catch {
        /* session only */
      }
  }
  function reviewed() {
    if (reviewKey) {
      remind(false);
      try {
        localStorage.setItem(reviewKey, String(Date.now()));
      } catch {
        /* Storage is optional. */
      }
    }
  }
  return { strategy, saveStrategy, due, canRemember: !!prefKey, reviewed };
}
