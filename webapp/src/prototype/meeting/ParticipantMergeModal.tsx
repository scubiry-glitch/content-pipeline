import './ParticipantMergeModal.css';
import { useEffect, useRef, useId, useMemo, useState } from 'react';
import { meetingNotesApi, type ParticipantReviewCandidate, type PersonRosterRow, type SpeakerClue } from '../../api/meetingNotes';
import { EvidenceSources } from '../../apps/meeting/person/IdentityEvidence';
import { useSpeakerAdvice } from './BatchSpeakerAdvice';
import { Icon } from './_atoms';

const stripParen = (s: string) => s.replace(/[（(].*?[)）]/g, '').trim();
const mapRosterRow = (x: PersonRosterRow): CandidatePerson => ({
  id: x.id, canonical_name: x.canonicalName, aliases: x.aliases ?? [], role: x.role, org: x.org, commitment_count: 0,
});

type Binding = {
  scopeId: string;
  kind: 'library' | 'project' | 'client' | 'topic' | 'meeting';
  name: string;
  slug: string;
};

type CandidatePerson = {
  id: string;
  canonical_name: string;
  aliases: string[];
  role: string | null;
  org: string | null;
  commitment_count: number;
};

const KIND_LABEL: Record<Binding['kind'], string> = {
  library: '库',
  project: '项目',
  client:  '客户',
  topic:   '议题',
  meeting: '单次会议',
};

