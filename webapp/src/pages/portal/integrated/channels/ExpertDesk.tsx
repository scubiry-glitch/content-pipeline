import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import client from '../../../../api/client';
import { ExpertBody, useDirectory } from './DirectoryFeeds';
import { ExpertCard, ResearchCard, Seal, TopicCard, type DeskItem, type ResearchTopic, type RosterExpert } from './ExpertDeskCards';
import { DiscussDrawer, DiscussionRecord, type DeskDiscussion } from './ExpertDiscuss';
import { DiscussContext, type DiscussTarget } from './discussTarget';

// 专家频道：研讨、深度研究、判断回看、名录。
// 研讨是「问」的多轮版：卡片上就地发起，按会议原文或卡片原文请顾问各自判断、交叉质疑、主理人归纳。
// 早先的辩论（expert_invocations）只读保留在「早先的辩论」与判断回看里。

export type Discussion = {
  id: string;
  topic: string;
  createdAt: string;
  review: number | null;
  reviewedAt: string | null;
  participants: Array<{ expertId: string; expertName: string; position: string }>;
  consensus: string[];
  disagreements: string[];
  finalVerdict: string;
  challenges: Array<{ from: string; to: string; content: string }>;
};

const tabs = [['discuss', '研讨'], ['research', '深度研究'], ['review', '判断回看'], ['roster', '名录']] as const;
export type Desk = {
  backlog: { open_questions: number; overdue_paths: number; key_assumptions: number };
  meeting: DeskItem[];
  asks?: DeskItem[];
  discussions?: DeskDiscussion[];
  daily: { date: string | null; insights: DeskItem[]; gaps: string[] } | null;
  research: { date: string | null; candidates: number | null; selected: number | null; gaps: string[]; topics: ResearchTopic[] } | null;
  review: { paths: Array<{ rejectedPath: string; check: string; due: string | null; meeting: string | null }>; assumptions: DeskItem[] };
  roster: RosterExpert[];
};
async function readDesk(signal: AbortSignal) {
  const { status, data } = await client.get<never, { status: string; data: Desk }>('/expert-library/desk', { signal });
  if (status !== 'success' || !data || !Array.isArray(data.meeting) || !Array.isArray(data.roster)) throw Error('总览暂不可用');
  return data;
}
type Tab = typeof tabs[number][0];
const verdicts = [[5, '成立'], [3, '部分成立'], [1, '不成立']] as const;
const verdictLabel = (score: number | null) => verdicts.find(([s]) => s === score)?.[1];
const day = (iso: string) => iso.slice(5, 10).replace('-', ' · ');

async function readDiscussions(signal: AbortSignal) {
  const { status, data } = await client.get<never, { status: string; data: Discussion[] }>(
    '/expert-library/discussions', { params: { limit: 20 }, signal });
  if (status !== 'success' || !Array.isArray(data)) throw Error('研讨暂不可用');
  return data.filter(d => typeof d?.id === 'string' && d.id && typeof d.topic === 'string');
}

function DiscussionCard({ item, open, onToggle }: { item: Discussion; open: boolean; onToggle: () => void }) {
  const split = item.disagreements.length > 0 || item.challenges.length > 0;
  const [lens, setLens] = useState<'issue' | 'split'>('issue');
  const [challenges, setChallenges] = useState(false);
  const names = item.participants.map(p => p.expertName).join('、');
  return <article className="expert-card" data-open={open}>
    <button type="button" className="expert-card-head" aria-expanded={open} onClick={onToggle}>
      <small>{day(item.createdAt)}{names && ' · ' + names}</small>
      <strong>{item.topic}</strong>
    </button>
    {open && <>
      <div className="expert-lens" role="group" aria-label="研讨看法">
        <button type="button" aria-pressed={lens === 'issue'} onClick={() => setLens('issue')}>议题</button>
        <button type="button" aria-pressed={lens === 'split'} disabled={!split} onClick={() => setLens('split')}>
          分歧{item.disagreements.length ? ' ' + item.disagreements.length : ''}
        </button>
      </div>
      {lens === 'issue' ? <>
        <ul className="expert-voices">{item.participants.map(p => <li key={p.expertId + p.expertName}>
          <b>{p.expertName}</b><p>{p.position || '未给出明确立场。'}</p>
        </li>)}</ul>
        {item.finalVerdict && <p className="expert-verdict"><small>综合</small>{item.finalVerdict}</p>}
      </> : <>
        <ul className="expert-splits">{item.disagreements.map(d => <li key={d}>{d}</li>)}</ul>
        {item.consensus.length > 0 && <p className="expert-verdict"><small>共识</small>{item.consensus.join('；')}</p>}
        {item.challenges.length > 0 && <>
          <button type="button" className="expert-more" aria-expanded={challenges} onClick={() => setChallenges(v => !v)}>
            {challenges ? '收起质疑' : '反方质疑 ' + item.challenges.length}
          </button>
          {challenges && <ul className="expert-voices">{item.challenges.map((c, i) => <li key={i}>
            <b>{c.from}{c.to && <small> 质疑 {c.to}</small>}</b><p>{c.content}</p>
          </li>)}</ul>}
        </>}
      </>}
      <Link className="expert-source" to={'/expert-debate/' + encodeURIComponent(item.id)}>完整记录 <ArrowUpRight size={14} /></Link>
    </>}
  </article>;
}

