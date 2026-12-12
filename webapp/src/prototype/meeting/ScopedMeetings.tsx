import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { meetingNotesApi } from '../../api/meetingNotes';
import { meetingDetailLink } from '../../shared/appLinks';
import { useForceMock } from './_mockToggle';

type Meetings = Awaited<ReturnType<typeof meetingNotesApi.listScopeMeetings>>;

export function ScopeMeeting({ scopeId, children }: { scopeId: string; children: (id: string) => ReactNode }) {
  const [query, setQuery] = useSearchParams();
  const [list, setList] = useState<Meetings | null>(null);
  const [failed, setFailed] = useState(false);
  const forceMock = useForceMock();
  useEffect(() => {
    if (forceMock || !scopeId) return;
    let active = true;
    meetingNotesApi.listScopeMeetings(scopeId)
      .then(value => { if (active) setList(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [scopeId, forceMock]);

  if (forceMock) return <>{children('')}</>;
  if (failed) return <p role="alert" style={{ padding: 18 }}>会议列表读取失败。</p>;
  if (!list) return <p role="status" style={{ padding: 18 }}>正在读取会议…</p>;
  if (!list.meetingIds?.length) return <p role="status" style={{ padding: 18 }}>当前范围还没有会议。</p>;
  const requested = query.get('meetingId');
  const id = requested ? (list.meetingIds.includes(requested) ? requested : '') : list.meetingIds[0];
  const items = new Map(list.items?.map(item => [item.id, item]));
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', padding: '12px clamp(14px, 3vw, 32px)', alignItems: 'center', gap: 10, fontSize: 13 }}>
        单场会议
        <select aria-label="单场会议" value={id} onChange={e => {
          const next = new URLSearchParams(query);
          next.set('meetingId', e.target.value);
          setQuery(next);
        }} style={{ minWidth: 0, maxWidth: 'min(100%, 420px)', color: 'var(--ink)', background: 'var(--paper)', padding: 8, border: '1px solid var(--line)', borderRadius: 6 }}>
          {!id && <option value="" disabled>请选择会议</option>}
          {list.meetingIds.map((key, i) => {
            const item = items.get(key);
            return <option key={key} value={key}>{[item?.occurred_at?.slice(0, 10), item?.title || '会议 ' + (i + 1)].filter(Boolean).join(' · ')}</option>;
          })}
        </select>
        {id && <Link style={{ color: 'var(--teal)' }} to={meetingDetailLink(id)}>查看会议</Link>}
      </div>
      {id ? <Fragment key={id}>{children(id)}</Fragment>
        : <p role="status" style={{ padding: 18 }}>当前范围不包含链接中的会议，请重新选择。</p>}
    </>
  );
}

type MeetingKnowledge = { mental_models?: unknown[]; counterfactuals?: unknown[] };
export function MeetingKnowledgeView({ id, children }: { id: string; children: (data: MeetingKnowledge) => ReactNode }) {
  const [data, setData] = useState<MeetingKnowledge | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!id) return;
    let active = true;
    meetingNotesApi.getMeetingAxes(id)
      .then(r => { if (active) setData(r?.knowledge ?? {}); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [id]);
  if (failed) return <p role="alert" style={{ padding: 18 }}>会议分析读取失败。</p>;
  if (id && !data) return <p role="status" style={{ padding: 18 }}>正在读取会议分析…</p>;
  return <>{children(data ?? {})}</>;
}

export interface Evidence {
  dist_a: number;
  dist_b: number;
  dist_c: number;
  dist_d: number;
  weighted_score: number;
}

export function ScopeEvidence({ scopeId, children }: { scopeId: string; children: (data: Evidence | null) => ReactNode }) {
  const [data, setData] = useState<Evidence | null>(null);
  const [failed, setFailed] = useState(false);
  const forceMock = useForceMock();
  useEffect(() => {
    if (forceMock || !scopeId) return;
    let active = true;
    async function load() {
      const { meetingIds } = await meetingNotesApi.listScopeMeetings(scopeId);
      const totals: Evidence = { dist_a: 0, dist_b: 0, dist_c: 0, dist_d: 0, weighted_score: 0 };
      // 仅在证据页分批获取，避免并发请求全部会议；任一批失败都不能把部分和显示为全范围。
      for (let start = 0; active && start < meetingIds.length; start += 4) {
        const reports = await Promise.all(meetingIds.slice(start, start + 4).map(id => meetingNotesApi.getMeetingAxes(id)));
        for (const response of reports) {
          const grades = response?.knowledge?.evidence_grades;
          for (const key of ['dist_a', 'dist_b', 'dist_c', 'dist_d'] as const) totals[key] += Number(grades?.[key] ?? 0);
        }
      }
      const { dist_a: a, dist_b: b, dist_c: c, dist_d: d } = totals;
      totals.weighted_score = (4 * a + 3 * b + 2 * c + d) / (a + b + c + d || 1);
      if (active) setData(totals);
    }
    load().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [scopeId, forceMock]);
  if (failed) return <p role="alert" style={{ padding: 18 }}>部分会议读取失败，无法汇总证据。</p>;
  if (!forceMock && !data) return <p role="status" style={{ padding: 18 }}>正在汇总证据…</p>;
  return <>{children(data)}</>;
}
