import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { debateLink } from './DirectoryFeeds';
import { DiscussContext, targetOfItem, targetOfTopic, type DiscussTarget } from './discussTarget';

// 专家频道卡片：印章头像、主理人、议题卡、深度研究卡、顾问卡。
export type Lead = { id: string; reason: string } | null;
export type DeskItem = {
  kind: 'question' | 'tension' | 'assumption' | 'risk' | 'insight' | 'ask';
  title: string; detail: string; meta: string; meeting: string | null; decisions?: string[]; lead: Lead;
  meetingId?: string; answers?: Array<{ name: string; simulated: boolean; text: string }>;
};
export type ResearchTopic = {
  tier: string; title: string; action: string; mechanism: string; counterClaim: string;
  lossIfWrong: string; responsible: string; sides: string[]; lead: Lead;
};
export type RosterExpert = {
  id: string; name: string; initials: string; title: string; domain: string; level: string;
  quote: string; blind: string; dims: string[];
};

const hue = (key: string) => [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export function Seal({ name, initials, domain, size = 'l' }: { name: string; initials?: string; domain?: string; size?: 'xs' | 's' | 'm' | 'l' }) {
  return <span className={'seal s-' + size} style={{ '--h': hue(domain || name) } as React.CSSProperties} aria-hidden>
    {(initials || name || '?').slice(0, 1)}
  </span>;
}

export function LeadLine({ lead, roster }: { lead: Lead; roster: RosterExpert[] }) {
  const person = lead && roster.find(r => r.id === lead.id);
  if (!lead || !person) return <span className="lead none">暂无对口顾问</span>;
  return <span className="lead" title={person.title || person.domain + '顾问'}>
    <Seal name={person.name} initials={person.initials} domain={person.domain} size="xs" />
    <b>{person.name}</b><i>主理</i><small>{lead.reason}</small>
  </span>;
}

const lenses = { question: ['issue', '议题'], insight: ['issue', '议题'], ask: ['issue', '追问'], tension: ['split', '分歧'], assumption: ['assume', '假设'], risk: ['pre', '预演'] } as const;
const sources = { question: '未决问题', tension: '张力', assumption: '关键前提', risk: '风险', insight: '对我行启示', ask: '问' } as const;

// 频道里有研讨抽屉时就地研讨；单独使用卡片时退回原发起研讨页
function Ask({ target, label }: { target: DiscussTarget; label: string }) {
  const open = useContext(DiscussContext);
  return open ? <button type="button" onClick={() => open(target)}>{label}</button>
    : <Link to={debateLink(target.topic, target.lead ? [target.lead] : [])}>{label}</Link>;
}

function Acts({ target, lead, roster }: { target: DiscussTarget; lead: Lead; roster: RosterExpert[] }) {
  return <div className="desk-acts">
    <LeadLine lead={lead} roster={roster} />
    <Ask target={target} label="请专家补充" />
  </div>;
}

export function TopicCard({ item, origin, roster }: { item: DeskItem; origin: string; roster: RosterExpert[] }) {
  const [tone, label] = lenses[item.kind];
  const meta = [origin + ' · ' + sources[item.kind], item.meta, item.meeting].filter(Boolean).join(' · ');
  return <article className="desk-card">
    <div className="desk-meta">{meta}</div>
    <h3>{item.title}</h3>
    <div className="lens"><span className={'tag t-' + tone}>{label}</span><div className="body">
      {item.detail}
      {item.decisions?.length ? <ul>{item.decisions.map(d => <li key={d}>{d}</li>)}</ul> : null}
    </div></div>
    {item.answers?.length ? <details>
      <summary>{item.answers.map(a => a.name + (a.simulated ? '（模拟）' : '')).join('、')} 的回答</summary>
      {item.answers.map((a, i) => <p key={i}><b>{a.name}{a.simulated ? '（模拟，非本人发言）' : ''}</b>：{a.text}</p>)}
      {item.meetingId && <Link to={'/meeting/' + item.meetingId}>回到会议继续问</Link>}
    </details> : null}
    <Acts target={targetOfItem(item)} lead={item.lead} roster={roster} />
  </article>;
}

const firstSentence = (text: string, max = 70) => {
  for (const sep of ['；', '。', '2)', '②']) {
    const i = text.indexOf(sep, 12);
    if (i > 0 && i < max) return text.slice(0, i + (sep.length === 1 ? 1 : 0));
  }
  return text.length > max ? text.slice(0, max) + '…' : text;
};

export function ResearchCard({ topic, roster }: { topic: ResearchTopic; roster: RosterExpert[] }) {
  const split = topic.counterClaim || topic.sides.map(s => '「' + s + '」').join(' ');
  const rows = [['split', '分歧', split], ['pre', '预演', topic.lossIfWrong],
    ['assume', '机制', topic.counterClaim ? topic.mechanism : ''], ['issue', '行动', topic.action]].filter(r => r[2]);
  return <article className="desk-card">
    <div className="desk-meta">{topic.tier && <span className="tier">{topic.tier}</span>}{topic.responsible && '负责：' + topic.responsible}</div>
    <h3>{topic.title}</h3>
    {topic.action && <p className="desk-lead">{firstSentence(topic.action)}</p>}
    {rows.length > 0 && <details><summary>分歧 · 误判代价 · 机制 · 完整行动</summary>
      {rows.map(([tone, label, body]) => <div className="lens" key={label}><span className={'tag t-' + tone}>{label}</span><div className="body">{body}</div></div>)}
    </details>}
    <Acts target={targetOfTopic(topic)} lead={topic.lead} roster={roster} />
  </article>;
}

export function ExpertCard({ person, joined }: { person: RosterExpert; joined: number }) {
  return <article className="person">
    <div className="who"><Seal name={person.name} initials={person.initials} domain={person.domain} />
      <div><h3>{person.name}{person.level === 'senior' && <span className="badge gold">特级</span>}</h3>
        <div className="title">{person.title || person.domain + '顾问'}</div>
        {person.domain && <span className="badge">{person.domain}</span>}</div></div>
    {person.quote && <blockquote>{person.quote}</blockquote>}
    {person.dims.length > 0 && <div className="row"><span className="k">擅长场合</span>
      <div className="chips">{person.dims.map(d => <span className="chip" key={d}>{d}</span>)}</div></div>}
    {person.blind && <div className="row"><span className="k warn">盲点</span><div className="v">{person.blind}</div></div>}
    <div className="foot"><span>{joined ? '参与 ' + joined + ' 次研讨' : '尚未参与本区研讨'}</span>
      <Ask target={{ topic: '', source: null, lead: person.id, label: person.name + ' 主理' }} label="请他参与" /></div>
  </article>;
}
