import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, ChevronRight, CornerDownRight } from 'lucide-react';
import { AgendaPanel, PlanActions } from '../../../apps/ceo/planning/AgendaPanel';
import { ceoPlanningApi, type DailyFocusItem, type PlanningBundle, type WeeklyReviewDraft } from '../../../apps/ceo/planning/planningApi';
import { ceoPlanningLink, meetingTopicsLink, personDossierLink } from '../../../shared/appLinks';
import type { DeskFeed } from './useDeskFeed';
import type { DeskPeriod } from './IntegratedHome';

const AskOnFocus = lazy(() => import('./AskOnFocus'));
const categories: Record<DailyFocusItem['category'], string> = {
  overdue_commitment: '承诺逾期', at_risk_commitment: '履约有风险', due_soon_commitment: '即将到期',
  recent_commitment: '新增承诺', follow_up: '到期回看', decision_review: '决策待核对',
  falsified_assumption: '假设已被推翻', attention_gap: '精力分配偏差',
};

function Basis({ item, signals }: { item: DailyFocusItem; signals: DeskFeed['signals'] }) {
  const meetings = [...new Set(item.dependencies.flatMap(dep => dep.meetingId ? [dep.meetingId] : []))];
  const person = item.dependencies.find(dep => dep.personId)?.personId;
  const first = meetings[0];
  const title = signals.find(s => s.key === 'meeting:' + first)?.title;
  const label = item.dependencies.find(d => d.meetingId === first)?.label;
  return <div className="desk-basis">
    {meetings.map((id, index) => <Link key={id} to={meetingTopicsLink(id)}>
      会议依据{meetings.length > 1 && ' ' + (index + 1)}<ArrowUpRight size={13} />
    </Link>)}
    {person && <Link to={personDossierLink(person)}>人物档案<ArrowUpRight size={13} /></Link>}
    {meetings.length === 1 && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(first) && <Suspense fallback={null}>
      <AskOnFocus key={first} meetingId={first} meetingTitle={title || '会议 · ' + (label || first)} label={label || '会议依据'} />
    </Suspense>}
    {item.evidenceDay && <span>依据更新于 {item.evidenceDay.slice(5)}</span>}
  </div>;
}

type PlanProps = { plan: PlanningBundle; today: string; save: typeof ceoPlanningApi.saveItem };

function Today({ plan, today, save, onWeek, signals }: PlanProps & {
  onWeek: () => void; signals: DeskFeed['signals'];
}) {
  const [selected, setSelected] = useState('');
  const [expanded, setExpanded] = useState(false);
  const list = plan.dailyFocus;
  const item = list.find(i => i.sourceKey === selected) ?? list[0];
  if (!item) return <div className="desk-empty">
    <h2>今日重点</h2>
    <p>暂时没有新的焦点。{plan.agenda.length ? '可以继续推进本周安排。' : '可以先写下这周想完成的事。'}</p>
    <button onClick={onWeek}>{plan.agenda.length ? '查看本周安排' : '添加本周目标'} <ArrowRight size={14} /></button>
  </div>;
  const report = plan.focusReport?.items.find(i => i.id === item.id);
  const saved = plan.agenda.find(a => a.sourceKey === item.sourceKey);
  const others = list.map((other, index) => ({ other, index })).filter(row => row.other !== item);
  const previewCount = 2;
  return <>
    <div className="desk-heading">
      <h2>今日重点</h2>
      <Link to={ceoPlanningLink()}>与规划台同步 <ArrowUpRight size={14} /></Link>
    </div>
    <article className="desk-focus" key={item.sourceKey}>
      <div className="desk-kicker">
        <i />{categories[item.category]}{item.confidentiality === 'secret' && ' · 机密'}
        {item.basisChanged && <span>{item.basisNotice || '依据有变化，请先复核'}</span>}
      </div>
      <h3>{item.title}</h3>
      <p>{report?.brief || item.rationale}</p>
      <div className="desk-next"><CornerDownRight size={16} />{report?.action || item.actionHint}</div>
      <div className="desk-action-line">
        <PlanActions key={saved?.revision} sourceKey={item.sourceKey} basisVersion={item.basisVersion}
          saved={saved} today={today} save={save} />
        <Basis item={item} signals={signals} />
      </div>
    </article>
    {(expanded ? others : others.slice(0, previewCount)).map(({ other, index }) => <button key={other.sourceKey} className="desk-focus-row"
      onClick={() => setSelected(other.sourceKey)}>
      <span>{String(index + 1).padStart(2, '0')}</span>{other.title}
      <small>{other.basisChanged ? '依据已变化' : categories[other.category]}</small><ChevronRight size={15} />
    </button>)}
    {others.length > previewCount && <button className="desk-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起其余重点' : '展开其余 ' + (others.length - previewCount) + ' 项重点'}
    </button>}
  </>;
}

