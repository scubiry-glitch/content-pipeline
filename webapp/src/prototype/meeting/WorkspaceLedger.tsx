import { LedgerHistory } from '../../shared/LedgerHistory';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { commitmentOverdueDays, localDay, useLocalDay } from '../../apps/meeting/calendarDay';
import { meetingV1Api } from '../../apps/meeting/v1Api';
import { meetingDetailLink, relationReviewLink } from '../../shared/appLinks';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';

const names = { commitments: '承诺', decisions: '决策', assumptions: '假设', questions: '问题', risks: '风险', judgments: '判断' };
type Kind = keyof typeof names;
const ledgerTabs: Record<string, Kind> = {
  commitments: 'commitments', provenance: 'decisions', assumptions: 'assumptions',
  questions: 'questions', risks: 'risks', cognition: 'judgments',
};
export function ledgerFor(tab: string): Kind | undefined {
  return ledgerTabs[tab];
}

interface Row {
  id: string;
  text?: string;
  title?: string;
  state?: string;
  status?: string;
  owner_name?: string;
  unowned?: boolean;
  proposer_name?: string;
  due_at?: string;
  grade?: string;
  needs_review?: boolean;
  superseded_by?: string;
  is_current?: boolean;
  severity?: string;
  has_action?: boolean;
  domain?: string;
  reuse_count?: number;
  meeting_id?: string;
  last_meeting?: string;
  first_meeting?: string;
  abstracted_from_meeting_id?: string;
}
const statusLabels: Record<string, string> = {
  in_progress: '进行中', on_track: '进行中', done: '已兑现', slipped: '已延期', late: '已延期', at_risk: '有风险',
  cancelled: '已取消', open: '待解决', resolved: '已解决', closed: '已关闭', chronic: '长期未决', pending: '待验证',
  confirmed: '已证实', falsified: '已证伪', unverified: '待验证', invalidated: '已失效',
  low: '低风险', medium: '中风险', high: '高风险', critical: '严重风险',
};
function describe(row: Row, kind: Kind, today: string) {
  const due = row.due_at ? localDay(row.due_at) : '';
  const lateDays = kind === 'commitments' ? commitmentOverdueDays(row.state, due, today) : 0;
  const state = row.status || row.state || row.severity;
  return [
    row.unowned ? '负责人待确认' : row.owner_name || row.proposer_name,
    state && statusLabels[state],
    due && '截止 ' + due,
    lateDays > 0 && '逾期 ' + lateDays + ' 天',
    row.needs_review && '待复核',
    row.superseded_by ? '已替代' : row.is_current && '当前决策',
    row.grade && '证据 ' + row.grade,
    kind === 'risks' && row.has_action != null && (row.has_action ? '已有行动' : '待跟进'),
    row.domain, row.reuse_count != null && '复用 ' + row.reuse_count + ' 次',
  ].filter(Boolean).join(' · ');
}

// /ledger 没有排序或总数契约。只对已返回的记录过滤，不把样本计数当作全库总数。
const limit = 500;
const pageSize = 24;
export function WorkspaceLedger({ kind }: { kind: Kind }) {
  const [data, setData] = useState<{ items: Row[]; meta: ViewMeta } | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(pageSize);
  const navigate = useNavigate();
  useEffect(() => {
    let active = true;
    setData(null);
    setFailed(false);
    meetingV1Api.getLedger(kind, { limit }).then(result => {
      if (!active) return;
      if (!result.items.length && result.meta.display_state === 'degraded') setFailed(true);
      else setData(result);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [kind, revision]);

  const today = localDay(useLocalDay());
  const label = names[kind];
  const q = query.trim().toLowerCase();
  const rows = (data?.items ?? []).filter(row => !q ||
    [row.title, row.text, describe(row, kind, today)].join(' ').toLowerCase().includes(q));
  return (
    <section aria-label={'全库' + label} style={{ maxWidth: 1040, margin: '0 auto', padding: '22px clamp(14px, 3vw, 32px) 40px' }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h2 style={{ fontSize: 22, fontWeight: 600 }}>全库{label}</h2>
        {data && <ViewMetaBar meta={data.meta} compact
          unownedCount={data.items.filter(item => item.unowned).length}
          onOpenReview={() => navigate(relationReviewLink())} />}
        {data && data.items.length > 0 && (
          <input type="search" value={query} aria-label={'筛选已加载的' + label} placeholder="筛选已加载的记录"
            onChange={event => { setQuery(event.target.value); setVisible(pageSize); }}
            style={{ border: '1px solid var(--line)', borderRadius: 6, background: 'var(--paper)', color: 'var(--ink)', padding: '8px 12px', marginLeft: 'auto' }} />
        )}
      </div>
      {failed ? <p role="alert">{label}读取失败。 <button onClick={() => setRevision(n => n + 1)}>重试</button></p>
        : !data ? <p role="status">正在读取{label}…</p>
        : <p style={{ fontSize: 13, color: 'var(--ink-3)', lineHeight: 1.6 }}>
          {data.items.length === 0 ? '暂无' + label + '。' : '已加载 ' + data.items.length + ' 条' + (data.items.length === limit ? '（达到单次上限）' : '') + (q ? '，匹配 ' + rows.length + ' 条' : '') + '。'}
          选择项目、相关方或主题可查看对应范围的分析。
        </p>}
      {rows.slice(0, visible).map(row => {
        const meeting = row.meeting_id || row.last_meeting || row.first_meeting || row.abstracted_from_meeting_id;
        const note = describe(row, kind, today);
        return <article key={row.id} style={{ display: 'flex', gap: 12, padding: '15px 0', alignItems: 'center', borderTop: '1px solid var(--line-2)' }}>
          <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontSize: 15, lineHeight: 1.6 }}>
            {row.title || row.text || '未命名' + label}
            {['commitments','decisions','assumptions'].includes(kind)&&<LedgerHistory kind={kind.slice(0,-1)} id={row.id}/>}
            {note && <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 4 }}>{note}</div>}
          </div>
          {meeting && <Link to={meetingDetailLink(meeting)} style={{ color: 'var(--teal)', fontSize: 13 }}>来源会议</Link>}
        </article>;
      })}
      {rows.length > visible && <button onClick={() => setVisible(n => n + pageSize)}>查看更多</button>}
    </section>
  );
}
