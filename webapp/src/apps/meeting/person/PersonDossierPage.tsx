// webapp/src/apps/meeting/person/PersonDossierPage.tsx
// 人物单页（Person Dossier）：信用分 + 关切议题 + 立场演变 + 承诺账本 + 参会记录（ADR-006 P2.4 / PRD-014 M2）

import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useIsMobile } from '../../../shared/useIsMobile';
import { ContentSkeleton } from '../../../shared/LoadingFrame';
import { useViewCache } from '../../../shared/viewCache';
import { PersonDossierHeader, type RangeMode } from './PersonDossierHeader';
import './person-dossier.css';
import { meetingTopicsLink } from '../../../shared/appLinks';
import { WorkspaceAccessNotice, extractHttpStatus } from '../../../shared';
import { meetingV1Api, type PersonDossierResponse } from '../v1Api';
import { meetingNotesApi } from '../../../api/meetingNotes';
import { useOptionalAuth } from '../../../contexts/AuthContext';
import { PersonLLMProfileModal, type PersonExpertExport } from '../../../prototype/meeting/PersonLLMProfileModal';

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
  const auth = useOptionalAuth();
  return <PersonDossierContent key={`${auth?.currentWorkspace?.id ?? ''}/${id}`} id={id} />;
}

function PersonDossierContent({ id }: { id: string }) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const isMobile = useIsMobile(767);

  const initialScopeId = searchParams.get('scopeId');
  const initialMeetingId = searchParams.get('meetingId');
  const [range, setRange] = useState<RangeMode>(() =>
    initialMeetingId ? 'meeting' : initialScopeId ? 'scope' : 'all',
  );
  const [cmtFilter, setCmtFilter] = useState<CmtFilter>('all');
  const viewCache = useViewCache();
  const cacheKey = id ? `meeting:person:${id}:${range}:${initialScopeId ?? ''}:${initialMeetingId ?? ''}` : '';
  const initialHit = cacheKey ? viewCache?.get<PersonDossierResponse>(cacheKey)?.data : undefined;
  const [data, setData] = useState<PersonDossierResponse | null>(() => initialHit ?? null);
  const [loading, setLoading] = useState(() => !initialHit);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  // 专家档案：mn_people.metadata.expert_export（上次导入专家库的记录），只决定按钮文案和默认写回哪条
  const auth = useOptionalAuth();
  const [expertOpen, setExpertOpen] = useState(false);
  const [expertExport, setExpertExport] = useState<PersonExpertExport | null>(null);
  const [loadedWorkspace, setLoadedWorkspace] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!id || typeof meetingNotesApi.getPerson !== 'function') return;
    let current = true;
    meetingNotesApi.getPerson(id).then((person) => {
      if (!current) return;
      const exp = person.metadata?.expert_export;
      setExpertExport(exp && typeof exp.expert_id === 'string' ? (exp as PersonExpertExport) : null);
    }).catch(() => {
      if (current) setExpertExport(null);
    });
    return () => { current = false; };
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let current = true;
    const hit = cacheKey ? viewCache?.get<PersonDossierResponse>(cacheKey)?.data : undefined;
    if (hit) {
      setData(hit);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    setErrorStatus(null);
    meetingV1Api.getPersonDossier(id, {
      days: range === '30d' ? 30 : null,
      scopeId: range === 'scope' ? initialScopeId : null,
      meetingId: range === 'meeting' ? initialMeetingId : null,
    }).then(res => {
      if (!current) return;
      if (cacheKey) viewCache?.set(cacheKey, res);
      setData(res);
      if (auth?.currentWorkspace) {
        setLoadedWorkspace({ id: auth.currentWorkspace.id, name: auth.currentWorkspace.name });
      }
      setLoading(false);
    }).catch(err => {
      if (!current) return;
      if (!hit) {
        setError(err?.message || '人物档案加载失败');
        setErrorStatus(extractHttpStatus(err));
        setData(null);
      }
      setLoading(false);
    });
    return () => { current = false; };
  }, [id, range, initialScopeId, initialMeetingId, viewCache, cacheKey, reloadTick]);

  if (loading && !data) {
    return (
      <div className="mn-person-page">
        <ContentSkeleton variant="detail" label="正在加载人物档案…" showBar />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mn-person-page">
        <WorkspaceAccessNotice
          kind="person"
          resourceId={id}
          resourceLabel="人物档案"
          httpStatus={errorStatus}
          fallbackError={error}
          backTo="/meeting/people-roster"
          backLabel="人物花名册"
          onRetry={() => setReloadTick((n) => n + 1)}
        />
      </div>
    );
  }

  const { reliability, topics, stanceEvolution, roleDistribution, commitments, decisions, judgments, questions, silences, meetings } = data;
  const filteredCmts = commitments.items.filter((c) => {
    if (cmtFilter === 'all') return true;
    if (cmtFilter === 'active') return c.state === 'on_track' || c.state === 'at_risk';
    return c.state === cmtFilter;
  });

  return (
    <div className="mn-person-page mf-fade-in" data-testid="person-dossier-page" aria-busy={loading}>
      <PersonDossierHeader key={id} data={data} range={range} onRange={setRange}
        hasScope={Boolean(initialScopeId)} hasMeeting={Boolean(initialMeetingId)} />

      {/* 专家档案：用最近会议纪要与知识文档做上下文，生成 / 更新 expert profile，并直达专家详情页 */}
      <section aria-label="专家档案" style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12,
        padding: '12px 16px', border: '1px solid var(--line-2)', borderRadius: 8, background: 'var(--paper-2)',
      }}>
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <div style={{ fontSize: 13.5, fontWeight: 600 }}>专家档案</div>
          <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 4, lineHeight: 1.55 }}>
            结合该人物关联的会议纪要清单与知识文档生成画像，新建可直接确认，更新支持逐项对比保留旧版或采用新版。
          </div>
          {expertExport && (
            <div style={{ fontSize: 11.5, color: 'var(--ink-2)', marginTop: 4, overflowWrap: 'anywhere' }}>
              已关联专家{' '}
              <Link
                to={`/expert-admin/${encodeURIComponent(expertExport.expert_id)}`}
                style={{ color: 'var(--ink)', textDecoration: 'underline', fontFamily: 'var(--mono, monospace)' }}
              >
                {expertExport.expert_id}
              </Link>
              {expertExport.exportedAt && ` · 上次 ${new Date(expertExport.exportedAt).toLocaleString('zh-CN')}`}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: 'none' }}>
          {expertExport?.expert_id && (
            <Link
              to={`/expert-admin/${encodeURIComponent(expertExport.expert_id)}`}
              style={{
                display: 'inline-flex', alignItems: 'center', minHeight: 34, padding: '6px 14px',
                borderRadius: 6, border: '1px solid var(--line)', background: 'var(--paper)',
                color: 'var(--ink)', fontSize: 12.5, fontWeight: 500, textDecoration: 'none',
              }}
            >进入专家页面 ↗</Link>
          )}
          <button
            type="button"
            onClick={() => setExpertOpen(true)}
            style={{
              flex: 'none', minHeight: 34, padding: '6px 14px', borderRadius: 6, cursor: 'pointer',
              border: '1px solid var(--ink)', background: 'var(--ink)', color: 'var(--paper)',
              fontSize: 12.5, fontWeight: 500,
            }}
          >{expertExport ? '更新专家档案' : '生成专家档案'}</button>
        </div>
      </section>
      {expertOpen && (
        <PersonLLMProfileModal
          personId={id}
          personName={data.person.name}
          expertExport={expertExport}
          expectedWorkspace={loadedWorkspace}
          onSwitchWorkspace={auth?.switchWorkspace}
          selectSourcesFirst
          onExported={setExpertExport}
          onClose={() => setExpertOpen(false)}
        />
      )}

      {/* 上半区 · 信用与行为画像 (v_person_reliability + roleDistribution) */}
      <section className="mn-person-stats" aria-label="履约与判断概览">
        <KpiCard compact={isMobile} label="守约率" value={fmtPct(reliability.commitKeptRate)} sub={`兑现 ${reliability.commitDone} / 逾期 ${reliability.commitSlipped}`} />
        <KpiCard compact={isMobile} label="假设命中率" value={fmtPct(reliability.assumptionHitRate)} sub="支撑决议的假设验证" />
        <KpiCard compact={isMobile} label="反事实准确率" value={fmtPct(reliability.counterfactualAccuracy)} sub="被否决路径事后校验" />
        <KpiCard
          compact={isMobile}
          label="样本量"
          value={String(reliability.sampleN)}
          sub={reliability.sampleN < 3 ? '样本偏少，仅供参考' : '样本充足'}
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

export default PersonDossierPage;
