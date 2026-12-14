import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import client from '../../../../api/client';
import { ExpertBody, useDirectory } from './DirectoryFeeds';

// 专家频道：研讨（按议题、分歧两种看法读同一次研讨）、判断回看、名录。
// 研讨只读取本工作区发起的记录；更早的辩论没有工作区归属，仍在原辩论页。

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

const tabs = [['discuss', '研讨'], ['review', '判断回看'], ['roster', '名录']] as const;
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
  if (!items.length) return <div className="expert-empty">
    <p>还没有本工作区的研讨。写下一个待决的问题，请两到四位顾问各自表态、互相质疑。</p>
    <Link to="/expert-debate">发起研讨 <ArrowRight size={15} /></Link>
  </div>;
  return <div className="expert-cards">{items.map(item => <DiscussionCard key={item.id} item={item}
    open={open === item.id} onToggle={() => setOpen(v => v === item.id ? undefined : item.id)} />)}</div>;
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

function Review({ items, onSaved }: { items: Discussion[]; onSaved: (d: Discussion) => void }) {
  if (!items.length) return <p className="desk-muted">研讨之后，可以在这里回看当时的结论是否成立。</p>;
  const ordered = [...items.filter(d => d.review == null), ...items.filter(d => d.review != null)];
  return <div className="expert-cards">{ordered.map(item => <ReviewCard key={item.id} item={item} onSaved={onSaved} />)}</div>;
}

export function ExpertDesk({ workspaceId }: { workspaceId: string }) {
  const [params, setParams] = useSearchParams();
  const tab: Tab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') as Tab : 'discuss';
  const read = useCallback((signal: AbortSignal) => readDiscussions(signal), []);
  const { data, notice } = useDirectory(read);
  const [saved, setSaved] = useState<Record<string, Discussion>>({});
  const items = (data ?? []).map(d => saved[d.id] ?? d);
  const pending = items.filter(d => d.review == null).length;
  const pick = (key: Tab) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (key === 'discuss') next.delete('tab'); else next.set('tab', key);
    return next;
  }, { replace: true });
  return <section className="channel-section expert-desk">
    <div className="expert-summary">
      <p>{data ? items.length ? <>本工作区有 <b>{items.length}</b> 次研讨{pending ? <>，<b>{pending}</b> 条结论待回看。</> : '，结论都已回看。'}</>
        : '从一个待决的问题开始，请几位顾问各自表态。' : '专家研讨'}</p>
      <Link to="/expert-debate">发起研讨 <ArrowRight size={15} /></Link>
    </div>
    <div className="expert-tabs" role="tablist" aria-label="专家频道">
      {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key}
        onClick={() => pick(key)}>{label}{key === 'review' && pending > 0 && <small> {pending}</small>}</button>)}
    </div>
    <div role="tabpanel">
      {tab === 'roster' ? <ExpertBody workspaceId={workspaceId} /> : notice || (tab === 'discuss'
        ? <Discuss items={items} />
        : <Review items={items} onSaved={d => setSaved(s => ({ ...s, [d.id]: d }))} />)}
    </div>
  </section>;
}
