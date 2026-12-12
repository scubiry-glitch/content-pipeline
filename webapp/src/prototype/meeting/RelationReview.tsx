// 关系复核工作台 — ADR-005 §9.1 / G2.4
// 列出 Stage 2 低于置信度门槛的 L2 跨会议关系（status=proposed），人工 确认 / 驳回。
// 后端不支持 offset，分页用「加载更多」递增 limit（上限 500）。
// 顶部「已复核 N 条 · 确认率 X%」仅统计本次会话，用于 ≥85% 准确率抽检。

import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  relationReviewApi, relLabel, normalizeEvidence, L2_RELS, NODE_TYPE_LABEL,
  type ReviewRelation, type ReviewNode,
} from '../../api/relationReview';

const PAGE = 50;
const MAX_LIMIT = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_FILTERS = [
  { value: 'proposed', label: '待复核' },
  { value: 'active', label: '已生效' },
  { value: 'rejected', label: '已驳回' },
  { value: 'all', label: '全部' },
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number]['value'];

const fmtDate = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '—');

function confTone(c: number | null) {
  if (c == null) return 'var(--ink-3)';
  if (c >= 0.8) return '#16a34a';
  if (c >= 0.6) return '#d97706';
  return '#dc2626';
}

function NodeCell({ node, fallbackMeeting }: { node: ReviewNode; fallbackMeeting?: { title: string | null; date: string | null } }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 11, color: 'var(--ink-3)', marginBottom: 2 }}>
        {NODE_TYPE_LABEL[node.type] ?? node.type}
        {node.meetingId && (
          <a href={`/meeting/${node.meetingId}/a`} target="_blank" rel="noreferrer" style={{ marginLeft: 6, color: 'var(--accent)' }}>
            会议 ↗
          </a>
        )}
        {fallbackMeeting && (fallbackMeeting.title || fallbackMeeting.date) && (
          <span style={{ marginLeft: 6 }}>· {fallbackMeeting.title ?? ''} {fmtDate(fallbackMeeting.date)}</span>
        )}
      </div>
      <div style={{ fontSize: 13, color: 'var(--ink)', lineHeight: 1.45, wordBreak: 'break-word' }}>
        {node.text ?? <span style={{ color: 'var(--ink-3)' }}>（节点文本缺失 · {node.id.slice(0, 8)}）</span>}
      </div>
    </div>
  );
}

export function RelationReview() {
  const [params, setParams] = useSearchParams();
  const ids = params.getAll('meetingId');
  const clear = () => {
    const next = new URLSearchParams(params);
    next.delete('meetingId');
    setParams(next);
  };
  if (ids.length && (ids.length !== 1 || !UUID_RE.test(ids[0]))) {
    return <section role="alert" style={{ padding: 24 }}>
      <h2>会议链接无效</h2>
      <p>请从原会议重新打开，或切换到全部会议。</p>
      <button type="button" onClick={clear}>查看全部会议的关系</button>
    </section>;
  }
  // 范围变化时卸载旧队列，防止尚未完成的操作覆盖新范围。
  return <ReviewQueue key={ids[0] ?? 'all'} meetingFilter={ids[0]} onClear={clear} />;
}

