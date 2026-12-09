// webapp/src/apps/ceo/planning/PlanningPage.tsx
// App 3 CEO 规划台：今日焦点（3–5 条）+ 本周复盘草稿 + 依据下钻 App 1 + 保密外发门禁（ADR-006 P3.4）

import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AgendaPanel, PlanActions } from './AgendaPanel';
import { GoalEvidencePanel } from './GoalEvidencePanel';
import { OkrLinksPanel } from './OkrLinksPanel';
import { BoundPushSettingsPanel } from './BoundPushSettingsPanel';
import { TopicCandidatePanel } from './TopicCandidatePanel';
import { CommitmentTriagePanel } from './CommitmentTriagePanel';
import { DailyPushSettingsPanel } from './DailyPushSettingsPanel';
import { SelfIdentitySettingsPanel } from './SelfIdentitySettingsPanel';
import { GoalBoardPanel } from './GoalBoardPanel';
import { OkrCoveragePanel } from './OkrCoveragePanel';
import { RoomsChallengesStrip } from './RoomsChallengesStrip';
import { useAuth } from '../../../contexts/AuthContext';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { newUuid } from '../../../shared/newUuid';
import { meetingTopicsLink, personDossierLink, relationReviewLink } from '../../../shared/appLinks';
import {
  ceoPlanningApi,
  type ConfidentialityLevel,
  type EgressAuditRow,
  type EgressGateInfo,
  type PlanningBundle,
} from './planningApi';

const PRIORITY_STYLE: Record<'P0' | 'P1' | 'P2', { bg: string; fg: string; bd: string }> = {
  P0: { bg: 'rgba(239, 68, 68, 0.16)', fg: '#fca5a5', bd: 'rgba(239, 68, 68, 0.4)' },
  P1: { bg: 'rgba(245, 158, 11, 0.16)', fg: '#fcd34d', bd: 'rgba(245, 158, 11, 0.4)' },
  P2: { bg: 'rgba(217, 184, 142, 0.16)', fg: '#e7cba5', bd: 'rgba(217, 184, 142, 0.36)' },
};

const CONF_BADGE: Record<ConfidentialityLevel, { label: string; bg: string; fg: string }> = {
  public:   { label: '公开',   bg: 'rgba(16, 185, 129, 0.16)', fg: '#6ee7b7' },
  internal: { label: '内部', bg: 'rgba(148, 163, 184, 0.16)', fg: '#cbd5e1' },
  secret:   { label: '机密',   bg: 'rgba(239, 68, 68, 0.22)', fg: '#fca5a5' },
};

const CATEGORY_LABEL: Record<string, string> = {
  overdue_commitment: '逾期承诺',
  falsified_assumption: '证伪假设',
  decision_review: '决议复核',
  due_soon_commitment: '临近到期',
  attention_gap: '精力校准',
  at_risk_commitment: '履约风险',
  recent_commitment: '近期承诺',
  follow_up: '回看安排',
};

export function PlanningPage() {
  const { currentWorkspace } = useAuth();
  const [params] = useSearchParams();
  const scopeId = params.get('scopeId');
  return <WorkspacePlanningPage key={[currentWorkspace?.id, scopeId].join('/')} scopeId={scopeId} workspaceId={currentWorkspace?.id} canSave={!!currentWorkspace} />;
}

