// Expert Admin — 专家详情页（调试/校准台）
// 设计系统: Architectural Authority — Champagne Silk × Industrial Steel
import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { meetingNotesApi, type ProfileSourcesCatalog } from '../api/meetingNotes';
import { PersonLLMProfileModal } from '../prototype/meeting/PersonLLMProfileModal';
import { WorkspaceAccessNotice } from '../shared';
import './ExpertAdmin.css';

const API = '/api/v1/expert-library';

function getAuthHeaders(): Record<string, string> {
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    return bearer ? { Authorization: `Bearer ${bearer}` } : {};
  } catch {
    return {};
  }
}

// ─── types ───────────────────────────────────────────────────────────────────
interface ExpertProfile {
  expert_id: string;
  name: string;
  domain: string[];
  persona: {
    style: string; tone: string; bias?: string[];
    cognition?: {
      mentalModel: string; decisionStyle: string; riskAttitude: string; timeHorizon: string;
      mentalModels?: Array<{ name: string; summary: string; evidence: string[]; applicationContext: string; failureCondition: string }>;
      heuristics?: Array<{ trigger: string; rule: string; example?: string }>;
    };
    values?: { excites: string[]; irritates: string[]; qualityBar: string; dealbreakers: string[] };
    taste?: { admires: string[]; disdains: string[]; benchmark: string };
    voice?: { disagreementStyle: string; praiseStyle: string };
    blindSpots?: {
      knownBias: string[]; weakDomains: string[]; selfAwareness: string;
      informationCutoff?: string; confidenceThreshold?: string; explicitLimitations?: string[];
    };
    expressionDNA?: { sentencePattern: string; vocabularyPreference: string; certaintyCali: string; citationHabit: string };
    contradictions?: Array<{ tension: string; context: string; resolution: string }>;
  };
  method: {
    frameworks: string[]; reasoning: string; analysis_steps: string[];
    reviewLens?: { firstGlance: string; deepDive: string[]; killShot: string; bonusPoints: string[] };
    dataPreference?: string; evidenceStandard?: string;
    agenticProtocol?: { requiresResearch: boolean; researchSteps?: string[]; noGuessPolicy: boolean };
  };
  emm?: {
    critical_factors: string[];
    factor_hierarchy: Record<string, number>;
    veto_rules: string[];
    aggregation_logic: string;
  };
  constraints: { must_conclude: boolean; allow_assumption: boolean };
  output_schema: { format: string; sections: string[]; rubrics?: { dimension: string; levels: { score: number; description: string }[] }[] };
  anti_patterns: string[];
  signature_phrases: string[];
}

interface KnowledgeSource {
  id: string;
  source_type: string;
  title: string;
  summary: string;
  created_at: string;
  metadata?: { asset_id?: string; filename?: string; synced_to_kb?: boolean } | null;
}
interface Performance { total_invocations: number; average_confidence: string; average_human_score: string; feedback_count: number; emm_pass_rate: string; calibration_status: string }

// 页面顺序与导航一致：先是"这位专家是谁"（画像），再是"怎么调他"（工作台）
const NAV_ITEMS = [
  { id: 'persona',     icon: 'psychology',    label: 'PERSONA',     zh: '认知画像',   group: 'profile' },
  { id: 'methodology', icon: 'architecture',  label: 'METHODOLOGY', zh: '方法论',     group: 'profile' },
  { id: 'emm',         icon: 'gavel',         label: 'EMM GATE',    zh: '质量门控',   group: 'profile' },
  { id: 'signature',   icon: 'draw',          label: 'SIGNATURE',   zh: '表达与输出', group: 'profile' },
  { id: 'calibrate',   icon: 'science',       label: 'CALIBRATE',   zh: '试跑与校准', group: 'workbench' },
  { id: 'history',     icon: 'history',       label: 'HISTORY',     zh: '调用与反馈', group: 'workbench' },
  { id: 'materials',   icon: 'library_books', label: 'MATERIALS',   zh: '知识材料',   group: 'workbench' },
];

const NAV_GROUPS = [
  { id: 'profile',   label: 'PROFILE',   zh: '专家画像' },
  { id: 'workbench', label: 'WORKBENCH', zh: '调优工作台' },
];

function SectionHeader({ index, icon, title, desc, light = false, children }: {
  index: string; icon: string; title: string; desc: string; light?: boolean; children?: ReactNode;
}) {
  return (
    <div className={`ea-section-header${light ? ' light' : ''}`}>
      <span className="ea-section-index">{index}</span>
      <span className={`material-symbols-outlined ea-section-icon${light ? ' gold' : ''}`}>{icon}</span>
      <div className="ea-section-heading">
        <h2 className={`ea-section-title${light ? ' light' : ''}`}>{title}</h2>
        <p className={`ea-section-desc${light ? ' light' : ''}`}>{desc}</p>
      </div>
      {children && <div className="ea-section-tools">{children}</div>}
    </div>
  );
}

