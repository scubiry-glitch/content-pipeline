import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { meetingDetailLink } from '../../../../../shared/appLinks';
import { formatMeetingChip } from '../../_shared/meetingTitle';

interface Echo {
  id: string; lineName: string; hypothesis: string; fact: string | null;
  fate: 'confirm' | 'refute' | 'pending'; updatedAt: string; meetingId: string | null;
}
interface TensionCell {
  projectId: string; projectName: string; personId: string; personName: string; count: number;
}
interface TensionRecord {
  id: string; topic: string; summary: string | null; meetingId: string; meetingTitle: string; meetingDate: string;
}

function useAtlasResource<T>(path: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ path: string; attempt: number; data: T | null; failed: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch('/api/v1/ceo/compass/atlas/' + path, { signal: controller.signal });
        if (!res.ok) throw new Error(String(res.status));
        const data: T = await res.json();
        if (!controller.signal.aborted) setResult({ path, attempt, data, failed: false });
      } catch {
        if (!controller.signal.aborted) setResult({ path, attempt, data: null, failed: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [path, attempt]);
  const current = result?.path === path && result.attempt === attempt ? result : undefined;
  return { data: current?.data, failed: current?.failed, retry: () => setAttempt(n => n + 1) };
}

function RequestStatus({ failed, retry }: { failed?: boolean; retry: () => void }) {
  return <p className="atlas-note" role="status">{failed
    ? <>读取失败。 <button className="atlas-action" onClick={retry}>重新加载</button></>
    : '正在读取记录…'}</p>;
}

const fateNames = { confirm: '已印证', refute: '已反驳', pending: '待验证' };
const dateLabel = (stamp: string) => new Date(stamp).toLocaleDateString('zh-CN');

export function AtlasDecisionEchoes() {
  const { data, ...request } = useAtlasResource<{ items: Echo[] }>('echoes');
  if (!data) return <RequestStatus {...request} />;
  if (!data.items.length) return <p className="atlas-note">当前工作区还没有决策回声。</p>;
  return <ol className="atlas-echo-list">{data.items.map(e => <li key={e.id} className={'atlas-echo ' + e.fate}>
    <header><h3>{e.lineName}</h3><span className="atlas-fate">{fateNames[e.fate]}</span></header>
    <dl><dt>当时的判断</dt><dd>{e.hypothesis}</dd><dt>后续事实</dt><dd>{e.fact || '尚未记录后续事实。'}</dd></dl>
    <footer><time dateTime={e.updatedAt}>更新于 {dateLabel(e.updatedAt)}</time>
      {e.meetingId && <Link to={meetingDetailLink(e.meetingId)}>查看来源会议</Link>}</footer>
  </li>)}</ol>;
}

function topAxis(cells: TensionCell[], axis: 'project' | 'person') {
  const sums = new Map<string, { id: string; name: string; count: number }>();
  for (const cell of cells) {
    const id = cell[`${axis}Id`];
    const item = sums.get(id) ?? { id, name: cell[`${axis}Name`], count: 0 };
    item.count += cell.count;
    sums.set(id, item);
  }
  return [...sums.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)).slice(0, 5);
}

