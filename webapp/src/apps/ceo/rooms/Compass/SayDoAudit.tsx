// Compass · 言行对账（CEO 房间标志 AI 功能 P5-1）+ 主线维护（热点一键升为主线、零会议主线一键归档、自动重分类）
// 数据：GET /api/v1/ceo/compass/say-do、GET /api/v1/ceo/compass/lines

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyHint } from '../_shared/DataState';

interface MeetingRef { meetingId: string; title: string; date: string; quote?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; lineIds?: string[]; evidence: MeetingRef[] }
interface Hotspot { name: string; meetings: number; evidence: MeetingRef[] }
interface Audit {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
  findings: Finding[];
  lines: Array<{ id: string; name: string; kind: string; meetings: number; share: number }>;
  totals: { meetings: number; mapped: number; mainShare: number; unmappedShare: number };
  hotspots?: Hotspot[];
  windowWeeks: number;
  generatedAt: string;
  degraded: boolean;
}

interface StrategicLineItem {
  id: string;
  name: string;
  kind: 'main' | 'branch' | 'drift';
  status: 'active' | 'paused' | 'retired';
  alignment_score: number | null;
  description: string | null;
}

const INK = '#2B2620';
const GOLD = '#B89348';
const RED = '#A8452F';
const BLUE = '#3E6E8C';
const MUTED = 'rgba(43,38,32,0.6)';
const KIND_COLOR: Record<string, string> = { main: BLUE, branch: GOLD, drift: RED };
const KIND_LABEL: Record<string, string> = { main: '主线', branch: '支线', drift: '漂移' };
const pct = (x: number) => `${Math.round((x ?? 0) * 100)}%`;

/** 从旧版缓存的对账文案中兜底提取热点名称（如「集中在「贵阳旅居」」） */
function extractLegacyHotspotNames(findings: Finding[]): string[] {
  const names: string[] = [];
  for (const f of findings) {
    if (f.kind !== 'unmapped_hotspot') continue;
    const m = f.text.match(/集中在「([^」]+)」/);
    if (m?.[1]) names.push(m[1]);
  }
  return [...new Set(names)];
}