export function ParticipantMergeModal({
  meetingId,
  participant,
  onClose,
  onMerged,
}: {
  meetingId: string;
  participant: { id: string; name: string; participantId?: string; sourceVersion?: string; canLearnAlias?: boolean; candidates?: ParticipantReviewCandidate[]; clues?: SpeakerClue[]; preferredName?: string };
  onClose: () => void;
  onMerged: (targetId: string) => void;
}) {
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [loadingBindings, setLoadingBindings] = useState(true);
  const [scopeId, setScopeId] = useState<string | null>(null);

  const [people, setPeople] = useState<CandidatePerson[]>([]);
  const [loadingPeople, setLoadingPeople] = useState(false);

  const [pendingTargetId, setPendingTargetId] = useState<string | null>(null);
  const { suggestions } = useSpeakerAdvice(meetingId, participant.participantId ?? participant.id, participant.sourceVersion);
  const names = [...new Set([
    participant.preferredName,
    ...suggestions.map(s => 'person' in s ? s.person.canonicalName : undefined),
    ...(participant.candidates ?? []).map(c => c.person.canonicalName),
    ...(participant.clues ?? []).map(c => c.related?.name),
    ...(participant.clues ?? []).map(c => c.name),
    ...suggestions.map(s => 'person' in s ? undefined : s.name),
  ].flatMap(n => n?.trim() ? [n.trim()] : []))];
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    el?.querySelector("h2")?.focus({ preventScroll: true });
    return () => el?.close();
  }, []);
  const choices = participant.candidates ?? [];
  const initial = choices.findIndex(c => c.person.canonicalName === names[0]);
  const [selected, setSelected] = useState(Math.max(0, initial));
  const choice = choices[selected];
  const attendance = (id: string) => choices.find(c => c.person.id === id && c.attendanceOnly);
  const action = (c?: ParticipantReviewCandidate) =>
    c?.attendanceRecorded ? '已登记参会' : c?.attendanceOnly ? '仅登记参会' : '确认是此人';
  const [searching, setSearching] = useState(initial < 0);
  const [filter, setFilter] = useState(names[0] ?? '');
  const [error, setError] = useState<string | null>(null);
  const [globalMode, setGlobalMode] = useState(true);
  const [globalPeople, setGlobalPeople] = useState<CandidatePerson[]>([]);
  const [loadingGlobal, setLoadingGlobal] = useState(names.length > 0);
  const [searchFailed, setSearchFailed] = useState(false);
  const [srcPool, setSrcPool] = useState<CandidatePerson[]>([]); // 全局按名解析源参会人
  const [learnAlias, setLearnAlias] = useState(false);
  const [creating, setCreating] = useState(false);
  const [mergeScope, setMergeScope] = useState<'meeting' | 'global'>('meeting'); // 默认只本场,避免泛指串场

  // 全局解析源参会人(scope people 可能漏掉无事实的人)
  useEffect(() => {
    const norm = stripParen(participant.name);
    meetingNotesApi.listPeopleRoster({ q: norm || participant.name, kind: 'person', limit: 10 })
      .then((r) => setSrcPool((r.items ?? []).map(mapRosterRow)))
      .catch(() => {});
  }, [participant.name]);

  // 全局候选(target)：按 filter 服务端搜索
  useEffect(() => {
    if (!searching || !globalMode) return;
    let cancelled = false;
    setLoadingGlobal(true);
    setSearchFailed(false);
    setGlobalPeople([]);
    const t = setTimeout(() => {
      meetingNotesApi.listPeopleRoster({ q: filter.trim() || undefined, kind: 'person', limit: 50 })
        .then((r) => { if (!cancelled) setGlobalPeople((r.items ?? []).map(mapRosterRow)); })
        .catch(() => { if (!cancelled) setSearchFailed(true); })
        .finally(() => { if (!cancelled) setLoadingGlobal(false); });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [globalMode, filter, searching]);

  // Bindings
  useEffect(() => {
    let cancelled = false;
    setLoadingBindings(true);
    meetingNotesApi.getMeetingScopeBindings(meetingId)
      .then((r) => {
        if (cancelled) return;
        // 优先 project / client / topic（library 通常含全库人物，太宽泛）
        const ranked = (r.items ?? []).slice().sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
        setBindings(ranked);
        setScopeId(ranked[0]?.scopeId ?? null);
      })
      .catch((e: any) => { if (!cancelled) setError(e?.message ?? String(e)); })
      .finally(() => { if (!cancelled) setLoadingBindings(false); });
    return () => { cancelled = true; };
  }, [meetingId]);

  // People in scope
  useEffect(() => {
    if (!scopeId) { setPeople([]); return; }
    let cancelled = false;
    setLoadingPeople(true);
    meetingNotesApi.listScopePeople(scopeId)
      .then((r) => { if (!cancelled) setPeople(r.items ?? []); })
      .catch((e: any) => { if (!cancelled) setError(e?.message ?? String(e)); })
      .finally(() => { if (!cancelled) setLoadingPeople(false); });
    return () => { cancelled = true; };
  }, [scopeId]);

  // participant.id 是 parse 标签 id(如 "p4"),不是 mn_people uuid。
  // 按名字/别名把参会人解析成真实 mn_people 记录(scope people ∪ 全局按名查到的)，拿到 fromId。
  const resolvedSource = useMemo(() => {
    const raw = participant.name;
    const norm = stripParen(raw);
    const pool = [...people, ...srcPool];
    return (
      pool.find((p) => p.canonical_name === raw) ??
      pool.find((p) => p.canonical_name === norm) ??
      pool.find((p) => stripParen(p.canonical_name) === norm) ??
      pool.find((p) => (p.aliases ?? []).some((a) => a === raw || a === norm || stripParen(a) === norm)) ??
      null
    );
  }, [people, srcPool, participant.name]);

  const candidates = useMemo(() => {
    const allowed = (p: CandidatePerson) => mergeScope === 'meeting' || p.id !== resolvedSource?.id;
    if (globalMode) return globalPeople.filter(allowed);
    const q = filter.trim().toLowerCase();
    return people
      .filter(allowed)
      .filter((p) => !q
        || p.canonical_name.toLowerCase().includes(q)
        || (p.aliases ?? []).some((a) => a.toLowerCase().includes(q)));
  }, [globalMode, globalPeople, people, filter, resolvedSource, mergeScope]);

  // 仅在用户可见的搜索词非空时允许新建。
  const createName = filter.trim();
  const recommended = participant.candidates?.some(c => c.person.canonicalName === createName);
  const exactExists = recommended || candidates.some((p) => p.canonical_name === createName)
    || resolvedSource?.canonical_name === createName;
  async function handleCreate() {
    if (!createName || merging || exactExists || loadingGlobal || searchFailed) return;
    if (!confirm(`新建「${createName}」的独立档案，并确认其为本场的「${participant.name}」？`)) return;
    setCreating(true);
    setError(null);
    try {
      const r = await meetingNotesApi.createPerson({ canonicalName: createName, meetingId });
      // 本场模式:新建后把本场标签绑定到新人物
      if (mergeScope === 'meeting') {
        await meetingNotesApi.bindParticipant(meetingId, { participantId: participant.participantId ?? participant.id, targetPersonId: r.person.id, sourceVersion: participant.sourceVersion, learnAlias: learnAlias || undefined });
      }
      onMerged(r.person.id); // 复用回调:刷新
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setCreating(false);
    }
  }

  async function handleMerge(targetId: string, targetName: string, meetingOnly = false, attendanceOnly = false) {
    const scoped = meetingOnly || mergeScope === 'meeting';
    if (scoped && attendance(targetId)?.attendanceRecorded) return;
    if (scoped && attendance(targetId)) attendanceOnly = true;

    // 本场:绑定本场标签→目标(不需要源人物,泛指也能用;有事实会顺带本场重指)
    if (scoped) {
      if (!confirm(attendanceOnly ? `登记「${targetName}」出席本场，保留「${participant.name}」声道待核？` : `将「${participant.name}」确认为「${targetName}」？\n本场发言和相关事项将归到此人名下。${learnAlias ? "同时记录长期花名。" : "其他会议不变。"}`)) return;
      setPendingTargetId(targetId);
      setError(null);
      try {
        await meetingNotesApi.bindParticipant(meetingId, { participantId: participant.participantId ?? participant.id, targetPersonId: targetId, attendanceOnly, sourceVersion: participant.sourceVersion, learnAlias: !attendanceOnly && scoped && learnAlias || undefined });
        onMerged(targetId);
      } catch (e: any) {
        setError(e?.message ?? String(e));
      } finally {
        setPendingTargetId(null);
      }
      return;
    }

    // 全局:整体合并(需要源人物)
    if (!resolvedSource) {
      setError(`找不到「${participant.name}」对应的人物记录，无法全局合并。请返回本场确认。`);
      return;
    }
    if (resolvedSource.id === targetId) {
      setError(`「${participant.name}」已经是「${targetName}」（同一人 / 已是其别名），无需再合并。`);
      return;
    }
    if (!confirm(`【所有场次·全局】把「${participant.name}」(实为「${resolvedSource.canonical_name}」)整体合并到「${targetName}」？\n全库所有场次的引用都改写、原 ID 删除。仅当确认是同一人时用。`)) return;
    setPendingTargetId(targetId);
    setError(null);
    try {
      await meetingNotesApi.mergePeople(targetId, { fromId: resolvedSource.id });
      onMerged(targetId);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setPendingTargetId(null);
    }
  }

  const merging = mergeScope === 'global';
  const busy = !!pendingTargetId || creating;
  const loading = globalMode ? loadingGlobal : loadingPeople;
  function switchView(mode: 'review' | 'search' | 'merge') {
    setError(null);
    setLearnAlias(false);
    setMergeScope(mode === 'merge' ? 'global' : 'meeting');
    setSearching(mode !== 'review' || !choice);
    setGlobalMode(true);
    setFilter(mode === 'merge' ? '' : choice?.person.canonicalName ?? names[0] ?? '');
    dialog.current?.querySelector("h2")?.focus({ preventScroll: true });
  }
  const alias = participant.canLearnAlias && !merging && (
    <label className="pr-alias">
      <input type="checkbox" checked={learnAlias} onChange={e => setLearnAlias(e.target.checked)} />
      同时保存「{participant.name}」为长期花名
    </label>
  );
  const clue = participant.clues?.find(c => c.name === filter);
  return (
    <dialog className="pr-dialog" ref={dialog} aria-labelledby={heading}
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}
      onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="pr-layout">
        <div className="pr-head">
          <h2 id={heading} tabIndex={-1}>{merging ? '全局人物合并' : searching ? '查找参会人' : '确认参会人'}</h2>
          {!merging && <span className="pr-badge">仅本场</span>}
          <button className="pr-close" aria-label="关闭" disabled={busy} onClick={onClose}><Icon name="x" size={19}/></button>
        </div>
        <div className="pr-body" key={merging ? 'merge' : searching ? 'search' : 'review'}>
          <div className="pr-source"><span>会议中的名称</span><strong>{participant.name}</strong></div>
          {!searching && choice ? <>
            {choices.length > 1 && <div className="pr-options" aria-label="切换候选人">
              {choices.map(({person}, i) => <button key={person.id} disabled={busy} aria-pressed={selected === i}
                onClick={() => { setSelected(i); setLearnAlias(false); setError(null); }}>{person.canonicalName}</button>)}
            </div>}
            <div className="pr-card" key={choice.person.id}>
              <div className="pr-person">
                <span className="pr-avatar" aria-hidden="true">{choice.person.canonicalName.slice(0, 1)}</span>
                <div><small>推荐人选</small><h3>{choice.person.canonicalName}</h3></div>
              </div>
              {(choice.person.org || choice.person.role) && <p>{[choice.person.org, choice.person.role].filter(Boolean).join(' · ')}</p>}
              <p>{choice.reasons.join('。')}</p>
              {!!choice.sources?.length && <details>
                <summary>查看推荐依据</summary>
                <EvidenceSources sources={choice.sources}/>
              </details>}
            </div>
            {!choice.attendanceOnly && alias}
            {!choice.attendanceOnly && choice.sources?.some(s => s.meetingId === meetingId) &&
              /^(?:说话人|发言人|speaker)\s*(?:\d+|[a-z])/iu.test(participant.name) &&
              <button className="pr-link" disabled={busy} onClick={() => handleMerge(choice.person.id, choice.person.canonicalName, true, true)}>
                仅登记参会，保留声道待核
              </button>}
          </> : <>
            {merging && <div className="pr-warning" role="alert">
              {resolvedSource ? <>将「{resolvedSource.canonical_name}」合并到所选档案，所有会议的引用和别名都会改写，原档案将被删除。</> :
                '找不到可合并的源档案，无法改写所有会议。'}
            </div>}
            {bindings.length > 0 && !loadingBindings && <select aria-label="查找范围" value={globalMode ? '' : scopeId ?? ''}
              onChange={e => { setGlobalMode(!e.target.value); if (e.target.value) setScopeId(e.target.value); }}>
              <option value="">全部花名册</option>
              {bindings.map(b => <option key={b.scopeId} value={b.scopeId}>{KIND_LABEL[b.kind]} · {b.name}</option>)}
            </select>}
            {!merging && names.length > 1 && <div className="pr-options">
              {names.map(n => <button key={n} aria-pressed={filter === n}
                onClick={() => { setFilter(n); setGlobalMode(true); }}>{n}</button>)}
            </div>}
            <label className="pr-search"><Icon name="search" size={18}/>
              <input type="search" aria-label="搜索人名或别名" placeholder="搜索人名或别名" value={filter}
                onChange={e => setFilter(e.target.value)}/>
            </label>
            {!merging && clue?.reason && <p>{clue.reason}</p>}
            {alias}
            <div className="pr-results" aria-live="polite">
              {loading ? <p>查找中…</p> : globalMode && searchFailed ? <p>花名册搜索失败，请稍后重试。</p> : <>
                {!candidates.length && <p>{recommended && !merging ? '可返回查看同名推荐，或修改搜索词。' : '未找到匹配的档案'}</p>}
                {candidates.map(p => <button className="pr-result" key={p.id} disabled={busy || (merging ? !resolvedSource : attendance(p.id)?.attendanceRecorded)}
                  onClick={() => handleMerge(p.id, p.canonical_name)}>
                  <span><b>{p.canonical_name}</b><small>{[p.org, p.role, ...(p.aliases ?? []).slice(0, 3)].filter(Boolean).join(' · ')}</small></span>
                  <span>{merging ? '合并到此人' : attendance(p.id) ? action(attendance(p.id)) : '确认本场'}</span>
                </button>)}
                {!merging && globalMode && createName && !exactExists &&
                  <button className="pr-create" disabled={busy} onClick={handleCreate}>
                    {creating ? '新建中…' : <>＋ 将「{createName}」新建为独立人物</>}
                  </button>}
              </>}
            </div>
          </>}
        </div>
        {error && <div className="pr-warning" role="alert">{error}</div>}
        <div className="pr-actions">
          {!searching && choice ? <>
            <button className="pr-primary" disabled={busy || choice.attendanceRecorded} onClick={() => handleMerge(choice.person.id, choice.person.canonicalName, true, choice.attendanceOnly)}>
              {busy ? '确认中…' : action(choice)}
            </button>
            <button className="pr-secondary" disabled={busy} onClick={() => switchView('search')}>查找其他人</button>
          </> : <>
            {(merging || choice) && <button className="pr-secondary" disabled={busy} onClick={() => switchView('review')}>返回本场确认</button>}
            {!merging && <details className="pr-more">
              <summary>更多操作</summary>
              <button className="pr-link" disabled={busy} onClick={() => switchView('merge')}>全局人物合并</button>
            </details>}
          </>}
        </div>
      </div>
    </dialog>
  );
}

function kindRank(k: Binding['kind']) {
  return ['project', 'client', 'topic', 'meeting', 'library'].indexOf(k);
}

export default ParticipantMergeModal;
