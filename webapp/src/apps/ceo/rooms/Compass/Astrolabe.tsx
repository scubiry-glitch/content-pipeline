import { useState } from 'react';
import { COMPASS_NODES } from './_compassFixtures';

type Kind = 'main' | 'branch' | 'drift';
interface Star { id?: string; name: string; kind: Kind; alignment_score?: number | null }

const groups = [
  { kind: 'main', label: '主线', radius: 26, color: '#37627d' },
  { kind: 'branch', label: '支线', radius: 44, color: '#886524' },
  { kind: 'drift', label: '漂移', radius: 62, color: '#994e40' },
] as const;

export function Astrolabe({ nodes = COMPASS_NODES }: { nodes?: Star[] }) {
  const [picked, setPicked] = useState<string>();
  const orbits = groups.map(g => ({ ...g, stars: nodes.filter(n => n.kind === g.kind) }));
  const current = nodes.find(n => (n.id ?? n.name) === picked) ?? nodes[0];
  return <>
    <div className="star-overview">
      <svg viewBox="0 0 144 144" aria-hidden="true">
        {orbits.map(({ kind, radius, color, stars }) => <g key={kind}>
          <circle cx="72" cy="72" r={radius} stroke={color} opacity=".3" fill="none" />
          {stars.map((n, i) => {
            const angle = 2 * Math.PI * i / stars.length - Math.PI / 2;
            const active = n === current;
            return <circle key={n.id ?? n.name} cx={72 + radius * Math.cos(angle)} cy={72 + radius * Math.sin(angle)}
              r={active ? 5 : Math.min(3.2, 2.5 * radius / stars.length)} fill={color}
              stroke={active ? '#142e40' : undefined} strokeWidth="1.8" onClick={() => setPicked(n.id ?? n.name)} />;
          })}
        </g>)}
      </svg>
      <div><small>内圈主线 · 中圈支线 · 外圈漂移</small>
        {current && <p><strong>{current.name}</strong><small>{groups.find(g => g.kind === current.kind)?.label}
          {current.alignment_score != null && ' · 对齐 ' + Math.round(current.alignment_score * 100) + ' 分'}</small></p>}
      </div>
    </div>
    <div className="compass-stars">
      {orbits.map(({ kind, label, stars }) => <section className={'compass-orbit ' + kind} key={kind} aria-label={label}>
        <h3>{label}<small>{stars.length} 条</small></h3>
        {stars.length === 0 && <p>暂无{label}</p>}
        <ul>{stars.map(star => <li key={star.id ?? star.name}>
          <button type="button" aria-pressed={star === current} onClick={() => setPicked(star.id ?? star.name)}>
            {star.name}{star.alignment_score != null && <small>对齐 {Math.round(star.alignment_score * 100)} 分</small>}
          </button>
        </li>)}</ul>
      </section>)}
    </div>
  </>;
}