export function SayDoAudit({ onLinesChanged }: { onLinesChanged?: () => void }) {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const [allLines, setAllLines] = useState<StrategicLineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  // 主线维护交互状态
  const [managerOpen, setManagerOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | { type: 'promote'; name: string }
    | { type: 'archive'; id: string; name: string }
    | { type: 'restore'; id: string; name: string }
    | null
  >(null);
  const [busyAction, setBusyAction] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<'main' | 'branch'>('main');
  const [newDesc, setNewDesc] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      fetch('/api/v1/ceo/compass/say-do').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/ceo/compass/lines').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ])
      .then(([sd, ln]) => {
        setAudit(sd?.audit ?? null);
        setAllLines(Array.isArray(ln?.items) ? ln.items : []);
      })
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/compass/say-do/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }),
      });
      window.setTimeout(() => { load(); setQueued(false); }, 35_000);
    } catch {
      setQueued(false);
    }
  };

  const executeConfirmed = async () => {
    if (!confirmAction) return;
    setBusyAction(true);
    setNotice(null);
    try {
      if (confirmAction.type === 'promote') {
        const res = await fetch('/api/v1/ceo/compass/lines/promote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: confirmAction.name }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || '升级主线失败');
        setNotice(`已将「${confirmAction.name}」升为战略主线，并已自动刷新时间分配、入队重新归类近期会议。`);
      } else if (confirmAction.type === 'archive') {
        const res = await fetch(`/api/v1/ceo/compass/lines/${encodeURIComponent(confirmAction.id)}/archive`, {
          method: 'POST',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || '归档失败');
        setNotice(`已归档「${confirmAction.name}」，并已触发会议重新归类。`);
      } else if (confirmAction.type === 'restore') {
        const res = await fetch(`/api/v1/ceo/compass/lines/${encodeURIComponent(confirmAction.id)}/restore`, {
          method: 'POST',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || '恢复失败');
        setNotice(`已恢复「${confirmAction.name}」，并已触发会议重新归类。`);
      }
      setConfirmAction(null);
      load();
      onLinesChanged?.();
    } catch (e: any) {
      setNotice(`操作失败：${e?.message ?? '请稍后重试'}`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleAddLine = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setBusyAction(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/ceo/compass/lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed, kind: newKind, description: newDesc.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || '新增失败');
      setNewName('');
      setNewDesc('');
      setNotice(`已新增${KIND_LABEL[newKind]}「${trimmed}」，并已触发会议重新归类。`);
      load();
      onLinesChanged?.();
    } catch (e: any) {
      setNotice(`新增失败：${e?.message ?? '请稍后重试'}`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleChangeKind = async (id: string, kind: 'main' | 'branch' | 'drift') => {
    setBusyAction(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/ceo/compass/lines/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || '调整分类失败');
      setNotice(`已调整为「${KIND_LABEL[kind]}」，并已触发会议重新归类。`);
      load();
      onLinesChanged?.();
    } catch (e: any) {
      setNotice(`操作失败：${e?.message ?? '请稍后重试'}`);
    } finally {
      setBusyAction(false);
    }
  };

  const rerunBtn = (
    <button
      onClick={rerun}
      disabled={queued}
      style={{ border: `1px solid ${GOLD}`, background: 'transparent', color: INK, padding: '5px 12px', borderRadius: 3, fontSize: 12, cursor: queued ? 'default' : 'pointer', opacity: queued ? 0.6 : 1 }}
    >
      {queued ? '对账中，约 30 秒…' : '重新对账'}
    </button>
  );

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>还没有对过账。每周会自动跑一次，也可以现在手动跑。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  const goMeeting = (id: string) => navigate(`/meeting/${id}/a`);
  const activeMainNames = new Set(
    allLines.filter((l) => l.status === 'active' && l.kind === 'main').map((l) => l.name.trim().toLowerCase()),
  );
  const activeLineIds = new Set(allLines.filter((l) => l.status === 'active').map((l) => l.id));

  // 未归属热点候选（过滤掉已经升为主线的）
  const hotspotCandidates: Array<{ name: string; meetings?: number }> = (
    audit.hotspots && audit.hotspots.length > 0
      ? audit.hotspots.map((h) => ({ name: h.name, meetings: h.meetings }))
      : extractLegacyHotspotNames(audit.findings).map((name) => ({ name }))
  ).filter((h) => !activeMainNames.has(h.name.trim().toLowerCase()));

  // 近 N 周 0 场会的活跃主线（可一键归档）
  const starvedMainlines = audit.lines.filter(
    (l) => l.kind === 'main' && l.meetings === 0 && (allLines.length === 0 || activeLineIds.has(l.id)),
  );

  const topLines = audit.lines.filter((l) => l.meetings > 0).slice(0, 6);
  const maxShare = Math.max(audit.totals.unmappedShare, ...topLines.map((l) => l.share), 0.01);

  const activeLines = allLines.filter((l) => l.status === 'active');
  const retiredLines = allLines.filter((l) => l.status === 'retired');

  return (
    <div style={{ color: INK }}>
      {audit.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 22, lineHeight: 1.35, margin: '0 0 16px', fontWeight: 600 }}>{audit.headline}</p>
      )}

      {/* 确认栏 */}
      {confirmAction && (
        <div
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 4,
            background: 'rgba(62,110,140,0.08)',
            border: `1px solid ${BLUE}`,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            fontSize: 13,
          }}
        >
          <span>
            {confirmAction.type === 'promote' && `确认将热点「${confirmAction.name}」升为战略主线，并自动重新归类近期会议？`}
            {confirmAction.type === 'archive' && `确认归档战略线「${confirmAction.name}」（可随时恢复），并重新归类会议？`}
            {confirmAction.type === 'restore' && `确认恢复战略线「${confirmAction.name}」为活跃状态，并重新归类会议？`}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void executeConfirmed()}
              style={{ padding: '4px 12px', borderRadius: 3, border: 'none', background: BLUE, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              {busyAction ? '处理中…' : '确认执行'}
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => setConfirmAction(null)}
              style={{ padding: '4px 12px', borderRadius: 3, border: '1px solid #C8BCA8', background: '#fff', color: INK, fontSize: 12, cursor: 'pointer' }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          style={{
            marginBottom: 14,
            padding: '8px 12px',
            borderRadius: 4,
            background: 'rgba(106,154,92,0.12)',
            border: '1px solid rgba(106,154,92,0.45)',
            color: '#2F5B25',
            fontSize: 12.5,
          }}
        >
          {notice}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', gap: 24 }}>
        {/* 左：三个问题 + 发现 + 一键维护动作 */}
        <div style={{ minWidth: 0 }}>
          {audit.questions.length > 0 && (
            <ol style={{ margin: '0 0 18px', paddingLeft: 20 }}>
              {audit.questions.map((q, i) => (
                <li key={i} style={{ fontSize: 15, lineHeight: 1.6, marginBottom: 8 }}>{q.q}</li>
              ))}
            </ol>
          )}
          {audit.degraded && <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>本次问题生成失败，只展示数据发现。</div>}
          {audit.findings.map((f, i) => (
            <div key={i} style={{ borderLeft: `3px solid ${f.severity === 'high' ? RED : GOLD}`, padding: '4px 0 4px 12px', marginBottom: 12 }}>
              <div style={{ fontSize: 13.5, lineHeight: 1.55 }}>{f.text}</div>

              {/* 热点一键升为主线 */}
              {f.kind === 'unmapped_hotspot' && hotspotCandidates.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  {hotspotCandidates.map((h) => (
                    <button
                      key={h.name}
                      type="button"
                      disabled={busyAction}
                      onClick={() => setConfirmAction({ type: 'promote', name: h.name })}
                      style={{
                        border: `1px solid ${BLUE}`,
                        background: 'rgba(62,110,140,0.1)',
                        color: BLUE,
                        borderRadius: 3,
                        padding: '3px 10px',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      ↑ 将「{h.name}」升为主线{h.meetings ? `（${h.meetings} 场）` : ''}
                    </button>
                  ))}
                </div>
              )}

              {/* 饿死的主线一键归档 */}
              {f.kind === 'main_starved' && starvedMainlines.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  {starvedMainlines.slice(0, 12).map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      disabled={busyAction}
                      onClick={() => setConfirmAction({ type: 'archive', id: l.id, name: l.name })}
                      style={{
                        border: '1px solid #C8BCA8',
                        background: '#fff',
                        color: '#6E675C',
                        borderRadius: 3,
                        padding: '2px 8px',
                        fontSize: 11.5,
                        cursor: 'pointer',
                      }}
                      title="点击后需二次确认，归档后可随时恢复"
                    >
                      归档「{l.name}」
                    </button>
                  ))}
                </div>
              )}

              {f.evidence.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  {f.evidence.map((e) => (
                    <button
                      key={e.meetingId}
                      onClick={() => goMeeting(e.meetingId)}
                      title={e.quote ?? e.title}
                      style={{ border: '1px solid #D8CFBF', background: '#fff', color: INK, borderRadius: 3, padding: '2px 8px', fontSize: 12, cursor: 'pointer', maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {e.date.slice(5)} {e.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* 右：会议实际流向 + 主线维护入口 */}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, color: MUTED, marginBottom: 8 }}>
            近 {audit.windowWeeks} 周 {audit.totals.meetings} 场会实际流向 · 主线占 {pct(audit.totals.mainShare)}
          </div>
          {[...topLines.map((l) => ({ key: l.id, name: l.name, tag: KIND_LABEL[l.kind] ?? l.kind, color: KIND_COLOR[l.kind] ?? GOLD, n: l.meetings, share: l.share })),
            { key: '_none', name: '不属于任何战略线', tag: '战略外', color: '#8A8170', n: audit.totals.meetings - audit.totals.mapped, share: audit.totals.unmappedShare }]
            .sort((a, b) => b.share - a.share)
            .map((r) => (
              <div key={r.key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'center', marginBottom: 7 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <span style={{ color: r.color, fontWeight: 600, marginRight: 6 }}>{r.tag}</span>{r.name}
                  </div>
                  <div style={{ height: 6, background: '#EDE6D8', borderRadius: 3, marginTop: 3 }}>
                    <div style={{ width: `${(r.share / maxShare) * 100}%`, height: '100%', background: r.color, borderRadius: 3 }} />
                  </div>
                </div>
                <span style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{r.n} 场</span>
              </div>
            ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, color: MUTED }}>
              {new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 对账
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => setManagerOpen((v) => !v)}
                style={{
                  border: `1px solid ${BLUE}`,
                  background: managerOpen ? BLUE : 'rgba(62,110,140,0.08)',
                  color: managerOpen ? '#fff' : BLUE,
                  padding: '5px 12px',
                  borderRadius: 3,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {managerOpen ? '收起主线维护' : `主线维护 (${activeLines.length})`}
              </button>
              {rerunBtn}
            </div>
          </div>
        </div>
      </div>

      {/* 可展开的主线维护面板：新增 / 调整主线支线 / 归档 / 恢复 */}
      {managerOpen && (
        <div
          style={{
            marginTop: 18,
            padding: '16px 18px',
            background: '#fff',
            border: '1px solid #D8CFBF',
            borderRadius: 4,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
            <div style={{ fontFamily: 'var(--serif)', fontSize: 15, fontWeight: 600, color: '#1A2E3D' }}>
              战略主线清单维护（变更后自动刷新时间饼并重新归类会议）
            </div>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: MUTED }}>
              活跃 {activeLines.length} · 已归档 {retiredLines.length}
            </span>
          </div>

          {/* 新增主线表单 */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新增主线/支线名称（如：贵阳旅居）"
              style={{ flex: '1 1 200px', padding: '6px 10px', border: '1px solid #C8BCA8', borderRadius: 3, fontSize: 12.5 }}
            />
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as 'main' | 'branch')}
              style={{ padding: '6px 10px', border: '1px solid #C8BCA8', borderRadius: 3, fontSize: 12.5, background: '#fff' }}
            >
              <option value="main">战略主线</option>
              <option value="branch">支线</option>
            </select>
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="一句话说明（选填）"
              style={{ flex: '1.5 1 220px', padding: '6px 10px', border: '1px solid #C8BCA8', borderRadius: 3, fontSize: 12.5 }}
            />
            <button
              type="button"
              disabled={busyAction || !newName.trim()}
              onClick={() => void handleAddLine()}
              style={{ padding: '6px 14px', border: 'none', borderRadius: 3, background: BLUE, color: '#fff', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }}
            >
              + 添加
            </button>
          </div>

          {/* 活跃列表 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
            {activeLines.map((l) => {
              const meetingCount = audit.lines.find((al) => al.id === l.id)?.meetings;
              return (
                <div
                  key={l.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '6px 10px',
                    background: '#FAF7F0',
                    border: '1px solid #E4DCCD',
                    borderRadius: 3,
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <span style={{ color: KIND_COLOR[l.kind] ?? GOLD, fontWeight: 600, marginRight: 6 }}>
                      [{KIND_LABEL[l.kind] ?? l.kind}]
                    </span>
                    <span style={{ fontWeight: 500 }}>{l.name}</span>
                    {meetingCount != null && (
                      <span style={{ marginLeft: 8, fontFamily: 'var(--mono)', fontSize: 11, color: meetingCount === 0 ? RED : MUTED }}>
                        近 {audit.windowWeeks} 周 {meetingCount} 场会
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    {l.kind !== 'main' && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => void handleChangeKind(l.id, 'main')}
                        style={{ padding: '2px 8px', fontSize: 11, borderRadius: 3, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, cursor: 'pointer' }}
                      >
                        升为主线
                      </button>
                    )}
                    {l.kind === 'main' && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => void handleChangeKind(l.id, 'branch')}
                        style={{ padding: '2px 8px', fontSize: 11, borderRadius: 3, border: '1px solid #C8BCA8', background: '#fff', color: MUTED, cursor: 'pointer' }}
                      >
                        降为支线
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => setConfirmAction({ type: 'archive', id: l.id, name: l.name })}
                      style={{ padding: '2px 8px', fontSize: 11, borderRadius: 3, border: '1px solid #D8CFBF', background: '#fff', color: RED, cursor: 'pointer' }}
                    >
                      归档
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 已归档列表（可随时恢复） */}
          {retiredLines.length > 0 && (
            <details style={{ marginTop: 10 }}>
              <summary style={{ cursor: 'pointer', fontSize: 11.5, color: MUTED }}>
                已归档战略线（{retiredLines.length} 条，可恢复）
              </summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                {retiredLines.map((l) => (
                  <div
                    key={l.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '5px 10px',
                      background: 'rgba(0,0,0,0.02)',
                      border: '1px dashed #D8CFBF',
                      borderRadius: 3,
                      fontSize: 12,
                      color: MUTED,
                    }}
                  >
                    <span>
                      [{KIND_LABEL[l.kind] ?? l.kind}] {l.name}
                    </span>
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => setConfirmAction({ type: 'restore', id: l.id, name: l.name })}
                      style={{ padding: '2px 8px', fontSize: 11, borderRadius: 3, border: '1px solid #C8BCA8', background: '#fff', color: INK, cursor: 'pointer' }}
                    >
                      恢复
                    </button>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