function ReviewQueue({ meetingFilter, onClear }: { meetingFilter?: string; onClear: () => void }) {
  const [status, setStatus] = useState<StatusFilter>('proposed');
  const [rel, setRel] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [items, setItems] = useState<ReviewRelation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [revision, retry] = useState(0);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);
  const [stats, setStats] = useState({ confirmed: 0, rejected: 0 });

  const meetingTitle = items.find(row => row.meetingId === meetingFilter && row.meetingTitle)?.meetingTitle;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    setItems([]);
    relationReviewApi
      .list({ status, rel: rel || undefined, meetingId: meetingFilter, limit })
      .then((r) => { if (!cancelled) setItems(r.items ?? []); })
      .catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [status, rel, meetingFilter, limit, revision]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);


  const reviewed = stats.confirmed + stats.rejected;
  const confirmRate = reviewed ? Math.round((stats.confirmed / reviewed) * 100) : null;

  const relOptions = useMemo(() => {
    const seen = new Set(L2_RELS);
    for (const it of items) seen.add(it.rel);
    return [...seen];
  }, [items]);

  const act = async (row: ReviewRelation, action: 'confirm' | 'reject') => {
    let reason: string | null = null;
    if (action === 'reject') {
      const input = window.prompt(`驳回「${relLabel(row.rel)}」关系 — 原因（可选）：`, '');
      if (input === null) return; // 取消
      reason = input.trim() || null;
    }
    // 乐观移除（仅在只看待复核时移除；其他视图就地更新状态）
    const prev = items;
    const nextStatus = action === 'confirm' ? 'active' : 'rejected';
    setItems((xs) => (status === 'proposed'
      ? xs.filter((x) => x.id !== row.id)
      : xs.map((x) => (x.id === row.id ? { ...x, status: nextStatus, createdBy: 'human' } : x))));
    setBusy((s) => new Set(s).add(row.id));
    try {
      if (action === 'confirm') await relationReviewApi.confirm(row.id);
      else await relationReviewApi.reject(row.id, reason);
      setStats((s) => (action === 'confirm' ? { ...s, confirmed: s.confirmed + 1 } : { ...s, rejected: s.rejected + 1 }));
    } catch (e: any) {
      setItems(prev);
      setToast({ kind: 'err', msg: `${action === 'confirm' ? '确认' : '驳回'}失败：${e?.message ?? e}` });
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(row.id); return n; });
    }
  };

  const btn = (bg: string, fg: string, border: string): CSSProperties => ({
    padding: '4px 12px', fontSize: 12, borderRadius: 4, cursor: 'pointer', background: bg, color: fg, border: `1px solid ${border}`,
  });

  return (
    <div className="mn-review-queue" style={{ padding: 'clamp(16px, 3vw, 32px)', maxWidth: 1100, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>关系复核</h2>
        <span style={{ fontSize: 13, color: 'var(--ink-2)' }}>
          本次已复核 {reviewed} 条 · 确认率 {confirmRate == null ? '—' : `${confirmRate}%`}
          {confirmRate != null && reviewed >= 20 && (
            <span style={{ marginLeft: 6, color: confirmRate >= 85 ? '#16a34a' : '#dc2626' }}>
              {confirmRate >= 85 ? '（≥85% 达标）' : '（<85%，需关注）'}
            </span>
          )}
        </span>
      </div>
      <p style={{ margin: '0 0 16px', fontSize: 12, color: 'var(--ink-3)' }}>
        对照两场会议的原话，确认或驳回关联。已驳回的关联不会再次自动生成。
      </p>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {STATUS_FILTERS.map((f) => (
            <button key={f.value} onClick={() => { setStatus(f.value); setLimit(PAGE); }}
              style={{ ...btn(status === f.value ? 'var(--ink)' : 'white', status === f.value ? 'white' : 'var(--ink-2)', 'var(--line)') }}>
              {f.label}
            </button>
          ))}
        </div>
        <select aria-label="关系类型" value={rel} onChange={(e) => { setRel(e.target.value); setLimit(PAGE); }}
          style={{ padding: '4px 8px', fontSize: 12, border: '1px solid var(--line)', borderRadius: 4 }}>
          <option value="">全部关系类型</option>
          {relOptions.map((r) => <option key={r} value={r}>{relLabel(r)}</option>)}
        </select>
        {meetingFilter && (
          <div className="mn-review-scope">
            <span>仅本场{meetingTitle ? ' · ' + meetingTitle : ''}</span>
            <Link to={`/meeting/${meetingFilter}/c`}>返回会议</Link>
            <button type="button" aria-label="查看全部会议的关系" onClick={onClear}>查看全部会议</button>
          </div>
        )}
        <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{loading ? '加载中…' : loadError ? '' : `${items.length} 条`}</span>
      </div>

      {loadError && <div role="alert" className="mn-review-scope">
        暂时无法读取复核记录。<button type="button" onClick={() => retry(n => n + 1)}>重试</button>
      </div>}
      {!loading && !loadError && items.length === 0 && (
        <div style={{ padding: 32, textAlign: 'center', color: 'var(--ink-3)', fontSize: 13 }}>{meetingFilter ? '这场会议没有符合条件的关系' : '没有符合条件的关系'}</div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {items.map((row) => {
          const ev = normalizeEvidence(row.evidence);
          const isBusy = busy.has(row.id);
          const canReview = row.status === 'proposed' || row.status === 'active';
          return (
            <div key={row.id} style={{ border: '1px solid var(--line-2)', borderRadius: 8, padding: 12, background: 'white', opacity: isBusy ? 0.5 : 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                <span style={{ padding: '2px 8px', background: 'var(--accent-soft)', color: 'var(--accent)', borderRadius: 4, fontSize: 12, fontWeight: 600 }}>
                  {relLabel(row.rel)}
                </span>
                <span style={{ fontSize: 11, color: 'var(--ink-3)', fontFamily: 'monospace' }}>{row.rel}</span>
                <span style={{ fontSize: 12, color: confTone(row.confidence), fontWeight: 600 }}>
                  置信度 {row.confidence == null ? '—' : row.confidence.toFixed(2)}
                </span>
                {row.status !== 'proposed' && (
                  <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>· {row.status === 'active' ? '已生效' : row.status === 'rejected' ? '已驳回' : row.status}{row.createdBy === 'human' ? '（人工）' : ''}</span>
                )}
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--ink-3)' }}>
                  {row.meetingTitle ?? '—'} · {fmtDate(row.meetingDate)}
                </span>
              </div>

              <div className="mn-review-evidence">
                <NodeCell node={row.src} fallbackMeeting={row.src.meetingId === row.meetingId ? { title: row.meetingTitle, date: row.meetingDate } : undefined} />
                <div style={{ fontSize: 12, color: 'var(--accent)', paddingTop: 16, whiteSpace: 'nowrap' }}>—{relLabel(row.rel)}→</div>
                <NodeCell node={row.dst} />
              </div>

              {ev.length > 0 && (
                <div style={{ marginTop: 8, paddingLeft: 10, borderLeft: '2px solid var(--line-2)' }}>
                  {ev.slice(0, 4).map((q, i) => (
                    <div key={i} style={{ fontSize: 12, color: 'var(--ink-2)', lineHeight: 1.5 }}>
                      {q.turn != null && <span style={{ color: 'var(--ink-3)', marginRight: 6 }}>#{q.turn}</span>}
                      “{q.quote}”
                    </div>
                  ))}
                  {ev.length > 4 && <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>…还有 {ev.length - 4} 条证据</div>}
                </div>
              )}

              {canReview && (
                <div style={{ display: 'flex', gap: 8, marginTop: 10, justifyContent: 'flex-end' }}>
                  {row.status !== 'active' && (
                    <button disabled={isBusy} onClick={() => act(row, 'confirm')} style={btn('#16a34a', 'white', '#16a34a')}>确认</button>
                  )}
                  <button disabled={isBusy} onClick={() => act(row, 'reject')} style={btn('white', '#dc2626', '#fca5a5')}>驳回</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!loading && items.length >= limit && limit < MAX_LIMIT && (
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          <button onClick={() => setLimit((l) => Math.min(MAX_LIMIT, l + PAGE))} style={btn('white', 'var(--ink-2)', 'var(--line)')}>加载更多</button>
        </div>
      )}

      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, padding: '10px 16px', borderRadius: 6, fontSize: 13, maxWidth: 420,
          background: toast.kind === 'err' ? '#b91c1c' : 'var(--ink)', color: 'white', boxShadow: '0 6px 20px rgba(0,0,0,.15)', zIndex: 1000,
        }}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
