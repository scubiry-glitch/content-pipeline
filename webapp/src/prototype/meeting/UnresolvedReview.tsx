import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import './people-review.css';
import { meetingNotesApi, type UnresolvedMention, type PersonRosterRow } from '../../api/meetingNotes';

const STATUS_FILTERS = [
  { value: 'pending', label: '待处理' },
  { value: 'resolved', label: '已解决' },
  { value: 'all', label: '全部' },
];

const TIER_LABEL: Record<string, string> = {
  exact: '同名', ambiguous: '多人同名', honorific: '称谓', given: '名', pinyin: '同音', fuzzy: '近音/近形',
  compound: '多人', none: '无匹配',
};

const RESOLUTION_LABEL: Record<string, string> = { bound: '已绑定', created: '已新建', ignored: '已忽略' };
const ROSTER_REASON: Record<string, string> = {
  ambiguous: '身份有歧义', channel: '疑似多人共用账号', insufficient: '实名证据不足',
};

function PersonSearch({ onPick, disabled, workspaceId }: {
  onPick: (p: PersonRosterRow) => void;
  disabled?: boolean;
  workspaceId: string;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PersonRosterRow[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  useEffect(() => {
    setHits([]);
    if (!q.trim()) { setSearchState('idle'); return; }
    let active = true;
    setSearchState('loading');
    const t = setTimeout(async () => {
      try {
        const result = await meetingNotesApi.listPeopleRoster({ q: q.trim(), limit: 8, kind: 'person' });
        if (active) {
          setHits(result.items.filter(p => p.workspaceId === workspaceId));
          setSearchState('done');
        }
      } catch { if (active) setSearchState('error'); }
    }, 250);
    return () => { active = false; clearTimeout(t); };
  }, [q, workspaceId]);
  return (
    <div className="mn-person-search">
      <input aria-label="搜索花名册" value={q} onChange={e => setQ(e.target.value)} placeholder="搜索花名册并绑定" disabled={disabled} />
      {searchState === 'loading' && <span className="mn-quiet" role="status">正在搜索…</span>}
      {searchState === 'error' && <span role="alert">搜索失败，请重新输入。</span>}
      {searchState === 'done' && !hits.length && <span className="mn-quiet" role="status">花名册中没有匹配项。</span>}
      {hits.length > 0 && (
        <div className="mn-search-results">
          {hits.map(h => (
            <button key={h.id} disabled={disabled} onClick={() => { onPick(h); setQ(''); }}>
              <b>{h.canonicalName}</b>
              {h.aliases.length > 0 && <span className="mn-quiet"> · {h.aliases.slice(0, 3).join('、')}</span>}
              {h.org && <span className="mn-quiet"> · {h.org}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function UnresolvedReview() {
  const { currentWorkspace, loading, user } = useAuth();
  if (loading) return <p role="status">正在读取工作区…</p>;
  if (!currentWorkspace?.id) return <p role="status">请先选择工作区。</p>;
  return <WorkspaceMentions key={JSON.stringify([user?.id, currentWorkspace.id])}
    workspaceId={currentWorkspace.id} workspaceName={currentWorkspace.name} />;
}

function WorkspaceMentions({ workspaceId, workspaceName }: { workspaceId: string; workspaceName: string }) {
  const [items, setItems] = useState<UnresolvedMention[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('pending');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [loadFailed, setLoadFailed] = useState('');
  const request = useRef(0);
  const load = async () => {
    const current = ++request.current;
    setLoading(true);
    setLoadFailed('');
    try {
      const r = await meetingNotesApi.listUnresolvedMentions({ status, limit: 200 });
      if (request.current !== current) return;
      if (r.items?.some(row => row.workspaceId !== workspaceId)) {
        setItems([]);
        setLoadFailed('返回的人名和当前工作区不一致，已隐藏列表。请刷新页面后重试。');
        return;
      }
      setItems(r.items || []);
    } catch {
      if (request.current === current) setLoadFailed('人名读取失败。');
    } finally {
      if (request.current === current) setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    return () => { request.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, workspaceId]);

  const run = async (row: UnresolvedMention, fn: () => Promise<string | void>) => {
    setBusyId(row.id);
    try {
      const msg = await fn();
      if (msg) setToast(msg);
      await load();
    } catch (e: any) {
      alert(e?.message || '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const bind = (row: UnresolvedMention, personId: string, personName: string) => run(row, async () => {
    const r = await meetingNotesApi.bindUnresolvedMention(row.id, personId);
    if (r.scope === 'workspace') return `「${r.aliasAdded}」已记为 ${personName} 的别名${r.alsoResolved ? `，另有 ${r.alsoResolved} 条同名一并结案` : ''}`;
    if (r.scope === 'meeting') return `「${row.rawName}」只在本场绑定到 ${personName}${r.conflictWith?.length ? '（该名字已属于其他人，未加全局别名）' : '（称谓类名字不加全局别名）'}`;
    return `已绑定到 ${personName}`;
  });

  const create = (row: UnresolvedMention) => {
    const name = prompt('新建人物的标准名：', row.normalizedName);
    if (!name) return;
    run(row, async () => { await meetingNotesApi.createPersonFromMention(row.id, name); return `已新建「${name}」并绑定`; });
  };

  const ignore = (row: UnresolvedMention) => {
    if (!confirm(`「${row.rawName}」不是人名？以后本工作区不再提示这个名字。`)) return;
    run(row, async () => { const r = await meetingNotesApi.ignoreUnresolvedMention(row.id, '复核：非人物'); return `已忽略${r.alsoResolved ? `（另 ${r.alsoResolved} 条同名）` : ''}`; });
  };

  const reject = (row: UnresolvedMention, personId: string) =>
    run(row, async () => { await meetingNotesApi.rejectMentionCandidate(row.id, personId); });

  return (
    <section className="mn-people-review">
      <header>
        <h1>人名认领</h1>
        <p>当前工作区 · <strong>{workspaceName}</strong>　认领或新建人物后，将关联到本工作区的花名册。</p>
        <select aria-label="认领状态" disabled={!!busyId} value={status} onChange={e => setStatus(e.target.value)}>
          {STATUS_FILTERS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </header>
      {toast && <div className="mn-notice" role="status">{toast}<button aria-label="关闭提示" onClick={() => setToast(null)}>×</button></div>}
      <div className="mn-review-table">
        {loading ? <p role="status" className="mn-state">正在读取人名…</p>
          : loadFailed ? <p role="alert" className="mn-state">{loadFailed}<button onClick={load}>重试</button></p>
          : !items.length ? <p role="status" className="mn-state">{status === 'pending' ? '暂无待认领的人名' : '没有符合条件的人名'}</p>
          : (
          <table>
            <thead><tr><th>人名</th><th>出处</th><th>候选人物</th><th>操作</th></tr></thead>
            <tbody>
              {items.map((it) => {
                const pending = it.status === 'pending';
                const busy = !!busyId;
                return (
                  <tr key={it.id}>
                    <td data-label="人名"><div>
                      <b>{it.rawName}</b>
                      <div className="mn-quiet">出现 {it.occurrences} 次{it.matchTier ? ' · ' + (TIER_LABEL[it.matchTier] ?? it.matchTier) : ''}</div>
                      {pending && it.rosterReview && <div className="mn-quiet">
                        每日盘点 · {it.rosterReview.meetings} 场独立会议 · {ROSTER_REASON[it.rosterReview.reason] ?? '身份待核'}
                      </div>}
                      {!pending && <div className="mn-quiet">{RESOLUTION_LABEL[it.resolution ?? ''] ?? '已处理'}</div>}
                    </div></td>
                    <td data-label="出处"><div>
                      {it.meetingId ? <a href={'/meeting/' + encodeURIComponent(it.meetingId) + '/a'}>{it.meetingTitle || '来源会议'}</a> : '—'}
                      {it.snippet && <div>…{highlight(it.snippet, it.rawName)}…</div>}
                    </div></td>
                    <td data-label="候选人物"><div className="mn-row">
                      {(it.candidates ?? []).map(c => (
                        <span key={c.id} className="mn-person-chip">
                          <button disabled={!pending || busy} onClick={() => bind(it, c.id, c.name)} title={'绑定到 ' + c.name}>
                            {c.name} <span className="mn-quiet">{TIER_LABEL[c.tier] ?? c.tier}</span>
                          </button>
                          {pending && <button disabled={busy} onClick={() => reject(it, c.id)} aria-label={'排除 ' + c.name} title="不是这个人">×</button>}
                        </span>
                      ))}
                      {!it.candidates?.length && <span className="mn-quiet">暂无候选人物</span>}
                    </div></td>
                    <td className="mn-review-actions">{pending && (
                      <div className="mn-row">
                        <PersonSearch workspaceId={workspaceId} disabled={busy} onPick={person => bind(it, person.id, person.canonicalName)} />
                        <button onClick={() => create(it)} disabled={busy}>新建人物</button>
                        <button onClick={() => ignore(it)} disabled={busy}>不是人名</button>
                      </div>
                    )}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function highlight(text: string, needle: string) {
  const i = text.indexOf(needle);
  if (!needle || i < 0) return text;
  return (<>{text.slice(0, i)}<mark style={{ background: 'var(--amber-soft)' }}>{needle}</mark>{text.slice(i + needle.length)}</>);
}