function TensionGrid({ cells, selected, select }: {
  cells: TensionCell[]; selected: TensionCell | null; select: (cell: TensionCell | null) => void;
}) {
  const projects = topAxis(cells, 'project');
  const projectIds = new Set(projects.map(p => p.id));
  const people = topAxis(cells.filter(c => projectIds.has(c.projectId)), 'person');
  const lookup = new Map(cells.map(c => [c.projectId + '/' + c.personId, c]));
  const peak = Math.max(...projects.flatMap(p => people.map(who => lookup.get(p.id + '/' + who.id)?.count ?? 0)));
  return <>
    <p className="atlas-note">按关联次数展示最多 5 个项目与 5 位参与人。点击数字查看对应的会议分歧。</p>
    <div className="atlas-grid-scroll"><table className="atlas-tension-grid" aria-label="项目与参与人关联的分歧条数">
      <thead><tr><th scope="col">项目</th>{people.map(p => <th key={p.id} scope="col">{p.name}</th>)}</tr></thead>
      <tbody>{projects.map(p => <tr key={p.id}><th scope="row">{p.name}</th>{people.map(person => {
        const cell = lookup.get(p.id + '/' + person.id);
        if (!cell) return <td key={person.id} aria-label="0 条">—</td>;
        const pressed = selected?.projectId === p.id && selected.personId === person.id;
        return <td key={person.id}><button aria-pressed={pressed}
          aria-label={`${p.name} · ${person.name} · ${cell.count} 条分歧`}
          style={{ background: `rgba(79,179,169,${0.1 + 0.48 * cell.count / peak})` }}
          onClick={() => select(pressed ? null : cell)}>{cell.count}</button></td>;
      })}</tr>)}</tbody>
    </table></div>
  </>;
}

function TensionRecords({ selected, clear }: { selected: TensionCell | null; clear: () => void }) {
  const query = selected ? '?' + new URLSearchParams({ projectId: selected.projectId, personId: selected.personId }) : '';
  const { data, ...request } = useAtlasResource<{ total: number; items: TensionRecord[] }>('tensions/records' + query);
  return <div className="atlas-tension-records">
    <header><h3>{selected ? selected.projectName + ' · ' + selected.personName : '工作区最近分歧'}</h3>
      {selected && <button className="atlas-action" onClick={clear}>查看整个工作区</button>}</header>
    {!data ? <RequestStatus {...request} /> : !data.items.length
      ? <p className="atlas-note">{selected ? '这组关联已没有分歧记录。' : '当前工作区还没有会议分歧记录。'}</p>
      : <><p className="atlas-note">共 {data.total} 条，显示最近 {data.items.length} 条</p>
        <ul>{data.items.map(r => <li key={r.id}><strong>{r.topic}</strong>
          {r.summary && <p>{r.summary}</p>}
          <Link title={r.meetingTitle} to={meetingDetailLink(r.meetingId, 'a', 'tension')}>{formatMeetingChip(r.meetingTitle || '来源会议', r.meetingDate)}</Link>
        </li>)}</ul></>}
  </div>;
}

export function AtlasTensions() {
  const { data, ...request } = useAtlasResource<{ cells: TensionCell[] }>('tensions');
  const [selected, setSelected] = useState<TensionCell | null>(null);
  return <>
    {!data ? <RequestStatus {...request} /> : data.cells.length
      ? <TensionGrid cells={data.cells} selected={selected} select={setSelected} />
      : <p className="atlas-note">暂无同时关联项目和具名参与人的分歧。</p>}
    <TensionRecords selected={selected} clear={() => setSelected(null)} />
  </>;
}

interface Milestone { id: string; title: string; date: string; projectId: string; project: string; meetingId: string }
export function MilestoneRiver() {
  const { data, ...request } = useAtlasResource<{ items: Milestone[] }>('milestones');
  if (!data) return <RequestStatus {...request} />;
  if (!data.items.length) return <p className="atlas-note">暂无关联项目会议的决策。会议归入项目并记录决策后，会显示在这里。</p>;
  const rows = new Map<string, Milestone[]>();
  for (const event of data.items) {
    const project = rows.get(event.projectId) ?? [];
    project.push(event);
    rows.set(event.projectId, project);
  }
  return <div className="atlas-river">{[...rows].map(([id, events]) => <section key={id}>
    <h3>{events[0].project}</h3><ol>{events.map(e => <li key={e.id}>
      <time dateTime={e.date}>{dateLabel(e.date)}</time><Link to={meetingDetailLink(e.meetingId)}>{e.title}</Link>
    </li>)}</ol></section>)}</div>;
}
