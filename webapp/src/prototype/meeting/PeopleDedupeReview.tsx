import { useEffect, useState } from 'react';
import { meetingNotesApi, type PeopleMergeCandidate, type PeopleMergeLogRow } from '../../api/meetingNotes';

const TIER_LABEL: Record<string, string> = {
  exact: '同名/别名', honorific: '称谓', given: '名+称谓', pinyin: '同音', fuzzy: '近音/近形', ambiguous: '多人同名',
};
const VERDICT: Record<string, { label: string; color: string }> = {
  same: { label: 'LLM：同一人', color: '#047857' },
  different: { label: 'LLM：不同人', color: '#b91c1c' },
  unsure: { label: 'LLM：不确定', color: '#92400e' },
};

export function PeopleDedupeReview() {
  const [tab, setTab] = useState<'pending' | 'log'>('pending');
  const [items, setItems] = useState<PeopleMergeCandidate[]>([]);
  const [log, setLog] = useState<PeopleMergeLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      if (tab === 'pending') setItems((await meetingNotesApi.listPeopleMergeCandidates({ status: 'pending', limit: 300 })).items);
      else setLog((await meetingNotesApi.listPeopleMergeLog(100)).items);
    } catch (e: any) {
      alert(e?.message || '加载失败');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [tab]);

  const act = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    try { const m = await fn(); if (m) setMsg(m); await load(); }
    catch (e: any) { alert(e?.message || '操作失败'); }
    finally { setBusy(null); }
  };

  const scan = () => act('scan', async () => {
    const r = await meetingNotesApi.scanPeopleDuplicates();
    return `扫描完成：${r.total} 对疑似重复（其中高置信 ${r.auto} 对）`;
  });

  const merge = (c: PeopleMergeCandidate, keepId: string) => {
    const keep = keepId === c.a.id ? c.a : c.b;
    const drop = keepId === c.a.id ? c.b : c.a;
    if (!confirm(`把「${drop.name}」合并进「${keep.name}」？可在「合并记录」里撤销。`)) return;
    act(c.id, async () => { await meetingNotesApi.approvePeopleMergeCandidate(c.id, keepId); return `已合并：${drop.name} → ${keep.name}`; });
  };

  const reject = (c: PeopleMergeCandidate) =>
    act(c.id, async () => { await meetingNotesApi.rejectPeopleMergeCandidate(c.id, '复核：不是同一人'); return `已标记「${c.a.name}」与「${c.b.name}」不是同一人`; });

  const undo = (r: PeopleMergeLogRow) => {
    if (!confirm(`撤销合并「${r.source_name}」→「${r.target_name}」？`)) return;
    act(r.id, async () => { const x = await meetingNotesApi.undoPeopleMerge(r.id); return `已撤销，恢复 ${x.restoredRefs} 条引用`; });
  };

  const personCell = (p: PeopleMergeCandidate['a'], c: PeopleMergeCandidate) => {
    const suggested = c.evidence?.target === p.id;
    return (
      <div>
        <div style={{ fontWeight: 600 }}>
          {p.name}
          {suggested && <span style={{ marginLeft: 6, fontSize: 11, color: '#2563eb' }}>建议保留</span>}
        </div>
        {p.aliases.length > 0 && <div style={{ fontSize: 11, color: '#94a3b8' }}>别名：{p.aliases.slice(0, 5).join('、')}</div>}
        <a href={`/meeting/people-roster?q=${encodeURIComponent(p.name)}`} style={{ fontSize: 11, color: '#64748b' }}>花名册</a>
      </div>
    );
  };

  return (
    <div className="mn-admin-page" style={{ padding: 32, maxWidth: 1180, margin: '0 auto' }}>
      <div className="mn-admin-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: '#0f172a' }}>疑似重复人物</h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
            同一工作区内按同名/别名、称谓、同音、近音近形找出的人物对。合并可撤销；判为「不是同一人」后不再推荐。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => setTab('pending')} style={{ ...tabBtn, ...(tab === 'pending' ? tabOn : {}) }}>待处理</button>
          <button onClick={() => setTab('log')} style={{ ...tabBtn, ...(tab === 'log' ? tabOn : {}) }}>合并记录</button>
          <button onClick={scan} disabled={busy === 'scan'} style={smallBtn}>{busy === 'scan' ? '扫描中…' : '重新扫描'}</button>
        </div>
      </div>

      {msg && (
        <div onClick={() => setMsg(null)} style={{ marginBottom: 12, padding: '8px 12px', background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 6, fontSize: 13, color: '#065f46', cursor: 'pointer' }}>{msg}</div>
      )}

      <div className="mn-table-scroll" style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: 8 }}>
        {loading ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>Loading…</div>
        ) : tab === 'pending' ? (
          items.length === 0 ? <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>没有待处理的疑似重复</div> : (
            <table style={tableStyle}>
              <thead><tr style={{ background: '#f8fafc' }}>
                <th style={th}>A</th><th style={th}>B</th><th style={th}>依据</th><th style={th}>操作</th>
              </tr></thead>
              <tbody>
                {items.map((c) => (
                  <tr key={c.id} style={{ borderTop: '1px solid #e2e8f0', verticalAlign: 'top' }}>
                    <td style={td}>{personCell(c.a, c)}</td>
                    <td style={td}>{personCell(c.b, c)}</td>
                    <td style={{ ...td, fontSize: 12 }}>
                      <div>{TIER_LABEL[c.tier] ?? c.tier} · {Math.round(c.score * 100)}%{c.evidence?.auto ? ' · 高置信' : ''}</div>
                      {c.evidence?.coPresent?.length ? <div style={{ color: '#b45309' }}>同场都有发言（{c.evidence.coPresent.length} 场）</div> : null}
                      {c.llmVerdict && <div style={{ color: VERDICT[c.llmVerdict]?.color }}>{VERDICT[c.llmVerdict]?.label}{c.llmReason ? `：${c.llmReason}` : ''}</div>}
                    </td>
                    <td style={{ ...td, width: 260 }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button disabled={busy === c.id} onClick={() => merge(c, c.a.id)} style={smallBtn}>保留 A 合并</button>
                        <button disabled={busy === c.id} onClick={() => merge(c, c.b.id)} style={smallBtn}>保留 B 合并</button>
                        <button disabled={busy === c.id} onClick={() => reject(c)} style={{ ...smallBtn, color: '#b91c1c' }}>不是同一人</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : (
          log.length === 0 ? <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>暂无合并记录</div> : (
            <table style={tableStyle}>
              <thead><tr style={{ background: '#f8fafc' }}>
                <th style={th}>并入</th><th style={th}>保留</th><th style={th}>方式</th><th style={th}>时间</th><th style={th}></th>
              </tr></thead>
              <tbody>
                {log.map((r) => (
                  <tr key={r.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                    <td style={td}>{r.source_name}</td>
                    <td style={td}>{r.target_name}</td>
                    <td style={{ ...td, fontSize: 12, color: '#64748b' }}>{r.method}{r.reason ? ` · ${r.reason}` : ''}</td>
                    <td style={{ ...td, fontSize: 12, color: '#64748b' }}>{new Date(r.created_at).toLocaleString()}</td>
                    <td style={td}>
                      {r.undone_at ? <span style={{ fontSize: 12, color: '#94a3b8' }}>已撤销</span> : (
                        <button disabled={busy === r.id} onClick={() => undo(r)} style={smallBtn}>撤销</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>
    </div>
  );
}

const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse' };
const th: React.CSSProperties = { padding: '10px 12px', textAlign: 'left', fontSize: 12, fontWeight: 600, color: '#475569', textTransform: 'uppercase', letterSpacing: 0.3 };
const td: React.CSSProperties = { padding: '10px 12px', fontSize: 13, color: '#0f172a' };
const smallBtn: React.CSSProperties = { padding: '4px 10px', border: '1px solid #e2e8f0', borderRadius: 4, fontSize: 12, cursor: 'pointer', background: '#f1f5f9', color: '#475569' };
const tabBtn: React.CSSProperties = { padding: '5px 12px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 13, cursor: 'pointer', background: 'white', color: '#475569' };
const tabOn: React.CSSProperties = { background: '#0f172a', color: 'white', borderColor: '#0f172a' };
