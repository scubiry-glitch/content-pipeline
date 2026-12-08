// Compass · 言行对账（CEO 房间标志 AI 功能 P5-1）
// 「你说的主线」vs「你实际开的会」+「被你否掉、后来被证据支持的方案」。
// 数据：GET /api/v1/ceo/compass/say-do（每周自动刷新；按钮手动重新对账）

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyHint } from '../_shared/DataState';

interface MeetingRef { meetingId: string; title: string; date: string; quote?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: MeetingRef[] }
interface Audit {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
  findings: Finding[];
  lines: Array<{ id: string; name: string; kind: string; meetings: number; share: number }>;
  totals: { meetings: number; mapped: number; mainShare: number; unmappedShare: number };
  windowWeeks: number;
  generatedAt: string;
  degraded: boolean;
}

const INK = '#2B2620';
const GOLD = '#B89348';
const RED = '#A8452F';
const MUTED = 'rgba(43,38,32,0.6)';
const KIND_COLOR: Record<string, string> = { main: GOLD, branch: '#7C8B6A', drift: RED };
const KIND_LABEL: Record<string, string> = { main: '主线', branch: '支线', drift: '漂移' };
const pct = (x: number) => `${Math.round((x ?? 0) * 100)}%`;

export function SayDoAudit() {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/compass/say-do')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/compass/say-do/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }),
      });
      window.setTimeout(() => { load(); setQueued(false); }, 45_000);
    } catch {
      setQueued(false);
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
  const topLines = audit.lines.filter((l) => l.meetings > 0).slice(0, 6);
  const maxShare = Math.max(audit.totals.unmappedShare, ...topLines.map((l) => l.share), 0.01);

  return (
    <div style={{ color: INK }}>
      {audit.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 22, lineHeight: 1.35, margin: '0 0 16px', fontWeight: 600 }}>{audit.headline}</p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', gap: 24 }}>
        {/* 左：三个问题 + 发现 */}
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

        {/* 右：会议实际流向 */}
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8 }}>
            <span style={{ fontSize: 11.5, color: MUTED }}>
              {new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 对账 · 会议归类由模型完成
            </span>
            {rerunBtn}
          </div>
        </div>
      </div>
    </div>
  );
}
