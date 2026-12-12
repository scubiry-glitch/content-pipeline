// webapp/src/apps/meeting/person/PersonDossierPage.tsx
// 人物单页（Person Dossier）：信用分 + 关切议题 + 立场演变 + 承诺账本 + 参会记录（ADR-006 P2.4 / PRD-014 M2）

import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useIsMobile } from '../../../shared/useIsMobile';
import { IdentityEvidence } from './IdentityEvidence';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { axisPeopleLink, meetingTopicsLink, relationReviewLink } from '../../../shared/appLinks';
import { meetingV1Api, type PersonDossierResponse } from '../v1Api';

type RangeMode = 'all' | '30d' | 'scope' | 'meeting';
type CmtFilter = 'all' | 'done' | 'slipped' | 'active' | 'cancelled';

const CMT_LABEL: Record<string, { label: string; bg: string; fg: string }> = {
  done:      { label: '已兑现', bg: 'rgba(16,185,129,0.12)', fg: '#047857' },
  on_track:  { label: '进行中', bg: 'rgba(14,165,233,0.12)', fg: '#0369a1' },
  at_risk:   { label: '有风险', bg: 'rgba(245,158,11,0.15)', fg: '#b45309' },
  slipped:   { label: '已逾期', bg: 'rgba(220,38,38,0.12)',  fg: '#b91c1c' },
  cancelled: { label: '已取消', bg: 'rgba(100,116,139,0.12)', fg: '#475569' },
};