export function ExpertAdmin() {
  const { expertId } = useParams<{ expertId: string }>();
  const navigate = useNavigate();

  const [expert, setExpert]               = useState<ExpertProfile | null>(null);
  const [perf, setPerf]                   = useState<Performance | null>(null);
  const [knowledge, setKnowledge]         = useState<KnowledgeSource[]>([]);
  const [activeSection, setActiveSection] = useState('persona');
  const [loading, setLoading]             = useState(true);
  const [loadStatus, setLoadStatus]       = useState<number | null>(null);

  // Calibrate test
  const [testInput, setTestInput]     = useState('');
  const [testType, setTestType]       = useState<'analysis'|'evaluation'|'generation'>('analysis');
  const [testResult, setTestResult]   = useState<any>(null);
  const [isRunning, setIsRunning]     = useState(false);

  // Materials add
  const [showAddMaterial, setShowAddMaterial]   = useState(false);
  const [matInputMode, setMatInputMode]         = useState<'file' | 'text'>('file');
  const [matFile, setMatFile]                   = useState<File | null>(null);
  const [matTitle, setMatTitle]                 = useState('');
  const [matContent, setMatContent]             = useState('');
  const [matType, setMatType]                   = useState('publication');
  const [matSyncToKb, setMatSyncToKb]           = useState(true);
  const [matSaving, setMatSaving]               = useState(false);
  const [matErr, setMatErr]                     = useState<string | null>(null);
  const [matSuccessMsg, setMatSuccessMsg]       = useState<string | null>(null);

  // Profile update modal & linked sources (meetings + materials + KB assets)
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [linkedSources, setLinkedSources]       = useState<ProfileSourcesCatalog | null>(null);
  const [showLinkedMeetings, setShowLinkedMeetings] = useState(false);

  // Signature edit
  const [editingSig, setEditingSig]       = useState(false);
  const [signatures, setSignatures]       = useState<string[]>([]);
  const [antiPatterns, setAntiPatterns]   = useState<string[]>([]);
  const [newSig, setNewSig]               = useState('');
  const [newAnti, setNewAnti]             = useState('');
  const [saving, setSaving]               = useState(false);
  const [saveMsg, setSaveMsg]             = useState('');

  // Feedback
  const [fbScore, setFbScore]   = useState(3);
  const [fbNotes, setFbNotes]   = useState('');
  const [fbSent, setFbSent]     = useState(false);
  // Phase 6: 按 rubric 维度打分（key=dimension, value=1-5）
  const [fbRubricScores, setFbRubricScores] = useState<Record<string, number>>({});
  // Phase 6: 校准返回的维度平均分
  const [calibrationResult, setCalibrationResult] = useState<any>(null);
  const [calibrating, setCalibrating] = useState(false);

  // HISTORY tab state
  const [invocationHistory, setInvocationHistory] = useState<any[]>([]);
  const [feedbackHistory, setFeedbackHistory] = useState<any[]>([]);
  const [historyTotal, setHistoryTotal] = useState({ invocations: 0, feedback: 0 });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [expandedInvokeId, setExpandedInvokeId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // AI Research Enhance
  const [aiResearching, setAiResearching] = useState(false);
  const [aiResearchResult, setAiResearchResult] = useState<any>(null);
  const [aiResearchDepth, setAiResearchDepth] = useState<'quick' | 'standard' | 'deep'>('standard');

  // Section refs for scrollspy
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});
  const mainRef = useRef<HTMLElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);

  // ── Load data ──────────────────────────────────────────────────────────────
  const refreshLinkedSources = useCallback(async () => {
    if (!expertId) return;
    try {
      const cat = await meetingNotesApi.getExpertProfileSources(expertId);
      setLinkedSources(cat);
    } catch {
      setLinkedSources(null);
    }
  }, [expertId]);

  const reloadExpert = useCallback(async () => {
    if (!expertId) return;
    setLoading(true);
    setLoadError(null);
    setLoadStatus(null);

    const isProfile = (d: unknown): d is ExpertProfile =>
      !!d &&
      typeof d === 'object' &&
      'expert_id' in d &&
      typeof (d as ExpertProfile).expert_id === 'string' &&
      !!(d as ExpertProfile).persona &&
      !!(d as ExpertProfile).method;

    try {
      const headers = getAuthHeaders();
      const res = await fetch(`${API}/experts/${expertId}`, { credentials: 'include', headers });
      const exp = await res.json().catch(() => null);
      if (!res.ok || !isProfile(exp)) {
        setExpert(null);
        setSignatures([]);
        setAntiPatterns([]);
        setLoadStatus(res.status);
        setLoadError(typeof exp?.error === 'string' ? exp.error : !res.ok ? `HTTP ${res.status}` : 'Invalid profile payload');
      } else {
        setExpert(exp);
        setSignatures(exp.signature_phrases || []);
        setAntiPatterns(exp.anti_patterns || []);
      }

      const pr = await fetch(`${API}/experts/${expertId}/performance`, { credentials: 'include', headers }).catch(() => null);
      if (pr?.ok) {
        const p = await pr.json();
        setPerf(p && !p.error ? p : null);
      } else {
        setPerf(null);
      }

      const kr = await fetch(`${API}/experts/${expertId}/knowledge`, { credentials: 'include', headers }).catch(() => null);
      if (kr?.ok) {
        const k = await kr.json();
        setKnowledge(Array.isArray(k.sources) ? k.sources : []);
      } else {
        setKnowledge([]);
      }

      await refreshLinkedSources();
    } catch (e: any) {
      setExpert(null);
      setSignatures([]);
      setAntiPatterns([]);
      setPerf(null);
      setKnowledge([]);
      setLoadError(e?.message || 'Network error');
    } finally {
      setLoading(false);
    }
  }, [expertId, refreshLinkedSources]);

  useEffect(() => {
    void reloadExpert();
  }, [reloadExpert]);

  // ── Scrollspy ──────────────────────────────────────────────────────────────
  // 滚动到哪一节：取"已越过视口上 1/4 线"的最后一节；滚到底时高亮最后一节。
  // （不用 IntersectionObserver 的比例阈值：长章节在手机上永远达不到 20% 可见。）
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const line = window.innerHeight * 0.25;
      let current = NAV_ITEMS[0].id;
      for (const item of NAV_ITEMS) {
        const el = sectionRefs.current[item.id];
        if (el && el.getBoundingClientRect().top <= line) current = item.id;
      }
      // 只有真的存在可滚动溢出时，"滚到底"才有意义
      const atBottom =
        (main.scrollHeight > main.clientHeight + 2 && main.scrollHeight - main.scrollTop - main.clientHeight <= 2) ||
        (document.documentElement.scrollHeight > window.innerHeight + 2 &&
          window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2);
      if (atBottom) current = NAV_ITEMS[NAV_ITEMS.length - 1].id;
      setActiveSection(prev => (prev === current ? prev : current));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    update();
    main.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(raf);
      main.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [expert]);

  // 移动端横向导航：让当前节的目标按钮滚到可见区域中间
  useEffect(() => {
    const nav = navRef.current;
    const btn = nav?.querySelector<HTMLElement>(`[data-nav="${activeSection}"]`);
    if (!nav || !btn || nav.scrollWidth <= nav.clientWidth) return;
    const target = btn.offsetLeft - nav.clientWidth / 2 + btn.offsetWidth / 2;
    nav.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
  }, [activeSection]);

  const scrollTo = (id: string) => {
    setActiveSection(id);
    sectionRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // ── Calibrate test ─────────────────────────────────────────────────────────
  const runTest = useCallback(async () => {
    if (!testInput.trim() || !expertId || isRunning) return;
    setIsRunning(true);
    setTestResult(null);
    try {
      const r = await fetch(`${API}/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expert_id: expertId, task_type: testType, input_type: 'text', input_data: testInput }),
      });
      setTestResult(await r.json());
    } catch (e: any) {
      setTestResult({ error: e.message });
    } finally {
      setIsRunning(false);
    }
  }, [testInput, testType, expertId, isRunning]);

  // ── AI Research Enhance ────────────────────────────────────────────────────
  const runAiResearch = useCallback(async () => {
    if (!expert || !expertId || aiResearching) return;
    setAiResearching(true);
    setAiResearchResult(null);
    try {
      const r = await fetch(`${API}/experts/research-generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: expert.name,
          domain: expert.domain[0] || '',
          expert_id: expertId,
          depth: aiResearchDepth,
        }),
      });
      const data = await r.json();
      setAiResearchResult(data);
    } catch (e: any) {
      setAiResearchResult({ ok: false, error: e.message });
    } finally {
      setAiResearching(false);
    }
  }, [expert, expertId, aiResearching, aiResearchDepth]);

  // ── Materials ──────────────────────────────────────────────────────────────
  const addMaterial = async () => {
    if (!expertId) return;
    if (matInputMode === 'file' && !matFile) return;
    if (matInputMode === 'text' && (!matTitle.trim() || !matContent.trim())) return;
    setMatSaving(true);
    setMatErr(null);
    setMatSuccessMsg(null);
    try {
      const headers = getAuthHeaders();
      let r: Response;
      if (matInputMode === 'file' && matFile) {
        const fd = new FormData();
        fd.append('file', matFile);
        fd.append('source_type', matType);
        if (matTitle.trim()) fd.append('title', matTitle.trim());
        fd.append('sync_to_kb', String(matSyncToKb));
        r = await fetch(`${API}/experts/${expertId}/knowledge/upload`, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: fd,
        });
      } else {
        r = await fetch(`${API}/experts/${expertId}/knowledge`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({
            source_type: matType,
            title: matTitle.trim(),
            content: matContent,
            sync_to_kb: matSyncToKb,
          }),
        });
      }
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMatErr(typeof data?.error === 'string' ? data.error : `上传失败 (HTTP ${r.status})`);
        return;
      }
      const createdTitle = (typeof data?.title === 'string' && data.title) || matTitle.trim() || matFile?.name || '未命名材料';
      const synced = Boolean(data?.synced_to_kb || data?.asset_id);
      setKnowledge(prev => [
        {
          id: data.id,
          source_type: matType,
          title: createdTitle,
          summary: data.summary || '',
          created_at: new Date().toISOString(),
          metadata: {
            asset_id: data.asset_id || undefined,
            filename: data.filename || matFile?.name || undefined,
            synced_to_kb: synced,
          },
        },
        ...prev,
      ]);
      setMatTitle('');
      setMatContent('');
      setMatFile(null);
      setShowAddMaterial(false);
      setMatSuccessMsg(
        synced
          ? `已保存「${createdTitle}」并同步入知识库；现在可以直接更新专家画像。`
          : `已保存「${createdTitle}」；现在可以直接更新专家画像。`,
      );
      void refreshLinkedSources();
    } catch (e: unknown) {
      setMatErr(e instanceof Error ? e.message : '网络错误，请重试');
    } finally {
      setMatSaving(false);
    }
  };

  const deleteMaterial = async (sid: string) => {
    await fetch(`${API}/experts/${expertId}/knowledge/${sid}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    setKnowledge(prev => prev.filter(k => k.id !== sid));
    void refreshLinkedSources();
  };

  // ── Signature save ─────────────────────────────────────────────────────────
  const saveSignature = async () => {
    if (!expertId) return;
    setSaving(true);
    try {
      await fetch(`${API}/experts/${expertId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature_phrases: signatures, anti_patterns: antiPatterns }),
      });
      setSaveMsg('已保存到数据库');
      setEditingSig(false);
      setTimeout(() => setSaveMsg(''), 3000);
    } finally {
      setSaving(false);
    }
  };

  // ── Feedback submit (Phase 6: 支持 rubric_scores 维度打分) ────────────────
  const submitFeedback = async () => {
    if (!expertId) return;
    // 从最新 testResult 中提取 invoke_id，若无则用占位符
    const invokeId = testResult?.metadata?.invoke_id || '00000000-0000-0000-0000-000000000000';
    const rubricScoresPayload = Object.keys(fbRubricScores).length > 0 ? fbRubricScores : undefined;
    await fetch(`${API}/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expert_id: expertId,
        invoke_id: invokeId,
        human_score: fbScore,
        human_notes: fbNotes,
        rubric_scores: rubricScoresPayload,
      }),
    });
    setFbSent(true);
    setFbNotes('');
    setFbRubricScores({});
    setTimeout(() => setFbSent(false), 3000);
  };

  // Phase 6: 应用校准 — 展示维度平均分和建议
  const runCalibration = async () => {
    if (!expertId || calibrating) return;
    setCalibrating(true);
    setCalibrationResult(null);
    try {
      const r = await fetch(`${API}/calibrate/${expertId}`, { method: 'POST' });
      setCalibrationResult(await r.json());
    } catch (e: any) {
      setCalibrationResult({ status: 'error', suggestions: [e.message] });
    } finally {
      setCalibrating(false);
    }
  };

  // ── Load history ───────────────────────────────────────────────────────────
  const loadHistory = useCallback(async () => {
    if (!expertId || historyLoading) return;
    setHistoryLoading(true);
    try {
      const [invRes, fbRes] = await Promise.all([
        fetch(`${API}/experts/${expertId}/invocations?limit=20`).then(r => r.ok ? r.json() : null),
        fetch(`${API}/experts/${expertId}/feedback-history?limit=20`).then(r => r.ok ? r.json() : null),
      ]);
      setInvocationHistory(invRes?.invocations || []);
      setFeedbackHistory(fbRes?.feedback || []);
      setHistoryTotal({
        invocations: invRes?.total || 0,
        feedback: fbRes?.total || 0,
      });
    } catch {
      setInvocationHistory([]);
      setFeedbackHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [expertId, historyLoading]);

  // ── Export JSON ────────────────────────────────────────────────────────────
  const exportJSON = () => {
    if (!expert) return;
    const blob = new Blob([JSON.stringify(expert, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `${expert.expert_id}-profile.json`; a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return (
    <div className="ea-loading">
      <div className="ea-loading-bar" />
      <span>LOADING EXPERT PROFILE...</span>
    </div>
  );

  if (!expert) return (
    <WorkspaceAccessNotice
      kind="expert"
      resourceId={expertId}
      resourceLabel="专家档案"
      httpStatus={loadStatus}
      fallbackError={loadError}
      backTo="/expert-library"
      backLabel="专家库"
      onRetry={() => { void reloadExpert(); }}
      onSwitched={() => { void reloadExpert(); }}
    />
  );

  const maxWeight = expert.emm?.factor_hierarchy && Object.keys(expert.emm.factor_hierarchy).length > 0
    ? Math.max(...Object.values(expert.emm.factor_hierarchy))
    : 1;

  const domains = Array.isArray(expert.domain) ? expert.domain : [];

  // 导航角标：每节里有多少条内容
  const sectionCounts: Record<string, number> = {
    persona: (expert.persona.cognition?.mentalModels?.length ?? 0) + (expert.persona.cognition?.heuristics?.length ?? 0),
    methodology: Array.isArray(expert.method.frameworks) ? expert.method.frameworks.length : 0,
    emm: expert.emm?.veto_rules?.length ?? 0,
    signature: signatures.length + antiPatterns.length,
    calibrate: perf?.total_invocations ?? 0,
    history: historyTotal.invocations + historyTotal.feedback,
    materials: knowledge.length,
  };

  // 首屏概览：把原先散在侧栏底部和校准区里的数字集中到一处
  const pct = (v?: string) => (v && v !== 'N/A' ? v : '—');
  const calibStatus = perf?.calibration_status ?? 'No data';
  const kpis: Array<{ label: string; value: string; note?: string; status?: 'optimal' | 'tuning' | 'none' }> = [
    { label: '调用次数', value: perf ? String(perf.total_invocations) : '—', note: perf ? `${perf.feedback_count} 条反馈` : undefined },
    { label: '平均置信度', value: pct(perf?.average_confidence), note: '模型自评' },
    { label: 'EMM 通过率', value: pct(perf?.emm_pass_rate) },
    { label: '人工评分', value: perf && perf.average_human_score !== 'N/A' ? `${perf.average_human_score}/5` : '—', note: '反馈均分' },
    {
      label: '校准状态', value: calibStatus,
      note: calibStatus === 'Optimal' ? '均分 ≥ 4' : calibStatus === 'Needs Tuning' ? '均分 < 4' : '尚无反馈',
      status: calibStatus === 'Optimal' ? 'optimal' : calibStatus === 'Needs Tuning' ? 'tuning' : 'none',
    },
    { label: '知识材料', value: String(knowledge.length), note: '条语料' },
  ];

  return (
    <div className="ea-root">
      {/* ── Top bar ───────────────────────────────────────────────────────── */}
      <header className="ea-topbar">
        <div className="ea-topbar-left">
          <span className="ea-logo">EXPERT TUNING ENGINE</span>
          <nav className="ea-breadcrumb">
            <button onClick={() => navigate('/expert-library')} className="ea-bc-link">EXPERT PROFILES</button>
            <span className="ea-bc-sep">/</span>
            <span className="ea-bc-current">{expert.expert_id}</span>
          </nav>
        </div>
        <div className="ea-topbar-right">
          <span className="ea-status-dot" />
          <span className="ea-status-label">PROFILE ACTIVE</span>
        </div>
      </header>

      <div className="ea-body">
        {/* ── Left sidebar ──────────────────────────────────────────────── */}
        <aside className="ea-sidebar">
          <div className="ea-sidebar-identity">
            <div className="ea-ident-avatar">{expert.name.charAt(0)}</div>
            <div className="ea-ident-text">
              <div className="ea-ident-name">{expert.name}</div>
              <div className="ea-ident-id">{expert.expert_id}</div>
            </div>
          </div>

          <nav className="ea-sidenav" ref={navRef}>
            {NAV_GROUPS.map(group => (
              <div key={group.id} className="ea-navgroup">
                <div className="ea-navgroup-label">
                  <span>{group.label}</span>
                  <span className="ea-navgroup-zh">{group.zh}</span>
                </div>
                {NAV_ITEMS.filter(i => i.group === group.id).map(item => {
                  const count = sectionCounts[item.id] ?? 0;
                  return (
                    <button
                      key={item.id}
                      data-nav={item.id}
                      className={`ea-navitem ${activeSection === item.id ? 'active' : ''}`}
                      aria-current={activeSection === item.id ? 'location' : undefined}
                      onClick={() => scrollTo(item.id)}
                    >
                      <span className="material-symbols-outlined ea-nav-icon">{item.icon}</span>
                      <span className="ea-nav-text">
                        <span className="ea-nav-en">{item.label}</span>
                        <span className="ea-nav-zh">{item.zh}</span>
                      </span>
                      {count > 0 && <span className="ea-nav-badge">{count}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>

        {/* ── Main scroll area ──────────────────────────────────────────── */}
        <main className="ea-main" ref={mainRef}>
          {/* Expert header */}
          <header className="ea-hero">
            <div className="ea-hero-main">
              <p className="ea-hero-id">CONFIGURATION NODE: {expert.expert_id}</p>
              <h1 className="ea-hero-name">{expert.name}</h1>
              <p className="ea-hero-style">{expert.persona.style}</p>
              {domains.length > 0 && (
                <div className="ea-hero-domains">
                  {domains.map(d => <span key={d} className="ea-domain-chip">{d}</span>)}
                </div>
              )}
            </div>
            <div className="ea-hero-side">
              <div className="ea-constraints-row">
                <div className={`ea-constraint-chip ${expert.constraints.must_conclude ? 'on' : 'off'}`}>
                  MUST CONCLUDE {expert.constraints.must_conclude ? '✓' : '✗'}
                </div>
                <div className={`ea-constraint-chip ${expert.constraints.allow_assumption ? 'on' : 'off'}`}>
                  ALLOW ASSUMPTIONS {expert.constraints.allow_assumption ? '✓' : '✗'}
                </div>
              </div>
            </div>
          </header>

          {/* At a glance */}
          <section className="ea-kpis" aria-label="关键指标">
            {kpis.map(k => (
              <div key={k.label} className="ea-kpi">
                <span className="ea-kpi-label">{k.label}</span>
                {k.status ? (
                  <span className={`ea-kpi-status ${k.status}`}>
                    <span className="material-symbols-outlined">
                      {k.status === 'optimal' ? 'check_circle' : k.status === 'tuning' ? 'tune' : 'radio_button_unchecked'}
                    </span>
                    {k.value}
                  </span>
                ) : (
                  <span className="ea-kpi-value">{k.value}</span>
                )}
                {k.note && <span className="ea-kpi-note">{k.note}</span>}
              </div>
            ))}
          </section>

          {/* ═══ PERSONA ═══════════════════════════════════════════════════ */}
          <section id="persona" ref={el => { sectionRefs.current['persona'] = el; }} className="ea-section">
            <SectionHeader index="01" icon="psychology" title="COGNITIVE PERSONA" desc="专家如何思考：心智模型、决策启发式、价值观与表达方式" />

            {expert.persona.cognition && (
              <div className="ea-grid-4 ea-mb">
                {[
                  { label: 'MENTAL MODEL',    val: expert.persona.cognition.mentalModel },
                  { label: 'DECISION STYLE',  val: expert.persona.cognition.decisionStyle },
                  { label: 'RISK ATTITUDE',   val: expert.persona.cognition.riskAttitude },
                  { label: 'TIME HORIZON',    val: expert.persona.cognition.timeHorizon },
                ].map(({ label, val }) => (
                  <div key={label} className="ea-cog-card">
                    <span className="ea-field-label">{label}</span>
                    <p className="ea-field-val">{val}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Mental Models (structured, nuwa-skill inspired) */}
            {expert.persona.cognition?.mentalModels && expert.persona.cognition.mentalModels.length > 0 && (
              <div className="ea-card ea-mb">
                <span className="ea-field-label">MENTAL MODELS ({expert.persona.cognition.mentalModels.length})</span>
                <div className="ea-stack">
                  {expert.persona.cognition.mentalModels.map((mm, i) => (
                    <div key={i} className="ea-entry">
                      <div className="ea-entry-title">{mm.name}</div>
                      <p className="ea-field-val sm">{mm.summary}</p>
                      <div className="ea-tag-row ea-mt-xs">
                        {(Array.isArray(mm.evidence) ? mm.evidence : []).map((ev, j) => (
                          <span key={j} className="ea-tag neutral">{ev}</span>
                        ))}
                      </div>
                      <div className="ea-entry-meta">
                        <span><b>Applies</b>{mm.applicationContext}</span>
                        <span><b>Fails</b>{mm.failureCondition}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Decision Heuristics */}
            {expert.persona.cognition?.heuristics && expert.persona.cognition.heuristics.length > 0 && (
              <div className="ea-card ea-mb">
                <span className="ea-field-label">DECISION HEURISTICS ({expert.persona.cognition.heuristics.length})</span>
                <div className="ea-stack sm">
                  {expert.persona.cognition.heuristics.map((h, i) => (
                    <div key={i} className="ea-entry">
                      <div className="ea-kv"><b>When</b>{h.trigger}</div>
                      <div className="ea-kv"><b>Rule</b>{h.rule}</div>
                      {h.example && <div className="ea-note">e.g. {h.example}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Expression DNA */}
            {expert.persona.expressionDNA && (
              <div className="ea-card ea-mb">
                <span className="ea-field-label">EXPRESSION DNA</span>
                <div className="ea-grid-2 ea-mt-sm">
                  {[
                    { label: 'SENTENCE PATTERN', val: expert.persona.expressionDNA.sentencePattern },
                    { label: 'VOCABULARY', val: expert.persona.expressionDNA.vocabularyPreference },
                    { label: 'CERTAINTY CALIBRATION', val: expert.persona.expressionDNA.certaintyCali },
                    { label: 'CITATION HABIT', val: expert.persona.expressionDNA.citationHabit },
                  ].map(({ label, val }) => (
                    <div key={label}>
                      <span className="ea-field-label xs">{label}</span>
                      <p className="ea-field-val sm">{val}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Contradictions */}
            {expert.persona.contradictions && expert.persona.contradictions.length > 0 && (
              <div className="ea-card ea-mb">
                <span className="ea-field-label">KNOWN CONTRADICTIONS ({expert.persona.contradictions.length})</span>
                <div className="ea-stack sm">
                  {expert.persona.contradictions.map((c, i) => (
                    <div key={i} className="ea-entry danger">
                      <div className="ea-entry-title sm">{c.tension}</div>
                      <div className="ea-kv sm"><b>Context</b>{c.context}</div>
                      <div className="ea-kv sm resolved"><b>Resolution</b>{c.resolution}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {expert.persona.values && (
              <div className="ea-grid-4 ea-mb">
                <div className="ea-val-card excites">
                  <div className="ea-val-header">EXCITES</div>
                  {(Array.isArray(expert.persona.values.excites) ? expert.persona.values.excites : []).map(v => <span key={v} className="ea-tag positive">{v}</span>)}
                </div>
                <div className="ea-val-card irritates">
                  <div className="ea-val-header">IRRITATES</div>
                  {(Array.isArray(expert.persona.values.irritates) ? expert.persona.values.irritates : []).map(v => <span key={v} className="ea-tag negative">{v}</span>)}
                </div>
                <div className="ea-val-card quality">
                  <div className="ea-val-header">QUALITY BAR</div>
                  <p className="ea-field-val sm">{expert.persona.values.qualityBar}</p>
                </div>
                <div className="ea-val-card deal">
                  <div className="ea-val-header">DEALBREAKERS</div>
                  {(Array.isArray(expert.persona.values.dealbreakers) ? expert.persona.values.dealbreakers : []).map(v => <span key={v} className="ea-tag deal">{v}</span>)}
                </div>
              </div>
            )}

            {(expert.persona.voice || expert.persona.blindSpots) && (
              <div className="ea-grid-2 ea-items-start">
                {expert.persona.voice && (
                  <div className="ea-card">
                    <span className="ea-field-label">DISAGREEMENT STYLE</span>
                    <p className="ea-field-val sm ea-mb-sm">{expert.persona.voice.disagreementStyle}</p>
                    <span className="ea-field-label">PRAISE STYLE</span>
                    <p className="ea-field-val sm">{expert.persona.voice.praiseStyle}</p>
                  </div>
                )}
                {expert.persona.blindSpots && (
                  <div className="ea-card">
                    {Array.isArray(expert.persona.blindSpots.knownBias) && expert.persona.blindSpots.knownBias.length > 0 && (
                      <>
                        <span className="ea-field-label">KNOWN BIASES</span>
                        <div className="ea-tag-row ea-mb-sm">
                          {expert.persona.blindSpots.knownBias.map(b => <span key={b} className="ea-tag warn">{b}</span>)}
                        </div>
                      </>
                    )}
                    {Array.isArray(expert.persona.blindSpots.weakDomains) && expert.persona.blindSpots.weakDomains.length > 0 && (
                      <>
                        <span className="ea-field-label">WEAK DOMAINS</span>
                        <div className="ea-tag-row ea-mb-sm">
                          {expert.persona.blindSpots.weakDomains.map(d => <span key={d} className="ea-tag neutral">{d}</span>)}
                        </div>
                      </>
                    )}
                    {expert.persona.blindSpots.selfAwareness && (
                      <>
                        <span className="ea-field-label">SELF-AWARENESS</span>
                        <p className="ea-field-val sm italic">{expert.persona.blindSpots.selfAwareness}</p>
                      </>
                    )}
                    {expert.persona.blindSpots.informationCutoff && (
                      <>
                        <span className="ea-field-label ea-mt-sm">INFORMATION BOUNDARY</span>
                        <p className="ea-field-val sm">{expert.persona.blindSpots.informationCutoff}</p>
                      </>
                    )}
                    {expert.persona.blindSpots.confidenceThreshold && (
                      <>
                        <span className="ea-field-label ea-mt-sm">UNCERTAINTY THRESHOLD</span>
                        <p className="ea-field-val sm">{expert.persona.blindSpots.confidenceThreshold}</p>
                      </>
                    )}
                    {expert.persona.blindSpots.explicitLimitations && expert.persona.blindSpots.explicitLimitations.length > 0 && (
                      <>
                        <span className="ea-field-label ea-mt-sm">EXPLICIT LIMITATIONS</span>
                        <div className="ea-tag-row">
                          {expert.persona.blindSpots.explicitLimitations.map(l => <span key={l} className="ea-tag warn">{l}</span>)}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {expert.persona.taste && (
              <div className="ea-card ea-mt">
                <div className="ea-grid-3">
                  <div>
                    <span className="ea-field-label">ADMIRES</span>
                    {(Array.isArray(expert.persona.taste.admires) ? expert.persona.taste.admires : []).map(a => <p key={a} className="ea-taste-item admires">↑ {a}</p>)}
                  </div>
                  <div>
                    <span className="ea-field-label">DISDAINS</span>
                    {(Array.isArray(expert.persona.taste.disdains) ? expert.persona.taste.disdains : []).map(d => <p key={d} className="ea-taste-item disdains">↓ {d}</p>)}
                  </div>
                  <div>
                    <span className="ea-field-label">BENCHMARK</span>
                    <p className="ea-field-val sm">{expert.persona.taste.benchmark}</p>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ═══ METHODOLOGY ════════════════════════════════════════════════ */}
          <section id="methodology" ref={el => { sectionRefs.current['methodology'] = el; }} className="ea-section">
            <SectionHeader index="02" icon="architecture" title="METHODOLOGY" desc="分析框架与评审视角：拿到问题后按什么步骤拆解" />

            <div className="ea-grid-2">
              <div>
                <span className="ea-field-label">ANALYTICAL FRAMEWORKS</span>
                <div className="ea-frameworks ea-mb">
                  {(Array.isArray(expert.method.frameworks) ? expert.method.frameworks : []).map((f, i) => (
                    <div key={f} className="ea-framework-item">
                      <span className="ea-framework-num">{String(i + 1).padStart(2, '0')}</span>
                      <span className="ea-framework-name">{f}</span>
                    </div>
                  ))}
                </div>
                <span className="ea-field-label">REASONING TYPE</span>
                <p className="ea-field-val sm">{expert.method.reasoning}</p>
              </div>
              <div>
                <span className="ea-field-label">ANALYSIS STEPS</span>
                <ol className="ea-steps">
                  {(Array.isArray(expert.method.analysis_steps) ? expert.method.analysis_steps : []).map((s, i) => (
                    <li key={i} className="ea-step-item">{s}</li>
                  ))}
                </ol>
              </div>
            </div>

            {expert.method.reviewLens && (
              <div className="ea-card ea-mt">
                <div className="ea-grid-2">
                  <div>
                    <span className="ea-field-label">FIRST GLANCE</span>
                    <p className="ea-field-val sm ea-mb">{expert.method.reviewLens.firstGlance}</p>
                    <span className="ea-field-label">KILL SHOT</span>
                    <p className="ea-field-val sm red">{expert.method.reviewLens.killShot}</p>
                  </div>
                  <div>
                    <span className="ea-field-label">DEEP DIVE</span>
                    {(Array.isArray(expert.method.reviewLens.deepDive)
                      ? expert.method.reviewLens.deepDive
                      : []
                    ).map(d => (
                      <p key={d} className="ea-deep-item">— {d}</p>
                    ))}
                    <span className="ea-field-label ea-mt-sm">BONUS POINTS</span>
                    {(Array.isArray(expert.method.reviewLens.bonusPoints)
                      ? expert.method.reviewLens.bonusPoints
                      : []
                    ).map(b => (
                      <p key={b} className="ea-deep-item gold">+ {b}</p>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {(expert.method.dataPreference || expert.method.evidenceStandard) && (
              <div className="ea-grid-2 ea-mt">
                {expert.method.dataPreference && (
                  <div className="ea-card">
                    <span className="ea-field-label">DATA PREFERENCE</span>
                    <p className="ea-field-val sm">{expert.method.dataPreference}</p>
                  </div>
                )}
                {expert.method.evidenceStandard && (
                  <div className="ea-card">
                    <span className="ea-field-label">EVIDENCE STANDARD</span>
                    <p className="ea-field-val sm">{expert.method.evidenceStandard}</p>
                  </div>
                )}
              </div>
            )}

            {/* Agentic Protocol */}
            {expert.method.agenticProtocol && (
              <div className="ea-card ea-mt">
                <span className="ea-field-label">AGENTIC PROTOCOL</span>
                <div className="ea-btn-row ea-mt-sm ea-mb-sm">
                  <div className={`ea-constraint-chip ${expert.method.agenticProtocol.requiresResearch ? 'on' : 'off'}`}>
                    REQUIRES RESEARCH {expert.method.agenticProtocol.requiresResearch ? '✓' : '✗'}
                  </div>
                  <div className={`ea-constraint-chip ${expert.method.agenticProtocol.noGuessPolicy ? 'on' : 'off'}`}>
                    NO-GUESS POLICY {expert.method.agenticProtocol.noGuessPolicy ? '✓' : '✗'}
                  </div>
                </div>
                {expert.method.agenticProtocol.researchSteps && expert.method.agenticProtocol.researchSteps.length > 0 && (
                  <ol className="ea-steps">
                    {expert.method.agenticProtocol.researchSteps.map((s, i) => (
                      <li key={i} className="ea-step-item">{s}</li>
                    ))}
                  </ol>
                )}
              </div>
            )}

            {/* Output Rubrics */}
            {expert.output_schema.rubrics && expert.output_schema.rubrics.length > 0 && (
              <div className="ea-card ea-mt">
                <span className="ea-field-label">EVALUATION RUBRICS ({expert.output_schema.rubrics.length})</span>
                <div className="ea-stack">
                  {expert.output_schema.rubrics.map((rubric, i) => (
                    <div key={i} className="ea-entry">
                      <div className="ea-entry-title sm">{rubric.dimension}</div>
                      <div className="ea-tag-row ea-mt-xs">
                        {(Array.isArray(rubric.levels) ? rubric.levels : []).map(level => (
                          <span key={level.score} className="ea-tag neutral">
                            {level.score}★ {level.description}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* ═══ EMM GATE (dark steel) ══════════════════════════════════════ */}
          <section id="emm" ref={el => { sectionRefs.current['emm'] = el; }} className="ea-section ea-section-steel">
            <SectionHeader index="03" icon="gavel" title="EMM GATE LOGIC" desc="质量门控：关键因子权重与一票否决规则" light>
              {expert.emm && (
                <span className="ea-emm-logic-tag">{expert.emm.aggregation_logic}</span>
              )}
            </SectionHeader>

            {expert.emm ? (
              <div className="ea-grid-2">
                <div>
                  <span className="ea-field-label light">CRITICAL FACTOR HIERARCHY</span>
                  <div className="ea-factors">
                    {Object.entries(expert.emm.factor_hierarchy || {})
                      .sort(([, a], [, b]) => b - a)
                      .map(([factor, weight]) => (
                        <div key={factor} className="ea-factor-row">
                          <span className="ea-factor-name">{factor}</span>
                          <div className="ea-factor-bar-track">
                            <div
                              className="ea-factor-bar-fill"
                              style={{ width: `${(weight / maxWeight) * 100}%` }}
                            />
                          </div>
                          <span className="ea-factor-weight">{(weight * 100).toFixed(0)}%</span>
                        </div>
                      ))}
                  </div>
                </div>
                <div>
                  <span className="ea-field-label light">VETO RULES — ONE-STRIKE LOGIC</span>
                  <div className="ea-veto-list">
                    {(Array.isArray(expert.emm.veto_rules) ? expert.emm.veto_rules : []).map((rule, i) => (
                      <div key={i} className="ea-veto-item">
                        <span className="ea-veto-icon">⊗</span>
                        <span>{rule}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="ea-no-emm">此专家尚未配置 EMM 门控规则</p>
            )}
          </section>

          {/* ═══ SIGNATURE ══════════════════════════════════════════════════ */}
          <section id="signature" ref={el => { sectionRefs.current['signature'] = el; }} className="ea-section">
            <SectionHeader index="04" icon="draw" title="BRAND &amp; SIGNATURE" desc="标志性表达、禁用模式与输出结构">
              {!editingSig ? (
                <button className="ea-add-btn" onClick={() => setEditingSig(true)}>✎ EDIT</button>
              ) : (
                <div className="ea-sig-actions">
                  <button className="ea-add-btn cancel" onClick={() => { setEditingSig(false); setSignatures(expert.signature_phrases); setAntiPatterns(expert.anti_patterns); }}>CANCEL</button>
                  <button className="ea-run-btn small" onClick={saveSignature} disabled={saving}>
                    {saving ? '...' : 'SAVE'}
                  </button>
                  {saveMsg && <span className="ea-save-msg">{saveMsg}</span>}
                </div>
              )}
            </SectionHeader>

            <div className="ea-grid-2">
              {/* Signature phrases */}
              <div>
                <span className="ea-field-label">SIGNATURE PHRASES</span>
                <div className="ea-sig-list">
                  {signatures.map((p, i) => (
                    <div key={i} className="ea-sig-item">
                      <span className="ea-sig-quote">"</span>
                      <span className="ea-sig-text">{p}</span>
                      {editingSig && (
                        <button className="ea-sig-del" onClick={() => setSignatures(prev => prev.filter((_, j) => j !== i))}>×</button>
                      )}
                    </div>
                  ))}
                  {editingSig && (
                    <div className="ea-sig-add-row">
                      <input
                        className="ea-input"
                        placeholder="新增标志性表达..."
                        value={newSig}
                        onChange={e => setNewSig(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && newSig.trim()) { setSignatures(prev => [...prev, newSig.trim()]); setNewSig(''); }}}
                      />
                      <button className="ea-secondary-btn" onClick={() => { if (newSig.trim()) { setSignatures(prev => [...prev, newSig.trim()]); setNewSig(''); }}}>+ ADD</button>
                    </div>
                  )}
                </div>
              </div>

              {/* Anti-patterns */}
              <div>
                <span className="ea-field-label">ANTI-PATTERNS (FORBIDDEN)</span>
                <div className="ea-anti-list">
                  {antiPatterns.map((p, i) => (
                    <div key={i} className="ea-anti-item">
                      <span className="ea-anti-icon">⊗</span>
                      <span className="ea-anti-text">{p}</span>
                      {editingSig && (
                        <button className="ea-sig-del" onClick={() => setAntiPatterns(prev => prev.filter((_, j) => j !== i))}>×</button>
                      )}
                    </div>
                  ))}
                  {editingSig && (
                    <div className="ea-sig-add-row">
                      <input
                        className="ea-input"
                        placeholder="新增禁止模式..."
                        value={newAnti}
                        onChange={e => setNewAnti(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && newAnti.trim()) { setAntiPatterns(prev => [...prev, newAnti.trim()]); setNewAnti(''); }}}
                      />
                      <button className="ea-secondary-btn" onClick={() => { if (newAnti.trim()) { setAntiPatterns(prev => [...prev, newAnti.trim()]); setNewAnti(''); }}}>+ ADD</button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Output schema */}
            <div className="ea-card ea-mt">
              <span className="ea-field-label">OUTPUT SCHEMA</span>
              <div className="ea-output-schema">
                <span className="ea-schema-format">{expert.output_schema.format}</span>
                <div className="ea-schema-sections">
                  {(Array.isArray(expert.output_schema.sections) ? expert.output_schema.sections : []).map((s, i) => (
                    <span key={i} className="ea-schema-section">{s}</span>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* ═══ CALIBRATE ══════════════════════════════════════════════════ */}
          <section id="calibrate" ref={el => { sectionRefs.current['calibrate'] = el; }} className="ea-section">
            <SectionHeader index="05" icon="science" title="CALIBRATE &amp; TEST" desc="用真实输入试跑专家、打分反馈并触发校准" />

            <div className="ea-grid-2">
              {/* Test panel */}
              <div>
                <div className="ea-task-type-row ea-mb">
                  {(['analysis', 'evaluation', 'generation'] as const).map(t => (
                    <button
                      key={t}
                      className={`ea-type-btn ${testType === t ? 'active' : ''}`}
                      onClick={() => setTestType(t)}
                    >
                      {t.toUpperCase()}
                    </button>
                  ))}
                </div>
                <span className="ea-field-label">TEST INPUT</span>
                <textarea
                  className="ea-textarea ea-mb"
                  rows={6}
                  placeholder="输入需要用该专家分析/评估/生成的内容..."
                  value={testInput}
                  onChange={e => setTestInput(e.target.value)}
                />
                <button
                  className={`ea-run-btn ${isRunning ? 'running' : ''}`}
                  onClick={runTest}
                  disabled={isRunning || !testInput.trim()}
                >
                  {isRunning ? '◌ RUNNING...' : '▶ INVOKE EXPERT'}
                </button>
              </div>

              {/* Performance panel — 指标已在页首 KPI 条呈现，这里只放反馈与校准 */}
              <div>
                {/* Feedback form */}
                <span className="ea-field-label">SUBMIT FEEDBACK</span>
                <div className="ea-note ea-mb-sm">总体评分</div>
                <div className="ea-score-row ea-mb-sm">
                  {[1, 2, 3, 4, 5].map(n => (
                    <button
                      key={n}
                      className={`ea-score-btn ${fbScore === n ? 'active' : ''}`}
                      onClick={() => setFbScore(n)}
                    >{n}</button>
                  ))}
                </div>

                {/* Phase 6: 按 rubric 维度打分（仅当专家配置了 rubrics 时显示） */}
                {expert.output_schema.rubrics && expert.output_schema.rubrics.length > 0 && (
                  <div className="ea-panel ea-mb">
                    <div className="ea-panel-title">按维度打分</div>
                    {expert.output_schema.rubrics.map((rubric, i) => (
                      <div key={i} className="ea-rubric-row">
                        <span className="ea-rubric-name">{rubric.dimension}</span>
                        <div className="ea-rubric-btns">
                          {[1, 2, 3, 4, 5].map(n => (
                            <button
                              key={n}
                              className={`ea-score-btn sm ${fbRubricScores[rubric.dimension] === n ? 'active' : ''}`}
                              onClick={() => setFbRubricScores(s => ({ ...s, [rubric.dimension]: n }))}
                            >{n}</button>
                          ))}
                          {fbRubricScores[rubric.dimension] && (
                            <button
                              className="ea-score-clear"
                              onClick={() => setFbRubricScores(s => {
                                const next = { ...s };
                                delete next[rubric.dimension];
                                return next;
                              })}
                              title="清除"
                            >×</button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <textarea
                  className="ea-textarea ea-mb-sm"
                  rows={2}
                  placeholder="反馈备注（可选）..."
                  value={fbNotes}
                  onChange={e => setFbNotes(e.target.value)}
                />
                <div className="ea-btn-row">
                  <button className="ea-secondary-btn" onClick={submitFeedback}>
                    {fbSent ? '✓ RECEIVED' : 'SUBMIT FEEDBACK'}
                  </button>
                  <button
                    className="ea-secondary-btn gold"
                    onClick={runCalibration}
                    disabled={calibrating}
                  >
                    {calibrating ? '◌ CALIBRATING...' : '⚖ RUN CALIBRATION'}
                  </button>
                </div>

                {/* Phase 6: 校准结果展示 */}
                {calibrationResult && (
                  <div className="ea-panel warn ea-mt">
                    <div className="ea-panel-title">校准结果 · {calibrationResult.status}</div>
                    {calibrationResult.dimensionAverages && Object.keys(calibrationResult.dimensionAverages).length > 0 && (
                      <div className="ea-panel-body">
                        <div className="ea-field-label">维度平均分</div>
                        {Object.entries(calibrationResult.dimensionAverages as Record<string, { avg: number; count: number }>).map(([dim, v]) => (
                          <div key={dim} className="ea-dim-row">
                            <span className="ea-dim-name">{dim}</span>
                            <span className={`ea-dim-val ${v.avg < 3 ? 'bad' : v.avg >= 4 ? 'good' : 'warn'}`}>
                              {v.avg.toFixed(2)}
                            </span>
                            <span className="ea-dim-n">n={v.count}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {Array.isArray(calibrationResult.suggestions) && calibrationResult.suggestions.length > 0 && (
                      <div className="ea-panel-body">
                        <div className="ea-field-label">建议</div>
                        <ul className="ea-list">
                          {calibrationResult.suggestions.map((s: string, i: number) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Test result */}
            {testResult && (
              <div className="ea-test-result">
                <div className="ea-test-result-header">
                  <span className="material-symbols-outlined">output</span>
                  <span>EXPERT OUTPUT</span>
                  {testResult.metadata && (
                    <span className="ea-result-meta">
                      confidence: {(testResult.metadata.confidence * 100).toFixed(0)}% ·
                      EMM: {testResult.metadata.emm_gates_passed?.join(', ') || '—'}
                      {testResult.metadata.agentic_research_performed && (
                        <span className="ea-flag" title="该专家 agenticProtocol.requiresResearch=true，已执行主题感知知识检索">
                          <span className="material-symbols-outlined">travel_explore</span>
                          AGENTIC
                        </span>
                      )}
                    </span>
                  )}
                </div>
                {testResult.error ? (
                  <p className="ea-result-error">{testResult.error}</p>
                ) : (
                  <>
                    {/* Phase 1: Rubric scores 雷达/柱状 */}
                    {Array.isArray(testResult.metadata?.rubric_scores) && testResult.metadata.rubric_scores.length > 0 && (
                      <div className="ea-result-panel">
                        <div className="ea-panel-title">RUBRIC SCORES</div>
                        <div className="ea-score-cards">
                          {testResult.metadata.rubric_scores.map((rs: any, i: number) => (
                            <div key={i} className="ea-score-card">
                              <div className="ea-score-card-head">
                                <span className="ea-score-card-dim">{rs.dimension}</span>
                                <span className="ea-score-num">{rs.score}<span className="ea-score-max">/5</span></span>
                              </div>
                              <div className={`ea-meter ${rs.score >= 4 ? 'good' : rs.score >= 3 ? 'warn' : 'bad'}`}>
                                <i style={{ width: `${Math.max(0, Math.min(100, rs.score * 20))}%` }} />
                              </div>
                              {rs.rationale && <p className="ea-score-card-note">{rs.rationale}</p>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Phase 5: Model applications 推理链追溯 */}
                    {Array.isArray(testResult.metadata?.model_applications) && testResult.metadata.model_applications.length > 0 && (
                      <div className="ea-result-panel">
                        <div className="ea-panel-title">心智模型应用 ({testResult.metadata.model_applications.length})</div>
                        <div className="ea-stack sm">
                          {testResult.metadata.model_applications.map((ma: any, i: number) => (
                            <div key={i} className="ea-entry">
                              <div className="ea-entry-title sm">{ma.modelName}</div>
                              {ma.application && <div className="ea-kv sm"><b>应用</b>{ma.application}</div>}
                              {ma.conclusion && <div className="ea-kv sm resolved"><b>结论</b>{ma.conclusion}</div>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="ea-result-sections">
                      {testResult.output?.sections?.map((s: any, i: number) => (
                        <div key={i} className="ea-result-section">
                          <div className="ea-result-section-title">{s.title}</div>
                          <p className="ea-result-section-body">{s.content}</p>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
            {/* AI Research Enhance */}
            <div className="ea-mt ea-divider">
              <span className="ea-field-label">AI RESEARCH ENHANCE (6 Agent)</span>
              <p className="ea-note ea-mb">
                6 维并行调研 + 三重验证，增强专家认知框架（心智模型、决策启发式、表达 DNA、矛盾管理）
              </p>
              <div className="ea-task-type-row ea-mb">
                {(['quick', 'standard', 'deep'] as const).map(d => (
                  <button
                    key={d}
                    className={`ea-type-btn ${aiResearchDepth === d ? 'active' : ''}`}
                    onClick={() => setAiResearchDepth(d)}
                  >
                    {d.toUpperCase()}
                  </button>
                ))}
              </div>
              <button
                className={`ea-run-btn ${aiResearching ? 'running' : ''}`}
                onClick={runAiResearch}
                disabled={aiResearching}
              >
                {aiResearching ? '◌ RESEARCHING...' : '⚡ AI RESEARCH ENHANCE'}
              </button>

              {aiResearchResult && (
                <div className="ea-test-result ea-mt">
                  <div className="ea-test-result-header">
                    <span className="material-symbols-outlined">neurology</span>
                    <span>RESEARCH RESULT</span>
                  </div>
                  {aiResearchResult.ok === false ? (
                    <p className="ea-result-error">{aiResearchResult.error}</p>
                  ) : (
                    <div className="ea-result-sections">
                      {aiResearchResult.phase2_synthesis?.mentalModels?.map((m: any, i: number) => (
                        <div key={i} className="ea-result-section">
                          <div className="ea-result-section-title">Mental Model: {m.name}</div>
                          <p className="ea-result-section-body">{m.summary}</p>
                          <p className="ea-note">Evidence: {m.evidence?.join(' | ')}</p>
                        </div>
                      ))}
                      {aiResearchResult.phase2_synthesis?.heuristics?.map((h: any, i: number) => (
                        <div key={`h-${i}`} className="ea-result-section">
                          <div className="ea-result-section-title">Heuristic: {h.trigger}</div>
                          <p className="ea-result-section-body">{h.rule}</p>
                        </div>
                      ))}
                      {aiResearchResult.phase2_synthesis?.contradictions?.map((c: any, i: number) => (
                        <div key={`c-${i}`} className="ea-result-section">
                          <div className="ea-result-section-title">Contradiction: {c.tension}</div>
                          <p className="ea-result-section-body">{c.resolution}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* ═══ HISTORY ═════════════════════════════════════════════════════ */}
          <section id="history" ref={el => { sectionRefs.current['history'] = el; }} className="ea-section">
            <SectionHeader index="06" icon="history" title="INVOCATION & FEEDBACK HISTORY" desc="最近的调用与反馈记录">
              <button className="ea-add-btn" onClick={loadHistory}>
                {historyLoading ? '◌ LOADING...' : (<><span className="material-symbols-outlined">refresh</span>LOAD HISTORY</>)}
              </button>
            </SectionHeader>

            {historyTotal.invocations === 0 && historyTotal.feedback === 0 && !historyLoading && invocationHistory.length === 0 && (
              <p className="ea-note">点击 LOAD HISTORY 加载调用和反馈记录</p>
            )}

            {/* Invocation History */}
            {invocationHistory.length > 0 && (
              <div className="ea-mb">
                <span className="ea-field-label">INVOCATIONS ({historyTotal.invocations} total)</span>
                <div className="ea-hist-list">
                  {invocationHistory.map((inv: any) => {
                    const isExpanded = expandedInvokeId === inv.invoke_id;
                    return (
                      <div key={inv.invoke_id} className="ea-hist-item">
                        <button
                          type="button"
                          className={`ea-hist-head${isExpanded ? ' open' : ''}`}
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedInvokeId(isExpanded ? null : inv.invoke_id)}
                        >
                          <span className={`ea-hist-type ${inv.task_type === 'evaluation' ? 'evaluation' : inv.task_type === 'analysis' ? 'analysis' : 'generation'}`}>
                            {inv.task_type?.toUpperCase()}
                          </span>
                          <span className="ea-hist-summary">
                            {inv.input_summary?.substring(0, 80) || '(no summary)'}
                          </span>
                          <span className="ea-hist-num">
                            {inv.confidence ? `${(inv.confidence * 100).toFixed(0)}%` : '—'}
                          </span>
                          <span className="ea-hist-date">
                            {inv.created_at ? new Date(inv.created_at).toLocaleString() : ''}
                          </span>
                          <span className="material-symbols-outlined ea-hist-caret">
                            {isExpanded ? 'expand_less' : 'expand_more'}
                          </span>
                        </button>
                        {isExpanded && inv.output_sections && (
                          <div className="ea-hist-body">
                            {(Array.isArray(inv.output_sections) ? inv.output_sections : []).map((s: any, i: number) => (
                              <div key={i} className="ea-entry">
                                <div className="ea-entry-title sm">{s.title}</div>
                                <div className="ea-hist-text">{s.content}</div>
                              </div>
                            ))}
                            <div className="ea-fb-id">invoke_id: {inv.invoke_id}</div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Feedback History */}
            {feedbackHistory.length > 0 && (
              <div>
                <span className="ea-field-label">FEEDBACK ({historyTotal.feedback} total)</span>
                <div className="ea-hist-list">
                  {feedbackHistory.map((fb: any) => {
                    const tone = fb.human_score == null ? 'none' : fb.human_score >= 4 ? 'good' : fb.human_score >= 3 ? 'warn' : 'bad';
                    return (
                      <div key={fb.feedback_id} className={`ea-fb-item ${tone}`}>
                        <div className="ea-fb-head">
                          <span className="ea-fb-score">{fb.human_score ?? '—'}<span className="ea-score-max">/5</span></span>
                          <span className="ea-fb-notes">{fb.human_notes || '(no notes)'}</span>
                          <span className="ea-hist-date">{fb.created_at ? new Date(fb.created_at).toLocaleString() : ''}</span>
                        </div>
                        {fb.rubric_scores && Object.keys(fb.rubric_scores).length > 0 && (
                          <div className="ea-tag-row ea-mt-xs">
                            {Object.entries(fb.rubric_scores as Record<string, number>).map(([dim, score]) => (
                              <span key={dim} className={`ea-tag ${score >= 4 ? 'positive' : score >= 3 ? 'warn' : 'negative'}`}>
                                {dim}: {score}
                              </span>
                            ))}
                          </div>
                        )}
                        {fb.invoke_id && <div className="ea-fb-id">invoke: {fb.invoke_id}</div>}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* ═══ MATERIALS ══════════════════════════════════════════════════ */}
          <section id="materials" ref={el => { sectionRefs.current['materials'] = el; }} className="ea-section">
            <SectionHeader index="07" icon="library_books" title="KNOWLEDGE MATERIALS" desc="喂给专家的语料：上传文档（同步入知识库）、粘贴文本与关联会议纪要">
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="ea-run-btn"
                  style={{ padding: '6px 14px', fontSize: 11 }}
                  onClick={() => setProfileModalOpen(true)}
                  title="结合会议纪要清单 + 已上传知识材料 + 知识库文档，重新生成并逐项对比更新该专家画像"
                >
                  ↻ 更新专家画像
                </button>
                <button
                  className="ea-add-btn"
                  onClick={() => {
                    setMatErr(null);
                    setShowAddMaterial(v => !v);
                  }}
                >
                  {showAddMaterial ? '× CANCEL' : '+ ADD SOURCE'}
                </button>
              </div>
            </SectionHeader>

            {/* 关联原料概览：会议纪要清单 + 知识材料 + 知识库文档 */}
            <div
              className="ea-mb-sm"
              style={{
                padding: '10px 14px',
                background: 'var(--ea-surface-cont)',
                border: '1px solid var(--ea-outline-ghost)',
                fontSize: 12,
                color: 'var(--ea-text-mid)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span>
                  专家知识材料 <strong>{knowledge.length}</strong> 份
                </span>
                <span>·</span>
                <button
                  type="button"
                  onClick={() => setShowLinkedMeetings(v => !v)}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'var(--ea-gold-dark)',
                    fontSize: 12,
                    fontWeight: 600,
                    textDecoration: 'underline',
                  }}
                >
                  关联会议纪要 {linkedSources?.meetings.length ?? 0} 场 {showLinkedMeetings ? '▴' : '▾'}
                </button>
                <span>·</span>
                <span>
                  工作区知识库可选文档 <strong>{linkedSources?.workspaceDocs.length ?? 0}</strong> 份
                </span>
                {linkedSources?.linkedPersonId && (
                  <>
                    <span>·</span>
                    <Link
                      to={`/meeting/people/${encodeURIComponent(linkedSources.linkedPersonId)}`}
                      style={{ color: 'var(--ea-gold-dark)', fontWeight: 600, textDecoration: 'underline' }}
                    >
                      查看关联人物档案 ↗
                    </Link>
                  </>
                )}
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--ea-text-muted)' }}>
                  点「↻ 更新专家画像」可勾选会议纪要清单与文档，并逐项对比保留旧版/采用新版
                </span>
              </div>
              {showLinkedMeetings && (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--ea-outline-ghost)' }}>
                  {!linkedSources || linkedSources.meetings.length === 0 ? (
                    <div style={{ fontSize: 11, color: 'var(--ea-text-muted)' }}>
                      暂未匹配到关联会议纪要（将仅使用知识材料与知识库文档更新画像）
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
                      {linkedSources.meetings.map(m => (
                        <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11 }}>
                          <span style={{ color: 'var(--ea-text)' }}>• {m.title}</span>
                          <span style={{ color: 'var(--ea-text-muted)', whiteSpace: 'nowrap' }}>
                            {m.date ? m.date.slice(0, 10) : ''}
                            {m.hasAnalysis ? ' · 有纪要' : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {matSuccessMsg && (
              <div
                className="ea-mb-sm"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 14px',
                  background: '#eef7f1',
                  border: '1px solid #b7dfc4',
                  color: '#1e5b35',
                  fontSize: 12,
                }}
              >
                <span>{matSuccessMsg}</span>
                <button
                  type="button"
                  className="ea-run-btn"
                  style={{ padding: '4px 12px', fontSize: 11 }}
                  onClick={() => {
                    setMatSuccessMsg(null);
                    setProfileModalOpen(true);
                  }}
                >
                  立即更新专家画像 →
                </button>
              </div>
            )}

            {showAddMaterial && (
              <div className="ea-add-form ea-mb">
                <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                  <button
                    type="button"
                    className={matInputMode === 'file' ? 'ea-run-btn' : 'ea-add-btn'}
                    style={{ padding: '5px 12px', fontSize: 11 }}
                    onClick={() => {
                      setMatInputMode('file');
                      setMatErr(null);
                    }}
                  >
                    上传文件（PDF / DOCX / PPTX / MD / TXT）
                  </button>
                  <button
                    type="button"
                    className={matInputMode === 'text' ? 'ea-run-btn' : 'ea-add-btn'}
                    style={{ padding: '5px 12px', fontSize: 11 }}
                    onClick={() => {
                      setMatInputMode('text');
                      setMatErr(null);
                    }}
                  >
                    粘贴文本
                  </button>
                </div>

                <div className="ea-grid-2 ea-mb-sm">
                  <div>
                    <span className="ea-field-label">SOURCE TYPE</span>
                    <select className="ea-select" value={matType} onChange={e => setMatType(e.target.value)}>
                      <option value="publication">文章/论文</option>
                      <option value="interview">访谈记录</option>
                      <option value="meeting_minutes">会议纪要</option>
                      <option value="conference">演讲/会议</option>
                      <option value="link">网页链接</option>
                    </select>
                  </div>
                  <div>
                    <span className="ea-field-label">TITLE</span>
                    <input
                      className="ea-input"
                      placeholder={matInputMode === 'file' ? '留空则默认使用文件名...' : '材料标题...'}
                      value={matTitle}
                      onChange={e => setMatTitle(e.target.value)}
                    />
                  </div>
                </div>

                {matInputMode === 'file' ? (
                  <div className="ea-mb-sm">
                    <span className="ea-field-label">FILE (PDF / DOCX / PPTX / MD / TXT / CSV / JSON)</span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.pptx,.md,.markdown,.txt,.csv,.json"
                      className="ea-input"
                      onChange={e => {
                        const file = e.target.files?.[0] ?? null;
                        setMatFile(file);
                        setMatErr(null);
                        if (file && !matTitle.trim()) {
                          setMatTitle(file.name.replace(/\.[^.]+$/, ''));
                        }
                      }}
                    />
                    {matFile && (
                      <div style={{ marginTop: 4, fontSize: 11, color: 'var(--ea-text-muted)' }}>
                        已选择：{matFile.name}（{(matFile.size / 1024).toFixed(1)} KB）
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <span className="ea-field-label">CONTENT</span>
                    <textarea
                      className="ea-textarea ea-mb-sm"
                      rows={5}
                      placeholder="粘贴原文内容（LLM 将自动提取摘要和关键洞察）..."
                      value={matContent}
                      onChange={e => setMatContent(e.target.value)}
                    />
                  </>
                )}

                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12,
                    color: 'var(--ea-text)',
                    marginBottom: 12,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={matSyncToKb}
                    onChange={e => setMatSyncToKb(e.target.checked)}
                  />
                  <span>同步保存到工作区知识库（assets），供后续检索与专家画像复用</span>
                </label>

                {matErr && (
                  <div style={{ marginBottom: 10, fontSize: 12, color: 'var(--ea-error)' }}>
                    {matErr}
                  </div>
                )}

                <div>
                  <button
                    className="ea-run-btn"
                    onClick={addMaterial}
                    disabled={
                      matSaving ||
                      (matInputMode === 'file' ? !matFile : !matTitle.trim() || !matContent.trim())
                    }
                  >
                    {matSaving ? '◌ PROCESSING...' : matInputMode === 'file' ? '↑ UPLOAD & SYNC' : '↑ SAVE & EXTRACT'}
                  </button>
                </div>
              </div>
            )}

            {knowledge.length === 0 ? (
              <div className="ea-no-data">暂无知识材料 — 上传文档或添加访谈记录、文章、会议纪要来增强该专家的判断依据</div>
            ) : (
              <div className="ea-material-list">
                {knowledge.map(k => (
                  <div key={k.id} className="ea-material-item">
                    <div className="ea-mat-type-badge">{k.source_type.replace('_', ' ')}</div>
                    <div className="ea-mat-body">
                      <div className="ea-mat-title" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>{k.title}</span>
                        {k.metadata?.asset_id && (
                          <Link
                            to={`/assets/${k.metadata.asset_id}`}
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              padding: '1px 7px',
                              borderRadius: 999,
                              background: '#eef7f1',
                              border: '1px solid #b7dfc4',
                              color: '#1e5b35',
                              textDecoration: 'none',
                            }}
                          >
                            已入知识库 ↗
                          </Link>
                        )}
                        {k.metadata?.filename && (
                          <span style={{ fontSize: 10, color: 'var(--ea-text-muted)', fontWeight: 400 }}>
                            {k.metadata.filename}
                          </span>
                        )}
                      </div>
                      {k.summary && <p className="ea-mat-summary">{k.summary}</p>}
                    </div>
                    <div className="ea-mat-meta">
                      <span className="ea-mat-date">{new Date(k.created_at).toLocaleDateString('zh-CN')}</span>
                      <button className="ea-mat-delete" onClick={() => deleteMaterial(k.id)}>DELETE</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

        </main>
      </div>

      {/* ── Bottom action bar ─────────────────────────────────────────────── */}
      <footer className="ea-actionbar">
        <button className="ea-back-btn" onClick={() => navigate('/expert-library')}>
          ← EXPERT PROFILES
        </button>
        <div className="ea-action-right">
          <button className="ea-secondary-btn" onClick={() => setProfileModalOpen(true)}>
            ↻ UPDATE PROFILE
          </button>
          <button className="ea-secondary-btn" onClick={exportJSON}>
            ↓ EXPORT JSON
          </button>
          <button
            className="ea-run-btn"
            onClick={() => scrollTo('calibrate')}
          >
            ▶ OPEN CALIBRATE
          </button>
        </div>
      </footer>

      {profileModalOpen && expertId && expert && (
        <PersonLLMProfileModal
          expertId={expertId}
          personName={expert.name}
          selectSourcesFirst
          onExported={() => {
            void reloadExpert();
          }}
          onClose={() => setProfileModalOpen(false)}
        />
      )}
    </div>
  );
}
