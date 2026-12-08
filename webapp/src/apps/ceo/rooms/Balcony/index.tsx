// Balcony 房间 · 个人 主壳
// hero (云月远山动画) + 3 reflection cards + 周度反思闭环（回答→可选转自我承诺入规划台）+ 抽屉 (沉默+自我承诺兑现+往周反思)

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  REFLECTIONS,
  BALCONY_RHYTHM,
  SILENCE_CARDS,
  SELF_PROMISES,
  TIME_ROI,
} from './_balconyFixtures';
import { useGlobalScope, GlobalScopeFilter } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';
import { FreshnessBadge, EmptyHint } from '../_shared/DataState';
import { timePanelsEnabled, visiblePanels } from '../_shared/roomPanels';
import { ThreeQuestions, type ThreeQuestionsAuditView } from './ThreeQuestions';

interface IdentityInfo {
  selfPersonId: string | null;
  selfPersonName: string | null;
  source: 'configured' | 'inferred' | 'none';
}

interface ThisWeekReflection {
  weekStart: string;
  status: 'pending' | 'answered' | 'skipped';
  question: string | null;
  userAnswer: string | null;
  mood: string | null;
  answeredAt: string | null;
}

interface DashboardData {
  metric?: { label?: string; value?: string; delta?: string };
  weeklyRoi?: number;
  weakest?: { prism?: string; score?: number };
  strongest?: { prism?: string; score?: number };
  prismScores?: Record<string, number>;
  identity?: IdentityInfo;
  thisWeekReflection?: ThisWeekReflection;
}

interface DrawerApiData {
  prismScores?: Record<string, number>;
  roiTrend?: {
    metrics?: {
      weekly_roi?: { value: number };
      deep_focus_hours?: { value: number; target: number };
      meeting_hours?: { value: number };
      high_roi_block_h?: { value: number };
    };
  };
  rhythm?: {
    items?: Array<{ rate: number; answered: number }>;
    recentAnswers?: Array<{ weekStart: string; question: string; userAnswer: string; mood: string | null }>;
    summary?: { avg_rate: number };
  };
  silence?: { items?: Array<{ id: string; date: string; person_name: string; context: string; tag: string; is_long: boolean }> };
  selfPromises?: {
    items?: Array<{ id: string; tick: 'kept' | 'partial' | 'broken'; type?: string; what: string; evidence: string }>;
    summary?: { kept_count: number; partial_count: number; broken_count: number; kept_rate: number };
  };
}

const PRISM_LABEL_ZH: Record<string, string> = {
  direction: '方向',
  board: '董事会',
  coord: '协调',
  team: '团队',
  ext: '各方',
  self: '个人',
};

const MOOD_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'clear', label: '清醒' },
  { value: 'focused', label: '专注' },
  { value: 'grateful', label: '感恩' },
  { value: 'tense', label: '紧绷' },
  { value: 'restless', label: '焦躁' },
  { value: 'tired', label: '疲惫' },
];

function formatSydneyHeaderDate(): string {
  const now = new Date();
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(now);
  const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Australia/Sydney', weekday: 'short' }).format(now);
  return `${weekday} · ${date}`;
}

