import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ceoApi } from '../../_apiAdapters';
import { EnqueueRunButton } from '../../shared/EnqueueRunButton';

interface Echo {
  id: string; line_id: string; hypothesis_text: string; fact_text: string | null;
  fate: 'confirm' | 'refute' | 'pending'; source_meeting_id?: string | null;
}
interface Line { id: string; name: string; kind: string; status: string; alignment_score?: number | null }
const fateLabel = { confirm: '已印证', refute: '已反驳', pending: '待验证' };
const kindLabel: Record<string, string> = { main: '主线', branch: '支线', drift: '漂移' };

export function StrategicEchoSankey({ revision = 0, scopeIds = [] }: { revision?: number; scopeIds?: string[] }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [byLine, setByLine] = useState<Map<string, Echo[]>>(new Map());
  const [fate, setFate] = useState<Echo['fate'] | null>(null);
  const [selection, setSelection] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [pickedId, setPickedId] = useState('');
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
      setSelection(previous => visible.some(l => l.id === previous) ? previous : '');
      setFate(null); setPageIndex(0); setPickedId('');
      setStatus('ready');
    }
    load().catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [attempt, revision, scopeKey]);

  const refresh = useCallback(() => setAttempt(n => n + 1), []);
  const changeView = () => { setPageIndex(0); setPickedId(''); };
  if (status === 'loading') return <p role="status">正在读取战略回响…</p>;
  if (status === 'error') return <p role="alert">战略回响读取失败。 <button onClick={refresh}>重新读取</button></p>;

  const counts = { confirm: 0, refute: 0, pending: 0 };
  const groups = lines.filter(l => !selection || l.id === selection).map(line => {
    const all = byLine.get(line.id) ?? [];
    for (const echo of all) counts[echo.fate]++;
    return { line, echoes: fate ? all.filter(e => e.fate === fate) : all };
  });
  // Draw a pair from each direction in turn, so the overview shows real branches.
  const ordered: Array<{ line: Line; echo: Echo }> = [];
  const largest = Math.max(0, ...groups.map(g => g.echoes.length));
  for (let offset = 0; offset < largest; offset += 2) {
    for (const { line, echoes } of groups) {
      for (const echo of echoes.slice(offset, offset + 2)) ordered.push({ line, echo });
    }
  }
  const pages = Math.max(1, Math.ceil(ordered.length / 8));
  const page = Math.min(pageIndex, pages - 1);
  const pageRows = ordered.slice(page * 8, (page + 1) * 8);
  const rows = Array.from(new Set(pageRows.map(row => row.line.id))).flatMap(id => pageRows.filter(row => row.line.id === id));
  const sources = new Map<string, { line: Line; indices: number[] }>();
  rows.forEach(({ line }, i) => {
    if (!sources.has(line.id)) sources.set(line.id, { line, indices: [] });
    sources.get(line.id)!.indices.push(i);
  });
  const picked = rows.find(row => row.echo.id === pickedId) ?? rows[0];
  const chartHeight = 52 + rows.length * 80;
  const rowY = (i: number) => 80 + i * 80;
  const sourceY = (indices: number[]) => (rowY(indices[0]) + rowY(indices[indices.length - 1])) / 2;

  return <div className="compass-echo">
    <div className="echo-toolbar">
      <label>查看战略线<select value={selection} onChange={e => { setSelection(e.target.value); setFate(null); changeView(); }}>
        <option value="">全部战略线</option>
        {lines.map(l => <option key={l.id} value={l.id}>{kindLabel[l.kind]} · {l.name}（{byLine.get(l.id)?.length ?? 0}）{l.status === 'retired' ? ' · 已归档' : ''}</option>)}
      </select></label>
      <EnqueueRunButton axis="compass-echo" label="生成战略回响" productName="战略回响" tone="#3E6E8C"
        metadata={{ source: 'compass-block-5' }} onCompleted={refresh} />
    </div>
    <div className="sankey-legend" aria-label="按回响结果筛选">
      {(['confirm', 'refute', 'pending'] as const).map(key => <button key={key} className={key} disabled={!counts[key]} aria-pressed={fate === key}
        onClick={() => { setFate(fate === key ? null : key); changeView(); }}><i aria-hidden="true" />{fateLabel[key]} {counts[key]}</button>)}
      {pages > 1 && <span className="chart-pager"><button disabled={page === 0} onClick={() => { setPageIndex(page - 1); setPickedId(''); }}>上一页</button>
        第 {page + 1} / {pages} 页<button disabled={page === pages - 1} onClick={() => { setPageIndex(page + 1); setPickedId(''); }}>下一页</button></span>}
    </div>
    {rows.length > 0 ? <>
      <p className="sankey-mobile-hint">左右滑动可查看三列，点选节点可读全文。</p>
      <div className="sankey-viewport" tabIndex={0} role="region" aria-label="战略回响桑基图">
        <svg viewBox={`0 0 1040 ${chartHeight}`} className="sankey-chart" role="group" aria-label="战略线流向假设及观察事实">
          {[{ x: 128, text: '北极星方向' }, { x: 520, text: '衍生战略假设' }, { x: 910, text: '已观察的事实' }].map(h =>
            <text key={h.x} x={h.x} y="27" textAnchor="middle" className="sankey-heading">{h.text}</text>)}
          {[318, 720].map(x => <line key={x} x1={x} x2={x} y1="40" y2={chartHeight - 12} stroke="#d5cec2" strokeDasharray="2 5" />)}
          {rows.map(({ line, echo }, i) => {
            const indices = sources.get(line.id)!.indices;
            const startY = sourceY(indices) + ((indices.indexOf(i) + .5) / indices.length - .5) * 38;
            return <g key={echo.id} className={'sankey-ribbons ' + echo.fate + (echo.id === picked?.echo.id ? ' picked' : '')}
              onClick={() => setPickedId(echo.id)}>
              <title>{line.name} → {echo.hypothesis_text} · {fateLabel[echo.fate]}</title>
              <path d={curveBand(238, startY, 385, rowY(i), 12)} />
              {echo.fact_text?.trim() && <path d={curveBand(655, rowY(i), 785, rowY(i), 12)} />}
            </g>;
          })}
          {Array.from(sources.values(), ({ line, indices }) => <ChartNode key={line.id}
            x={18} y={sourceY(indices) - 31} width={220} tone={line.kind} text={line.name}
            meta={kindLabel[line.kind] + (line.alignment_score == null ? '' : ' · 对齐 ' + Math.round(line.alignment_score * 100) + ' 分')}
            selected={line.id === picked?.line.id} onPick={() => setPickedId(rows[indices[0]].echo.id)} />)}
          {rows.map(({ echo }, i) => <g key={echo.id}>
            <ChartNode x={385} y={rowY(i) - 31} width={270} text={echo.hypothesis_text} meta={fateLabel[echo.fate]}
              tone={echo.fate} selected={echo.id === picked?.echo.id} onPick={() => setPickedId(echo.id)} />
            <ChartNode x={785} y={rowY(i) - 31} width={250} text={echo.fact_text?.trim() || '尚未记录对应事实'} meta={fateLabel[echo.fate]}
              tone={echo.fate} selected={echo.id === picked?.echo.id} onPick={() => setPickedId(echo.id)} />
          </g>)}
        </svg>
      </div>
      {picked && <div className="sankey-detail" aria-live="polite">
        <strong>{picked.line.name} · {fateLabel[picked.echo.fate]}</strong>
        <p><b>假设</b>{picked.echo.hypothesis_text}</p><p><b>事实</b>{picked.echo.fact_text?.trim() || '尚未记录对应事实'}</p>
        {picked.echo.source_meeting_id && <Link to={'/meeting/' + picked.echo.source_meeting_id + '/a'}>查看来源会议</Link>}
      </div>}
    </> : <p>{lines.length ? '当前范围暂无对应的战略回响。' : '当前范围还没有战略线。'}</p>}
  </div>;
}

function ChartNode({ x, y, width, tone, text, meta, onPick, selected }: {
  x: number; y: number; width: number; tone: string; text: string; meta: string; onPick: () => void; selected?: boolean;
}) {
  return <foreignObject x={x} y={y} width={width} height={62}>
    <button type="button" className={'sankey-node ' + tone} onClick={onPick} aria-pressed={selected} title={text}>
      <span>{text}</span><small>{meta}</small>
    </button>
  </foreignObject>;
}

// A closed Bézier band, with horizontal tangents where it meets each node.
function curveBand(x1: number, y1: number, x2: number, y2: number, thickness: number) {
  const a = x1 + .45 * (x2 - x1);
  const b = x1 + .55 * (x2 - x1);
  const half = thickness / 2;
  return `M ${x1} ${y1 - half} C ${a} ${y1 - half}, ${b} ${y2 - half}, ${x2} ${y2 - half}
    v ${thickness} C ${b} ${y2 + half}, ${a} ${y1 + half}, ${x1} ${y1 + half} Z`;
}
