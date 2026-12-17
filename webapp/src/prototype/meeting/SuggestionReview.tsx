import { useCallback, useState } from 'react';
import { meetingNotesApi, type ScopeSuggestion, type SuggestionChoice } from '../../api/meetingNotes';
import { Pending, useRead } from '../../apps/knowledge/useKnowledgeRead';

import { ReviewSummary } from './ReviewSummary';
import { Icon } from './_atoms';

export function ReplaceGroup({ row, onCancel, onSave, busy }: {
  row: Pick<ScopeSuggestion,'kind'|'scopeId'>; onCancel: () => void; onSave: (scopeId: string, name: string) => void; busy: boolean;
}) {
  const [target, setTarget] = useState('');
  const result = useRead(useCallback((signal: AbortSignal) => meetingNotesApi.replacementScopes(row.kind, signal), [row.kind]));
  const options = result?.data?.items.filter(scope => scope.id !== row.scopeId);
  const chosen = options?.find(scope => scope.id === target);
  return (
    <div className="review-replacement">
      {options ? <label className="review-target">
        {row.kind === 'project' ? '改为项目' : '改为相关方'}
        <select autoFocus value={target} disabled={busy || !options.length} onChange={e => setTarget(e.target.value)}>
          <option value="">{options.length ? '请选择分组' : '暂无其他可用分组'}</option>
          {options.map(scope => <option value={scope.id} key={scope.id}>{scope.parentName && scope.parentName + ' / '}{scope.name}</option>)}
        </select>
      </label> : <Pending error={result?.error} />}
      <div className="review-actions">
        <button className="review-button primary" disabled={busy || !chosen} onClick={() => chosen && onSave(chosen.id, chosen.name)}>{row.scopeId?'确认更换并绑定':'确认绑定'}</button>
        <button className="review-button quiet" disabled={busy} onClick={onCancel}>取消</button>
      </div>
    </div>
  );
}

