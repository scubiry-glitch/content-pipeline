import { useState } from 'react';
import { COMPASS_NODES } from './_compassFixtures';

type Kind = 'main' | 'branch' | 'drift';
interface Star { id?: string; name: string; kind: Kind; alignment_score?: number | null }
const kinds = ['main', 'branch', 'drift'] as const;
const labels = { main: '主线', branch: '支线', drift: '漂移' };
const perSector = 18;
const starKey = (s: Star) => s.id ?? s.kind + ':' + s.name;

// Leave a clear lane around the needle. More populated sectors use up to three concentric arcs.
function position(kind: Kind, index: number, count: number) {
  const side = kind === 'branch';
  const axis = side ? (index % 2 === 0 ? 180 : 0) : kind === 'main' ? -90 : 90;
  const n = side ? Math.ceil((count - index % 2) / 2) : count;
  const i = side ? Math.floor(index / 2) : index;
  let radius = 146;
  let slot = i;
  let slots = n;
  if (n > 5) {
    const capacity = side ? [3, 5, 1] : [4, 6, 8];
    const ring = i < capacity[0] ? 0 : i < capacity[0] + capacity[1] ? 1 : 2;
    const start = [0, capacity[0], capacity[0] + capacity[1]][ring];
    radius = [91, 149, 202][ring];
    slot -= start;
    slots = Math.min(n - start, capacity[ring]);
  }
  const spread = side ? 54 : 82;
  const angle = (axis + (slots === 1 ? 0 : (slot / (slots - 1) - .5) * spread)) * Math.PI / 180;
  return { x: 300 + radius * Math.cos(angle), y: 250 + radius * Math.sin(angle), angle: angle * 180 / Math.PI + 90 };
}

export function Astrolabe({ nodes = COMPASS_NODES }: { nodes?: Star[] }) {
  const [picked, setPicked] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const sectors = kinds.map(kind => ({ kind, stars: nodes.filter(n => n.kind === kind) }));
  const pages = Math.max(1, ...sectors.map(s => Math.ceil(s.stars.length / perSector)));
  const page = Math.min(pageIndex, pages - 1);
  const stars = sectors.flatMap(({ kind, stars: all }) => {
    const slice = all.slice(page * perSector, (page + 1) * perSector);
    return slice.map((star, i) => ({ ...star, ...position(kind, i, slice.length), key: starKey(star) }));
  });
  const sparse = sectors.every(s => s.stars.length <= 2);
  const current = stars.find(s => s.key === picked);
  // Use the open corners for a named landmark in each sector of a dense dial.
  const callouts = [
    { kind: 'main', x: 12, y: 40, endX: 140, endY: 74 },
    { kind: 'branch', x: 8, y: 350, endX: 132, endY: 348 },
    { kind: 'drift', x: 462, y: 405, endX: 460, endY: 415 },
  ] as const;
  return <div className="astro-layout">
    <div className="astro-dial">
      <svg viewBox="0 0 600 500" role="group" aria-label="战略星盘，北方为主线，东西为支线，南方为漂移">
        {[60, 140, 220].map(r => <circle key={r} cx="300" cy="250" r={r} fill="none" stroke="#3E6E8C" opacity=".27" strokeDasharray="2 4" />)}
        <g stroke="#3E6E8C" opacity=".13">
          <path d="M300 50V450 M100 250H500 M158 108L442 392 M442 108L158 392" />
        </g>
        <g className="astro-directions" textAnchor="middle">
          <text x="300" y="24">N · 主线</text><text x="567" y="254">E</text>
          <text x="300" y="482">S · 漂移</text><text x="32" y="254">W</text>
        </g>
        {!sparse && callouts.map(({ kind, x, y, endX, endY }) => {
          const distance = (s: { x: number; y: number }) => Math.hypot(s.x - endX, s.y - endY);
          const nearest = stars.filter(s => s.kind === kind).sort((a, b) => distance(a) - distance(b))[0];
          if (!nearest) return null;
          return <g key={kind} className={'astro-callout ' + kind} onClick={() => setPicked(nearest.key)} aria-hidden="true">
            <title>{nearest.name}</title>
            <line x1={nearest.x} y1={nearest.y} x2={endX} y2={endY} stroke="var(--star-ink)" opacity=".5" />
            <foreignObject x={x} y={y} width="127" height="48"><div className="astro-label">{nearest.name}</div></foreignObject>
          </g>;
        })}
        <circle cx="300" cy="250" r="32" fill="#fff" stroke="#3E6E8C" strokeWidth="1.8" />
        <g className={'astro-needle' + (current ? ' pointed' : '')} style={current ? { transform: 'rotate(' + current.angle + 'deg)' } : undefined}>
          <path d="M300 245V170" fill="none" stroke="#3E6E8C" strokeWidth="2.5" strokeLinecap="round" />
        </g>
        <circle cx="300" cy="250" r="4" fill="#3E6E8C" />
        <text x="300" y="241" textAnchor="middle" fill="#526875" fontFamily="var(--mono)" fontSize="8" letterSpacing="2">YOU</text>
        <text x="300" y="267" textAnchor="middle" fill="#3E6E8C" fontFamily="var(--serif)" fontStyle="italic" fontSize="13">CEO</text>
        {stars.map((s, i) => {
          const radius = sparse ? (s.kind === 'main' ? 22 : 18) : 14;
          const number = String(i + 1).padStart(2, '0');
          return <g key={s.key} className={'astro-star ' + s.kind} transform={`translate(${s.x} ${s.y})`}
            onClick={() => setPicked(s.key)} aria-hidden="true">
            <title>{labels[s.kind]} · {s.name}</title>
            {current?.key === s.key && <circle className="astro-halo" r={radius + 4} />}
            <circle className="astro-marker" r={radius} />
            <text textAnchor="middle" y="4" className="astro-marker-text">{number}</text>
            {sparse && <foreignObject x="-80" y={radius + 3} width="160" height="46">
              <div className="astro-label">{s.name}</div>
            </foreignObject>}
          </g>;
        })}
      </svg>
    </div>
    <div className="astro-key">
      {sectors.map(({ kind, stars: all }) => <section key={kind} aria-label={labels[kind]}>
        <h3 className={'astro-key-head ' + kind}>{labels[kind]} <small>{all.length} 条</small></h3>
        {stars.map((s, i) => s.kind === kind && <button key={s.key} type="button" aria-pressed={s.key === picked} onClick={() => setPicked(s.key)}>
          <span className={'astro-key-number ' + kind}>{String(i + 1).padStart(2, '0')}</span><span>{s.name}</span>
          {s.alignment_score != null && <small>对齐 {Math.round(s.alignment_score * 100)} 分</small>}
        </button>)}
      </section>)}
    </div>
    <div className="astro-caption">
      <span aria-live="polite">{current ? labels[current.kind] + ' · ' + current.name : '选择星点或名称，可查看对应战略线。'}</span>
      {pages > 1 && <span className="chart-pager">
        <button disabled={page === 0} onClick={() => { setPageIndex(page - 1); setPicked(''); }}>上一页</button>
        {page + 1} / {pages}
        <button disabled={page === pages - 1} onClick={() => { setPageIndex(page + 1); setPicked(''); }}>下一页</button>
      </span>}
    </div>
  </div>;
}
