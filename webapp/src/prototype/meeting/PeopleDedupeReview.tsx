import { useEffect, useRef, useState } from 'react';
import './people-review.css';
import { meetingNotesApi, type PeopleMergeCandidate, type PeopleMergeLogRow } from '../../api/meetingNotes';

const TIER_LABEL: Record<string, string> = {
  exact: '同名/别名', honorific: '称谓', given: '名+称谓', pinyin: '同音', fuzzy: '近音/近形', ambiguous: '多人同名',
};
const VERDICT: Record<string, { label: string; color: string }> = {
  same: { label: '模型判断为同一人', color: '#047857' },
  different: { label: '模型判断为不同人', color: '#b91c1c' },
  unsure: { label: '模型无法确定', color: '#92400e' },
};

export function PeopleDedupeReview() {
  const [tab, setTab] = useState<'pending' | 'log'>('pending');
  const [items, setItems] = useState<PeopleMergeCandidate[]>([]);
  const [log, setLog] = useState<PeopleMergeLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);
  const request = useRef(0);
  const load = async () => {
    const current = ++request.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      if (tab === 'pending') {
        const result = await meetingNotesApi.listPeopleMergeCandidates({ status: 'pending', limit: 300 });
        if (current === request.current) setItems(result.items);
      } else {
        const result = await meetingNotesApi.listPeopleMergeLog(100);
        if (current === request.current) setLog(result.items);
      }
    } catch {
      if (request.current === current) setLoadFailed(true);
    } finally {
      if (request.current === current) setLoading(false);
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
          {suggested && <span className="mn-suggestion">建议保留</span>}
        </div>
        {p.aliases.length > 0 && <div className="mn-quiet">别名：{p.aliases.slice(0, 5).join('、')}</div>}
        <a href={`/meeting/people-roster?q=${encodeURIComponent(p.name)}`} className="mn-quiet">花名册</a>
      </div>
    );
  };

  return (
    <section className="mn-people-review">
      <header>
        <h1>疑似重复人物</h1>
        <p>核对姓名、别名和称谓相近的人物。合并后可在合并记录中撤销。标记为不同人后不再推荐。</p>
        <div className="mn-row">
          <button disabled={!!busy} aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>待处理</button>
          <button disabled={!!busy} aria-pressed={tab === 'log'} onClick={() => setTab('log')}>合并记录</button>
          <button onClick={scan} disabled={!!busy}>{busy === 'scan' ? '扫描中…' : '重新扫描'}</button>
        </div>
      </header>
      {msg && <div className="mn-notice" role="status">{msg}<button aria-label="关闭提示" onClick={() => setMsg(null)}>×</button></div>}
      <div className="mn-review-table">
        {loading ? <p className="mn-state" role="status">正在读取人物记录…</p>
          : loadFailed ? <p className="mn-state" role="alert">人物记录读取失败。<button onClick={load}>重试</button></p>
          : tab === 'pending' ? (
          items.length === 0 ? <p className="mn-state" role="status">暂无待处理的重复人物</p> : (
            <table>
              <thead><tr>
                <th>人物 A</th><th>人物 B</th><th>依据</th><th>操作</th>
              </tr></thead>
              <tbody>
                {items.map((c) => (
                  <tr key={c.id}>
                    <td data-label="人物 A">{personCell(c.a, c)}</td>
                    <td data-label="人物 B">{personCell(c.b, c)}</td>
                    <td data-label="依据"><div>
                      <div>{TIER_LABEL[c.tier] ?? c.tier} · {Math.round(c.score * 100)}%{c.evidence?.auto ? ' · 高置信' : ''}</div>
                      {c.evidence?.coPresent?.length ? <div style={{ color: '#b45309' }}>同场都有发言（{c.evidence.coPresent.length} 场）</div> : null}
                      {c.llmVerdict && <div style={{ color: VERDICT[c.llmVerdict]?.color }}>{VERDICT[c.llmVerdict]?.label}{c.llmReason ? `：${c.llmReason}` : ''}</div>}
                    </div></td>
                    <td className="mn-review-actions">
                      <div className="mn-row">
                        <button disabled={!!busy} onClick={() => merge(c, c.a.id)}>保留 A 合并</button>
                        <button disabled={!!busy} onClick={() => merge(c, c.b.id)}>保留 B 合并</button>
                        <button disabled={!!busy} onClick={() => reject(c)} className="mn-danger">不是同一人</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : (
          log.length === 0 ? <p role="status" className="mn-state">暂无合并记录</p> : (
            <table>
              <thead><tr>
                <th>并入</th><th>保留</th><th>方式</th><th>时间</th><th></th>
              </tr></thead>
              <tbody>
                {log.map((r) => (
                  <tr key={r.id}>
                    <td data-label="并入">{r.source_name}</td>
                    <td data-label="保留">{r.target_name}</td>
                    <td data-label="方式"><span>{r.method === 'manual' ? '人工合并' : r.method === 'auto' ? '自动合并' : r.method}{r.reason ? ` · ${r.reason}` : ''}</span></td>
                    <td data-label="时间">{new Date(r.created_at).toLocaleString()}</td>
                    <td data-label="操作">
                      {r.undone_at ? <span className="mn-quiet">已撤销</span> : (
                        <button disabled={!!busy} onClick={() => undo(r)}>撤销</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>
    </section>
  );
}
