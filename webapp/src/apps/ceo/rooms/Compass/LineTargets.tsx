import { useEffect, useState } from 'react';

export interface AuditLine {
  id: string; name: string; kind: string; meetings: number; share: number; minutes?: number; timedMeetings?: number;
}
interface Plan { revision: string | null; targets: Record<string, number> }
interface Props {
  lines: Array<{ id: string; name: string }>;
  audit: { lines: AuditLine[]; generatedAt: string; windowWeeks: number } | null;
}
export function LineTargets({ lines, audit }: Props) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setMessage('');
    fetch('/api/v1/ceo/compass/line-targets', { signal: controller.signal }).then(async r => {
      const p = await r.json();
      if (!r.ok) throw Error(p.error || '目标读取失败，请重试。');
      if (!controller.signal.aborted) { setPlan(p); setEdits({}); setConflict(false); }
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [attempt]);

  const samples = new Map(audit?.lines.map(l => [l.id, l]));
  const measured = lines.flatMap(l => samples.get(l.id) ?? []);
  const meetings = measured.reduce((sum, l) => sum + l.meetings, 0);
  const timed = measured.reduce((sum, l) => sum + (l.timedMeetings ?? 0), 0);
  const useMinutes = meetings > 0 && timed === meetings;
  const denominator = useMinutes ? measured.reduce((sum, l) => sum + (l.minutes ?? 0), 0) : meetings;
  const rows = lines.map(line => {
    const sample = samples.get(line.id);
    const actual = sample && denominator > 0 ? (useMinutes ? sample.minutes ?? 0 : sample.meetings) * 100 / denominator : null;
    const value = edits[line.id] ?? String(plan?.targets[line.id] ?? '');
    return { ...line, sample, actual, value };
  }).sort((a, b) => (b.actual ?? -1) - (a.actual ?? -1) || a.name.localeCompare(b.name, 'zh'));
  const targets = Object.fromEntries(rows.filter(l => l.value !== '').map(l => [l.id, Number(l.value)]));
  const total = Object.values(targets).reduce((sum, n) => sum + n, 0);
  const valid = total <= 100 && Object.values(targets).every(n => Number.isInteger(n) && n >= 0 && n <= 100);
  const dirty = rows.some(l => l.value !== String(plan?.targets[l.id] ?? ''));
  async function save() {
    if (!plan || !valid || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const r = await fetch('/api/v1/ceo/compass/line-targets', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: plan.revision, targets }),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) { setConflict(r.status === 409); throw Error(data.error || '保存失败，请重试。'); }
      setPlan(data.plan); setEdits({}); setMessage('目标已保存');
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败，请重试。'); }
    finally { setBusy(false); }
  }
  return <section id="line-targets" className="compass-section">
    <h3>主线精力分配</h3>
    <p className="compass-caption">把主线之间可分配的精力看作 100%。留空表示尚未设定，差额为实际占比减去目标。</p>
    {audit && <p className="compass-caption">{new Date(audit.generatedAt).toLocaleDateString('zh-CN')} 对账 · 近 {audit.windowWeeks} 周归入当前主线的 {meetings} 场会议
      {meetings > 0 && (useMinutes ? ' · 按会议时长计算' : ' · 时长记录不全，按会议场次估算')}。</p>}
    {rows.length > 0 ? <>
      <div className="budget-table">
        <div className="budget-row budget-head" aria-hidden="true"><span>战略主线</span><span>目标</span><span>实际</span><span>差额</span></div>
        {rows.map(l => {
          const difference = l.actual != null && l.value !== '' ? Math.round((l.actual - Number(l.value)) * 10) / 10 : null;
          return <div className="budget-row" key={l.id}>
            <strong>{l.name}</strong>
            <label><span className="budget-mobile">目标 </span><input aria-label={l.name + '的目标占比'} type="number" min="0" max="100" step="1"
              value={l.value} placeholder="—" disabled={!plan || busy || conflict} onChange={e => {
                setEdits(prev => ({ ...prev, [l.id]: e.target.value })); setMessage('');
              }} /> %</label>
            <span><span className="budget-mobile">实际 </span>{l.actual == null ? (l.sample ? '暂无样本' : '待对账') : Number(l.actual.toFixed(1)) + '%'}</span>
            <span className={difference != null && difference < 0 ? 'budget-below' : ''}>{difference == null ? '—' : difference === 0 ? '相符' : (difference > 0 ? '高 ' : '低 ') + Math.abs(difference) + ' 个百分点'}</span>
          </div>;
        })}
      </div>
      <div className="budget-save"><strong>已分配 {total}%</strong>
        <span>{valid ? '剩余 ' + (100 - total) + '%' : '请输入 0–100 的整数，合计最多 100%。'}</span>
        <button type="button" disabled={!dirty || !plan || !valid || busy || conflict} onClick={save}>{busy ? '保存中…' : '保存分配'}</button>
        {message && <span role="status">{message}</span>}
      </div>
    </> : <p>添加第一条主线后，即可设置目标。</p>}
    {error && <p role="alert">{error} {(!plan || conflict) && <button onClick={() => setAttempt(n => n + 1)}>重新读取目标</button>}</p>}
  </section>;
}
