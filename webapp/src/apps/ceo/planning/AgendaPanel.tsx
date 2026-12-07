import { useState, type FormEvent } from 'react';
import { ceoPlanningApi, type AgendaItem } from './planningApi';
import './agenda.css';

type Save = typeof ceoPlanningApi.saveItem;

function newGoalId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // 局域网 HTTP 仍提供 getRandomValues，可生成同样的 v4 UUID。
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function PlanActions({ sourceKey, basisVersion, saved, today, save }: {
  sourceKey: string; basisVersion: string; saved?: AgendaItem; today: string; save: Save;
}) {
  const [editing, setEditing] = useState(false);
  const [owner, setOwner] = useState(saved?.owner ?? '');
  const [reviewOn, setReviewOn] = useState(saved?.reviewOn ?? '');
  const [nextStep, setNextStep] = useState(saved?.nextStep ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(state: AgendaItem['state']) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await save(sourceKey, { state, basisVersion, revision: saved?.revision,
        ...(state === 'delegated' && { owner: owner.trim(), reviewOn, nextStep: nextStep.trim() }) });
      setEditing(false);
    } catch (err) { setError(err instanceof Error ? err.message : '保存失败，请重试'); }
    finally { setBusy(false); }
  }
  if (saved?.state === 'done') return null;
  return <div className="plan-actions">
    <div className="plan-controls">
      {(!saved || saved.state === 'delegated' || saved.basisVersion !== basisVersion) &&
        <button type="button" disabled={busy} onClick={() => void submit('planned')}>
          {saved?.state === 'planned' ? '确认继续推进' : saved ? '收回本周推进' : '纳入本周'}
        </button>}
      <button type="button" disabled={busy} aria-expanded={editing} onClick={() => setEditing(!editing)}>
        {editing ? '取消编辑' : saved?.state === 'delegated' ? '调整回看' : '交办并回看'}
      </button>
      {saved && <button type="button" disabled={busy} onClick={() => void submit('done')}>办结</button>}
    </div>
    {editing && <form className="plan-handoff" onSubmit={e => { e.preventDefault(); void submit('delegated'); }}>
      <label>负责人<input required maxLength={160} value={owner} onChange={e => setOwner(e.target.value)} /></label>
      <label>回看日<input type="date" required min={today} value={reviewOn} onChange={e => setReviewOn(e.target.value)} /></label>
      <label>约定的下一步<input maxLength={500} value={nextStep} onChange={e => setNextStep(e.target.value)} /></label>
      <button disabled={busy || !owner.trim() || !reviewOn} type="submit">保存交办</button>
    </form>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function AgendaPanel({ items, today, save }: { items: AgendaItem[]; today: string; save: Save }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState(newGoalId);
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await save('manual:' + key, { state: 'planned', title: title.trim() });
      setTitle('');
      setKey(newGoalId());
    } catch (err) { setError(err instanceof Error ? err.message : '保存失败，请重试'); }
    finally { setBusy(false); }
  }
  return <section className="planning-agenda">
    <h2>本周安排</h2>
    <form className="plan-controls" onSubmit={e => void add(e)}>
      <input aria-label="本周目标" placeholder="本周想推动什么结果？" maxLength={300} value={title} onChange={e => setTitle(e.target.value)} />
      <button type="submit" disabled={busy || !title.trim()}>添加目标</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {(['planned', 'delegated', 'done'] as const).map(state => {
      const group = items.filter(item => item.state === state);
      if (!group.length) return null;
      return <div className="plan-group" key={state}>
        <h3>{{ planned: '本周推进', delegated: '等负责人回报', done: '已办结' }[state]}（{group.length}）</h3>
        <ul>{group.map(item => <li key={item.sourceKey}>
          <strong>{item.title}</strong>
          {(item.owner || item.reviewOn) && <div>{[item.owner, item.reviewOn && (item.reviewOn + ' 回看')].filter(Boolean).join(' · ')}</div>}
          {item.nextStep && <div>{item.nextStep}</div>}
          <PlanActions key={item.revision} sourceKey={item.sourceKey} basisVersion={item.currentBasisVersion ?? item.basisVersion}
            today={today} saved={item} save={save} />
        </li>)}</ul>
      </div>;
    })}
  </section>;
}