function Discuss({ items }: { items: Discussion[] }) {
  const [open, setOpen] = useState(items[0]?.id);
  return <div className="expert-cards">{items.map(item => <DiscussionCard key={item.id} item={item}
    open={open === item.id} onToggle={() => setOpen(v => v === item.id ? undefined : item.id)} />)}</div>;
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return <><div className="desk-src"><h2>{title}</h2>{note && <small>{note}</small>}</div>{children}</>;
}

function DiscussPanel({ desk, debates }: { desk: Desk; debates: Discussion[] | undefined }) {
  const { roster, meeting, daily } = desk;
  const asks = desk.asks ?? [];
  const records = desk.discussions ?? [];
  if (!meeting.length && !asks.length && !daily?.insights.length && !debates?.length && !records.length) return <div className="expert-empty">
    <p>会议里还没有待想透的问题。写下一个待决的问题，请几位顾问各自表态。</p>
  </div>;
  return <>
    {meeting.length > 0 && <Section title="来自会议" note="未决问题 · 张力 · 关键前提 · 风险">
      <div className="desk-grid">{meeting.map((m, i) => <TopicCard key={m.kind + i} item={m} origin="会议" roster={roster} />)}</div>
    </Section>}
    {asks.length > 0 && <Section title="来自会议追问" note="在会议里「问」过的，回答自动留存">
      <div className="desk-grid">{asks.map((m, i) => <TopicCard key={'ask' + i} item={m} origin="会议" roster={roster} />)}</div>
    </Section>}
    {daily && daily.insights.length > 0 && <Section title="来自日报" note={daily.date ? daily.date.slice(5).replace('-', '·') + ' 期' : undefined}>
      <div className="desk-grid">
        {daily.insights.map((m, i) => <TopicCard key={i} item={m} origin="日报" roster={roster} />)}
        {daily.gaps.length > 0 && <article className="desk-card">
          <div className="desk-meta">日报 · 待核验</div><h3>这些数据缺一手来源，相关判断先别下</h3>
          <div className="lens"><span className="tag t-assume">假设</span><div className="body"><ul>{daily.gaps.map(g => <li key={g}>{g}</li>)}</ul></div></div>
        </article>}
      </div>
    </Section>}
    {records.length > 0 && <Section title="研讨记录" note="各自判断 · 交叉质疑 · 主理人归纳">
      <div className="desk-grid">{records.map(r => <DiscussionRecord key={r.id} item={r} roster={roster} />)}</div>
    </Section>}
    {debates && debates.length > 0 && <Section title="早先的辩论" note="议题与分歧两种看法"><Discuss items={debates} /></Section>}
  </>;
}

function ResearchPanel({ desk }: { desk: Desk }) {
  const r = desk.research;
  if (!r || !r.topics.length) return <p className="desk-muted">本工作区还没有深度研究选题。</p>;
  return <>
    <Section title={(r.date ? r.date.slice(5).replace('-', '·') + ' 期' : '最新一期') + '选题'}
      note={r.candidates && r.selected ? r.candidates + ' 个候选中选出 ' + r.selected + ' 个' : undefined}>
      <div className="desk-grid">{r.topics.map(t => <ResearchCard key={t.title} topic={t} roster={desk.roster} />)}</div>
    </Section>
    {r.gaps.length > 0 && <Section title="本期没查完的方向"><ul className="desk-gaps">{r.gaps.map(g => <li key={g}>{g}</li>)}</ul></Section>}
  </>;
}