export function SuggestionReview({ onChange }: { onChange: () => void }) {
  const [offset, page] = useState(0);
  const [revision, refresh] = useState(0);
  const [selected, select] = useState<Map<string, SuggestionChoice>>(new Map());
  const [editing, edit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, report] = useState('');
  const result = useRead(
    useCallback(
      (signal: AbortSignal) =>
        meetingNotesApi.pendingSuggestions(offset, signal),
      [offset, revision],
    ),
  );
  const rows = result?.data?.items ?? [];
  const groups = new Map<string, ScopeSuggestion[]>();
  for (const row of rows) {
    const group = groups.get(row.meetingId);
    if (group) group.push(row);
    else groups.set(row.meetingId, [row]);
  }
  const total = result?.data?.suggestions;
  const more = total === undefined ? rows.length === 25 : offset + rows.length < total;
  const pageNumber = Math.floor(offset / 25) + 1;
  const pageFullySelected = rows.length > 0 && rows.every(row => selected.has(row.id));
  const pagePartlySelected = !pageFullySelected && rows.some(row => selected.has(row.id));
  const projects = [...selected.values()].filter(row => row.kind === 'project');
  const conflict = new Set(projects.map(row => row.meetingId)).size < projects.length;

  function changePage(next: number) {
    edit(null);
    page(next);
  }
  function toggle(choices: SuggestionChoice[], checked: boolean) {
    select(prev => {
      const next = new Map(prev);
      for (const item of choices) {
        if (checked) next.set(item.id, item);
        else next.delete(item.id);
      }
      return next;
    });
  }
  async function selectAll() {
    setBusy(true);
    try {
      const { items } = await meetingNotesApi.pendingSuggestionSelection();
      select(new Map(items.map(row => [row.id, row])));
      report('');
    } catch (error) { report(String(error)); }
    finally { setBusy(false); }
  }
  function keepFirstProjects() {
    const first = new Map<string, SuggestionChoice>();
    for (const row of projects) {
      const previous = first.get(row.meetingId);
      if (!previous || row.rank < previous.rank) first.set(row.meetingId, row);
    }
    toggle(projects.filter(row => first.get(row.meetingId)?.id !== row.id), false);
  }

  async function decide(action: 'accept' | 'reject') {
    setBusy(true);
    const ids = [...selected.keys()];
    let processed = 0, skipped = 0, finished = 0;
    try {
      for (let start = 0; start < ids.length; start += 50) {
        const batch = ids.slice(start, start + 50);
        report(`正在处理 ${start + 1}–${start + batch.length} / ${ids.length} 条`);
        const result = await meetingNotesApi.decideSuggestionBatch(batch, action);
        processed += result.processed;
        skipped += result.skipped;
        finished += batch.length;
      }
      report(`已${action === 'accept' ? '采纳' : '驳回'} ${processed} 条` +
        (skipped ? `，${skipped} 条因状态变化已跳过` : ''));
    } catch (error) {
      report(`已完成 ${finished} 条审核请求，其余选择已保留。请刷新核对或重试。 ${error}`);
    } finally {
      const remaining = new Map(selected);
      for (const id of ids.slice(0, finished)) remaining.delete(id);
      select(remaining);
      page(0);
      refresh(n => n + 1);
      setBusy(false);
      onChange();
    }
  }
  async function replace(row: ScopeSuggestion, target: string, name: string) {
    setBusy(true);
    try {
      await meetingNotesApi.replaceSuggestion(row.id, target);
      toggle([...selected.values()].filter(item => item.id === row.id || (item.meetingId === row.meetingId &&
        (item.scopeId === target || (row.kind === 'project' && item.kind === 'project')))), false);
      report(`已将「${row.meetingTitle || row.meetingId}」绑定到「${name}」`);
      edit(null);
      refresh(n => n + 1);
      onChange();
    } catch (error) { report(String(error)); }
    finally { setBusy(false); }
  }
  // 手动重算整个工作区的建议（来源记 manual，不动人工决定过的）；重算后旧选择可能失效，清空并回首页
  async function recompute() {
    setBusy(true);
    try {
      const r = await meetingNotesApi.refreshScopeSuggestions();
      report(`已重新计算 ${r.meetings} 场会议，${r.suggested} 场得到建议`);
      edit(null); select(new Map()); page(0); refresh(n => n + 1); onChange();
    } catch (error) { report(String(error)); }
    finally { setBusy(false); }
  }
  return (
    <details className="review-section">
      <ReviewSummary title="待确认分组建议" icon="layers" count={result?.data && <>
        {total !== undefined && <><strong>{total.toLocaleString('zh-CN')}</strong> 条建议<span className="review-separator">·</span></>}
        {result.data.meetings.toLocaleString('zh-CN')} 场会议
      </>} />
      <div className="review-body">
        <div className="review-toolbar">
          <label className="review-select-page">
            <input type="checkbox" checked={pageFullySelected} disabled={busy || !rows.length || !!editing}
              ref={el => { if (el) el.indeterminate = pagePartlySelected; }}
              onChange={e => toggle(rows, e.target.checked)} />全选本页
          </label>
          <span className="review-selection">已选 <strong>{selected.size}</strong> 条</span>
          <button className="review-button primary" disabled={busy || !selected.size || !!editing || conflict} onClick={() => decide('accept')}>
            <Icon name="check" size={14} />采纳所选
          </button>
          <button className="review-button" disabled={busy || !selected.size || !!editing} onClick={() => decide('reject')}>驳回所选</button>
          <button className="review-button quiet" disabled={busy || !!editing} onClick={recompute}>重新计算建议</button>
          <button className="review-button quiet refresh" disabled={busy} onClick={() => {
            edit(null); refresh(n => n + 1);
          }}>刷新</button>
        </div>
        {(selected.size > 0 || pageFullySelected) && <div className="review-selection-tools">
          {pageFullySelected && total !== undefined && total > selected.size && <button className="review-button quiet"
            disabled={busy || !!editing} onClick={selectAll}>选择全部 {total.toLocaleString('zh-CN')} 条待审建议</button>}
          <button className="review-button quiet" disabled={busy} onClick={() => select(new Map())}>清空选择</button>
        </div>}
        {conflict && <div className="review-feedback" role="alert">同一场会议只能采纳一个项目。
          <button className="review-button quiet" disabled={busy || !!editing} onClick={keepFirstProjects}>每场仅勾选排名最高的所选项目</button>
        </div>}
        {message && <p className="review-feedback" role="status">{message}</p>}
        {!result?.data ? <Pending error={result?.error} /> : rows.length === 0 ? (
          <p className="review-empty">{offset ? '本页没有待审建议' : '目前没有待确认的分组建议'}</p>
        ) : (
          <div key={offset} className="review-list" role="region" aria-label="本页待审建议" tabIndex={0}>
            {Array.from(groups, ([meetingId, suggestions]) => (
              <article className="review-meeting" key={meetingId}>
                <header className="review-meeting-head">
                  <h3>{suggestions[0].meetingTitle || meetingId}</h3>
                  {suggestions[0].meetingDate && <time>{suggestions[0].meetingDate.slice(0, 10)}</time>}
                </header>
                {suggestions.map(row => (
                  <div className="review-option-row" key={row.id}>
                  <label className="review-option">
                    <input type="checkbox" disabled={busy} checked={selected.has(row.id)}
                      onChange={e => toggle([row], e.target.checked)} />
                    <span className="review-option-copy">
                      <span className="review-option-title">
                        <span className={'review-kind ' + row.kind}>{row.kind === 'project' ? '项目' : '相关方'}</span>
                        <strong>{row.scopeName}</strong>
                      </span>
                      {row.reasons.length > 0 && <span className="review-reason">{row.reasons.map(r => r.text).join('；')}</span>}
                    </span>
                  </label>
                  <button className="review-button quiet review-edit" disabled={busy} aria-expanded={editing === row.id}
                    aria-label={`更换分组：${row.scopeName}`} onClick={() => { edit(editing === row.id ? null : row.id); report(''); }}>更换分组</button>
                  {editing === row.id && <ReplaceGroup row={row} busy={busy} onCancel={() => edit(null)}
                    onSave={(id, name) => replace(row, id, name)} />}
                  </div>
                ))}
              </article>
            ))}
          </div>
        )}
        {(offset > 0 || more) && <nav className="review-pagination" aria-label="分组建议分页">
          <span>第 {pageNumber} 页{total !== undefined && ` / 共 ${Math.max(1, Math.ceil(total / 25))} 页`}</span>
          <button className="review-button" disabled={busy || !offset} onClick={() => changePage(offset - 25)}>上一页</button>
          <button className="review-button" disabled={busy || !more} onClick={() => changePage(offset + 25)}>下一页</button>
        </nav>}
      </div>
    </details>
  );
}
