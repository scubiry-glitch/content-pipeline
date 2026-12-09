import { useEffect, useState } from 'react';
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

function PersonSearch({ onPick, disabled }: { onPick: (p: PersonRosterRow) => void; disabled?: boolean }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PersonRosterRow[]>([]);
  useEffect(() => {
    if (!q.trim()) { setHits([]); return; }
    const t = setTimeout(async () => {
      try { setHits((await meetingNotesApi.listPeopleRoster({ q: q.trim(), limit: 8, kind: 'person' })).items); } catch { setHits([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div style={{ position: 'relative' }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索花名册绑定…" disabled={disabled}
        style={{ padding: '4px 8px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 12, width: 150 }} />
      {hits.length > 0 && (
        <div style={{ position: 'absolute', zIndex: 10, top: 28, left: 0, background: 'white', border: '1px solid #e2e8f0', borderRadius: 6, boxShadow: '0 4px 12px rgba(0,0,0,.08)', minWidth: 200 }}>
          {hits.map((h) => (
            <div key={h.id} onClick={() => { onPick(h); setQ(''); setHits([]); }}
              style={{ padding: '6px 10px', fontSize: 12, cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }}>
              <b>{h.canonicalName}</b>
              {h.aliases.length > 0 && <span style={{ color: '#94a3b8' }}> · {h.aliases.slice(0, 3).join('、')}</span>}
              {h.org && <span style={{ color: '#94a3b8' }}> · {h.org}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function UnresolvedReview() {
  const [items, setItems] = useState<UnresolvedMention[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('pending');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const r = await meetingNotesApi.listUnresolvedMentions({ status, limit: 200 });
      setItems(r.items || []);
    } catch (e: any) {
      alert(e?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);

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
    <div className="mn-admin-page" style={{ padding: 32, maxWidth: 1180, margin: '0 auto' }}>
      <div className="mn-admin-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#0f172a' }}>待认领人名</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
            会议里没自动匹配上的人名。绑定后名字会记为该人的别名，下次自动识别；忽略后本工作区不再提示。
          </p>
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)}
          style={{ padding: '6px 12px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13 }}>
          {STATUS_FILTERS.map((f) => (<option key={f.value} value={f.value}>{f.label}</option>))}
        </select>
      </div>

      {toast && (
        <div onClick={() => setToast(null)} style={{ marginBottom: 12, padding: '8px 12px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 6, fontSize: 13, color: '#065f46', cursor: 'pointer' }}>
          {toast}
        </div>
      )}

      <div className="mn-table-scroll" style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: 8 }}>
        {loading ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>Loading…</div>
        ) : items.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>队列为空</div>
        ) : (
          <table style={tableStyle}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                <th style={th}>名字</th>
                <th style={th}>出处</th>
                <th style={th}>候选</th>
                <th style={th}>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => {
                const pending = it.status === 'pending';
                const busy = busyId === it.id;
                return (
                  <tr key={it.id} style={{ borderTop: '1px solid #e2e8f0', verticalAlign: 'top' }}>
                    <td style={{ ...td, width: 150 }}>
                      <div style={{ fontWeight: 600 }}>{it.rawName}</div>
                      <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                        ×{it.occurrences}{it.matchTier ? ` · ${TIER_LABEL[it.matchTier] ?? it.matchTier}` : ''}
                      </div>
                      {!pending && <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{RESOLUTION_LABEL[it.resolution ?? ''] ?? it.status}</div>}
                    </td>
                    <td style={{ ...td, maxWidth: 380 }}>
                      {it.meetingId ? (
                        <a href={`/meeting/${it.meetingId}/a`} style={{ fontSize: 12, color: '#2563eb', textDecoration: 'none' }}>{it.meetingTitle || '会议'}</a>
                      ) : <span style={{ fontSize: 12, color: '#94a3b8' }}>—</span>}
                      {it.snippet && (
                        <div style={{ fontSize: 12, color: '#475569', marginTop: 4, lineHeight: 1.5 }}>
                          …{highlight(it.snippet, it.rawName)}…
                        </div>
                      )}
                    </td>
                    <td style={td}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {(it.candidates ?? []).map((c) => (
                          <span key={c.id} style={chip}>
                            <button disabled={!pending || busy} onClick={() => bind(it, c.id, c.name)} title={`绑定到 ${c.name}`}
                              style={{ ...chipBtn, ...(!pending || busy ? disabledBtn : {}) }}>
                              {c.name} <span style={{ color: '#94a3b8' }}>{TIER_LABEL[c.tier] ?? c.tier}</span>
                            </button>
                            {pending && (
                              <button disabled={busy} onClick={() => reject(it, c.id)} title="不是这个人" style={chipX}>×</button>
                            )}
                          </span>
                        ))}
                        {(it.candidates ?? []).length === 0 && <span style={{ fontSize: 12, color: '#94a3b8' }}>无候选</span>}
                      </div>
                    </td>
                    <td style={{ ...td, width: 300 }}>
                      {pending && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <PersonSearch disabled={busy} onPick={(p) => bind(it, p.id, p.canonicalName)} />
                          <button onClick={() => create(it)} disabled={busy} style={{ ...smallBtn, ...(busy ? disabledBtn : {}) }}>新建人物</button>
                          <button onClick={() => ignore(it)} disabled={busy} style={{ ...smallBtn, ...(busy ? disabledBtn : {}) }}>不是人名</button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function highlight(text: string, needle: string) {
  const i = text.indexOf(needle);
  if (!needle || i < 0) return text;
  return (<>{text.slice(0, i)}<mark style={{ background: '#fef3c7' }}>{needle}</mark>{text.slice(i + needle.length)}</>);
}

const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse' };
const th: React.CSSProperties = { padding: '10px 12px', textAlign: 'left', fontSize: 12, fontWeight: 600, color: '#475569', textTransform: 'uppercase', letterSpacing: 0.3 };
const td: React.CSSProperties = { padding: '10px 12px', fontSize: 13, color: '#0f172a' };
const smallBtn: React.CSSProperties = { padding: '4px 10px', border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 12, cursor: 'pointer', background: '#f1f5f9', color: '#475569' };
const disabledBtn: React.CSSProperties = { opacity: 0.45, cursor: 'not-allowed' };
const chip: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', border: '1px solid #e2e8f0', borderRadius: 999, overflow: 'hidden', background: '#f8fafc' };
const chipBtn: React.CSSProperties = { padding: '3px 8px', border: 'none', background: 'transparent', fontSize: 12, cursor: 'pointer', color: '#0f172a' };
const chipX: React.CSSProperties = { padding: '3px 7px', border: 'none', borderLeft: '1px solid #e2e8f0', background: 'transparent', fontSize: 12, cursor: 'pointer', color: '#94a3b8' };