function fmtPct(v: number | null): string {
  return v == null || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`;
}

export function PersonDossierPage() {
  const { id = '' } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  const initialScopeId = searchParams.get('scopeId');
  const initialMeetingId = searchParams.get('meetingId');
  const [range, setRange] = useState<RangeMode>(() =>
    initialMeetingId ? 'meeting' : initialScopeId ? 'scope' : 'all',
  );
  const [cmtFilter, setCmtFilter] = useState<CmtFilter>('all');
  const [data, setData] = useState<PersonDossierResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await meetingV1Api.getPersonDossier(id, {
        days: range === '30d' ? 30 : null,
        scopeId: range === 'scope' ? initialScopeId : null,
        meetingId: range === 'meeting' ? initialMeetingId : null,
      });
      setData(res);
    } catch (e: any) {
      setError(e?.message || '人物档案加载失败');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [id, range, initialScopeId, initialMeetingId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return <div style={{ padding: isMobile ? 16 : 36, color: 'var(--ink-3)', fontSize: 13 }}>正在加载人物档案…</div>;
  }

  if (error || !data) {
    return (
      <div style={{ padding: isMobile ? 16 : 36, maxWidth: 720 }}>
        <button type="button" onClick={() => navigate(axisPeopleLink())} style={backBtnStyle}>
          ← 返回人物轴
        </button>
        <div style={{ marginTop: 16, padding: 20, borderRadius: 8, border: '1px solid rgba(220,38,38,0.35)', color: '#b91c1c', fontSize: 13 }}>
          {error ?? '未找到该人物档案'}
        </div>
      </div>
    );
  }

  const { person, reliability, topics, stanceEvolution, roleDistribution, commitments, decisions, judgments, questions, silences, meetings, meta } = data;
  const filteredCmts = commitments.items.filter((c) => {
    if (cmtFilter === 'all') return true;
    if (cmtFilter === 'active') return c.state === 'on_track' || c.state === 'at_risk';
    return c.state === cmtFilter;
  });

  // 时间与范围切换（桌面右对齐于身份行，手机单独一行）
  const rangeChips = (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {([
        { id: 'all' as const, label: '全部记录', show: true },
        { id: '30d' as const, label: '近 30 天', show: true },
        { id: 'scope' as const, label: '当前 Scope', show: Boolean(initialScopeId) },
        { id: 'meeting' as const, label: '本场会议', show: Boolean(initialMeetingId) },
      ]).filter((x) => x.show).map((r) => (
        <button
          key={r.id}
          type="button"
          onClick={() => setRange(r.id)}
          style={{
            padding: isMobile ? '4px 10px' : '5px 11px', borderRadius: 999, fontSize: 12, cursor: 'pointer',
            border: `1px solid ${range === r.id ? 'var(--ink, #111827)' : 'var(--line, #cbd5e1)'}`,
            background: range === r.id ? 'var(--ink, #111827)' : 'var(--paper, #fff)',
            color: range === r.id ? 'var(--paper, #fff)' : 'var(--ink-2, #475569)',
          }}
        >
          {r.label}
        </button>
      ))}
    </div>
  );

  return (
    <div
      data-testid="person-dossier-page"
      style={{ padding: isMobile ? '16px 14px 44px' : '24px 36px 56px', maxWidth: 1080, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: isMobile ? 16 : 22 }}
    >
      {/* 顶栏导航 + 人物身份 + ViewMeta。手机上：返回 + 身份并一行、范围切换单独一行、徽章安静化 */}
      <header style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 8 : 12, paddingBottom: isMobile ? 10 : 16, borderBottom: '1px solid var(--line-2, #e5e7eb)' }}>
        {isMobile ? (
          <>
            {/* nowrap：徽章不换行，姓名块收缩加省略号 */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'nowrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 auto' }}>
                <button type="button" onClick={() => navigate(axisPeopleLink())} style={{ ...backBtnStyle, flexShrink: 0 }}>
                  ← 人物轴
                </button>
                <div style={{
                  width: 34, height: 34, borderRadius: 10, background: 'var(--ink, #111827)', color: 'var(--paper, #fff)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  fontFamily: 'var(--serif, Georgia, serif)', fontSize: 15, fontWeight: 600,
                }}>
                  {person.name.slice(0, 1)}
                </div>
                <div style={{ minWidth: 0, flex: '0 1 auto' }}>
                  <h1 style={{ margin: 0, fontFamily: 'var(--serif, Georgia, serif)', fontSize: 20, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {person.name}
                  </h1>
                  <div style={{ fontSize: 12.5, color: 'var(--ink-3, #64748b)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {[person.role, person.org].filter(Boolean).join(' · ') || '参会人物'}
                  </div>
                </div>
              </div>
              {/* 安静模式：数据状态正常时整条隐藏，只在降级/待复核/低引文时出一颗小徽章 */}
              <ViewMetaBar
                meta={meta}
                compact
                quiet
                style={{ flexShrink: 0 }}
                sourceRefs={['v_person_reliability', 'v_commitment_ledger', 'v_decision_lineage']}
                onOpenReview={() => navigate(relationReviewLink())}
              />
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {rangeChips}
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <button type="button" onClick={() => navigate(axisPeopleLink())} style={backBtnStyle}>
                ← 返回人物轴
              </button>
              <ViewMetaBar
                meta={meta}
                sourceRefs={['v_person_reliability', 'v_commitment_ledger', 'v_decision_lineage']}
                onOpenReview={() => navigate(relationReviewLink())}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{
                  width: 42, height: 42, borderRadius: 10, background: 'var(--ink, #111827)', color: 'var(--paper, #fff)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  fontFamily: 'var(--serif, Georgia, serif)', fontSize: 18, fontWeight: 600,
                }}>
                  {person.name.slice(0, 1)}
                </div>
                <div style={{ minWidth: 0 }}>
                  <h1 style={{ margin: 0, fontFamily: 'var(--serif, Georgia, serif)', fontSize: 26, fontWeight: 600 }}>
                    {person.name}
                  </h1>
                  <div style={{ fontSize: 12.5, color: 'var(--ink-3, #64748b)', marginTop: 2 }}>
                    {[person.role, person.org].filter(Boolean).join(' · ') || '参会人物'}
                    {person.aliases.length > 0 && ` · 别名：${person.aliases.join(' / ')}`}
                  </div>
                </div>
              </div>
              {rangeChips}
            </div>
          </>
        )}
      </header>
      <IdentityEvidence evidence={data.identityEvidence} />

      {/* 上半区 · 信用与行为画像 (v_person_reliability + roleDistribution) */}
      <section style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(auto-fit, minmax(170px, 1fr))', gap: isMobile ? 8 : 12 }}>
        <KpiCard compact={isMobile} label="守约率" value={fmtPct(reliability.commitKeptRate)} sub={`兑现 ${reliability.commitDone} / 逾期 ${reliability.commitSlipped}`} />
        <KpiCard compact={isMobile} label="假设命中率" value={fmtPct(reliability.assumptionHitRate)} sub="支撑决议的假设验证" />
        <KpiCard compact={isMobile} label="反事实准确率" value={fmtPct(reliability.counterfactualAccuracy)} sub="被否决路径事后校验" />
        <KpiCard
          compact={isMobile}
          label="样本量 sample_n"
          value={String(reliability.sampleN)}
          sub={reliability.sampleN < 3 ? '样本偏少（降级提示）' : '样本充足'}
          warn={reliability.sampleN < 3}
        />
      </section>

      {roleDistribution.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'var(--ink-3, #64748b)' }}>功能角色分布：</span>
          {roleDistribution.map((rd) => (
            <span key={rd.role} style={{
              padding: '3px 9px', borderRadius: 999, fontSize: 12,
              background: 'var(--paper-2, #f1f5f9)', border: '1px solid var(--line-2, #e2e8f0)',
            }}>
              {rd.role} <strong>×{rd.count}</strong>
            </span>
          ))}
        </div>
      )}

      {/* 下半区双栏：左 = 关切议题 & 立场演变 + 承诺账本；右 = 主张/问题/沉默 + 参会列表。手机上折叠为单栏 */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1.45fr) minmax(0, 1fr)', gap: isMobile ? 16 : 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 16 : 18 }}>
          {/* 1. 关切议题 & 立场演变 */}
          <Panel title="关切议题与立场演变" compact={isMobile}>
            {topics.length === 0 && stanceEvolution.length === 0 ? (
              <EmptyText text="暂无已识别的关切议题或立场漂移序列。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {topics.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {topics.map((t) => (
                      <span key={t.topic} style={{
                        padding: '4px 10px', borderRadius: 6, fontSize: 12,
                        border: '1px solid var(--line-2, #e2e8f0)', background: 'var(--paper-2, #f8fafc)',
                      }}>
                        <strong>{t.topic}</strong>
                        {t.latestStance && <span style={{ color: 'var(--ink-3, #64748b)', marginLeft: 5 }}>· {t.latestStance}</span>}
                      </span>
                    ))}
                  </div>
                )}
                {stanceEvolution.map((se) => (
                  <div key={se.id} style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--paper-2, #f8fafc)', border: '1px solid var(--line-2, #e2e8f0)' }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>立场演变 · {se.topic}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {se.points.map((pt, idx) => (
                        <div key={idx} style={{
                          padding: '5px 8px', borderRadius: 6, background: 'var(--paper, #fff)',
                          border: '1px solid var(--line-2, #e2e8f0)', fontSize: 11.5,
                        }}>
                          <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10, color: 'var(--ink-4, #94a3b8)' }}>{pt.date || `#${idx + 1}`}</div>
                          <div style={{ fontWeight: 600 }}>{pt.value}</div>
                          {pt.note && <div style={{ color: 'var(--ink-3, #64748b)', fontSize: 11 }}>{pt.note}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {/* 2. 承诺账本 */}
          <Panel
            compact={isMobile}
            title={`承诺账本 (${commitments.summary.total})`}
            extra={
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {([
                  { id: 'all' as const, label: `全部 ${commitments.summary.total}` },
                  { id: 'done' as const, label: `兑现 ${commitments.summary.done}` },
                  { id: 'active' as const, label: `进行中 ${commitments.summary.onTrack + commitments.summary.atRisk}` },
                  { id: 'slipped' as const, label: `逾期 ${commitments.summary.slipped}` },
                  { id: 'cancelled' as const, label: `取消 ${commitments.summary.cancelled}` },
                ]).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setCmtFilter(f.id)}
                    style={{
                      padding: '2px 8px', borderRadius: 999, fontSize: 11, cursor: 'pointer',
                      border: `1px solid ${cmtFilter === f.id ? 'var(--ink, #111827)' : 'var(--line-2, #e2e8f0)'}`,
                      background: cmtFilter === f.id ? 'var(--ink, #111827)' : 'transparent',
                      color: cmtFilter === f.id ? 'var(--paper, #fff)' : 'var(--ink-3, #64748b)',
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            }
          >
            {filteredCmts.length === 0 ? (
              <EmptyText text="该状态下暂无承诺记录。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {filteredCmts.map((c) => {
                  const st = CMT_LABEL[c.state] ?? CMT_LABEL.on_track;
                  return (
                    <div key={c.id} style={{
                      padding: '10px 12px', borderRadius: 8,
                      border: '1px solid var(--line-2, #e2e8f0)', background: 'var(--paper-2, #fafaf9)',
                      display: 'flex', flexDirection: 'column', gap: 5,
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontFamily: 'var(--mono, monospace)', background: st.bg, color: st.fg, fontWeight: 600 }}>
                          {st.label}
                        </span>
                        <span style={{ fontSize: 13, color: 'var(--ink, #111827)' }}>{c.text}</span>
                        {c.overdueDays != null && c.overdueDays > 0 && (
                          <span style={{ fontSize: 11, color: '#b91c1c', fontFamily: 'var(--mono, monospace)' }}>逾期 {c.overdueDays} 天</span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--ink-3, #64748b)' }}>
                        {c.meetingId && (
                          <button
                            type="button"
                            onClick={() => navigate(meetingTopicsLink(c.meetingId!))}
                            style={{ border: 0, background: 'transparent', padding: 0, color: 'var(--accent, #23685c)', cursor: 'pointer', fontSize: 11.5 }}
                          >
                            来源：{c.meetingTitle || c.meetingId.slice(0, 8)} ↗
                          </button>
                        )}
                        {c.dueAt && <span>截止：{c.dueAt.slice(0, 10)}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>

        {/* 右栏：主张与决议 / 待澄清问题与沉默 / 参会历史 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 16 : 18 }}>
          <Panel title={`提出决议 (${decisions.length}) & 判断 (${judgments.length})`} compact={isMobile}>
            {decisions.length === 0 && judgments.length === 0 ? (
              <EmptyText text="暂无提出的决议或可复用判断。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {decisions.map((d) => (
                  <div key={d.id} style={{ fontSize: 12.5, paddingBottom: 6, borderBottom: '1px solid var(--line-2, #f1f5f9)' }}>
                    <div style={{ fontWeight: 600 }}>{d.title}</div>
                    {d.rationale && <div style={{ fontSize: 11.5, color: 'var(--ink-3, #64748b)', marginTop: 2 }}>{d.rationale}</div>}
                  </div>
                ))}
                {judgments.map((j) => (
                  <div key={j.id} style={{ fontSize: 12.5, color: 'var(--ink-2, #334155)' }}>
                    <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'var(--ink-4, #94a3b8)', marginRight: 6 }}>[判断]</span>
                    {j.text}
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title={`未决问题 (${questions.length}) & 沉默提醒 (${silences.length})`} compact={isMobile}>
            {questions.length === 0 && silences.length === 0 ? (
              <EmptyText text="暂无名下未决问题或反常沉默记录。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {questions.map((q) => (
                  <div key={q.id} style={{ fontSize: 12.5 }}>
                    <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: '#92400e', marginRight: 6 }}>[问题×{q.timesRaised}]</span>
                    {q.text}
                  </div>
                ))}
                {silences.map((s) => (
                  <div key={s.id} style={{ fontSize: 12.5, color: '#9a3412' }}>
                    <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, marginRight: 6 }}>[沉默]</span>
                    在「{s.topic}」上出现反常沉默{s.meetingTitle ? `（${s.meetingTitle}）` : ''}
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <Panel title={`出现过的会议 (${meetings.length})`} compact={isMobile}>
            {meetings.length === 0 ? (
              <EmptyText text="暂无关联会议记录。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {meetings.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => navigate(meetingTopicsLink(m.id))}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                      padding: '8px 10px', borderRadius: 6, border: '1px solid var(--line-2, #e2e8f0)',
                      background: 'var(--paper-2, #fafaf9)', cursor: 'pointer', textAlign: 'left',
                    }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ink, #111827)' }}>{m.title}</span>
                    <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'var(--ink-3, #64748b)', flexShrink: 0 }}>
                      {m.meetingDate ? m.meetingDate.slice(0, 10) : ''} ↗
                    </span>
                  </button>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function KpiCard({ label, value, sub, warn = false, compact = false }: { label: string; value: string; sub: string; warn?: boolean; compact?: boolean }) {
  return (
    <div style={{
      padding: compact ? '10px 12px' : '14px 16px', borderRadius: 10,
      border: `1px solid ${warn ? 'rgba(245,158,11,0.45)' : 'var(--line, #e2dfd8)'}`,
      background: warn ? 'rgba(245,158,11,0.06)' : 'var(--paper-2, #f8f7f3)',
      minWidth: 0,
    }}>
      <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: compact ? 10 : 11, color: 'var(--ink-3, #64748b)', overflowWrap: 'anywhere' }}>{label}</div>
      <div style={{ fontFamily: 'var(--serif, Georgia, serif)', fontSize: compact ? 20 : 28, fontWeight: 600, marginTop: 4 }}>{value}</div>
      <div style={{ fontSize: 11.5, color: warn ? '#b45309' : 'var(--ink-3, #64748b)', marginTop: 4 }}>{sub}</div>
    </div>
  );
}

function Panel({ title, extra, children, compact = false }: { title: string; extra?: React.ReactNode; children: React.ReactNode; compact?: boolean }) {
  return (
    <section style={{
      padding: compact ? '13px 14px' : '16px 18px', borderRadius: 10,
      border: '1px solid var(--line, #e2dfd8)', background: 'var(--paper, #fff)',
      minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontFamily: 'var(--serif, Georgia, serif)', fontSize: 16, fontWeight: 600 }}>{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}

function EmptyText({ text }: { text: string }) {
  return <div style={{ fontSize: 12.5, color: 'var(--ink-3, #64748b)', fontStyle: 'italic' }}>{text}</div>;
}

const backBtnStyle: React.CSSProperties = {
  border: '1px solid var(--line, #cbd5e1)',
  background: 'var(--paper, #fff)',
  color: 'var(--ink-2, #334155)',
  borderRadius: 6,
  padding: '5px 10px',
  fontSize: 12,
  cursor: 'pointer',
};

export default PersonDossierPage;
