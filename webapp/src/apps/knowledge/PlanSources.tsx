import { useState } from 'react';
import { category, focusName, type PlanItem } from './indexPlanApi';
export function PlanSources({
  items,
  selected,
  busy,
  change,
}: {
  items: PlanItem[];
  selected: number[];
  busy: boolean;
  change: (ids: number[]) => void;
}) {
  const [filter, show] = useState('全部');
  const [limit, display] = useState(60);
  const [query, search] = useState('');
  const visible = items.filter(
    (i) =>
      (filter === '全部' ||
        (filter === '跨会重点' && !!focusName(i)) ||
        category(i) === filter ||
        (filter === '已选' && selected.includes(i.id))) &&
      [i.title, i.subject, i.group].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );

  if (filter === '跨会重点')
    visible.sort(
      (a, b) =>
        Number(b.focus === 'change') - Number(a.focus === 'change') || (b.meetings ?? 0) - (a.meetings ?? 0),
    );
  const included = items.filter((i) => selected.includes(i.id));
  return (
    <fieldset disabled={busy}>
      <legend>选择视角或故事线 · {selected.length} / 40</legend>
      <div className="kb-plan-head">
        <select aria-label="来源分类" value={filter} onChange={(e) => show(e.target.value)}>
          {['全部', '跨会重点', '自由视角', '已有索引', '发现线', '已选'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <input
          type="search"
          aria-label="搜索规划来源"
          placeholder="搜索标题、主体或目录"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button disabled={!selected.length} onClick={() => change([])}>
          清空选择
        </button>
      </div>
      {included.length > 0 && <small>已选 · {included.map((i) => i.title).join('、')}</small>}
      <div className="kb-plan-sources">
        {visible.slice(0, limit).map((i) => (
          <label key={i.id}>
            <input
              type="checkbox"
              aria-label={'选择' + i.title}
              checked={selected.includes(i.id)}
              disabled={selected.length >= 40 && !selected.includes(i.id)}
              onChange={(e) =>
                change(e.target.checked ? [...selected, i.id] : selected.filter((v) => v !== i.id))
              }
            />
            <span>
              {i.title}
              <small>
                {[category(i), focusName(i), i.meetings && i.meetings + ' 场', i.subject, i.group, i.last]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {i.sharedWith?.[0] && (
                <small>
                  与「{items[i.sharedWith[0].id - 1]?.title}」共用 {i.sharedWith[0].count} 条
                </small>
              )}
            </span>
            <small>{i.count} 条</small>
          </label>
        ))}
        {visible.length > limit && (
          <button onClick={() => display((n) => n + 60)}>
            显示更多 · {limit}/{visible.length}
          </button>
        )}
        {!visible.length && <p>没有符合条件的来源</p>}
      </div>
    </fieldset>
  );
}