const confidenceLabel = {high:'高',medium:'中',low:'低'};
const methodLabel = {model:'模型',rule:'规则',fallback:'规则兜底'};
function WorkspacePlanningPage({ scopeId, workspaceId, canSave }: { scopeId: string | null; workspaceId?: string; canSave: boolean }) {
  const navigate = useNavigate();
  const lastLoad = useRef(0);
  const [bundle, setBundle] = useState<PlanningBundle | null>(null);
  const [audits, setAudits] = useState<EgressAuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showMd, setShowMd] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    action: 'export' | 'feishu';
    gate: EgressGateInfo;
    message: string;
  } | null>(null);
  const [confirmReason, setConfirmReason] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [showWorkspaceDetails, setShowWorkspaceDetails] = useState(false);
  const [generating, setGenerating] = useState(false);
  async function generateFocus() {
    if (!workspaceId) return;
    const sequence = lastLoad.current;
    setGenerating(true);
    try {
      const report = await ceoPlanningApi.dailyFocus(workspaceId,scopeId);
      if (sequence !== lastLoad.current) return;
      if (bundle?.memberHash === report.memberHash) setBundle(current => current && current.memberHash === report.memberHash ? {...current,focusReport:report} : current);
      else await loadAll(true);
    } catch (e) {
      setToast(e instanceof Error ? e.message : '每日焦点生成失败');
    } finally { setGenerating(false); }
  }

  const loadAll = useCallback(async (refresh = false) => {
    const sequence = ++lastLoad.current;
    setLoading(true);
    setError(null);
    try {
      const [plan, auditRows] = await Promise.all([
        ceoPlanningApi.getPlanning({ refresh, scopeId }),
        ceoPlanningApi.listEgressAudit(12).catch(() => []),
      ]);
      if (sequence !== lastLoad.current) return;
      setBundle(plan);
      setAudits(auditRows);
    } catch (e: any) {
      if (sequence === lastLoad.current) setError(e?.message || '规划数据加载失败');
    } finally {
      if (sequence === lastLoad.current) setLoading(false);
    }
  }, [scopeId]);

  const save: typeof ceoPlanningApi.saveItem = async (key, action) => {
    await ceoPlanningApi.saveItem(key, { ...action, scopeId });
    await loadAll();
  };

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  // 承诺清理连续操作时合并刷新：停手 1.5 秒后重算今日焦点
  const triageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTriageChanged = useCallback(() => {
    if (triageTimer.current) clearTimeout(triageTimer.current);
    triageTimer.current = setTimeout(() => { void loadAll(true); }, 1500);
  }, [loadAll]);
  useEffect(() => () => { if (triageTimer.current) clearTimeout(triageTimer.current); }, []);

  const triggerDownload = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExport = async (confirmed = false) => {
    setBusyAction(true);
    setToast(null);
    try {
      const res = await ceoPlanningApi.exportMarkdown({
        scopeId,
        humanConfirmed: confirmed,
        confirmationReason: confirmed ? confirmReason || 'CEO 规划台人工二次确认' : undefined,
      });
      if (res.blocked) {
        setPendingConfirm({ action: 'export', gate: res.gate, message: res.message });
      } else {
        setPendingConfirm(null);
        setConfirmReason('');
        triggerDownload(res.filename, res.markdown);
        setToast(`已导出 ${res.filename}`);
      }
      setAudits(await ceoPlanningApi.listEgressAudit(12).catch(() => audits));
    } catch (e: any) {
      setToast(`导出失败：${e?.message}`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleFeishuPreview = async (confirmed = false) => {
    setBusyAction(true);
    setToast(null);
    try {
      const res = await ceoPlanningApi.pushFeishu({
        scopeId,
        dryRun: true,
        humanConfirmed: confirmed,
        confirmationReason: confirmed ? confirmReason || 'CEO 飞书预览二次确认' : undefined,
      });
      if (res.blocked) {
        setPendingConfirm({ action: 'feishu', gate: res.gate, message: res.message });
      } else {
        setPendingConfirm(null);
        setConfirmReason('');
        setToast('飞书预演已通过，已保存预演记录');
      }
      setAudits(await ceoPlanningApi.listEgressAudit(12).catch(() => audits));
    } catch (e: any) {
      setToast(`飞书预演失败：${e?.message}`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSetConfidentiality = async (nodeType: string, id: string, level: ConfidentialityLevel) => {
    try {
      await ceoPlanningApi.updateConfidentiality(nodeType, id, level);
      setToast(`资料保密级别已设为${CONF_BADGE[level].label}`);
      await loadAll(true);
    } catch (e: any) {
      setToast(`密级更新失败：${e?.message}`);
    }
  };

  if (loading && !bundle) {
    return <div style={{ padding: 36, color: 'rgba(244,238,225,0.65)', fontSize: 13 }}>正在从账本聚合今日焦点与本周复盘…</div>;
  }
  if (error || !bundle) {
    return (
      <div style={{ padding: 36, color: '#fca5a5', fontSize: 13 }}>
        规划台加载失败：{error ?? '未知错误'}
      </div>
    );
  }

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date(bundle.generatedAt));
  const sc = bundle.weeklyReview.commitmentScorecard;
  const confStyle = CONF_BADGE[bundle.highestConfidentiality];

  return (
    <div
      data-testid="ceo-planning-page"
      style={{
        padding: 'clamp(16px, 4vw, 24px) clamp(12px, 4vw, 32px) 64px',
        maxWidth: 1220,
        margin: '0 auto',
        color: '#F4EEE1',
        display: 'flex',
        flexDirection: 'column',
        gap: 20,
      }}
    >
      {/* 顶部栏 */}
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, paddingBottom: 16, borderBottom: '1px solid rgba(217,184,142,0.16)' }}>
        <div>
          <h1 style={{ margin: '6px 0 4px', fontFamily: 'var(--serif, Georgia, serif)', fontSize: 28, fontWeight: 500, letterSpacing: '-0.01em', color: '#F8F3E8' }}>
            CEO 规划台
          </h1>
          <div style={{ fontSize: 13, color: 'rgba(244,238,225,0.72)' }}>
            {bundle.weeklyReview.weekStart} ~ {bundle.weeklyReview.weekEnd} · 悉尼时间
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <span style={{ padding: '3px 9px', borderRadius: 999, fontSize: 10.5, fontFamily: 'var(--mono, monospace)', background: confStyle.bg, color: confStyle.fg, fontWeight: 600 }}>
            {confStyle.label}
          </span>
          <span
            title={bundle.cached ? '账本未变化，直接读取缓存' : '已按最新会议账本重算'}
            style={{ padding: '3px 9px', borderRadius: 999, fontSize: 10.5, border: '1px solid rgba(217,184,142,0.28)', color: '#D9B88E' }}
          >
            {bundle.cached ? '已同步最新账本' : '刚刚更新'}
          </span>
          <button type="button" onClick={() => void loadAll(true)} style={secondaryBtnStyle}>↻ 刷新</button>
          <button type="button" disabled={busyAction} onClick={() => void handleExport(false)} style={secondaryBtnStyle}>
            导出复盘
          </button>
          <button type="button" disabled={busyAction} onClick={() => void handleFeishuPreview(false)} style={primaryBtnStyle}>
            飞书推送预演
          </button>
        </div>
      </header>

      {/* ViewMeta + 依据已变化提醒 + Toast */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <ViewMetaBar
          compact
          sourceLabel={bundle.meta && { staged: '会议账本', legacy: '历史记录', mixed: '会议账本与历史记录', unknown: '待核实' }[bundle.meta.source]}
          meta={bundle.meta}
          sourceRefs={['v_commitment_ledger', 'v_decision_lineage', 'v_assumption_status']}
          dirty={bundle.dirty}
          onOpenReview={() => navigate(relationReviewLink())}
        />
        {toast && (
          <div style={{ fontSize: 12, color: '#6ee7b7', background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.35)', padding: '5px 12px', borderRadius: 6 }}>
            {toast}
          </div>
        )}
      </div>

      {bundle.basisChanged && (
        <div
          data-testid="planning-basis-changed-banner"
          style={{
            padding: '12px 16px',
            borderRadius: 10,
            border: '1px solid rgba(245,158,11,0.5)',
            background: 'rgba(245,158,11,0.14)',
            color: '#fde68a',
            fontSize: 13,
          }}
        >
          ⚠️ <strong>前置依据已变化</strong>：有 {bundle.basisChangedIds.length} 项会议依据已撤回或变更，下方对应焦点已标注「依据已变化」，请优先复核。
        </div>
      )}

      {/* 首屏行动区：本周安排置顶，随后直接进入今日焦点 + 本周复盘双栏 */}
      {canSave && <AgendaPanel items={bundle.agenda} today={today} save={save} />}

      {/* 主体双栏（首屏核心：今日焦点 + 本周复盘） */}
      <div className="planning-columns">
        {/* 左栏：今日焦点 3–5 条 */}
        <section style={panelStyle}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <h2 style={panelTitleStyle}>今日焦点（{bundle.dailyFocus.length} 条）</h2>
            <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'rgba(244,238,225,0.5)' }}>
              可查看原会议与人物档案
            </span>
          </div>

          {bundle.focusReport && bundle.dailyFocus.length > 0 && <div style={{ marginBottom: 16 }}>
            <p style={{ lineHeight: 1.6, margin: '0 0 6px' }}>{bundle.focusReport.headline}</p>
            <small>{bundle.dailyFocus.some(item => item.confidentiality !== 'public' || item.dependencies.some(d => d.confidentiality !== 'public')) && '含非公开事项，按规则汇总 · '}{methodLabel[bundle.focusReport.method]}汇总 · {confidenceLabel[bundle.focusReport.confidence]}置信</small>
            {workspaceId && <button style={{ ...secondaryBtnStyle, marginLeft: 10 }} disabled={generating} onClick={generateFocus}>
              {generating ? '生成中…' : '重新生成焦点简报'}
            </button>}
          </div>}
          {bundle.dailyFocus.length === 0 ? (
            <div style={{ fontSize: 13, color: 'rgba(244,238,225,0.6)', padding: '18px 0' }}>
              今天没有需要新增处理的事项。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {bundle.dailyFocus.map((item) => {
                const report = bundle.focusReport?.items.find(r=>r.id===item.id);
                const ps = PRIORITY_STYLE[item.priority];
                const cs = CONF_BADGE[item.confidentiality];
                const saved = bundle.agenda.find(a => a.sourceKey === item.sourceKey);
                return (
                  <article
                    key={item.id}
                    data-testid="daily-focus-card"
                    style={{
                      padding: '14px 16px',
                      borderRadius: 10,
                      border: `1px solid ${item.basisChanged ? 'rgba(245,158,11,0.55)' : 'rgba(217,184,142,0.16)'}`,
                      background: 'rgba(255,255,255,0.03)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7 }}>
                      <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'rgba(244,238,225,0.5)' }}>
                        #{item.rank}
                      </span>
                      <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontFamily: 'var(--mono, monospace)', fontWeight: 700, background: ps.bg, color: ps.fg, border: `1px solid ${ps.bd}` }}>
                        {item.priority}
                      </span>
                      <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, background: 'rgba(255,255,255,0.06)', color: 'rgba(244,238,225,0.78)' }}>
                        {CATEGORY_LABEL[item.category] ?? item.category}
                      </span>
                      <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 10.5, fontFamily: 'var(--mono, monospace)', background: cs.bg, color: cs.fg }}>
                        {cs.label}
                      </span>
                      {item.basisChanged && (
                        <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 600, background: 'rgba(245,158,11,0.2)', color: '#fde68a' }}>
                          ⚠️ {item.basisNotice ?? '依据已变化'}
                        </span>
                      )}
                    </div>

                    <h3 style={{ color: '#F8F3E8', margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.45 }}>{item.title}</h3>
                    <div style={{ fontSize: 12.5, color: 'rgba(244,238,225,0.76)' }}>{report?.brief ?? item.rationale}</div>
                    <div style={{ fontSize: 12, color: '#D9B88E' }}>建议动作：{report?.action ?? item.actionHint}</div>
                    {report && <small>{methodLabel[report.method]} · {confidenceLabel[report.confidence]}置信</small>}

                    {item.evidenceDay && <small>最近依据 · {item.evidenceDay}</small>}
                    {canSave && <PlanActions key={saved?.revision} sourceKey={item.sourceKey} basisVersion={item.basisVersion}
                      saved={saved} today={today} save={save} />}
                    {item.dependencies.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, alignItems: 'center' }}>
                        <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'rgba(244,238,225,0.45)' }}>依据</span>
                        {item.dependencies.map((dep, index) => (
                          <span key={dep.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            {dep.meetingId && (
                              <button
                                type="button"
                                onClick={() => navigate(meetingTopicsLink(dep.meetingId!))}
                                style={drillChipStyle}
                              >
                                {item.dependencies.length > 1 ? `会议依据 ${index + 1} ↗` : '议题脉络 ↗'}
                              </button>
                            )}
                            {dep.personId && (
                              <button
                                type="button"
                                onClick={() => navigate(personDossierLink(dep.personId!))}
                                style={drillChipStyle}
                              >
                                人物档案 ↗
                              </button>
                            )}
                            <select
                              aria-label="调整保密级别"
                              value={dep.confidentiality}
                              onChange={(e) => void handleSetConfidentiality(dep.type, dep.id, e.target.value as ConfidentialityLevel)}
                              style={{
                                background: 'rgba(15,14,21,0.9)',
                                color: '#F4EEE1',
                                border: '1px solid rgba(217,184,142,0.24)',
                                borderRadius: 4,
                                fontSize: 10.5,
                                padding: '2px 5px',
                                fontFamily: 'var(--mono, monospace)',
                              }}
                            >
                              <option value="public">公开</option>
                              <option value="internal">内部</option>
                              <option value="secret">机密</option>
                            </select>
                          </span>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 右栏：本周复盘 + 注意力 + 审计 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section style={panelStyle}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <h2 style={panelTitleStyle}>本周复盘草稿</h2>
              <button type="button" onClick={() => setShowMd((v) => !v)} style={drillChipStyle}>
                {showMd ? '收起 Markdown' : '查看 Markdown'}
              </button>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: '#e7cba5', lineHeight: 1.55 }}>
              {bundle.weeklyReview.headline}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 12 }}>
              <MiniStat label="本周涉及承诺" value={sc.total} />
              <MiniStat label="已兑现" value={sc.done} accent="#6ee7b7" />
              <MiniStat label="账本标记脱轨" value={sc.slipped} accent="#fca5a5" />
            </div>
            {showMd && (
              <pre style={{
                margin: '10px 0 0',
                padding: 12,
                borderRadius: 8,
                background: 'rgba(0,0,0,0.35)',
                border: '1px solid rgba(217,184,142,0.16)',
                fontSize: 11.5,
                lineHeight: 1.6,
                whiteSpace: 'pre-wrap',
                fontFamily: 'var(--mono, monospace)',
                maxHeight: 260,
                overflowY: 'auto',
              }}>
                {bundle.weeklyReview.markdown}
              </pre>
            )}
          </section>

          <section style={panelStyle}>
            <h2 style={{ ...panelTitleStyle, marginBottom: 10 }}>注意力分布（Tower）</h2>
            {bundle.weeklyReview.attentionSummary.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'rgba(244,238,225,0.55)' }}>本周暂无注意力工时记录。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {bundle.weeklyReview.attentionSummary.map((a) => (
                  <div key={a.projectName}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                      <span>{a.projectName}</span>
                      <span style={{ fontFamily: 'var(--mono, monospace)', color: '#D9B88E' }}>{a.hours}h ({a.sharePct}%)</span>
                    </div>
                    <div style={{ height: 6, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                      <div style={{ width: `${Math.min(100, a.sharePct)}%`, height: '100%', background: '#D9B88E' }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section style={panelStyle}>
            <h2 style={{ ...panelTitleStyle, marginBottom: 10 }}>对外发送与导出记录</h2>
            {audits.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'rgba(244,238,225,0.55)' }}>暂无发送或导出记录。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {audits.map((a) => (
                  <div key={a.id} style={{ fontSize: 11.5, padding: '7px 9px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontFamily: 'var(--mono, monospace)' }}>
                      <span>{a.channel} · {CONF_BADGE[a.highestConfidentiality].label}</span>
                      <span style={{ color: a.decision === 'blocked' ? '#fca5a5' : '#6ee7b7', fontWeight: 600 }}>{{allowed:'已放行',blocked:'已拦截',confirmed_allowed:'已确认放行'}[a.decision]}</span>
                    </div>
                    {a.reason && <div style={{ color: 'rgba(244,238,225,0.65)', marginTop: 3 }}>{a.reason}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* 第二屏：六室待决挑战 + 承诺清理 */}
      <RoomsChallengesStrip agenda={bundle.agenda} canSave={canSave} save={save} />
      {canSave && <CommitmentTriagePanel scopeId={scopeId} today={today} onChanged={onTriageChanged} />}

      {/* 第三屏：战略背景（无数据时自动折叠）与工作区配置 */}
      {workspaceId && <TopicCandidatePanel workspaceId={workspaceId} scopeId={scopeId} />}
      <GoalBoardPanel
        scopeId={scopeId}
        onAddToAgenda={canSave ? async (_lineKey, title, nextStep) => {
          await save(`manual:${newUuid()}`, { state: 'planned', title, nextStep });
        } : undefined}
      />
      <OkrCoveragePanel scopeId={scopeId} canEdit={canSave} onStatusMessage={(m) => setToast(m)} />
      {canSave && <SelfIdentitySettingsPanel onSaved={(m) => setToast(m)} />}
      {canSave && <DailyPushSettingsPanel scopeId={scopeId} onPushed={(m) => setToast(m)} />}
      {workspaceId && (
        <details onToggle={event => setShowWorkspaceDetails(event.currentTarget.open)}>
          <summary>工作区目标证据、KR 链接与推送目的地</summary>
          {showWorkspaceDetails && (
            <>
              <GoalEvidencePanel workspaceId={workspaceId} scopeId={scopeId} />
              <OkrLinksPanel workspaceId={workspaceId} scopeId={scopeId} />
              <BoundPushSettingsPanel
                workspaceId={workspaceId}
                scopeId={scopeId}
                useModelReport={!!bundle.focusReport && (bundle.focusReport.method !== 'rule' ||
                  bundle.focusReport.items.some(item => item.method !== 'rule'))}
              />
            </>
          )}
        </details>
      )}

      {/* Secret 外发人工二次确认门禁弹窗 */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="egress-confirm-modal"
          style={{
            position: 'fixed', inset: 0, zIndex: 120, background: 'rgba(0,0,0,0.65)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
          }}
          onClick={() => setPendingConfirm(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%', maxWidth: 480, borderRadius: 12,
              background: '#191522', border: '1px solid rgba(239,68,68,0.45)',
              padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 12,
            }}
          >
            <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: 11, color: '#fca5a5' }}>
              对外发送确认
            </div>
            <h3 style={{ color: '#F8F3E8', margin: 0, fontSize: 17 }}>含机密内容，请确认是否放行</h3>
            <p style={{ margin: 0, fontSize: 13, color: 'rgba(244,238,225,0.8)', lineHeight: 1.55 }}>
              {pendingConfirm.message}
            </p>
            <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'rgba(244,238,225,0.6)' }}>
              此次包含 {pendingConfirm.gate.secretItemIds.length} 项机密资料
            </div>
            <input
              value={confirmReason}
              onChange={(e) => setConfirmReason(e.target.value)}
              placeholder="填写放行理由，将保存在发送记录中…"
              style={{
                padding: '8px 10px', borderRadius: 6,
                border: '1px solid rgba(217,184,142,0.3)', background: '#0F0E15', color: '#F4EEE1', fontSize: 13,
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" onClick={() => setPendingConfirm(null)} style={secondaryBtnStyle}>取消</button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void (pendingConfirm.action === 'export' ? handleExport(true) : handleFeishuPreview(true))}
                style={{ ...primaryBtnStyle, background: '#dc2626', color: '#fff' }}
              >
                确认放行并记录审计
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MiniStat({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
      <div style={{ fontSize: 11, color: 'rgba(244,238,225,0.58)' }}>{label}</div>
      <div style={{ fontFamily: 'var(--serif, Georgia, serif)', fontSize: 22, fontWeight: 600, color: accent ?? '#F4EEE1', marginTop: 2 }}>{value}</div>
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  padding: 'clamp(12px, 3vw, 18px) clamp(12px, 3vw, 20px)',
  borderRadius: 12,
  border: '1px solid rgba(217,184,142,0.16)',
  background: 'rgba(255,255,255,0.025)',
};

const panelTitleStyle: React.CSSProperties = {
  margin: 0,
  fontFamily: 'var(--serif, Georgia, serif)',
  fontSize: 17,
  fontWeight: 600,
  color: '#F4EEE1',
};

const primaryBtnStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: 7,
  border: 0,
  background: '#D9B88E',
  color: '#17121E',
  fontWeight: 600,
  fontSize: 12.5,
  cursor: 'pointer',
};

const secondaryBtnStyle: React.CSSProperties = {
  padding: '7px 12px',
  borderRadius: 7,
  border: '1px solid rgba(217,184,142,0.32)',
  background: 'transparent',
  color: '#F4EEE1',
  fontSize: 12.5,
  cursor: 'pointer',
};

const drillChipStyle: React.CSSProperties = {
  padding: '2px 8px',
  borderRadius: 4,
  border: '1px solid rgba(217,184,142,0.3)',
  background: 'rgba(217,184,142,0.1)',
  color: '#e7cba5',
  fontSize: 11,
  cursor: 'pointer',
};

export default PlanningPage;