export function Balcony() {
  const navigate = useNavigate();
  const forceMock = useForceMock();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dash, setDash] = useState<DashboardData | null>(null);
  const [drawer, setDrawer] = useState<DrawerApiData>({});
  const [audit, setAudit] = useState<ThreeQuestionsAuditView | null>(null);
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');

  // 反思闭环状态
  const [composerOpen, setComposerOpen] = useState(false);
  const [selectedQuestionIdx, setSelectedQuestionIdx] = useState<number>(0);
  const [answerText, setAnswerText] = useState('');
  const [mood, setMood] = useState<string>('clear');
  const [promoteToAgenda, setPromoteToAgenda] = useState(false);
  const [commitmentTitle, setCommitmentTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string; promoted?: boolean } | null>(null);

  // 内联切换"我是谁"
  const [identityPickerOpen, setIdentityPickerOpen] = useState(false);
  const [candidates, setCandidates] = useState<Array<{ id: string; name: string; meetings: number }>>([]);
  const [savingIdentity, setSavingIdentity] = useState(false);

  const loadDashboard = useCallback(() => {
    if (forceMock) return;
    fetch(`/api/v1/ceo/balcony/dashboard${buildScopeQuery(scopeIds)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setDash(d);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const loadDrawer = useCallback(() => {
    if (forceMock) return;
    Promise.all([
      fetch('/api/v1/ceo/balcony/roi-trend?weeks=8').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/ceo/balcony/reflections-history?weeks=12').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/ceo/balcony/silence-signals?days=30').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/ceo/balcony/self-promises').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([roiTrend, rhythm, silence, selfPromises]) => {
      setDrawer({
        prismScores: dash?.prismScores,
        roiTrend: roiTrend ?? undefined,
        rhythm: rhythm ?? undefined,
        silence: silence ?? undefined,
        selfPromises: selfPromises ?? undefined,
      });
    });
  }, [dash?.prismScores, forceMock]);

  // 抽屉打开时拉数据 (lazy)
  useEffect(() => {
    if (!drawerOpen) return;
    loadDrawer();
  }, [drawerOpen, loadDrawer]);

  const openIdentityPicker = async () => {
    const next = !identityPickerOpen;
    setIdentityPickerOpen(next);
    if (next && candidates.length === 0) {
      try {
        const res = await fetch('/api/v1/ceo/settings/identity');
        if (res.ok) {
          const data = await res.json();
          setCandidates(Array.isArray(data?.candidates) ? data.candidates : []);
        }
      } catch { /* ignore */ }
    }
  };

  const handleSaveIdentity = async (personId: string | null) => {
    setSavingIdentity(true);
    try {
      const res = await fetch('/api/v1/ceo/settings/identity', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selfPersonId: personId }),
      });
      if (res.ok) {
        setIdentityPickerOpen(false);
        loadDashboard();
        setFeedback({ kind: 'ok', text: '已更新"我是谁"设置；点击「重新提问」可按新视角刷新三个问题。' });
      }
    } finally {
      setSavingIdentity(false);
    }
  };

  const questionsList = audit?.questions ?? [];
  const activeQuestionText =
    questionsList[selectedQuestionIdx]?.question ??
    dash?.thisWeekReflection?.question ??
    '这一周，你走到了哪里？';

  const handleOpenComposer = (idx?: number) => {
    if (typeof idx === 'number') setSelectedQuestionIdx(idx);
    if (!answerText && dash?.thisWeekReflection?.userAnswer) {
      setAnswerText(dash.thisWeekReflection.userAnswer);
    }
    if (dash?.thisWeekReflection?.mood) {
      setMood(dash.thisWeekReflection.mood);
    }
    setComposerOpen(true);
    setFeedback(null);
  };

  const handleSaveReflection = async () => {
    const trimmed = answerText.trim();
    if (!trimmed) {
      setFeedback({ kind: 'err', text: '写下一句话再保存，或点「先跳过」。' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/v1/ceo/balcony/reflections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prismId: 'self',
          question: activeQuestionText,
          userAnswer: trimmed,
          mood,
          promoteToAgenda,
          commitmentTitle: promoteToAgenda ? (commitmentTitle.trim() || trimmed.slice(0, 80)) : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFeedback({ kind: 'err', text: data?.error || '保存反思失败，请重试。' });
        return;
      }
      setComposerOpen(false);
      setPromoteToAgenda(false);
      setCommitmentTitle('');
      setFeedback({
        kind: 'ok',
        text: data.promotedSourceKey
          ? '已记下本周反思，并同步转成一条自我承诺送进规划台本周议程。'
          : '已记下本周反思，下周的三个问题会承接你今天的回答。',
        promoted: Boolean(data.promotedSourceKey),
      });
      loadDashboard();
      if (drawerOpen) loadDrawer();
    } catch {
      setFeedback({ kind: 'err', text: '网络异常，保存失败。' });
    } finally {
      setSaving(false);
    }
  };

  const handleSkipWeek = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/v1/ceo/balcony/reflections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prismId: 'self',
          question: activeQuestionText,
          skipped: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setFeedback({ kind: 'err', text: data?.error || '操作失败，请稍后重试。' });
        return;
      }
      setComposerOpen(false);
      setFeedback({ kind: 'ok', text: '本周先跳过，下周再来和这些问题共处片刻。' });
      loadDashboard();
    } catch {
      setFeedback({ kind: 'err', text: '网络异常，请稍后重试。' });
    } finally {
      setSaving(false);
    }
  };

  const showTimePanels = timePanelsEnabled(import.meta.env, forceMock);
  const reflectionStatus = dash?.thisWeekReflection?.status ?? 'pending';
  const subtitleMeetings =
    audit && audit.totals.meetingsSpoken > 0
      ? `从近 ${audit.windowDays} 天你发言的 ${audit.totals.meetingsSpoken} 场会议里抽出的三个问题`
      : '从近期会议与反思轨迹里抽出的三个问题';

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(180deg, #0F0E15 0%, #1A1822 50%, #0F0E15 100%)',
        color: '#E8DCC4',
        position: 'relative',
        fontFamily: 'var(--sans)',
        overflow: drawerOpen ? 'hidden' : 'auto',
      }}
    >
      {/* 月光晕 */}
      <div
        style={{
          position: 'fixed',
          top: 60,
          right: 80,
          width: 120,
          height: 120,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(217,184,142,0.3) 0%, transparent 70%)',
          filter: 'blur(8px)',
          pointerEvents: 'none',
        }}
      />
      {/* 远山 */}
      <svg
        viewBox="0 0 1200 200"
        preserveAspectRatio="none"
        style={{
          position: 'fixed',
          bottom: drawerOpen ? 280 : 0,
          left: 0,
          right: 0,
          height: 200,
          opacity: 0.25,
          pointerEvents: 'none',
          transition: 'bottom 400ms ease',
        }}
      >
        <path d="M 0 180 Q 200 100 400 140 T 800 110 T 1200 130 L 1200 200 L 0 200 Z" fill="#D9B88E" />
        <path d="M 0 200 Q 300 150 600 180 T 1200 170 L 1200 200 L 0 200 Z" fill="#9A856B" />
      </svg>

      <GlobalScopeFilter />

      {/* 顶部返回与新鲜度条：走正常文档流，不与范围筛选条重叠 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '14px 36px 0',
          position: 'relative',
          zIndex: 5,
        }}
      >
        <button
          onClick={() => navigate('/ceo/internal/ceo')}
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.18em',
            color: 'rgba(232,220,196,0.72)',
            textTransform: 'uppercase',
            padding: '6px 14px',
            border: '1px solid rgba(217,184,142,0.3)',
            borderRadius: 3,
            background: 'rgba(217,184,142,0.05)',
            cursor: 'pointer',
          }}
        >
          ← 回到 CEO 主页
        </button>
        <FreshnessBadge room="balcony" style={{ marginLeft: 0 }} />
      </div>

      <main
        style={{
          maxWidth: 720,
          margin: '0 auto',
          padding: '32px 36px 110px',
          textAlign: 'center',
          position: 'relative',
          zIndex: 2,
        }}
      >
        <div
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.3em',
            color: '#D9B88E',
            textTransform: 'uppercase',
            opacity: 0.7,
          }}
        >
          {formatSydneyHeaderDate()}
        </div>
        <h1
          style={{
            fontFamily: 'var(--serif)',
            fontStyle: 'italic',
            fontWeight: 500,
            fontSize: 38,
            margin: '14px 0 14px',
            color: '#E8DCC4',
            letterSpacing: '-0.015em',
          }}
        >
          这一周,你 <em style={{ color: '#D9B88E' }}>走到了</em> 哪里?
        </h1>
        <p
          style={{
            color: 'rgba(232,220,196,0.55)',
            fontSize: 14,
            lineHeight: 1.7,
            fontStyle: 'italic',
            marginBottom: 24,
          }}
        >
          {subtitleMeetings}
          <br />
          挑一个用一句话回答，或只是坐下来共处片刻
        </p>

        {/* 顶部真实状态胶囊（不再展示已隐藏的时间 ROI 1.13 与失真的最强 self） */}
        {dash && (
          <div style={{ marginBottom: 28 }}>
            <div
              style={{
                display: 'inline-flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                padding: '5px 14px',
                background: 'rgba(217,184,142,0.1)',
                border: '1px solid rgba(217,184,142,0.3)',
                borderRadius: 99,
                fontFamily: 'var(--mono)',
                fontSize: 11,
                color: '#D9B88E',
              }}
            >
              <span>
                视角：{dash.identity?.selfPersonName ?? audit?.ownerName ?? '未绑定'}
                {dash.identity?.source === 'configured' ? '（已设定）' : dash.identity?.source === 'inferred' ? '（自动推断）' : ''}
              </span>
              <button
                type="button"
                onClick={() => void openIdentityPicker()}
                style={{
                  border: 'none',
                  background: 'rgba(217,184,142,0.18)',
                  color: '#E8DCC4',
                  borderRadius: 99,
                  padding: '1px 8px',
                  fontSize: 10.5,
                  cursor: 'pointer',
                }}
              >
                切换
              </button>
              {dash.weakest?.prism && (
                <span>· 最弱 {PRISM_LABEL_ZH[dash.weakest.prism] ?? dash.weakest.prism}</span>
              )}
              {dash.strongest?.prism && (
                <span>· 最强 {PRISM_LABEL_ZH[dash.strongest.prism] ?? dash.strongest.prism}</span>
              )}
              <span>
                · 本周反思{' '}
                {reflectionStatus === 'answered' ? '已记下' : reflectionStatus === 'skipped' ? '已跳过' : '待记录'}
              </span>
            </div>

            {identityPickerOpen && (
              <div
                style={{
                  margin: '10px auto 0',
                  maxWidth: 420,
                  padding: '12px 14px',
                  background: 'rgba(20,18,28,0.95)',
                  border: '1px solid rgba(217,184,142,0.35)',
                  borderRadius: 6,
                  textAlign: 'left',
                  fontSize: 12,
                }}
              >
                <div style={{ color: '#D9B88E', marginBottom: 8 }}>选择你在会议记录中对应的人物（「我是谁」）：</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {candidates.slice(0, 12).map((c) => {
                    const active = dash.identity?.selfPersonId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        disabled={savingIdentity}
                        onClick={() => void handleSaveIdentity(c.id)}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 4,
                          border: `1px solid ${active ? '#D9B88E' : 'rgba(217,184,142,0.28)'}`,
                          background: active ? 'rgba(217,184,142,0.2)' : 'transparent',
                          color: '#E8DCC4',
                          fontSize: 12,
                          cursor: 'pointer',
                        }}
                      >
                        {c.name} ({c.meetings}场)
                      </button>
                    );
                  })}
                  {candidates.length === 0 && (
                    <span style={{ color: 'rgba(232,220,196,0.55)' }}>暂无可选人物（请在规划台设置页检查工作区人物）</span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {!forceMock ? (
          <ThreeQuestions
            onAuditLoaded={setAudit}
            selectedIndex={composerOpen ? selectedQuestionIdx : null}
            onSelectQuestion={(idx) => handleOpenComposer(idx)}
          />
        ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18, textAlign: 'left' }}>
          {REFLECTIONS.map((r, i) => (
            <div
              key={i}
              style={{
                padding: '20px 24px',
                background: 'rgba(217,184,142,0.04)',
                border: '1px solid rgba(217,184,142,0.18)',
                borderLeft: '2px solid #D9B88E',
                borderRadius: '0 6px 6px 0',
              }}
            >
              <div
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 10,
                  color: '#D9B88E',
                  letterSpacing: 0.3,
                  textTransform: 'uppercase',
                  opacity: 0.8,
                  marginBottom: 6,
                }}
              >
                {r.label}
              </div>
              <div
                style={{
                  fontFamily: 'var(--serif)',
                  fontStyle: 'italic',
                  fontSize: 18,
                  color: '#E8DCC4',
                  lineHeight: 1.5,
                  marginBottom: 12,
                }}
                dangerouslySetInnerHTML={{
                  __html: r.question.replace(/<em>(.+?)<\/em>/g, '<em style="color:#D9B88E;font-style:italic;">$1</em>'),
                }}
              />
              <div
                style={{
                  fontSize: 13,
                  color: 'rgba(232,220,196,0.7)',
                  lineHeight: 1.7,
                }}
              >
                {r.prompt}
              </div>
            </div>
          ))}
        </div>
        )}

        {/* 本周已记录的反思卡片 */}
        {!composerOpen && dash?.thisWeekReflection?.status === 'answered' && dash.thisWeekReflection.userAnswer && (
          <div
            style={{
              marginTop: 22,
              padding: '16px 20px',
              background: 'rgba(166,204,154,0.07)',
              border: '1px solid rgba(166,204,154,0.32)',
              borderRadius: 6,
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: '#A6CC9A', letterSpacing: '0.15em' }}>
                本周已记下 · {dash.thisWeekReflection.weekStart} 周
              </span>
              <button
                type="button"
                onClick={() => handleOpenComposer()}
                style={{
                  border: '1px solid rgba(217,184,142,0.35)',
                  background: 'transparent',
                  color: '#D9B88E',
                  borderRadius: 3,
                  padding: '2px 9px',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                补充/修改
              </button>
            </div>
            {dash.thisWeekReflection.question && (
              <div style={{ fontSize: 12, color: 'rgba(232,220,196,0.58)', marginBottom: 4 }}>
                回应：{dash.thisWeekReflection.question}
              </div>
            )}
            <div style={{ fontFamily: 'var(--serif)', fontSize: 15, color: '#E8DCC4', lineHeight: 1.6 }}>
              “{dash.thisWeekReflection.userAnswer}”
            </div>
          </div>
        )}

        {/* 操作反馈提示 */}
        {feedback && (
          <div
            style={{
              marginTop: 18,
              padding: '10px 14px',
              borderRadius: 6,
              fontSize: 12.5,
              textAlign: 'left',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              background: feedback.kind === 'ok' ? 'rgba(166,204,154,0.1)' : 'rgba(216,90,90,0.12)',
              border: `1px solid ${feedback.kind === 'ok' ? 'rgba(166,204,154,0.38)' : 'rgba(216,90,90,0.45)'}`,
              color: feedback.kind === 'ok' ? '#A6CC9A' : '#FFB89A',
            }}
          >
            <span>{feedback.text}</span>
            {feedback.promoted && (
              <button
                type="button"
                onClick={() => navigate('/ceo/planning')}
                style={{
                  border: '1px solid rgba(166,204,154,0.5)',
                  background: 'transparent',
                  color: '#A6CC9A',
                  borderRadius: 4,
                  padding: '3px 10px',
                  fontSize: 11.5,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                去规划台查看 →
              </button>
            )}
          </div>
        )}

        {/* 反思输入框（提问 → 反思 → 可选转成自我承诺送进规划台） */}
        {composerOpen && (
          <div
            style={{
              marginTop: 22,
              padding: '18px 20px',
              background: 'rgba(217,184,142,0.06)',
              border: '1px solid rgba(217,184,142,0.35)',
              borderRadius: 8,
              textAlign: 'left',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: '#D9B88E' }}>挑一个问题回应：</span>
              {questionsList.map((q, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedQuestionIdx(idx)}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 99,
                    border: `1px solid ${selectedQuestionIdx === idx ? '#D9B88E' : 'rgba(217,184,142,0.28)'}`,
                    background: selectedQuestionIdx === idx ? 'rgba(217,184,142,0.2)' : 'transparent',
                    color: '#E8DCC4',
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  0{idx + 1} · {q.label}
                </button>
              ))}
            </div>

            <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 14, color: 'rgba(232,220,196,0.82)' }}>
              {activeQuestionText}
            </div>

            <textarea
              value={answerText}
              onChange={(e) => setAnswerText(e.target.value)}
              rows={3}
              placeholder="用一句话记下你的真实想法（下周的问题会承接这条回答）…"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: 6,
                border: '1px solid rgba(217,184,142,0.3)',
                background: 'rgba(10,9,18,0.8)',
                color: '#E8DCC4',
                fontSize: 13.5,
                lineHeight: 1.6,
                resize: 'vertical',
              }}
            />

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: 'rgba(232,220,196,0.6)' }}>此刻状态：</span>
              {MOOD_OPTIONS.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => setMood(m.value)}
                  style={{
                    padding: '3px 10px',
                    borderRadius: 99,
                    border: `1px solid ${mood === m.value ? '#D9B88E' : 'rgba(217,184,142,0.22)'}`,
                    background: mood === m.value ? 'rgba(217,184,142,0.2)' : 'transparent',
                    color: mood === m.value ? '#D9B88E' : 'rgba(232,220,196,0.68)',
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: '#E8DCC4', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={promoteToAgenda}
                onChange={(e) => setPromoteToAgenda(e.target.checked)}
              />
              <span>同时转成一条自我承诺，送进规划台本周议程（下周检查兑现情况）</span>
            </label>

            {promoteToAgenda && (
              <input
                type="text"
                value={commitmentTitle}
                onChange={(e) => setCommitmentTitle(e.target.value)}
                placeholder="自我承诺标题（留空则直接用上面的反思内容）"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 11px',
                  borderRadius: 6,
                  border: '1px solid rgba(217,184,142,0.3)',
                  background: 'rgba(10,9,18,0.8)',
                  color: '#E8DCC4',
                  fontSize: 13,
                }}
              />
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                disabled={saving}
                onClick={() => setComposerOpen(false)}
                style={{
                  padding: '7px 14px',
                  border: '1px solid rgba(232,220,196,0.28)',
                  background: 'transparent',
                  color: 'rgba(232,220,196,0.7)',
                  fontSize: 12.5,
                  borderRadius: 4,
                  cursor: 'pointer',
                }}
              >
                收起
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveReflection()}
                style={{
                  padding: '7px 18px',
                  border: '1px solid #D9B88E',
                  background: 'rgba(217,184,142,0.18)',
                  color: '#E8DCC4',
                  fontSize: 12.5,
                  fontWeight: 600,
                  borderRadius: 4,
                  cursor: saving ? 'default' : 'pointer',
                }}
              >
                {saving ? '保存中…' : promoteToAgenda ? '保存反思并送入规划台' : '保存本周反思'}
              </button>
            </div>
          </div>
        )}

        <div style={{ marginTop: 32, display: 'flex', justifyContent: 'center', gap: 12 }}>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleOpenComposer()}
            style={{
              padding: '10px 22px',
              border: '1px solid #D9B88E',
              background: 'rgba(217,184,142,0.06)',
              color: '#D9B88E',
              fontFamily: 'var(--serif)',
              fontStyle: 'italic',
              fontSize: 13,
              borderRadius: 4,
              cursor: 'pointer',
            }}
          >
            {reflectionStatus === 'answered' ? '再记一段' : '记下一段'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSkipWeek()}
            style={{
              padding: '10px 22px',
              border: '1px solid rgba(232,220,196,0.3)',
              background: 'transparent',
              color: 'rgba(232,220,196,0.6)',
              fontFamily: 'var(--serif)',
              fontStyle: 'italic',
              fontSize: 13,
              borderRadius: 4,
              cursor: 'pointer',
            }}
          >
            先跳过
          </button>
        </div>

        {/* 抽屉触发：收起时置于正文下方，避免悬浮遮挡问题卡片 */}
        {!drawerOpen && (
          <div style={{ marginTop: 40, display: 'flex', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              style={{
                padding: '10px 28px',
                background: 'rgba(15,14,21,0.9)',
                color: '#D9B88E',
                border: '1px solid rgba(217,184,142,0.35)',
                borderRadius: 6,
                fontFamily: 'var(--mono)',
                fontSize: 11,
                letterSpacing: '0.15em',
                cursor: 'pointer',
              }}
            >
              数据底 · 这一周的痕迹 ▲
            </button>
          </div>
        )}
      </main>

      {/* 抽屉展开后的顶部收起触发 */}
      {drawerOpen && (
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          style={{
            position: 'fixed',
            bottom: 'calc(100% - 70px)',
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '10px 28px',
            background: '#0F0E15',
            color: '#D9B88E',
            border: '1px solid rgba(217,184,142,0.3)',
            borderRadius: '6px 6px 0 0',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            letterSpacing: '0.15em',
            cursor: 'pointer',
            zIndex: 99,
          }}
        >
          数据底 · 这一周的痕迹 ▼
        </button>
      )}

      {/* 抽屉 */}
      {drawerOpen && (
        <aside
          style={{
            position: 'fixed',
            bottom: 0,
            left: 0,
            right: 0,
            height: '70vh',
            background: '#0A0912',
            borderTop: '1px solid rgba(217,184,142,0.3)',
            padding: '24px 36px 36px',
            overflowY: 'auto',
            zIndex: 98,
          }}
        >
          <div
            style={{
              fontFamily: 'var(--serif)',
              fontStyle: 'italic',
              fontSize: 14,
              color: 'rgba(232,220,196,0.6)',
              textAlign: 'center',
              marginBottom: 24,
              lineHeight: 1.6,
            }}
          >
            月亮是 <em style={{ color: '#D9B88E' }}>正面</em>,数据是 <em style={{ color: '#D9B88E' }}>背面</em>。
            <br />
            这周你走过的脚印。
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 16,
              maxWidth: 1200,
              margin: '0 auto',
            }}
          >
            {/* P1 去伪：六棱镜移到总览；时间 ROI 默认隐藏；往周反思与自我承诺兑现常态可见 */}
            {visiblePanels([
              { key: 'roi', title: '时间 ROI · 估算', time: true, en: 'time roi', node: <RoiGauge roiTrend={drawer.roiTrend} /> },
              { key: 'rhythm', title: '往周反思轨迹', en: 'reflections', node: <BalconyRhythm rhythm={drawer.rhythm} /> },
              { key: 'silence', title: '沉默 vs 发言', en: 'silence ratio', node: <SilenceRow silence={drawer.silence} /> },
              { key: 'self', title: '自我承诺 vs 兑现', en: 'self promises', node: <SelfPromiseList selfPromises={drawer.selfPromises} /> },
            ], showTimePanels).map((p) => (
              <DBlock key={p.key} num={`${p.mark} ${p.en}`} title={p.title}>
                {p.node}
              </DBlock>
            ))}
          </div>
        </aside>
      )}
    </div>
  );
}

function DBlock({ num, title, children }: { num: string; title: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        background: 'rgba(217,184,142,0.04)',
        border: '1px solid rgba(217,184,142,0.18)',
        borderRadius: 4,
        padding: '14px 16px',
      }}
    >
      <div
        style={{
          display: 'flex',
          gap: 8,
          alignItems: 'baseline',
          paddingBottom: 8,
          borderBottom: '1px solid rgba(217,184,142,0.15)',
          marginBottom: 12,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 9.5,
            color: '#D9B88E',
            letterSpacing: 0.3,
            textTransform: 'uppercase',
          }}
        >
          {num}
        </span>
        <span
          style={{
            fontFamily: 'var(--serif)',
            fontStyle: 'italic',
            fontSize: 14,
            color: '#E8DCC4',
            fontWeight: 600,
          }}
        >
          {title}
        </span>
      </div>
      {children}
    </div>
  );
}

function RoiGauge({ roiTrend }: { roiTrend?: DrawerApiData['roiTrend'] }) {
  const forceMock = useForceMock();
  const m = roiTrend?.metrics;
  if (!forceMock && !m?.weekly_roi) {
    return <EmptyHint>暂无时间 ROI · 未接日历</EmptyHint>;
  }
  const roi = m?.weekly_roi?.value ?? TIME_ROI.roi;
  const high = m?.high_roi_block_h?.value ?? TIME_ROI.highRoi;
  const meet = m?.meeting_hours?.value ?? TIME_ROI.meetingH;
  const deep = m?.deep_focus_hours?.value ?? TIME_ROI.deepH;
  const target = m?.deep_focus_hours?.target ?? TIME_ROI.targetDeep;
  const dashLen = Math.round(2 * Math.PI * 40 * Math.min(1, roi));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
      <svg viewBox="0 0 100 100" style={{ width: 100, height: 100, flexShrink: 0 }}>
        <circle cx="50" cy="50" r="40" fill="none" stroke="rgba(232,220,196,0.1)" strokeWidth="7" />
        <circle
          cx="50"
          cy="50"
          r="40"
          fill="none"
          stroke="#D9B88E"
          strokeWidth="7"
          strokeDasharray={`${dashLen} 251`}
          transform="rotate(-90 50 50)"
          strokeLinecap="round"
        />
        <text
          x="50"
          y="48"
          textAnchor="middle"
          fontFamily="var(--serif)"
          fontStyle="italic"
          fontSize="17"
          fill="#E8DCC4"
          fontWeight="600"
        >
          {roi.toFixed(2)}
        </text>
        <text
          x="50"
          y="62"
          textAnchor="middle"
          fontFamily="var(--mono)"
          fontSize="6"
          fill="rgba(232,220,196,0.5)"
          letterSpacing="0.15em"
        >
          ROI
        </text>
      </svg>
      <div style={{ fontSize: 11.5, lineHeight: 1.7, color: 'rgba(232,220,196,0.85)' }}>
        高 ROI 时段 <b>{high}h</b>
        <br />
        会议消耗 <span style={{ color: '#FFB89A' }}>{meet}h</span>
        <br />
        深度专注 <b>{deep}h</b>{' '}
        <span style={{ color: '#FFB89A' }}>↓ 目标 {target}h</span>
      </div>
    </div>
  );
}

function BalconyRhythm({ rhythm }: { rhythm?: DrawerApiData['rhythm'] }) {
  const forceMock = useForceMock();
  const recent = rhythm?.recentAnswers ?? [];
  const hasBars = Boolean(rhythm?.items && rhythm.items.length > 0);
  if (!forceMock && !hasBars && recent.length === 0) {
    return <EmptyHint>还没有阳台反思记录，点击「记下一段」开启周度闭环</EmptyHint>;
  }
  const bars = hasBars
    ? rhythm!.items!.map((it, i) => ({
        h: Math.max(8, Math.round(it.rate * 90)),
        miss: it.answered === 0,
        now: i === rhythm!.items!.length - 1,
      }))
    : BALCONY_RHYTHM;
  const avgRate = rhythm?.summary?.avg_rate;
  const missCount = rhythm?.items?.filter((x) => x.answered === 0).length ?? 0;
  return (
    <div>
      {(hasBars || forceMock) && (
        <>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 56 }}>
            {bars.map((b, i) => (
              <div
                key={i}
                style={{
                  flex: 1,
                  height: `${b.h}%`,
                  background: b.miss
                    ? 'rgba(196,106,80,0.3)'
                    : (b as any).now
                    ? '#D9B88E'
                    : 'rgba(217,184,142,0.5)',
                  borderRadius: '2px 2px 0 0',
                }}
              />
            ))}
          </div>
          <div style={{ textAlign: 'center', fontSize: 11, color: 'rgba(232,220,196,0.65)', marginTop: 6 }}>
            平均赴约 <b style={{ color: '#A6CC9A' }}>{avgRate != null ? `${Math.round(avgRate * 100)}%` : '—'}</b> · 漏掉{' '}
            <b style={{ color: '#FFB89A' }}>{missCount} 次</b>
          </div>
        </>
      )}
      {recent.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
          {recent.slice(0, 3).map((a, i) => (
            <div
              key={i}
              style={{
                padding: '6px 8px',
                background: 'rgba(217,184,142,0.04)',
                borderLeft: '2px solid rgba(217,184,142,0.45)',
                fontSize: 11,
              }}
            >
              <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(232,220,196,0.5)' }}>
                {a.weekStart} 周
              </div>
              <div style={{ color: '#E8DCC4', lineHeight: 1.5, marginTop: 2 }}>{a.userAnswer}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SilenceRow({ silence }: { silence?: DrawerApiData['silence'] }) {
  const forceMock = useForceMock();
  const cards =
    silence?.items && silence.items.length > 0
      ? silence.items.map((it) => ({
          name: it.person_name,
          meta: it.tag,
          text: it.context,
          long: it.is_long,
        }))
      : SILENCE_CARDS;
  if (!forceMock && !(silence?.items && silence.items.length > 0)) {
    return <EmptyHint>暂无沉默信号</EmptyHint>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {cards.map((s, i) => (
        <div
          key={i}
          style={{
            padding: '7px 10px',
            background: s.long ? 'rgba(196,106,80,0.08)' : 'rgba(217,184,142,0.04)',
            border: `1px solid ${s.long ? 'rgba(196,106,80,0.4)' : 'rgba(217,184,142,0.18)'}`,
            borderRadius: 3,
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
            <span style={{ color: '#E8DCC4', fontFamily: 'var(--serif)', fontStyle: 'italic' }}>{s.name}</span>
            <span style={{ color: s.long ? '#FFB89A' : '#D9B88E', fontFamily: 'var(--mono)', fontSize: 10 }}>
              {s.meta}
            </span>
          </div>
          <div style={{ color: 'rgba(232,220,196,0.65)', fontSize: 10.5 }}>{s.text}</div>
        </div>
      ))}
    </div>
  );
}

function SelfPromiseList({ selfPromises }: { selfPromises?: DrawerApiData['selfPromises'] }) {
  const forceMock = useForceMock();
  const items =
    selfPromises?.items && selfPromises.items.length > 0
      ? selfPromises.items.map((it) => ({
          tick: it.tick,
          kept: it.tick === 'kept',
          text: it.what,
          sub: it.evidence,
        }))
      : SELF_PROMISES.map((p) => ({ ...p, tick: p.kept ? ('kept' as const) : ('broken' as const) }));
  if (!forceMock && !(selfPromises?.items && selfPromises.items.length > 0)) {
    return <EmptyHint>近 4 周暂无规划台自我承诺；可在上方反思时勾选转入本周议程</EmptyHint>;
  }
  const s = selfPromises?.summary;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {s && (
        <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(232,220,196,0.6)', marginBottom: 4 }}>
          已兑现 {s.kept_count} · 进行中 {s.partial_count} · 未兑现 {s.broken_count}
          {s.kept_count + s.broken_count > 0 ? ` · 兑现率 ${Math.round(s.kept_rate * 100)}%` : ''}
        </div>
      )}
      {items.map((p, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 11 }}>
          <span
            style={{
              width: 18,
              height: 18,
              borderRadius: '50%',
              border: `1.5px solid ${p.kept ? '#A6CC9A' : p.tick === 'partial' ? '#D9B88E' : 'rgba(196,106,80,0.5)'}`,
              color: p.kept ? '#A6CC9A' : p.tick === 'partial' ? '#D9B88E' : 'rgba(196,106,80,0.7)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 11,
              flexShrink: 0,
              marginTop: 1,
            }}
          >
            {p.kept ? '✓' : p.tick === 'partial' ? '·' : '○'}
          </span>
          <div>
            <div
              style={{
                color: '#E8DCC4',
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                opacity: p.kept ? 1 : 0.85,
              }}
            >
              {p.text}
            </div>
            <div style={{ fontSize: 9.5, color: 'rgba(232,220,196,0.5)', marginTop: 1 }}>{p.sub}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default Balcony;
