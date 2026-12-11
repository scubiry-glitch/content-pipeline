import { useCallback, useEffect, useRef, useState } from 'react';
import { newUuid } from '../../../../shared/newUuid';
import { WorkspaceObjectives } from '../../shared/WorkspaceObjectives';
import { RoomAgendaAction, HeroQuestions, MeetingEvidence } from '../_shared/RoomHeroShared';
import { LineTargets, type AuditLine } from './LineTargets';
import { EnqueueRunButton } from '../../shared/EnqueueRunButton';
import { FindingActions, mutedStyle, useFindingStates } from '../_shared/FindingActions';

interface MeetingRef { meetingId: string; title: string; date: string; quote?: string }
interface Finding { kind: string; severity: string; text: string; evidence: MeetingRef[]; key?: string }
interface Audit {
  headline: string | null; questions: Array<{ q: string; finding: string }>; findings: Finding[]; lines: AuditLine[];
  totals: { meetings: number; mapped: number; mainShare: number; unmappedShare: number };
  hotspots?: Array<{ name: string; meetings: number; evidence: MeetingRef[] }>;
  windowWeeks: number; generatedAt: string; degraded: boolean;
}
type Kind = 'main' | 'branch' | 'drift';
interface Line { id: string; name: string; kind: Kind; status: string; editable: boolean }
const label = { main: '主线', branch: '支线', drift: '漂移', retired: '已归档' };
const base = '/api/v1/ceo/compass/';
const normalize = (s: string) => s.trim().toLocaleLowerCase();
/** 会议流向最多列出的战略线条数；超出时写明"显示 N / 共 M" */
const FLOW_LIMIT = 6;

async function request(path: string, options?: RequestInit) {
  const response = await fetch(base + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    throw Error(data?.message || data?.error || ('请求失败（' + response.status + '），请重试。'));
  }
  return data;
}
function write(method: string, body?: object): RequestInit {
  return body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method };
}

