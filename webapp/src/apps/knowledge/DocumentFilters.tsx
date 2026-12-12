interface DocumentFiltersProps {
  q: string;
  membership: string;
  tier: string;
  pinned: string;
  fromDate: string;
  toDate: string;
  groupBy: string;
  filterCount: number;
  clearFilters: () => void;
  updateFilter: (key: string, value: string) => void;
  count?: { total: number; visible: number };
}

export function DocumentFilters({ q, membership, tier, pinned, fromDate, toDate, groupBy,
  filterCount, clearFilters, updateFilter, count }: DocumentFiltersProps) {
  return (
    <>
      <div className="kb-doc-filters">
        <input
          type="search"
          aria-label="搜索文档节点"
          placeholder="搜索文档标题…"
          value={q}
          onChange={(e) => {
            updateFilter('q', e.target.value);
          }}
        />
        <select
          aria-label="按故事线归属筛选"
          value={membership}
          onChange={(e) => {
            updateFilter('membership', e.target.value);
          }}
        >
          <option value="">全部归属</option>
          <option value="assigned">已有故事线</option>
          <option value="unassigned">待归属</option>
        </select>
        <details>
          <summary>更多筛选{filterCount > 0 && <span> · {filterCount}</span>}</summary>
          <div className="kb-doc-filters-extra">
            <select
              aria-label="按信号层级筛选"
              value={tier}
              onChange={(e) => {
                updateFilter('tier', e.target.value);
              }}
            >
              <option value="">全部信号</option>
              <option value="high">高信号</option>
              <option value="mid">中信号</option>
              <option value="low">低信号</option>
            </select>
            <select
              aria-label="按关键标记筛选"
              value={pinned}
              onChange={(e) => {
                updateFilter('pinned', e.target.value);
              }}
            >
              <option value="">全部标记</option>
              <option value="true">仅关键文档</option>
              <option value="false">仅普通文档</option>
            </select>
            <label>
              开始日期
              <input
                type="date"
                aria-label="开始日期"
                value={fromDate}
                max={toDate || undefined}
                onChange={(e) => {
                  updateFilter('fromDate', e.target.value);
                }}
              />
            </label>
            <label>
              结束日期
              <input
                type="date"
                aria-label="结束日期"
                value={toDate}
                min={fromDate || undefined}
                onChange={(e) => {
                  updateFilter('toDate', e.target.value);
                }}
              />
            </label>
            <select
              aria-label="本页分组方式"
              value={groupBy}
              onChange={(e) => updateFilter('groupBy', e.target.value)}
            >
              <option value="none">不分组（列表）</option>
              <option value="tier">按信号层级分组</option>
              <option value="line">按故事线分组</option>
              <option value="subject">按主体分组</option>
            </select>
          </div>
        </details>
        {(q || membership || filterCount > 0) && <button type="button" onClick={clearFilters}>清空筛选</button>}
        {count && <span className="kb-doc-count">共 {count.total} 份可见文档 · 本页 {count.visible} 份</span>}
      </div>
      {(fromDate || toDate) && (
        <p role="status" style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
          已按文档时间筛选：只显示所选范围内的文档，没有时间的文档不显示。
        </p>
      )}
    </>
  );
}