function Review({ draft }: { draft: WeeklyReviewDraft }) {
  const { commitmentScorecard: score, decisionChanges, falsifiedAssumptions, nextWeekFocus } = draft;
  const counts = [['已兑现', score.done], ['按计划', score.onTrack], ['有风险', score.atRisk],
    ['已延期', score.slipped], ['已取消', score.cancelled]] as const;
  return <>
    <div className="desk-heading">
      <h2>本周复盘</h2><Link to={ceoPlanningLink()}>完整周报 <ArrowUpRight size={14} /></Link>
    </div>
    <article className="desk-focus">
      <div className="desk-kicker">{draft.weekStart} — {draft.weekEnd}</div>
      <h3>{draft.headline || '本周会议承诺'}</h3>
      {draft.basisChanged && <p>{draft.basisNotice || '复盘依据已更新，请核对。'}</p>}
      <p>会议承诺共 {score.total} 项</p>
      <div className="desk-score">{counts.map(([label, count]) =>
        <span key={label}><b>{count ?? '—'}</b>{label}</span>)}</div>
    </article>
    <div className="desk-review">
      <h3>判断变化</h3>
      {!decisionChanges.length && !falsifiedAssumptions.length && <p>本周暂无决策调整或被推翻的假设。</p>}
      {decisionChanges.map(d => <div key={d.id}>
        <b>{d.status === 'superseded' ? '已替代' : '待复核'}</b> {d.title}
        {d.meetingId && <Link to={meetingTopicsLink(d.meetingId)}> 会议依据 ↗</Link>}
        {d.reason && <p>{d.reason}</p>}
      </div>)}
      {falsifiedAssumptions.map(a => <div key={a.id}>
        <b>假设被推翻</b> {a.text} · 涉及 {a.affectedDecisionCount} 项决策
        {a.meetingId && <Link to={meetingTopicsLink(a.meetingId)}> 会议依据 ↗</Link>}
      </div>)}
      {!!nextWeekFocus.length && <><h3>下周重点</h3>
        {nextWeekFocus.map((line, i) => <p key={i}>{line}</p>)}</>}
    </div>
  </>;
}

export function DeskPlanning({ feed, period, onWeek, workspaceId }: {
  feed: DeskFeed; period: DeskPeriod; onWeek: () => void; workspaceId: string;
}) {
  const { plan, reload } = feed;
  const [notice, setNotice] = useState('');
  const save: typeof ceoPlanningApi.saveItem = async (key, action) => {
    setNotice('');
    await ceoPlanningApi.saveItem(key, action, workspaceId);
    setNotice(({ planned: '已纳入本周安排', delegated: '已保存交办和回看日期', done: '个人安排已办结' })[action.state]);
    reload();
  };
  if (!plan) return <section className="desk-empty" role="status">
    {feed.failed.includes('规划') ? <Link to={ceoPlanningLink()}>去规划台查看安排 ↗</Link> : '正在读取工作规划…'}
  </section>;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date(plan.generatedAt));
  return <section className="desk-planning">
    {notice && <div className="desk-notice" role="status">{notice}<button onClick={() => setNotice('')}>关闭</button></div>}
    {plan.basisChanged && <div className="desk-warning">部分会议依据已变化，请先核对。</div>}
    {plan.meta?.display_state === 'degraded' && <div className="desk-warning">部分规划依据不完整，请结合原始记录判断。</div>}
    {period === 'today' && <Today plan={plan} today={today} save={save} onWeek={onWeek} signals={feed.signals} />}
    {period === 'week' && <>
      <p className="desk-muted desk-sync">安排与规划台同步。办结只更新个人安排，会议承诺单独跟进。</p>
      <AgendaPanel items={plan.agenda} today={today} save={save} />
    </>}
    {period === 'review' && <Review draft={plan.weeklyReview} />}
  </section>;
}