/** headlineAbove：结论与纳入议程已在房间顶部横条显示（P6.11 图优先），这里不再重复 */
export function SayDoAudit({ onLinesChanged, headlineAbove = false }: { onLinesChanged?: () => void; headlineAbove?: boolean }) {
  const [audit, setAudit] = useState<Audit | null>(null);
  const findingStates = useFindingStates('compass');
  const [lines, setLines] = useState<Line[]>([]);
  const [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState('');
  const [kind, setKind] = useState<'main' | 'branch'>('main');
  const [description, setDescription] = useState('');
  const [filter, setFilter] = useState<Kind | 'retired'>('main');
  const [recentId, setRecentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [notice, setNotice] = useState<{ area: string; text: string; error?: boolean } | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const submission = useRef({ payload: '', id: '' });
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setReadError('');
    Promise.allSettled([request('lines', { signal: controller.signal }), request('say-do', { signal: controller.signal })]).then(([ls, sd]) => {
      if (controller.signal.aborted) return;
      if (ls.status === 'fulfilled') setLines(ls.value.items);
      if (sd.status === 'fulfilled') setAudit(sd.value.audit);
      const errors = [ls, sd].flatMap((result, i) => result.status === 'rejected' ? [i === 0 ? '战略线清单' : '对账报告'] : []);
      if (errors.length) setReadError(errors.join('、') + '读取失败');
      setLoading(false);
    });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!loading && typeof location !== 'undefined' && (location.hash === '#line-manager' || location.hash === '#line-targets')) {
      document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
    }
  }, [loading]);

  const active = lines.filter(l => l.status === 'active');
  const mains = active.filter(l => l.kind === 'main' && l.editable);
  const samples = new Map(audit?.lines.map(l => [l.id, l]));
  const starved = mains.filter(l => samples.get(l.id)?.meetings === 0);
  const names = new Set(active.filter(l => l.kind === 'main').map(l => normalize(l.name)));
  const candidates = new Map<string, { name: string; reason: string; meetings: number; id?: string; evidence?: MeetingRef[] }>();
  for (const item of active) {
    const n = samples.get(item.id)?.meetings ?? 0;
    if (item.kind !== 'main' && item.editable && n >= 2 && !names.has(normalize(item.name))) {
      candidates.set(normalize(item.name), { name: item.name, reason: label[item.kind], meetings: n, id: item.id });
    }
  }
  for (const h of audit?.hotspots ?? []) {
    const key = normalize(h.name);
    if (!names.has(key) && !candidates.has(key)) {
      const existing = active.find(l => normalize(l.name) === key);
      if (!existing || existing.editable) candidates.set(key, { ...h, reason: '未归属的会议热点', id: existing?.id });
    }
  }
  if (!audit?.hotspots) {
    for (const f of audit?.findings ?? []) {
      const name = f.kind === 'unmapped_hotspot' && f.text.match(/集中在「([^」]+)」/)?.[1];
      if (name && !names.has(normalize(name)) && !candidates.has(normalize(name))) {
        candidates.set(normalize(name), { name, reason: '对账发现的会议热点', meetings: 0, evidence: f.evidence });
      }
    }
  }
  const recommended = Array.from(candidates.values()).sort((a, b) => b.meetings - a.meetings).slice(0, 3);
  const activeLines = audit ? audit.lines.filter(l => l.meetings > 0) : [];
  const list = lines.filter(l => filter === 'retired' ? l.status === 'retired' : l.status === 'active' && l.kind === filter)
    .sort((a, b) => Number(b.id === recentId) - Number(a.id === recentId));
  async function mutate(area: string, fn: () => Promise<string>) {
    if (busy) return;
    setBusy(true); setNotice(null);
    try {
      const text = await fn();
      setNotice({ area, text }); setConfirm(''); reload(); onLinesChanged?.();
    } catch (e) {
      setNotice({ area, text: e instanceof Error ? e.message : '操作失败，请重试。', error: true });
    } finally { setBusy(false); }
  }
  const feedback = (area: string) => notice?.area === area &&
    <p role={notice.error ? 'alert' : 'status'} className={notice.error ? 'compass-error' : 'compass-success'}>{notice.text}</p>;
  const confirmation = (key: string, caption: string, action: () => void) => confirm === key
    ? <span className="line-actions"><button disabled={busy} onClick={action}>确认{caption}</button><button disabled={busy} onClick={() => setConfirm('')}>取消</button></span>
    : <button disabled={busy} onClick={() => setConfirm(key)}>{caption}</button>;
  function add() {
    const name = newName.trim();
    if (!name) return;
    const existing = active.find(l => l.kind === kind && normalize(l.name) === normalize(name));
    if (existing) {
      setFilter(kind); setRecentId(existing.id); setNotice({ area: 'add', text: '已存在同名' + label[kind] + '，已显示在清单首行。' });
      return;
    }
    void mutate('add', async () => {
      const payload = JSON.stringify([name, kind, description.trim()]);
      if (submission.current.payload !== payload) submission.current = { payload, id: newUuid() };
      const data = await request('lines', write('POST', { name, kind, description: description.trim() || null, requestId: submission.current.id }));
      setLines(previous => [{ id: data.id, name, kind, status: 'active', editable: true }, ...previous.filter(l => l.id !== data.id)]);
      setFilter(kind); setRecentId(data.id); setNewName(''); setDescription(''); submission.current = { payload: '', id: '' };
      return '已添加' + label[kind] + '「' + name + '」。';
    });
  }
  return <div className="compass-audit">
    {readError && <p role="alert">{readError}。 <button onClick={reload}>重新读取</button></p>}
    {audit ? <>
      {audit.headline && !headlineAbove && <p className="audit-headline">{audit.headline}</p>}
      <HeroQuestions questions={audit.questions} />
    </> : <p>{loading ? '正在读取对账报告…' : '还没有对账报告，可以先添加主线。'}</p>}
    <div className="ceo-hero-actions">
      {audit?.headline && !headlineAbove && <RoomAgendaAction slug="compass" generatedAt={audit.generatedAt} />}
      <EnqueueRunButton axis="compass-say-do" scopeKind="library" label="重新对账" productName="言行对账" tone="#3E6E8C" metadata={{ force: true }} onCompleted={reload} />
    </div>
    {audit && <div className="ceo-findings-stack">
      <div>{audit.degraded && <p className="ceo-findings-wide">本次仅生成了数据发现。</p>}{audit.findings.map((f, i) => <div key={f.key ?? i} className="audit-finding" style={{ ...mutedStyle(Boolean(f.key && findingStates.states.has(f.key))) }}>
        {f.text}<MeetingEvidence evidence={f.evidence} />
        <FindingActions findingKey={f.key} state={f.key ? findingStates.states.get(f.key) : undefined} onSet={findingStates.set} color="#3E6E8C" /></div>)}</div>
      <div><h4>会议实际流向</h4><p className="compass-caption">近 {audit.windowWeeks} 周 · {audit.totals.meetings} 场会 · 主线占 {Math.round(audit.totals.mainShare * 100)}%</p>
        {[...activeLines.slice(0, FLOW_LIMIT),
          { id: 'unmapped', name: '未归属战略线', meetings: audit.totals.meetings - audit.totals.mapped, share: audit.totals.unmappedShare }]
          .sort((a, b) => b.share - a.share).map(l => <div className="audit-flow" key={l.id}><span>{l.name}</span><small>{l.meetings} 场</small>
            <div><i style={{ width: (l.share * 100) + '%' }} /></div></div>)}
        {activeLines.length > FLOW_LIMIT && <p className="compass-caption">显示 {FLOW_LIMIT} / 共 {activeLines.length} 条有会议的战略线</p>}
        {starved.length > 0 && confirmation('starved', '归档近 ' + audit.windowWeeks + ' 周无会议的主线（' + starved.length + ' 条）', () =>
          void mutate('starved', async () => {
            const data = await request('lines/archive-inactive', write('POST', { ids: starved.map(l => l.id) }));
            return '已归档 ' + data.archived + ' 条主线。';
          }))}
        {confirm === 'starved' && <p>{starved.map(l => l.name).join('、')}</p>}{feedback('starved')}
      </div>
    </div>}
    <section id="line-manager" className="compass-section">
      <h3>主线维护</h3>
      <form className="line-create" onSubmit={e => { e.preventDefault(); add(); }}>
        <label>名称<input ref={nameField} value={newName} type="text" onChange={e => setNewName(e.target.value)} placeholder="输入战略线名称" required disabled={busy} /></label>
        <label>分类<select value={kind} onChange={e => setKind(e.target.value as 'main' | 'branch')} disabled={busy}><option value="main">主线</option><option value="branch">支线</option></select></label>
        <label>说明（选填）<input value={description} onChange={e => setDescription(e.target.value)} disabled={busy} /></label>
        <button className="compass-primary" type="submit" disabled={!newName.trim() || busy}>{busy && !notice ? '处理中…' : '添加'}</button>
      </form>
      {feedback('add')}
      {!loading && (!audit || mains.length === 0) && <WorkspaceObjectives existingNames={names} onChoose={objective => {
        setNewName(objective.objectiveTitle); setKind('main'); setDescription('来源：工作区 OKR · ' + objective.objectiveId);
        setNotice({ area: 'add', text: '已填入目标，可修改名称和说明后点击添加。' });
        nameField.current?.focus();
      }} />}
      <div className="line-recommend"><h4>推荐升为主线</h4>
        {recommended.length ? recommended.map(c => <div key={c.name} className="line-suggestion">
          <div><strong>{c.name}</strong><small>{c.reason}{c.meetings > 0 && ' · 近 ' + audit?.windowWeeks + ' 周 ' + c.meetings + ' 场会'}</small>
            {c.evidence?.length ? <MeetingEvidence evidence={c.evidence.slice(0, 1)} /> : null}</div>
          <button disabled={busy} onClick={() => void mutate('promote', async () => {
            const data = c.id ? await request('lines/' + c.id, write('PATCH', { kind: 'main' }))
              : await request('lines/promote', write('POST', { name: c.name }));
            setFilter('main'); setRecentId(c.id ?? data.id); return '已将「' + c.name + '」升为主线。';
          })}>升为主线</button>
        </div>) : <p className="compass-caption">{audit ? '本次对账没有新的高频候选。' : '对账后，这里会列出反复投入会议的支线和未归属项目。'}</p>}
        {candidates.size > recommended.length && <p className="compass-caption">显示 {recommended.length} / 共 {candidates.size} 个候选（按会议数排序）</p>}
        {feedback('promote')}
      </div>
      <div className="line-filters" aria-label="战略线分类">{(['main', 'branch', 'drift', 'retired'] as const).map(k =>
        <button key={k} type="button" aria-pressed={filter === k} onClick={() => { setFilter(k); setConfirm(''); }}>
          {label[k]} {lines.filter(l => k === 'retired' ? l.status === 'retired' : l.kind === k && l.status === 'active').length}
        </button>)}</div>
      {feedback('list')}
      <ul className="line-list" key={filter + recentId}>{list.map(l => <li key={l.id} className={l.id === recentId ? 'recent' : ''}>
        <span>{l.name}</span>
        {l.editable ? <span className="line-actions">
          {l.status === 'active' && <button disabled={busy} onClick={() => void mutate('list', async () => {
            const next = l.kind === 'main' ? 'branch' : 'main';
            await request('lines/' + l.id, write('PATCH', { kind: next })); setFilter(next); setRecentId(l.id);
            return '「' + l.name + '」已调整为' + label[next] + '。';
          })}>{l.kind === 'main' ? '降为支线' : '升为主线'}</button>}
          {confirmation(l.id, l.status === 'active' ? '归档' : '恢复', () => void mutate('list', async () => {
            const archive = l.status === 'active';
            await request('lines/' + l.id + (archive ? '/archive' : '/restore'), write('POST'));
            setFilter(archive ? 'retired' : l.kind); setRecentId(l.id); return '已' + (archive ? '归档' : '恢复') + '「' + l.name + '」。';
          }))}
        </span> : <small>来自共享工作区</small>}
      </li>)}</ul>
      {!list.length && <p className="compass-caption">暂无{label[filter]}记录</p>}
    </section>
    <LineTargets lines={mains} audit={audit} />
  </div>;
}
