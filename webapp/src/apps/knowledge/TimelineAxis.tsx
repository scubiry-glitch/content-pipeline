import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { sourceLabels, storyLink, type StoryContext } from './storiesApi';
import { axisLayout, type AxisData, type AxisEvent, type AxisEntry } from './timelineLayout';
import './timeline.css';
export type { AxisData } from './timelineLayout';

const tiers = [
  { id: 'high', name: '高' },
  { id: 'mid', name: '中' },
  { id: 'low', name: '低' },
];
function Filter({
  label,
  value,
  options,
  set,
}: {
  label: string;
  value: string;
  options: AxisEntry[];
  set: (v: string) => void;
}) {
  return (
    <label>
      {label}{' '}
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">全部</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}
function Evidence({ event }: { event: AxisEvent }) {
  return (
    <>
      {event.at && <time>{event.at.slice(0, 10)} · </time>}
      {event.kind === 'document' ? (
        <Link to={'/assets/' + encodeURIComponent(event.id)}>{event.title}</Link>
      ) : (
        event.title
      )}{' '}
      · {sourceLabels[event.kind]}
    </>
  );
}
function EvidenceList({ label, items }: { label: string; items: AxisEvent[] }) {
  return items.length > 0 ? (
    <details>
      <summary>
        {label}（{items.length}）
      </summary>
      <ul>
        {items.map((e) => (
          <li key={e.key}>
            <Evidence event={e} />
          </li>
        ))}
      </ul>
    </details>
  ) : null;
}
function entries(items: AxisEntry[]) {
  return [...new Map(items.map((i) => [i.id, i])).values()].sort((a, b) => a.name.localeCompare(b.name));
}
export function TimelineAxis({ data, ctx }: { data: AxisData; ctx: StoryContext }) {
  const [subject, setSubject] = useState(''),
    [concept, setConcept] = useState(''),
    [tier, setTier] = useState(''),
    [arrows, setArrows] = useState(true);
  const [selected, setSelected] = useState<{ lane: string; event: string } | null>(null);
  const marker = 'axis-' + useId().replace(/[^\w-]/g, '');
  const scoped = useMemo(
    () => data.lanes.filter((l) => !subject || l.subjects.some((s) => s.id === subject)),
    [data, subject],
  );
  const lanes = useMemo(
    () =>
      scoped
        .filter((l) => (!tier || l.tier === tier) && (!concept || l.concepts.some((c) => c.id === concept)))
        .sort(
          (a, b) =>
            (a.concepts[0]?.name ?? '').localeCompare(b.concepts[0]?.name ?? '') ||
            a.label.localeCompare(b.label) ||
            a.key.localeCompare(b.key),
        ),
    [scoped, concept, tier],
  );
  const layout = useMemo(() => axisLayout(data, lanes, concept), [data, lanes, concept]);
  const keys = new Set(lanes.map((l) => l.key));
  const chosen = layout.rows
    .find((row) => row.lane.key === selected?.lane)
    ?.points.find((p) => p.event.key === selected?.event)?.event;
  const missing = data.undated.filter((e) => e.lineKeys.some((k) => keys.has(k)));
  const unassigned =
    subject || concept || tier ? [] : [...data.events, ...data.undated].filter((e) => !e.lineKeys.length);
  if (!data.lanes.length && !data.events.length && !data.undated.length)
    return <p role="status">暂无时间轴数据。</p>;
  return (
    <section aria-label="故事线时间轴" className="time-axis">
      <div className="axis-controls">
        <Filter
          label="主体"
          value={subject}
          set={(s) => {
            setSubject(s);
            setConcept('');
          }}
          options={entries(data.lanes.flatMap((l) => l.subjects))}
        />
        <Filter
          label="概念"
          value={concept}
          set={setConcept}
          options={entries(scoped.flatMap((l) => l.concepts))}
        />
        <Filter label="信号等级" value={tier} set={setTier} options={tiers} />
        <label>
          <input type="checkbox" checked={arrows} onChange={(e) => setArrows(e.target.checked)} /> 显示关系箭头
        </label>
      </div>
      {lanes.length ? (
        <div className="axis-scroll" tabIndex={0} aria-label="可横向滚动的时间轴">
          <svg
            role="group"
            aria-label="泳道与证据"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            style={{ minWidth: 760 }}
          >
            <defs>
              <marker
                id={marker}
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
                viewBox="0 0 8 8"
              >
                <path d="M0 0 L8 4 L0 8 Z" fill="currentColor" />
              </marker>
            </defs>
            {layout.ticks.map((t) => (
              <g key={t.x}>
                <text x={t.x} y={16} textAnchor={t.anchor}>
                  {t.label}
                </text>
                <line className="axis-grid" x1={t.x} x2={t.x} y1={23} y2={layout.height} />
              </g>
            ))}
            {layout.headings.map((h) => (
              <text key={h.y} x={4} y={h.y} fontWeight="bold">
                {h.label}
              </text>
            ))}
            {layout.rows.map(({ lane, y, points }) => (
              <g key={lane.key}>
                <Link to={storyLink(lane.key, ctx)}>
                  <title>{[...lane.concepts.map((c) => c.name), lane.label].join(' › ')}</title>
                  <text x={4} y={y + 4}>
                    {Array.from(lane.label).slice(0, 12).join('')}
                  </text>
                </Link>
                {points.length ? (
                  <line className="axis-span" x1={points[0].x} x2={points[points.length - 1].x} y1={y} y2={y} />
                ) : (
                  <text x={190} y={y + 4}>
                    日期未记录
                  </text>
                )}
              </g>
            ))}
            {arrows &&
              layout.arrows.map((a) => (
                <path
                  className={'axis-edge ' + a.basis}
                  key={a.key}
                  d={a.path}
                  fill="none"
                  markerEnd={'url(#' + marker + ')'}
                >
                  <title>{a.label}</title>
                </path>
              ))}
            {layout.rows.map(({ lane, y, points }) => (
              <g key={lane.key}>
                {points.map(({ event, x }) => (
                  <circle
                    key={event.key}
                    role="button"
                    tabIndex={0}
                    aria-label={lane.label + ' · ' + event.title}
                    data-event={event.key}
                    cx={x}
                    cy={y}
                    r={5}
                    onFocus={() => setSelected({ lane: lane.key, event: event.key })}
                    onClick={() => setSelected({ lane: lane.key, event: event.key })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelected({ lane: lane.key, event: event.key });
                      }
                    }}
                  >
                    <title>
                      {event.at?.slice(0, 10)} · {event.title}
                    </title>
                  </circle>
                ))}
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <p role="status">当前筛选下没有故事线。</p>
      )}
      {chosen && (
        <p aria-live="polite">
          <Evidence event={chosen} />
        </p>
      )}
      {arrows && layout.arrows.length > 0 && (
        <details>
          <summary>关系依据（{layout.arrows.length}）</summary>
          <ul>
            {layout.arrows.map((a) => (
              <li key={a.key}>{a.label}</li>
            ))}
          </ul>
        </details>
      )}
      <EvidenceList label="入线但无日期" items={missing} />
      <EvidenceList label="待归属来源" items={unassigned} />
    </section>
  );
}