function RosterPanel({ desk, debates, workspaceId }: { desk: Desk; debates: Discussion[] | undefined; workspaceId: string }) {
  const joined = (id: string) => (debates ?? []).filter(d => d.participants.some(p => p.expertId === id)).length;
  const ids = new Set(desk.roster.map(r => r.id));
  const cast = new Map<string, string[]>();
  for (const d of debates ?? []) for (const p of d.participants) if (!ids.has(p.expertId)) cast.set(p.expertName, [...(cast.get(p.expertName) ?? []), d.topic]);
  return <>
    {desk.roster.length > 0 && <Section title="本区顾问" note={desk.roster.length + ' 位 · 议题主理优先从这里选'}>
      <div className="people">{desk.roster.map(p => <ExpertCard key={p.id} person={p} joined={joined(p.id)} />)}</div>
    </Section>}
    <ExpertBody workspaceId={workspaceId} />
    {cast.size > 0 && <Section title="研讨中出现过的角色" note="依据公开资料模拟，非本人发言">
      <div className="people">{[...cast].sort((a, b) => b[1].length - a[1].length).map(([name, topics]) =>
        <article className="person slim" key={name}><div className="who"><Seal name={name} size="m" />
          <div><h3>{name}<span className="badge sim">模拟</span></h3></div><b className="count">{topics.length}<small>次研讨</small></b></div>
          <ul className="occ">{topics.slice(0, 3).map((t, i) => <li key={i}>{t.length > 30 ? t.slice(0, 30) + '…' : t}</li>)}</ul>
        </article>)}</div>
    </Section>}
  </>;
}

function ReviewCard({ item, onSaved }: { item: Discussion; onSaved: (d: Discussion) => void }) {
  const [state, setState] = useState<'idle' | 'saving' | 'error'>('idle');
  const [editing, setEditing] = useState(item.review == null);
  async function save(score: number) {
    setState('saving');
    try {
      const { status, data } = await client.patch<never, { status: string; data: { review: number; reviewedAt: string } }>(
        '/expert-library/discussions/' + encodeURIComponent(item.id) + '/review', { score });
      if (status !== 'success') throw Error();
      onSaved({ ...item, review: data.review, reviewedAt: data.reviewedAt });
      setEditing(false);
      setState('idle');
    } catch { setState('error'); }
  }
  const others = item.participants.slice(1);
  return <article className="expert-review">
    <small>{day(item.createdAt)} 研讨{item.reviewedAt && ' · ' + day(item.reviewedAt) + ' 回看'}</small>
    <strong>{item.topic}</strong>
    {item.finalVerdict && <p className="expert-verdict"><small>当时结论</small>{item.finalVerdict}</p>}
    {editing ? <>
      <ol className="expert-questions">
        <li><b>结果</b>实际情况符合当时的预期吗？</li>
        <li><b>前提</b>当时依赖的条件，哪一条已经变了？</li>
        <li><b>归因</b>结果来自判断本身，还是运气和外部变化？</li>
        {others.length > 0 && <li><b>反事实</b>{others.map(p => p.expertName).join('、')}当时的主张，现在看是否更对？</li>}
      </ol>
      <div className="expert-verdicts" role="group" aria-label="结论现在看">
        <span>结论现在看</span>
        {verdicts.map(([score, label]) => <button key={score} type="button" disabled={state === 'saving'}
          aria-pressed={item.review === score} onClick={() => save(score)}>{label}</button>)}
      </div>
      {state === 'error' && <p className="desk-muted" role="status">没有保存成功，请重试。</p>}
    </> : <div className="expert-verdicts">
      <span>结论现在看 <b>{verdictLabel(item.review)}</b></span>
      <button type="button" className="expert-more" onClick={() => setEditing(true)}>重新回看</button>
    </div>}
  </article>;
}

