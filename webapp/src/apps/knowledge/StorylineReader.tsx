import { LineExecution } from './LineExecution';
import { ContentSkeleton } from '../../shared/LoadingFrame';
// 每次选择故事线都单独挂载，避免上一次的异步分析或因果边出现在新故事线下。
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Settings2 } from 'lucide-react';
import { nodeLink } from '../../shared/appLinks';
import { ReadingEvidence, type ReadingReview } from './ReadingList';
import { PerspectiveEvidence } from './StorylinePerspectives';
import { savedMode, spineMode, SpineViews, type SpineMode } from './SpineViews';
import { growthNames } from './graphApi';
import { knowledgeApi, KnowledgeRequestError } from './knowledgeApi';
import { withKnowledgeReturn } from '../../shared/knowledgeReturn';
import { isSourceKind, sourceKindLabel } from './sourceKinds';
import { storiesApi, type Card, type Detail, type StoryContext } from './storiesApi';
import { StorylineAxisPanel } from './StorylineAxisPanel';
import { StorylineAnalysisPanel } from './StorylineAnalysisPanel';
import { EvidenceAskButton } from './KnowledgeEvidenceAsk';
import { StorylineAsk } from './StorylineAsk';
import { mergeNote, tidyStorylineMembers } from './storylineMembers';
import {
  sortStorylineMembersByTime,
  unifyCausalEdges,
  type StorylineCausalEdge,
  type StorylineMemberItem,
  type StorylineSynthesisView,
} from './storylinesModel';

interface Props {
  card: Card;
  review?: ReadingReview;
  angleNote?: React.ReactNode;
  hideAsk?: boolean;
  context: StoryContext;
  onSelect: (key: string) => void;
}

