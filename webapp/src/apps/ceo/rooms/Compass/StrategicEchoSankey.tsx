import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ceoApi } from '../../_apiAdapters';
import { EnqueueRunButton } from '../../shared/EnqueueRunButton';

interface Echo {
  id: string; line_id: string; hypothesis_text: string; fact_text: string | null;
  fate: 'confirm' | 'refute' | 'pending'; source_meeting_id?: string | null;
}
interface Line { id: string; name: string; kind: string; status: string }
const fateLabel = { confirm: '已印证', refute: '已反驳', pending: '待验证' };
const kindLabel: Record<string, string> = { main: '主线', branch: '支线', drift: '漂移' };

export function StrategicEchoSankey({ revision = 0, scopeIds = [] }: { revision?: number; scopeIds?: string[] }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [byLine, setByLine] = useState<Map<string, Echo[]>>(new Map());
  const [fate, setFate] = useState<Echo['fate'] | null>(null);
  const [selection, setSelection] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const scopeKey = scopeIds.join(',');
  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    async function load() {
      const { items } = await ceoApi.compass.lines();
      const scopes = new Set(scopeKey.split(',').filter(Boolean));
      const visible = items.filter(line => !scopes.size || (line.scope_id && scopes.has(line.scope_id)));
      const groups = new Map<string, Echo[]>();
      for (let i = 0; i < visible.length; i += 100) {
        const ids = visible.slice(i, i + 100).map(l => l.id).join(',');
        const res = await fetch('/api/v1/ceo/compass/echos?lineIds=' + encodeURIComponent(ids), { signal: controller.signal });
        if (!res.ok) throw Error();
        const data = await res.json() as { items: Echo[] };
        for (const echo of data.items) {
          if (!groups.has(echo.line_id)) groups.set(echo.line_id, []);
          groups.get(echo.line_id)!.push(echo);
        }
      }
      if (controller.signal.aborted) return;
      visible.sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active')
        || (groups.get(b.id)?.length ?? 0) - (groups.get(a.id)?.length ?? 0) || a.name.localeCompare(b.name, 'zh'));
      setLines(visible);
      setByLine(groups);
      setSelection(previous => visible.some(l => l.id === previous) ? previous : (visible.find(l => groups.has(l.id)) ?? visible[0])?.id ?? '');
      setFate(null);
      setStatus('ready');
    }
    load().catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [attempt, revision, scopeKey]);

  const line = lines.find(l => l.id === selection);
  const echoes = byLine.get(selection) ?? [];
  const counts = { confirm: 0, refute: 0, pending: 0 };
  for (const echo of echoes) counts[echo.fate]++;
  const filtered = fate ? echoes.filter(e => e.fate === fate) : echoes;
  let start = 30;
  const refresh = useCallback(() => setAttempt(n => n + 1), []);
  if (status === 'loading') return <p role="status">正在读取战略回响…</p>;
  if (status === 'error') return <p role="alert">战略回响读取失败。 <button onClick={refresh}>重新读取</button></p>;
  return <div className="compass-echo">
    <div className="echo-toolbar">
      {lines.length > 0 && <label>查看战略线
        <select value={selection} onChange={e => { setSelection(e.target.value); setFate(null); }}>
          {lines.map(l => <option key={l.id} value={l.id}>{kindLabel[l.kind]} · {l.name}（{byLine.get(l.id)?.length ?? 0}）{l.status === 'retired' ? ' · 已归档' : ''}</option>)}
        </select>
      </label>}
      <EnqueueRunButton axis="compass-echo" label="生成战略回响" productName="战略回响" tone="#3E6E8C"
        metadata={{ source: 'compass-block-5' }} onCompleted={refresh} />
    </div>
    {line && <div className="echo-distribution">
      <div className="echo-source"><strong>{line.name}</strong><small>{echoes.length} 条假设</small></div>
      {echoes.length > 0 && <>
        <svg viewBox="0 0 180 90" preserveAspectRatio="none" aria-hidden="true">
          {(['confirm', 'refute', 'pending'] as const).map((key, i) => {
            const width = 30 * counts[key] / echoes.length;
            const from = start; start += width;
            const to = 15 + i * 30 - width / 2;
            return counts[key] > 0 && <path key={key} className={'echo-band ' + key} opacity={fate && fate !== key ? .18 : .85}
              d={`M0 ${from} C80 ${from} 100 ${to} 180 ${to} v${width} C100 ${to + width} 80 ${from + width} 0 ${from + width} Z`} />;
          })}
        </svg>
        <div className="echo-outcomes">{(['confirm', 'refute', 'pending'] as const).map(key =>
          <button key={key} type="button" disabled={!counts[key]} aria-pressed={fate === key}
            onClick={() => setFate(fate === key ? null : key)}>{fateLabel[key]} · {counts[key]} 条</button>)}</div>
      </>}
    </div>}
    {echoes.length > 0 ? <ol className="echo-flows">
      {filtered.map(e => <li key={e.id} className={'echo-flow ' + e.fate}>
        <div className="echo-node"><small>战略假设</small><p>{e.hypothesis_text}</p></div>
        <span className="echo-connector" aria-hidden="true">→</span>
        <div className="echo-node"><small>观察事实 · {fateLabel[e.fate]}</small><p>{e.fact_text?.trim() || '尚未记录对应事实'}</p>
          {e.source_meeting_id && <Link to={'/meeting/' + e.source_meeting_id + '/a'}>查看来源会议</Link>}
        </div>
      </li>)}
    </ol> : <p>{line ? '这条战略线暂时没有回响。' : '当前范围还没有战略线。'}</p>}
  </div>;
}