function ReviewPanel({ desk, debates, onSaved }: { desk: Desk; debates: Discussion[] | undefined; onSaved: (d: Discussion) => void }) {
  const pending = (debates ?? []).filter(d => d.review == null);
  const ordered = [...pending, ...(debates ?? []).filter(d => d.review != null)];
  return <>
    <div className="desk-kpis">
      <div><b>{desk.backlog.overdue_paths}</b>放弃的路径过了复查日</div>
      <div><b>{desk.backlog.key_assumptions}</b>支撑决策的前提未验证</div>
      <div><b>{pending.length}</b>次专家研讨未回看</div>
    </div>
    {desk.review.paths.length > 0 && <Section title="当时放弃的路径" note="按会上约定的检验标准回看">
      <div className="desk-grid">{desk.review.paths.map((c, i) => <article className="desk-card" key={i}>
        <div className="desk-meta">{[c.due && '应于 ' + c.due.slice(5).replace('-', '·') + ' 复查，已逾期', c.meeting].filter(Boolean).join(' · ')}</div>
        <h3>当时放弃：{c.rejectedPath}</h3>
        {c.check && <div className="lens"><span className="tag t-issue">检验</span><div className="body">{c.check}</div></div>}
        <ol className="expert-questions"><li><b>结果</b>按检验标准，实际发生了什么？</li><li><b>前提</b>当时放弃它的理由还成立吗？</li><li><b>归因</b>结果不好，是判断错了，还是执行或外部变化？</li></ol>
      </article>)}</div>
    </Section>}
    {desk.review.assumptions.length > 0 && <Section title="支撑决策的前提" note="还没有人验证过">
      <div className="desk-grid">{desk.review.assumptions.map((m, i) => <TopicCard key={i} item={m} origin="会议" roster={desk.roster} />)}</div>
    </Section>}
    {ordered.length > 0 && <Section title="专家研讨结论"><div className="expert-cards">{ordered.map(item => <ReviewCard key={item.id} item={item} onSaved={onSaved} />)}</div></Section>}
  </>;
}

export function ExpertDesk({ workspaceId }: { workspaceId: string }) {
  const [params, setParams] = useSearchParams();
  const tab: Tab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') as Tab : 'discuss';
  const [version, setVersion] = useState(0);
  const [target, setTarget] = useState<DiscussTarget | null>(null);
  // version 变化即重读总览（研讨结束后刷新研讨记录）
  const loadDesk = useCallback((signal: AbortSignal) => readDesk(signal), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadDebates = useCallback((signal: AbortSignal) => readDiscussions(signal), []);
  const { data: desk, notice } = useDirectory(loadDesk);
  const { data: debatesRaw } = useDirectory(loadDebates);
  const [saved, setSaved] = useState<Record<string, Discussion>>({});
  const debates = debatesRaw?.map(d => saved[d.id] ?? d);
  const pending = (debates ?? []).filter(d => d.review == null).length;
  const pick = (key: Tab) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (key === 'discuss') next.delete('tab'); else next.set('tab', key);
    return next;
  }, { replace: true });
  const b = desk?.backlog;
  return <DiscussContext.Provider value={setTarget}><section className="channel-section expert-desk">
    <div className="expert-summary">
      <p>{b ? <>会议里有 <b>{b.open_questions}</b> 个问题未决，<b>{b.overdue_paths}</b> 条放弃的路径已过复查日，<b>{b.key_assumptions}</b> 个支撑决策的前提还没验证。</> : '专家顾问'}</p>
      <button type="button" className="expert-start" onClick={() => setTarget({ topic: '', source: null, lead: null, label: '' })}>发起研讨 <ArrowRight size={15} /></button>
    </div>
    <div className="expert-tabs" role="tablist" aria-label="专家频道">
      {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key}
        onClick={() => pick(key)}>{label}{key === 'review' && b && (b.overdue_paths + pending) > 0 && <small> {b.overdue_paths + pending}</small>}</button>)}
    </div>
    <div role="tabpanel">
      {notice || (desk && (tab === 'discuss' ? <DiscussPanel desk={desk} debates={debates} />
        : tab === 'research' ? <ResearchPanel desk={desk} />
        : tab === 'review' ? <ReviewPanel desk={desk} debates={debates} onSaved={d => setSaved(s => ({ ...s, [d.id]: d }))} />
        : <RosterPanel desk={desk} debates={debates} workspaceId={workspaceId} />))}
    </div>
    {target && desk && <DiscussDrawer key={target.topic + target.label} target={target} roster={desk.roster}
      onClose={() => setTarget(null)} onDone={() => setVersion(v => v + 1)} />}
  </section></DiscussContext.Provider>;
}