export function StorylineReader({ card, context, onSelect, angleNote, review, hideAsk }: Props) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.pathname + location.search;
  const { scopeId } = context;
  const query = scopeId ? '?' + new URLSearchParams({ scopeId }) : '';
  const virtual=card.key.startsWith('angle:');
  const projected=virtual||card.key.startsWith('curated:');
  const manage = withKnowledgeReturn('/kb/storylines/full/' + encodeURIComponent(card.key) + query, from);
  const [members, setMembers] = useState<StorylineMemberItem[] | null>(null);
  const [rich, setRich] = useState<Detail | null>(null);
  const [causal, setCausal] = useState<StorylineCausalEdge[]>([]);
  const [failed, setFailed] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [revision, refresh] = useState(0);
  const [synthesis, setSynthesis] = useState<StorylineSynthesisView | null>(null);
  const [generating, setGenerating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // 显式视图链接优先，初次打开时固定回退值，避免后退时被后来保存的偏好覆盖。
  const [initialMode] = useState(savedMode);
  const [lastMode, setLastMode] = useState(initialMode);
  const explicit = spineMode(params.get('view'));
  const mode = explicit ?? initialMode;
  const detailTab = params.get('tab');
  const tab = !explicit && (detailTab === 'execution' || detailTab === 'analysis' || detailTab === 'evidence')
    ? detailTab : 'spine';
  const setMode = (next: SpineMode) => {
    try { localStorage.setItem('kb_spine_view', next); } catch { /* URL 仍可用 */ }
    const updated = new URLSearchParams(params);
    updated.set('view', next);
    updated.delete('tab');
    setParams(updated);
  };
  const setTab = (next: string) => {
    if (next === tab) return;
    if (tab === 'spine') setLastMode(mode);
    const updated = new URLSearchParams(params);
    if (next === 'spine') updated.set('view', lastMode);
    else updated.delete('view');
    if (next !== 'execution') {
      for (const field of ['issue', 'version', 'ledger']) updated.delete(field);
    }
    if (next === 'execution' || next === 'analysis' || next === 'evidence') updated.set('tab', next);
    else updated.delete('tab');
    setParams(updated);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    setDegraded(false);
    // 扩展详情已包含全部成员、日期和会议分组。只有它暂时不可用时才重读基础视图。
    async function read() {
      try {
        const { data } = await storiesApi.detail(context, card.key, signal);
        if (signal.aborted) return;
        if (!Array.isArray(data.members)) throw new Error('缺少故事线成员');
        setRich(data);
        setMembers(data.members);
      } catch (error) {
        if (signal.aborted) return;
        if (virtual) throw error;
        if (error instanceof KnowledgeRequestError && error.status < 500) throw error;
        const { data } = await knowledgeApi.getStorylineDetail(card.key, context, signal);
        if (signal.aborted) return;
        setRich(null);
        setMembers(data.members);
        setDegraded(true);
      }
    }
    read().catch(() => { if (!signal.aborted) setFailed(true); });
    if (/^[0-9a-f-]{36}$/i.test(card.key)) {
      knowledgeApi.getStorylineCausality(card.key, signal)
        .then((data) => {
          const edges = (data as { edges?: unknown }).edges;
          if (!signal.aborted && Array.isArray(edges)) setCausal(edges);
        })
        .catch(() => { if (!signal.aborted) setDegraded(true); });
    }
    return () => controller.abort();
  }, [card.key, context, revision]);

  const generate = async () => {
    if (generating) return;
    setGenerating(true);
    setNote(null);
    try {
      const r = await knowledgeApi.synthesizeStoryline(card.key);
      if (r.jobStatus === 'generated' || r.jobStatus === 'cached') {
        setSynthesis({
          judgment: r.judgment,
          conclusions: r.conclusions ?? [],
          keyFacts: r.keyFacts ?? [],
          fiveW2H: r.fiveW2H ?? {},
          factCheck: { claims: r.factCheck?.claims ?? [] },
          consensus: { agreements: r.consensus?.agreements ?? [], divergences: r.consensus?.divergences ?? [] },
          source: r.source,
        });
      } else if (r.jobStatus === 'disabled') {
        setNote('分析任务尚未启用，请联系工作区管理员。');
      } else if (r.jobStatus === 'limited') {
        setNote('今日生成额度已用完，明天再试。');
      } else if (!r.jobStatus) {
        setNote('未找到故事线或返回异常，请刷新后重试。');
      } else {
        setNote('这条故事线正在生成分析，请稍后刷新。');
      }
    } catch (e) {
      setNote(`生成失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setGenerating(false);
    }
  };

  const shown = useMemo(() => tidyStorylineMembers(members ?? []), [members]);
  const edges = useMemo(() => unifyCausalEdges(causal, rich?.causality?.edges), [causal, rich]);
  const evidenceUrl = (kind: StorylineMemberItem['kind'], id: string) =>
    withKnowledgeReturn(nodeLink(id, kind, scopeId), from);
  const openNode = (kind: string, id: string) => {
    if (isSourceKind(kind)) navigate(evidenceUrl(kind, id));
  };
  const goal = rich?.goal?.text?.trim();

  return (
    <article className="kb-story-reader">
      <header>
        <div className="kb-story-kicker">
          <span>{card.subjectNames.join(' · ') || '未归属'}</span>
          <span className="kb-story-status">{card.status === 'dirty' ? '归属待核' : growthNames[card.status] ?? card.status}</span>
          {virtual ? <span>自由视角</span> : <Link className="kb-story-manage" to={manage} title="确认目标、管理成员、生成信息图">
            <Settings2 size={15} aria-hidden="true" /> 管理
          </Link>}
        </div>
        <h2>{card.label}</h2>
        {angleNote}
        {card.reading ? <ReadingEvidence reading={card.reading} review={review} /> : card.perspective && <PerspectiveEvidence view={card.perspective} onSelect={onSelect} />}
        {virtual && rich && goal && <p className="kb-story-goal">{goal}</p>}
        {!virtual && rich && <p className="kb-story-goal">{goal || '目标待确认'}{goal && !rich.goal.confirmed && '（待确认）'}</p>}
        <div className="kb-story-facts">
          <span>{card.memberCount} 份原始证据</span>
          <span>信号分 {card.signal.score5.toFixed(1)}{card.signal.tier === 'high' && ' · 高信号'}</span>
          {!card.content.qualified && <span title={card.content.reasons?.join('、')}>尚未达到成文标准</span>}
          {card.lastAt && <span>最近活跃 {card.lastAt.slice(0, 10)}</span>}
        </div>
        {!virtual && !hideAsk && (
          <StorylineAsk key={card.key} ctx={context} lineKey={card.key} lineLabel={card.label} />
        )}
      </header>
      <div role="group" aria-label="故事线视图" className="kb-story-views">
        {[
          ['spine', '脉络'], ['analysis', '分析'], ['execution', '执行跟踪'],
          ['evidence', members ? `证据 ${shown.length}` : '证据'],
        ].map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)} aria-pressed={tab === key}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'execution' && <LineExecution lineKey={card.key} context={context} onSelect={onSelect} />}
      {tab !== 'execution' && (failed || degraded) && (
        <div className="kb-story-message" role="alert">
          {failed ? '故事线详情加载失败。' : '部分分析或关联数据未能加载。'}
          <button type="button" onClick={() => refresh((v) => v + 1)}>重试</button>
        </div>
      )}
      {tab !== 'execution' && !failed && !members && <ContentSkeleton variant="detail" rows={6} label="正在加载故事线详情…" showBar />}
      {tab !== 'execution' && members && (
        <div className="kb-story-panel">
          {tab === 'analysis' ? (
            <>
              {projected ? <AngleAnalysis members={members} href={evidenceUrl}/> : <StorylineAnalysisPanel richDetail={rich} memberCount={card.memberCount} synthesis={synthesis}
                generating={generating} generateNote={note} onGenerate={generate} />}
              <StorylineAxisPanel members={members} href={evidenceUrl} />
            </>
          ) : tab === 'evidence' ? (
            <StorylineEvidence shown={shown} folded={members.length - shown.length} evidenceUrl={evidenceUrl} />
          ) : (
            <SpineViews mode={mode} onChange={setMode} detail={{ label: card.label, members }} displayMembers={shown} edges={edges} stages={[]}
              richDetail={rich} onOpenNode={openNode} onOpenStoryline={onSelect} />
          )}
        </div>
      )}
    </article>
  );
}

function StorylineEvidence({ shown, folded, evidenceUrl }: {
  shown: StorylineMemberItem[];
  folded: number;
  evidenceUrl: (kind: StorylineMemberItem['kind'], id: string) => string;
}) {
  const items = sortStorylineMembersByTime(shown);
  const undated = items.filter((m) => !m.at).length;
  if (!items.length) return <p className="kb-story-message">暂无证据。</p>;
  return (
    <>
      <p className="kb-story-facts">
        按时间排序{undated > 0 && ` · ${undated} 份缺日期，排在最后`}
        {folded > 0 && ` · 已折叠 ${folded} 条重复或相似记录`}
      </p>
      <ol className="kb-story-evidence">
        {items.map((item) => (
          <li key={item.kind + ':' + item.id}>
            <Link to={evidenceUrl(item.kind, item.id)}>
              <span title={item.dateFlag === 'future' ? '原日期晚于今天，已按无日期显示' : undefined}>
                {item.at ? item.at.slice(0, 10) : '无日期'}
              </span>
              <strong>{item.title || '未命名证据'}</strong>
              <span>{sourceKindLabel(item.kind, item.signalType)}</span>
              {mergeNote(item) && <small>{mergeNote(item)}</small>}
            </Link>
            <EvidenceAskButton
              meetingId={item.meetingId}
              meetingTitle={item.at ? `${item.at.slice(0, 10)} 来源会议` : '来源会议'}
              focus={{
                kind: sourceKindLabel(item.kind, item.signalType),
                title: item.title || '未命名证据',
                turns: item.turn ? [item.turn] : undefined,
              }}
            />
          </li>
        ))}
      </ol>
    </>
  );
}

function AngleAnalysis({
  members,
  href,
}: {
  members: StorylineMemberItem[];
  href: (kind: StorylineMemberItem['kind'], id: string) => string;
}) {
  const groups = new Map<string, StorylineMemberItem[]>();
  for (const m of sortStorylineMembersByTime(members)) {
    const label = sourceKindLabel(m.kind, m.signalType);
    groups.set(label, [...(groups.get(label) ?? []), m]);
  }
  return (
    <section aria-label="视角分析">
      <p>共 {members.length} 条依据，按业务类型和时间梳理。</p>
      {[...groups].map(([label, items]) => (
        <section key={label}>
          <h4>
            {label} · {items.length}
          </h4>
          <ol className="kb-story-evidence">
            {items.map((m) => (
              <li key={m.kind + m.id}>
                <Link to={href(m.kind, m.id)}>
                  <span>{m.at?.slice(0, 10)}</span>
                  <strong>{m.title}</strong>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
}
