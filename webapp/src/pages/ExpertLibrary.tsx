// 专家档案列表；其余子页面通过二级导航进入

import { useState, useMemo, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getExpertFeedbackStats,
  getExpertWorkload,
  getExpertReviewHistory,
  type ExpertReviewHistory,
} from '../services/expertService';
import { expertLibraryApi } from '../api/client';
import { useExperts } from '../hooks/useExpertApi';
import type { Expert } from '../types';
import { EXPERT_DOMAINS as DOMAINS } from '../config/expertDomains';
import { DomainCascadeSelect, selectionToCode } from '../components/DomainCascadeSelect';
import type { TaxonomySelection } from '../types/taxonomy';
import { Check, Search, SlidersHorizontal, X } from 'lucide-react';
import './ExpertLibrary.css';

export function ExpertLibrary() {
  const navigate = useNavigate();
  const { experts, isLoading: expertsLoading, refresh: refreshExperts } = useExperts();
  const profileRef = useRef<HTMLDialogElement>(null);
  const [selectedDomain, setSelectedDomain] = useState<string>('all');
  // 二级子领域（可选）：当 taxonomy.l2 设置时，精确匹配 domainCode；当仅 l1 设置时，同步 selectedDomain 按钮状态
  const [selectedTaxonomy, setSelectedTaxonomy] = useState<TaxonomySelection>({ l1: null, l2: null });
  const [selectedExpert, setSelectedExpert] = useState<Expert | null>(null);
  const [selectedExpertIds, setSelectedExpertIds] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [selectedExpertStats, setSelectedExpertStats] = useState<{
    totalReviews: number;
    acceptedCount: number;
    rejectedCount: number;
    ignoredCount: number;
    acceptanceRate: number;
  } | null>(null);
  const [selectedExpertWorkload, setSelectedExpertWorkload] = useState<{
    pendingReviews: number;
    availability: 'available' | 'busy' | 'unavailable';
  } | null>(null);
  const [selectedExpertHistory, setSelectedExpertHistory] = useState<ExpertReviewHistory[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const loading = expertsLoading;
  const [syncingBuiltins, setSyncingBuiltins] = useState(false);
  const [syncBuiltinMessage, setSyncBuiltinMessage] = useState<string | null>(null);
  const [syncProgress, setSyncProgress] = useState<{
    current: number;
    total: number;
    currentName: string | null;
  } | null>(null);
  const [duplicateModal, setDuplicateModal] = useState<{
    expert_id: string;
    name: string;
  } | null>(null);
  const duplicateWaitRef = useRef<((choice: 'skip' | 'overwrite') => void) | null>(null);
  const duplicatePolicyForRestRef = useRef<'skip' | 'overwrite' | null>(null);
  // CDT (认知数字孪生) 扩展档案 — 从新 expert-library API 加载
  const [cdtProfile, setCdtProfile] = useState<any>(null);

  const loadExpertStats = (expert: Expert) => {
    const stats = getExpertFeedbackStats(expert.id);
    setSelectedExpertStats(stats);
    const workload = getExpertWorkload(expert.id);
    setSelectedExpertWorkload({
      pendingReviews: workload.pendingReviews,
      availability: workload.availability,
    });
    const history = getExpertReviewHistory(expert.id, { limit: 5 });
    setSelectedExpertHistory(history);
    // 尝试加载 CDT 档案（新专家库 API）
    setCdtProfile(null);
    fetch(`/api/v1/expert-library/experts/${expert.id}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => setCdtProfile(data))
      .catch(() => setCdtProfile(null));
  };

  useEffect(() => {
    if (selectedExpert) profileRef.current?.showModal();
  }, [selectedExpert]);

  const filteredExperts = useMemo(() => {
    let result = experts;
    const taxCode = selectionToCode(selectedTaxonomy) || (selectedDomain === 'all' ? null : selectedDomain);
    if (taxCode) {
      // 二级 code 精确匹配；一级 code 作前缀匹配
      result = result.filter((e) => {
        if (!e.domainCode) return false;
        if (/^E\d{2}$/.test(taxCode)) {
          return e.domainCode === taxCode || e.domainCode.startsWith(`${taxCode}.`);
        }
        return e.domainCode === taxCode;
      });
    }
    if (searchQuery.trim()) {
      const query = searchQuery.trim().toLowerCase();
      result = result.filter(
        (e) =>
          e.name.toLowerCase().includes(query) ||
          e.profile.title.toLowerCase().includes(query) ||
          e.domainName.toLowerCase().includes(query) ||
          e.philosophy.core.some((p) => p.toLowerCase().includes(query))
      );
    }
    return result;
  }, [experts, selectedDomain, selectedTaxonomy, searchQuery]);

  const stats = {
    total: experts.length,
    senior: experts.filter((e) => e.level === 'senior').length,
    domain: experts.filter((e) => e.level === 'domain').length,
    coverage: new Set(experts.map(e => e.domainCode?.split('.')[0]).filter(code => code && code !== 'S')).size,
  };

  const getExpertLevelLabel = (level: string) => {
    return level === 'senior' ? '特级专家' : '领域专家';
  };

  const getAngleLabel = (angle: string) => {
    const labels: Record<string, string> = {
      challenger: '挑战者',
      expander: '拓展者',
      synthesizer: '整合者',
    };
    return labels[angle] || angle;
  };

  const refreshExpertsList = async () => {
    await refreshExperts();
  };

  const resolveDuplicateChoice = (choice: 'skip' | 'overwrite', applyToRest?: boolean) => {
    if (applyToRest) duplicatePolicyForRestRef.current = choice;
    duplicateWaitRef.current?.(choice);
    duplicateWaitRef.current = null;
    setDuplicateModal(null);
  };

  const askDuplicateChoice = (expert_id: string, name: string): Promise<'skip' | 'overwrite'> => {
    const preset = duplicatePolicyForRestRef.current;
    if (preset) return Promise.resolve(preset);
    return new Promise((resolve) => {
      duplicateWaitRef.current = resolve;
      setDuplicateModal({ expert_id, name });
    });
  };

  const handleSyncBuiltinExperts = async () => {
    setSyncingBuiltins(true);
    setSyncBuiltinMessage(null);
    setSyncProgress(null);
    duplicatePolicyForRestRef.current = null;
    let inserted = 0;
    let skipped = 0;
    let overwritten = 0;
    let errorCount = 0;
    try {
      const manifest = await expertLibraryApi.getSyncBuiltinsManifest();
      const { experts, total } = manifest;
      if (!experts?.length) {
        setSyncBuiltinMessage('内置专家清单为空');
        return;
      }

      for (let i = 0; i < experts.length; i++) {
        const { expert_id, name } = experts[i];
        setSyncProgress({ current: i + 1, total, currentName: name });

        try {
          let res = await expertLibraryApi.syncBuiltinExpertItem({ expert_id });
          while (res.status === 'duplicate_pending') {
            const choice = await askDuplicateChoice(expert_id, name);
            res = await expertLibraryApi.syncBuiltinExpertItem({
              expert_id,
              duplicate_resolution: choice,
            });
          }

          if (res.status === 'inserted') inserted++;
          else if (res.status === 'skipped') skipped++;
          else if (res.status === 'overwritten') overwritten++;
        } catch {
          errorCount++;
        }
      }

      setSyncProgress({ current: total, total, currentName: null });
      await refreshExpertsList();
      setSyncBuiltinMessage(
        `同步完成：新增 ${inserted}，跳过 ${skipped}，覆盖 ${overwritten}${
          errorCount ? `，失败 ${errorCount}` : ''
        }`
      );
    } catch (e: unknown) {
      const err = e as { response?: { data?: { error?: string } }; message?: string };
      const msg =
        err?.response?.data?.error ||
        err?.message ||
        '同步失败，请检查网络与 API Key';
      setSyncBuiltinMessage(`错误：${msg}`);
    } finally {
      duplicateWaitRef.current = null;
      setSyncingBuiltins(false);
      setSyncProgress(null);
      duplicatePolicyForRestRef.current = null;
      setDuplicateModal(null);
    }
  };

  // 切换专家选择
  const toggleExpertSelection = (expertId: string) => {
    setSelectedExpertIds(prev => {
      const newSet = new Set(prev);
      if (newSet.has(expertId)) {
        newSet.delete(expertId);
      } else {
        newSet.add(expertId);
      }
      return newSet;
    });
  };

  const allSelected = filteredExperts.length > 0 && filteredExperts.every(e => selectedExpertIds.has(e.id));
  const clearFilters = () => {
    setSelectedDomain('all');
    setSelectedTaxonomy({ l1: null, l2: null });
    setSearchQuery('');
  };

  // 全选/取消全选
  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedExpertIds(new Set());
    } else {
      setSelectedExpertIds(new Set(filteredExperts.map(e => e.id)));
    }
  };

  // 清空选择
  const clearSelection = () => {
    setSelectedExpertIds(new Set());
  };

  if (loading) return <div className="directory-empty" role="status">正在加载专家库…</div>;

  return (
    <section className="expert-library-page" aria-labelledby="directory-title">
      <header className="directory-header">
        <div>
          <h1 id="directory-title">专家库</h1>
          <p>共 {stats.total} 位专家 · 特级 {stats.senior} · 领域专家 {stats.domain} · 覆盖 {stats.coverage} 个领域</p>
        </div>
        <div className="directory-actions">
          <button type="button" className="directory-button" aria-pressed={selectMode}
            onClick={() => {
              setSelectMode(!selectMode);
              if (selectMode) clearSelection();
            }}>
            {selectMode ? '退出选择' : '批量选择'}
          </button>
          <button className="directory-button" onClick={handleSyncBuiltinExperts} disabled={syncingBuiltins}
            title="同步内置档案。如有同名专家，可选择跳过或覆盖">
            {syncingBuiltins ? '同步中…' : '同步内置专家'}
          </button>
        </div>
      </header>
      {syncProgress && syncingBuiltins && (
        <div className="directory-progress" role="status">
          <progress aria-label="同步进度" value={syncProgress.current} max={syncProgress.total || 1} />
          {syncProgress.current} / {syncProgress.total} {syncProgress.currentName}
        </div>
      )}
      {syncBuiltinMessage && !syncingBuiltins && (
        <p role="status" className="directory-progress">{syncBuiltinMessage}</p>
      )}

      {duplicateModal && (
        <div
          className="expert-library-sync-modal-backdrop"
          role="presentation"
          aria-label="同步冲突处理"
        >
          <div
            className="expert-library-sync-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="expert-sync-dup-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="expert-sync-dup-title">数据库已有同名内置专家</h3>
            <p className="expert-library-sync-modal-expert">
              <strong>{duplicateModal.name}</strong>
              <span className="expert-library-sync-modal-id">{duplicateModal.expert_id}</span>
            </p>
            <p className="expert-library-sync-modal-hint">
              跳过：保留当前数据库中的记录。覆盖：用代码中的内置档案替换该条（含 persona / 展示元数据等）。
            </p>
            <div className="expert-library-sync-modal-actions">
              <button type="button" className="btn-skip" onClick={() => resolveDuplicateChoice('skip')}>
                跳过本条
              </button>
              <button
                type="button"
                className="btn-overwrite"
                onClick={() => resolveDuplicateChoice('overwrite')}
              >
                用内置覆盖本条
              </button>
            </div>
            <div className="expert-library-sync-modal-actions-secondary">
              <button type="button" onClick={() => resolveDuplicateChoice('skip', true)}>
                以下重复全部跳过
              </button>
              <button type="button" onClick={() => resolveDuplicateChoice('overwrite', true)}>
                以下重复全部覆盖
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="directory-tools">
        <label className="directory-search">
          <Search size={16} aria-hidden />
          <input type="search" aria-label="搜索专家" placeholder="搜索姓名、职位或核心思想"
            value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
        </label>
        <DomainCascadeSelect value={selectedTaxonomy} compact className="directory-cascade"
          onChange={t => { setSelectedTaxonomy(t); setSelectedDomain('all'); }} />
        <span className="directory-count" role="status">{filteredExperts.length} 位专家</span>
      </div>
      <div className="directory-domains" role="group" aria-label="按领域筛选">
        <button aria-pressed={selectedDomain === 'all' && !selectedTaxonomy.l1} onClick={() => {
          setSelectedDomain('all'); setSelectedTaxonomy({ l1: null, l2: null });
        }}>全部</button>
        {DOMAINS.map(domain => (
          <button key={domain.code} aria-pressed={(selectedTaxonomy.l1 || selectedDomain) === domain.code}
            onClick={() => { setSelectedDomain(domain.code); setSelectedTaxonomy({ l1: null, l2: null }); }}>
            {domain.name}
          </button>
        ))}
      </div>
      {selectMode && (
        <div className="directory-selection">
          <button onClick={toggleSelectAll} disabled={!filteredExperts.length}>{allSelected ? '取消全选' : '全选'}</button>
          <button onClick={clearSelection} disabled={!selectedExpertIds.size}>清空</button>
          <span>已选择 {selectedExpertIds.size} 位专家</span>
        </div>
      )}
      {filteredExperts.length === 0 ? (
        <div className="directory-empty" role="status">
          {experts.length ? (
            <>
              未找到匹配的专家
              <button className="directory-button" aria-label="清空专家筛选" onClick={clearFilters}>清空筛选</button>
            </>
          ) : '暂无专家，可同步内置专家。'}
        </div>
      ) : (
        <div className="directory-grid">
          {filteredExperts.map(expert => {
            const checked = selectedExpertIds.has(expert.id);
            return (
              <article className="directory-card" key={expert.id}>
                <button className="directory-file" aria-pressed={selectMode ? checked : undefined}
                  aria-label={selectMode ? '选择' + expert.name : '查看' + expert.name + '的档案'}
                  onClick={() => {
                    if (selectMode) return toggleExpertSelection(expert.id);
                    setSelectedExpert(expert);
                    loadExpertStats(expert);
                  }}>
                  <span className="directory-identity">
                    <span className={'directory-monogram ' + expert.level}>{expert.name.charAt(0)}</span>
                    <span><strong>{expert.name}</strong><span>{expert.profile.title}</span></span>
                  </span>
                  <span className="directory-specialty">
                    {getExpertLevelLabel(expert.level)} · {expert.domainName}
                    {expert.angle && ' · ' + getAngleLabel(expert.angle)}
                  </span>
                  <span className="directory-bio">{expert.profile.personality}</span>
                  <span className="directory-ideas">{expert.philosophy.core.slice(0, 3).join(' · ')}</span>
                  <span className="directory-metrics">
                    评审 {expert.totalReviews} 次
                    <span>采纳率 {expert.totalReviews ? (expert.acceptanceRate * 100).toFixed(0) + '%' : '—'}</span>
                  </span>
                  {selectMode && <span className="directory-check">{checked && <Check size={16} />}</span>}
                </button>
                {!selectMode && (
                  <button className="directory-tune" title="调试专家" aria-label={'调试' + expert.name}
                    onClick={() => navigate('/expert-admin/' + expert.id)}>
                    <SlidersHorizontal size={16} />
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* 专家详情弹窗 */}
      {selectedExpert && (
        <dialog ref={profileRef} className="directory-dialog" aria-label={selectedExpert.name + '的档案'}
          onCancel={() => setSelectedExpert(null)} onClick={e => {
            if (e.target === e.currentTarget) setSelectedExpert(null);
          }}>
          <div className="expert-detail-modal">
            <div className="modal-header">
              <div className="header-avatar">
                {selectedExpert.name.charAt(0)}
              </div>
              <div className="header-info">
                <h2>{selectedExpert.name}</h2>
                <p>{selectedExpert.profile.title}</p>
                <div className="header-badges">
                  <span className={`level-badge ${selectedExpert.level}`}>
                    {getExpertLevelLabel(selectedExpert.level)}
                  </span>
                  {selectedExpert.angle && (
                    <span className="angle-badge">
                      {getAngleLabel(selectedExpert.angle)}
                    </span>
                  )}
                  <span className="domain-badge">
                    {selectedExpert.domainName}
                  </span>
                </div>
              </div>
              <button className="directory-button" aria-label="关闭" onClick={() => setSelectedExpert(null)}>
                <X size={16} />
              </button>
            </div>

            <div className="modal-body">
              <section className="detail-section">
                <h4>人设背景</h4>
                <p className="background-text">{selectedExpert.profile.background}</p>
                <p className="personality-text">
                  <strong>性格特点：</strong>
                  {selectedExpert.profile.personality}
                </p>
              </section>

              <section className="detail-section">
                <h4>核心思想</h4>
                <div className="philosophy-core">
                  {selectedExpert.philosophy.core.map((item, idx) => (
                    <span key={idx} className="core-tag">
                      {item}
                    </span>
                  ))}
                </div>
                {selectedExpert.philosophy.quotes.length > 0 && (
                  <blockquote className="expert-quote">
                    "{selectedExpert.philosophy.quotes[0]}"
                  </blockquote>
                )}
              </section>

              {selectedExpert.achievements.length > 0 && (
                <section className="detail-section">
                  <h4>成功实践</h4>
                  <div className="achievements-list">
                    {selectedExpert.achievements.map((achievement, idx) => (
                      <div key={idx} className="achievement-item">
                        <div className="achievement-title">{achievement.title}</div>
                        <div className="achievement-desc">{achievement.description}</div>
                        <div className="achievement-meta">
                          <span>{achievement.date}</span>
                          <span>•</span>
                          <span>{achievement.impact}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="detail-section">
                <h4>评审维度</h4>
                <div className="review-dimensions">
                  {selectedExpert.reviewDimensions.map((dim, idx) => (
                    <span key={idx} className="dimension-tag">
                      {dim}
                    </span>
                  ))}
                </div>
              </section>

              {/* CDT 扩展档案 — 仅对已建模专家显示 */}
              {cdtProfile && (
                <>
                  {cdtProfile.persona?.cognition && (
                    <section className="detail-section cdt-section">
                      <h4>认知模型</h4>
                      <div className="cdt-grid">
                        {cdtProfile.persona.cognition.mentalModel && (
                          <div className="cdt-item">
                            <span className="cdt-label">思维框架</span>
                            <span className="cdt-value">{cdtProfile.persona.cognition.mentalModel}</span>
                          </div>
                        )}
                        {cdtProfile.persona.cognition.decisionStyle && (
                          <div className="cdt-item">
                            <span className="cdt-label">决策风格</span>
                            <span className="cdt-value">{cdtProfile.persona.cognition.decisionStyle}</span>
                          </div>
                        )}
                        {cdtProfile.persona.cognition.riskAttitude && (
                          <div className="cdt-item">
                            <span className="cdt-label">风险偏好</span>
                            <span className="cdt-value">{cdtProfile.persona.cognition.riskAttitude}</span>
                          </div>
                        )}
                        {cdtProfile.persona.cognition.timeHorizon && (
                          <div className="cdt-item">
                            <span className="cdt-label">时间视角</span>
                            <span className="cdt-value">{cdtProfile.persona.cognition.timeHorizon}</span>
                          </div>
                        )}
                      </div>

                      {/* Structured Mental Models */}
                      {cdtProfile.persona.cognition.mentalModels?.length > 0 && (
                        <div style={{ marginTop: 12 }}>
                          <span className="cdt-label" style={{ fontWeight: 600 }}>心智模型 ({cdtProfile.persona.cognition.mentalModels.length})</span>
                          {cdtProfile.persona.cognition.mentalModels.map((mm: any, i: number) => (
                            <div key={i} style={{ borderLeft: '2px solid var(--ui-line)', paddingLeft: 10, margin: '8px 0' }}>
                              <div style={{ fontWeight: 600, fontSize: 13 }}>{mm.name}</div>
                              <div style={{ fontSize: 12, color: 'var(--ui-ink-2)' }}>{mm.summary}</div>
                              <div style={{ fontSize: 11, color: 'var(--ui-ink-2)' }}>适用: {mm.applicationContext} | 失效: {mm.failureCondition}</div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Decision Heuristics */}
                      {cdtProfile.persona.cognition.heuristics?.length > 0 && (
                        <div style={{ marginTop: 12 }}>
                          <span className="cdt-label" style={{ fontWeight: 600 }}>决策启发式 ({cdtProfile.persona.cognition.heuristics.length})</span>
                          {cdtProfile.persona.cognition.heuristics.map((h: any, i: number) => (
                            <div key={i} style={{ borderLeft: '2px solid var(--ui-line)', paddingLeft: 10, margin: '6px 0', fontSize: 12 }}>
                              <div><strong>When:</strong> {h.trigger}</div>
                              <div><strong>Rule:</strong> {h.rule}</div>
                              {h.example && <div style={{ color: 'var(--ui-ink-2)', fontStyle: 'italic' }}>e.g. {h.example}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {/* Expression DNA */}
                  {cdtProfile.persona?.expressionDNA && (
                    <section className="detail-section cdt-section">
                      <h4>表达 DNA</h4>
                      <div className="cdt-grid">
                        {[
                          { label: '句式偏好', val: cdtProfile.persona.expressionDNA.sentencePattern },
                          { label: '用词偏好', val: cdtProfile.persona.expressionDNA.vocabularyPreference },
                          { label: '确定性表达', val: cdtProfile.persona.expressionDNA.certaintyCali },
                          { label: '引用习惯', val: cdtProfile.persona.expressionDNA.citationHabit },
                        ].filter(x => x.val).map(({ label, val }) => (
                          <div key={label} className="cdt-item">
                            <span className="cdt-label">{label}</span>
                            <span className="cdt-value">{val}</span>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Contradictions */}
                  {cdtProfile.persona?.contradictions?.length > 0 && (
                    <section className="detail-section cdt-section">
                      <h4>已知矛盾</h4>
                      {cdtProfile.persona.contradictions.map((c: any, i: number) => (
                        <div key={i} style={{ borderLeft: '2px solid var(--ui-line)', paddingLeft: 10, margin: '8px 0' }}>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{c.tension}</div>
                          <div style={{ fontSize: 12, color: 'var(--ui-ink-2)' }}>场景: {c.context}</div>
                          <div style={{ fontSize: 12, color: 'var(--ui-ink-2)' }}>调和: {c.resolution}</div>
                        </div>
                      ))}
                    </section>
                  )}

                  {cdtProfile.persona?.values && (
                    <section className="detail-section cdt-section">
                      <h4>品味与价值观</h4>
                      {cdtProfile.persona.values.excites?.length > 0 && (
                        <div className="cdt-tag-group">
                          <span className="cdt-tag-label positive">兴奋点</span>
                          <div className="cdt-tags">
                            {cdtProfile.persona.values.excites.map((v: string, i: number) => (
                              <span key={i} className="cdt-tag positive">{v}</span>
                            ))}
                          </div>
                        </div>
                      )}
                      {cdtProfile.persona.values.dealbreakers?.length > 0 && (
                        <div className="cdt-tag-group">
                          <span className="cdt-tag-label negative">一票否决</span>
                          <div className="cdt-tags">
                            {cdtProfile.persona.values.dealbreakers.map((v: string, i: number) => (
                              <span key={i} className="cdt-tag negative">{v}</span>
                            ))}
                          </div>
                        </div>
                      )}
                      {cdtProfile.persona.values.qualityBar && (
                        <div className="cdt-quality-bar">
                          <span className="cdt-label">质量标准</span>
                          <p>{cdtProfile.persona.values.qualityBar}</p>
                        </div>
                      )}
                    </section>
                  )}

                  {cdtProfile.method?.analysis_steps?.length > 0 && (
                    <section className="detail-section cdt-section">
                      <h4>分析方法论</h4>
                      <div className="cdt-frameworks">
                        {cdtProfile.method.frameworks?.map((f: string, i: number) => (
                          <span key={i} className="cdt-framework">{f}</span>
                        ))}
                      </div>
                      <ol className="cdt-steps">
                        {cdtProfile.method.analysis_steps.map((step: string, i: number) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ol>

                      {/* Agentic Protocol */}
                      {cdtProfile.method.agenticProtocol && (
                        <div style={{ marginTop: 12, borderTop: '1px solid rgba(0,0,0,0.06)', paddingTop: 10 }}>
                          <span className="cdt-label" style={{ fontWeight: 600 }}>Agentic 调研协议</span>
                          <div className="cdt-tags" style={{ marginTop: 4 }}>
                            {cdtProfile.method.agenticProtocol.requiresResearch && (
                              <span className="cdt-tag positive">需先调研</span>
                            )}
                            {cdtProfile.method.agenticProtocol.noGuessPolicy && (
                              <span className="cdt-tag negative">禁止猜测</span>
                            )}
                          </div>
                          {cdtProfile.method.agenticProtocol.researchSteps?.length > 0 && (
                            <ol style={{ fontSize: 12, paddingLeft: 16, margin: '6px 0 0' }}>
                              {cdtProfile.method.agenticProtocol.researchSteps.map((s: string, i: number) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}

                      {/* Rubrics */}
                      {cdtProfile.output_schema?.rubrics?.length > 0 && (
                        <div style={{ marginTop: 12, borderTop: '1px solid rgba(0,0,0,0.06)', paddingTop: 10 }}>
                          <span className="cdt-label" style={{ fontWeight: 600 }}>评估量表</span>
                          {cdtProfile.output_schema.rubrics.map((r: any, i: number) => (
                            <div key={i} style={{ margin: '6px 0', fontSize: 12 }}>
                              <strong>{r.dimension}:</strong>{' '}
                              {r.levels?.map((l: any) => `${l.score}★ ${l.description}`).join(' | ')}
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {cdtProfile.emm?.veto_rules?.length > 0 && (
                    <section className="detail-section cdt-section">
                      <h4>EMM 门控规则</h4>
                      <div className="cdt-factors">
                        {cdtProfile.emm.critical_factors?.map((f: string) => {
                          const weight = cdtProfile.emm.factor_hierarchy?.[f];
                          return (
                            <div key={f} className="cdt-factor-item">
                              <span className="factor-name">{f}</span>
                              {weight && (
                                <div className="factor-bar-wrap">
                                  <div className="factor-bar" style={{ width: `${weight * 100}%` }} />
                                  <span className="factor-weight">{(weight * 100).toFixed(0)}%</span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="cdt-veto-rules">
                        {cdtProfile.emm.veto_rules.map((rule: string, i: number) => (
                          <div key={i} className="veto-rule">⛔ {rule}</div>
                        ))}
                      </div>
                    </section>
                  )}

                  {cdtProfile.signature_phrases?.length > 0 && (
                    <section className="detail-section cdt-section">
                      <h4>标志性表达</h4>
                      <div className="cdt-phrases">
                        {cdtProfile.signature_phrases.map((phrase: string, i: number) => (
                          <blockquote key={i} className="cdt-phrase">"{phrase}"</blockquote>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}

              <section className="detail-section stats-section">
                <h4>统计数据</h4>
                <div className="stats-grid">
                  <div className="stat-item">
                    <span className="stat-value">{selectedExpert.totalReviews}</span>
                    <span className="stat-label">总评审数</span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-value">{(selectedExpert.acceptanceRate * 100).toFixed(0)}%</span>
                    <span className="stat-label">采纳率</span>
                  </div>
                  <div className="stat-item">
                    <span className="stat-value">{selectedExpert.avgResponseTime}min</span>
                    <span className="stat-label">平均响应</span>
                  </div>
                </div>

                {selectedExpertStats && selectedExpertStats.totalReviews > 0 && (
                  <div className="feedback-stats">
                    <h5>用户反馈详情</h5>
                    <div className="feedback-grid">
                      <div className="feedback-item accepted">
                        <span className="feedback-value">{selectedExpertStats.acceptedCount}</span>
                        <span className="feedback-label">已接受</span>
                      </div>
                      <div className="feedback-item rejected">
                        <span className="feedback-value">{selectedExpertStats.rejectedCount}</span>
                        <span className="feedback-label">已拒绝</span>
                      </div>
                      <div className="feedback-item ignored">
                        <span className="feedback-value">{selectedExpertStats.ignoredCount}</span>
                        <span className="feedback-label">已忽略</span>
                      </div>
                    </div>
                  </div>
                )}

                {selectedExpertWorkload && (
                  <div className="workload-status">
                    <h5>当前状态</h5>
                    <div className={`availability-badge ${selectedExpertWorkload.availability}`}>
                      <span className="status-dot"></span>
                      <span className="status-text">
                        {selectedExpertWorkload.availability === 'available'
                          ? '空闲'
                          : selectedExpertWorkload.availability === 'busy'
                            ? '忙碌'
                            : '满载'}
                      </span>
                      <span className="pending-count">
                        (待评审: {selectedExpertWorkload.pendingReviews})
                      </span>
                    </div>
                  </div>
                )}
              </section>

              {selectedExpertHistory.length > 0 && (
                <section className="detail-section history-section">
                  <h4>历史评审记录</h4>
                  <div className="review-timeline">
                    {selectedExpertHistory.map((record, idx) => (
                      <div key={record.id} className={`timeline-item ${record.action}`}>
                        <div className="timeline-marker"></div>
                        <div className="timeline-content">
                          <div className="timeline-header">
                            <span className="task-title">{record.taskTitle}</span>
                            <span className={`action-badge ${record.action}`}>
                              {record.action === 'accepted' ? '✓ 采纳' : record.action === 'rejected' ? '✗ 拒绝' : '○ 忽略'}
                            </span>
                          </div>
                          <p className="review-content">{record.content}</p>
                          {record.feedback && (
                            <span className="feedback-text">反馈: {record.feedback}</span>
                          )}
                          <span className="review-time">{new Date(record.timestamp).toLocaleDateString()}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <div className="modal-footer">
              <button className="directory-button" onClick={() => setSelectedExpert(null)}>
                关闭
              </button>
              <button
                className="directory-button"
                onClick={() => navigate(`/expert-admin/${selectedExpert.id}`)}
              >
                调试专家
              </button>
            </div>
          </div>
        </dialog>
      )}
    </section>
  );
}
