import { IssueReview, type IssueBasis } from './IssueReview';
import { IssueGroups } from './IssueGroups';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { knowledgeRequest } from './knowledgeApi';
import { isSourceKind } from './sourceKinds';
import './storyline-board.css';

export type Evidence = {
  id: string;
  kind: string;
  text: string;
  meetingId?: string;
  anchors?: number[];
  owner?: string;
  due?: string;
  state?: string;
  at?: string;
  reasons?: string[];
  reviewReason?: string;
};
type Fact = Evidence & { sources: Evidence[] };
export type Line = {
  key: string;
  lineId: string;
  label: string;
  version: string;
  meetingCount: number;
  sourceCount: number;
  stalled: boolean;
  current: Fact[];
  attention: Fact[];
  issues: {
    key: string;
    label: string;
    facts: Fact[];
    basis?: IssueBasis[];
    issueId?: string;
    issueAliases?: string[];
    evolution?: { meetingCount: number; currentIds: string[]; replacedIds: string[] };
  }[];
  decisionLinks?: { id: string; priorId: string; rel: 'based_on' | 'reaffirms' | 'same_as' }[];
  changes: { id: string; kind: string; type: string }[];
};
type Profile = {
  id: string;
  name: string;
  history: { role: string | null; date: string | null; meetingId: string; projects: string[]; matched: string }[];
};
export type BoardData = {
  availability?:Record<'signals'|'subjects'|'growth','enabled'|'disabled'|'unknown'>;
  choices?:{lineId:string,label:string}[];
  profiles?: Profile[];
  items: Line[];
  total: number;
  version: string;
  totals: { sources: number; assigned: number; actions: number };
  unassigned: Evidence[];
  issueMode?: 'local' | 'stage' | 'fallback';
  reviewIssues?: { key: string; sources: string[]; basis: IssueBasis[]; meetingCount: number }[];
  followUps?: { decisionId: string; actions: { id: string; basis: 'implements' | 'turn' | 'agenda' }[] }[];
};
type View = 'meeting' | 'knowledge';
export function boardLink(view: View, params: URLSearchParams, key?: string | null) {
  const q = new URLSearchParams(params);
  if (key) q.set('line', key);
  q.set('view', 'execution');
  if (view === 'meeting') q.set('tab', 'topics');
  else q.delete('tab');
  return (view === 'meeting' ? '/meeting/scopes' : '/kb/storylines') + '?' + q;
}
const labels: Record<string, string> = {
  risk: '风险',
  pending: '待确认',
  overdue: '逾期',
  unowned: '无主',
  disagreement: '分歧或反证',
  question: '问题',
  commitment: '承诺',
  decision: '决议',
  tension: '分歧',
  counterfactual: '备选',
  assumption: '假设',
  judgment: '判断',
  document: '文档',
  discussion: '讨论',
  added: '新增',
  repeat: '复述',
  completed: '完成',
  withdrawn: '撤回',
  backfill: '补录',
  replaced: '替代',
};
function Row({ fact }: { fact: Evidence }) {
  return (
    <li data-ledger={fact.kind + ':' + fact.id}>
      <b>{(fact.reasons ?? [fact.kind]).map((r) => labels[r] ?? r).join(' · ')}</b> {fact.text}
      {fact.reviewReason === 'project-conflict' && <small> · 项目归属冲突，待核对</small>}
      {fact.owner && <span> · {fact.owner}</span>}
      {fact.due && <span> · 截止 {fact.due.slice(0, 10)}</span>}
      {fact.at && <small> {fact.at.slice(0, 10)}</small>}
      {fact.meetingId && <Link to={meetingTranscriptTurnLink(fact.meetingId, fact.anchors?.[0])}> 原文</Link>}
    </li>
  );
}
export function Rows({ facts }: { facts: Evidence[] }) {
  return (
    <ul>
      {facts.map((f) => (
        <Row key={f.kind + f.id} fact={f} />
      ))}
    </ul>
  );
}
function DecisionLinks({ line }: { line: Line }) {
  if (!line.decisionLinks?.length) return null;
  const facts = line.issues.flatMap(i => i.facts.flatMap(f => f.sources));
  const decisions = new Map(facts.filter(f => f.kind === 'decision').map(f => [f.id, f]));
  const labels = { based_on: '基于', reaffirms: '重申', same_as: '同一事项' };
  const links = line.decisionLinks.flatMap(({id, priorId, rel}) => {
    const from = decisions.get(priorId), to = decisions.get(id);
    return from && to ? [{from, to, rel}] : [];
  });
  if (!links.length) return null;
  function source(f: Evidence) {
    return f.meetingId ? <Link to={meetingTranscriptTurnLink(f.meetingId, f.anchors?.[0])}>{f.text}</Link> : f.text;
  }
  return (
    <details>
      <summary>跨会决策关系（{links.length}）</summary>
      <ul>{links.map(({from, to, rel}) => (
        <li key={from.id + ':' + to.id + ':' + rel}>
          {links.some(l => l.from.id === from.id && l.to.id !== to.id) && <b>分支 </b>}
          {links.some(l => l.to.id === to.id && l.from.id !== from.id) && <b>汇合 </b>}
          {source(to)} · {labels[rel]} · {source(from)}
        </li>
      ))}</ul>
    </details>
  );
}
function Card({ line, view }: { line: Line; view: View }) {
  const [params] = useSearchParams();
  const targeted = [line.key, line.lineId].includes(params.get('line') ?? '');
  const issue = targeted ? params.get('issue') : null;
  function issueLink(id: string) {
    const q = new URLSearchParams(params);
    for (const key of ['boardPage', 'ledger', 'version']) q.delete(key);
    q.set('issue', id);
    return boardLink(view, q, line.lineId);
  }
  const requested = params.get('line') === line.lineId && params.get('version');
  const ledger = requested && params.get('ledger');
  const referenced = ledger
    ? line.issues.flatMap((i) => i.facts.flatMap((f) => f.sources)).filter((f) => f.kind + ':' + f.id === ledger)
    : [];
  const detail = new URLSearchParams(params);
  detail.delete('version');
  detail.delete('ledger');
  detail.delete('issue');
  detail.set('line', line.key);
  detail.delete('view');
  detail.delete('tab');
  detail.delete('q');
  const meetingOnly=detail.get('source')==='meeting';
  if(meetingOnly)detail.delete('source');
  const changes = new Map(line.changes.map((c) => [c.kind + ':' + c.id, c.type]));
  const recent = line.issues
    .flatMap((i) => i.facts.flatMap((f) => f.sources))
    .flatMap((f) => {
      const change = changes.get(f.kind + ':' + f.id);
      return change && change !== 'repeat' ? [{ ...f, reasons: [change] }] : [];
    });
  return (
    <article>
      <header>
        <h3>{line.label}</h3>
        <small>
          {line.meetingCount} 场会议 · {line.sourceCount} 条证据 {line.stalled ? ' · 停滞' : ''}
        </small>
      </header>
      {requested && requested !== line.version && <p role="status">引用后证据已更新，以下为当前可见版本。</p>}
      {referenced.length > 0 && (
        <section>
          <strong>规划引用的账本事项</strong>
          <Rows facts={referenced} />
        </section>
      )}
      {params.has('since') && (
        <section>
          <strong>这段时间的变化</strong>
          {recent.length ? <Rows facts={recent} /> : <p>没有实质变化</p>}
        </section>
      )}
      {line.current.length > 0 && (
        <section>
          <strong>当前决议</strong>
          <Rows facts={line.current} />
        </section>
      )}
      {line.attention.length > 0 && (
        <section className="sl-action">
          <strong>需要跟进</strong>
          <Rows facts={line.attention} />
        </section>
      )}
      <DecisionLinks line={line} />
      <IssueGroups issues={line.issues} Rows={Rows} target={issue} issueLink={issueLink} />
      <footer>
        {view === 'meeting' && issue && (
          <Link to={boardLink('knowledge', params, line.lineId)}>在知识库查看子议题</Link>
        )}
        <Link to={'/kb/storylines?' + detail}>{meetingOnly?'切换到综合来源查看知识脉络与证据':'知识脉络与证据'}</Link>
        {view === 'knowledge' && params.has('scopeId') && (
          <Link to={boardLink('meeting', targeted ? params : detail, line.lineId)}>在会议中查看</Link>
        )}
      </footer>
    </article>
  );
}
function RoleHistory({ profile }: { profile: Profile }) {
  const last = new Map<string, string | null>();
  const changes = profile.history.filter((h) => {
    const project = JSON.stringify(h.projects);
    if (last.has(project) && (!h.role || h.role === last.get(project))) return false;
    last.set(project, h.role);
    return true;
  });
  return (
    <section>
      <strong>{profile.name}</strong>
      <ul>
        {changes.map((h) => (
          <li key={h.meetingId}>
            {h.date?.slice(0, 10)} {h.projects.join('、')} · {h.role ?? '首次提及'}
            {h.matched !== profile.name && <small>（{h.matched}）</small>}
            <Link to={meetingTranscriptTurnLink(h.meetingId)}> 原文</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function BoardContent({ data, view = 'knowledge' }: { data: BoardData; view?: View }) {
  const index = new Map(data.unassigned.map((f) => [f.kind + ':' + f.id, f]));
  const shown = new Set<string>();
  const basisLabels = { implements: '已关联', agenda: '同一议程，待核对', turn: '同一段原文，待核对' };
  const groups = (data.followUps ?? []).flatMap((g) => {
    const decision = index.get('decision:' + g.decisionId);
    if (!decision) return [];
    const actions = g.actions.flatMap((a) => {
      const fact = index.get('commitment:' + a.id);
      if (!fact || shown.has(a.id)) return [];
      shown.add(a.id);
      return [{ ...fact, reasons: [basisLabels[a.basis]] }];
    });
    return actions.length ? [{ decision, actions }] : [];
  });
  const critical = data.unassigned.filter(
    (f) =>
      !(f.kind === 'commitment' && shown.has(f.id)) &&
      ['risk', 'tension', 'commitment', 'question'].includes(f.kind) &&
      !['done', 'cancelled', 'closed', 'resolved'].includes(f.state ?? ''),
  );
  return (
    <>
      <p>
        {data.total} 条故事线 · {data.totals.assigned} / {data.totals.sources} 条证据已归线 · {data.totals.actions}{' '}
        项承诺
      </p>
      {data.availability&&<small>{(['signals','subjects','growth'] as const).map(k=>({signals:'会议信号',subjects:'主体发现',growth:'故事线生长'}[k]+' '+{enabled:'已开启',disabled:'未开启',unknown:'未知'}[data.availability![k]])).join(' · ')}</small>}
      {!data.total && <p role="status">尚未形成故事线，已有事项可在下方核对。</p>}
      {groups.length > 0 && (
        <details className="sl-action" open>
          <summary>
            未归线的决策与行动（{groups.length} 项决策，{shown.size} 项行动）
          </summary>
          {groups.map(({ decision, actions }) => (
            <section key={decision.id}>
              <Rows facts={[decision]} />
              <Rows facts={actions} />
            </section>
          ))}
        </details>
      )}
      {critical.length > 0 && (
        <details className="sl-action" open={!data.total}>
          <summary>未归线的风险、问题与行动（{critical.length}）</summary>
          <Rows facts={critical} />
        </details>
      )}
      {data.issueMode === 'fallback' && <small role="status">本次未使用本地语义模型，已按会议证据归组。</small>}
      <IssueReview data={data} Rows={Rows} />
      {!!data.profiles?.length && (
        <details>
          <summary>主体与角色变化（{data.profiles.length}）</summary>
          {data.profiles.map((p) => (
            <RoleHistory key={p.id} profile={p} />
          ))}
        </details>
      )}
      {data.items.map((line) => (
        <Card key={line.lineId} line={line} view={view} />
      ))}
      {!!data.unassigned.length && (
        <details>
          <summary>全部未归线证据（{data.unassigned.length}）</summary>
          <Rows facts={data.unassigned} />
        </details>
      )}
    </>
  );
}
export function StorylineBoard({ view, scopeId }: { view: View; scopeId?: string }) {
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const q = new URLSearchParams({ workspaceId: workspaceId ?? '', limit: '20' });
  if (scopeId) q.set('scopeId', scopeId);
  const source = params.get('source');
  if (source === 'meeting') q.set('meetingOnly', 'true');
  else if (isSourceKind(source)) q.set('source', source);
  const first = params.get('line');
  if (first) q.set('first', first);
  const since = params.get('since') ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(since) && Number.isFinite(Date.parse(since)))
    q.set('since', new Date(since).toISOString());
  const page = Math.max(0, Number.parseInt(params.get('boardPage') ?? '0', 10) || 0);
  q.set('offset', String(page * 20));
  const request = '/knowledge/storylines/board?' + q;
  const [retry, setRetry] = useState(0);
  useEffect(()=>{
    if(typeof window==='undefined')return;
    const refresh=()=>{setResult(undefined);setRetry(n=>n+1)};
    window.addEventListener('mn-scope-changed',refresh);
    return ()=>window.removeEventListener('mn-scope-changed',refresh);
  },[]);
  const [result, setResult] = useState<{ request: string; data?: BoardData; failed?: boolean }>();
  useEffect(() => {
    if (!workspaceId) return;
    const c = new AbortController();
    knowledgeRequest<{ data: BoardData }>(request, 'GET', c.signal)
      .then(({ data }) => {
        if (!c.signal.aborted) setResult({ request, data });
      })
      .catch(() => {
        if (!c.signal.aborted) setResult({ request, failed: true });
      });
    return () => c.abort();
  }, [request, retry, workspaceId]);
  const previous = new URLSearchParams(params);
  previous.delete('view');
  previous.delete('boardPage');
  const change = (field: string, value: string) => {
    const next = new URLSearchParams(params);
    next.delete('boardPage');
    if (value) next.set(field, value);
    else next.delete(field);
    setParams(next);
  };
  const current = result?.request === request ? result : undefined;
  return (
    <div className="sl-board">
      <header>
        <h2>故事线 · 执行跟踪</h2>
        <Link to={'?' + previous}>{view === 'meeting' ? '原始议题' : '知识库索引'}</Link>
      </header>
      <div className="sl-tools">
        <label>
          从 <input type="date" value={since} onChange={(e) => change('since', e.target.value)} /> 看变化
        </label>
        <select aria-label="来源" value={source ?? ''} onChange={(e) => change('source', e.target.value)}>
          <option value="">全部可见来源</option>
          <option value="meeting">仅会议</option>
          <option value="meeting_question">会议问题</option>
          <option value="meeting_signal">会议信号</option>
          <option value="document">文档</option>
          <option value="discussion">讨论</option>
        </select>
      </div>
      {!workspaceId ? (
        <p>请选择工作区</p>
      ) : current?.failed ? (
        <p role="alert">
          执行跟踪读取失败。
          <button
            onClick={() => {
              setResult(undefined);
              setRetry((n) => n + 1);
            }}
          >
            重试
          </button>
        </p>
      ) : current?.data ? (
        <>
          {!page &&
            params.has('issue') &&
            !current.data.items.some((i) => i.lineId === first || i.key === first) && (
              <p role="status">当前范围内无法定位该子议题。</p>
            )}
          {!page && params.has('version') && !current.data.items.some((i) => i.lineId === first) && (
            <p role="status">当前范围内无法查看该规划引用。</p>
          )}
          {!!current.data.choices?.length&&<p role="status">旧链接对应多条故事线，请重选。{current.data.choices.map(c=><button key={c.lineId} onClick={()=>change('line',c.lineId)}>{c.label}</button>)}</p>}
          <button onClick={()=>{setResult(undefined);setRetry(n=>n+1)}}>重新读取故事线</button>
          <BoardContent data={current.data} view={view} />
          <footer>
            {page > 0 && <button onClick={() => change('boardPage', String(page - 1))}>上一页</button>}
            {(page + 1) * 20 < current.data.total && (
              <button onClick={() => change('boardPage', String(page + 1))}>下一页</button>
            )}
          </footer>
        </>
      ) : (
        <p role="status">正在读取故事线…</p>
      )}
    </div>
  );
}
