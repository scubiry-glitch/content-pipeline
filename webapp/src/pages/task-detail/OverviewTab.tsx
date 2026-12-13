import { useState, useEffect } from 'react';
import { useOutletContext, Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { STATUS_MAP, type Task } from '../../types';
import type { WorkflowRule } from '../../api/client';
import './OverviewTab.css';

type ReviewSummary = { total: number; critical: number; warning: number; praise: number };
type OutlineReview = { consensus?: { overallScore?: number }; overallScore?: number; expertReviews?: unknown[] };
interface TaskContext {
  task: Task & { metadata?: { expertOutlineReview?: OutlineReview }; review_summary?: ReviewSummary };
  workflowRules: WorkflowRule[];
  reviewSummary?: ReviewSummary;
  latestOutput: { content: string; version?: number } | null;
  actionLoading: string | null;
  onRedoStage: (stage: 'planning' | 'research' | 'writing') => void;
}

const ruleLabels = {
  back_to_stage: '退回阶段', skip_step: '跳过步骤', add_warning: '提醒',
  notify: '通知', split_output: '拆分输出', block_and_notify: '阻止并通知',
};
const redoActions = [['planning', '重新策划'], ['research', '重新研究'], ['writing', '重新写作']] as const;

export function OverviewTab() {
  const { task, workflowRules, latestOutput, actionLoading, onRedoStage, reviewSummary } = useOutletContext<TaskContext>();
  const base = '/tasks/' + task.id;
  const progress = Math.max(0, Math.min(100, task.progress ?? (task.status === 'completed' ? 100 : 0)));
  const sections = task.outline?.sections ?? [];
  const rules = workflowRules.filter(rule => rule.isEnabled);
  const outlineReview = task.metadata?.expertOutlineReview;
  const score = outlineReview?.consensus?.overallScore ?? outlineReview?.overallScore;
  const reviews = reviewSummary?.total ? reviewSummary : task.review_summary;
  const evaluation = task.evaluation;
  const risk = evaluation?.riskLevel;
  const background = task.topic?.split('\n').slice(1).join('\n').trim();

  return (
    <div className="production-summary">
      <div className="production-progress">
        <strong>{STATUS_MAP[task.status]?.text ?? task.status}</strong>
        <progress aria-label="任务进度" max={100} value={progress} />
        <span>{progress}%</span>
        <time dateTime={task.created_at}>创建于 {new Date(task.created_at).toLocaleString('zh-CN', {
          year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        })}</time>
      </div>
      <div className="production-body">
        <div className="production-stack">
          {background && <section><h2>任务补充说明</h2><p>{background}</p></section>}
          <section>
            <div className="production-line">
              <h2>内容大纲</h2>
              <Link to={base + '/planning'}>{sections.length ? '查看完整大纲' : '前往选题策划'}</Link>
            </div>
            {sections.length ? (
              <ol>
                {sections.slice(0, 3).map((section, index) => (
                  <li key={index}>
                    <strong>{section.title}</strong>
                    {section.key_points?.slice(0, 2).map((point, i) => <p key={i}>{point}</p>)}
                  </li>
                ))}
                {sections.length > 3 && <li>另有 {sections.length - 3} 节</li>}
              </ol>
            ) : <p>大纲生成后会显示在这里。</p>}
          </section>
          {latestOutput && (
            <section>
              <div className="production-line">
                <h2>最新文稿{latestOutput.version != null && ' · 第 ' + latestOutput.version + ' 版'}</h2>
                <Link to={base + '/writing'}>编辑文稿</Link>
              </div>
              <p>{latestOutput.content.slice(0, 600)}{latestOutput.content.length > 600 && '…'}</p>
            </section>
          )}
          <PurposeDocEditor key={task.id} taskId={task.id} />
        </div>
        <div className="production-stack">
          <section>
            <h2>评审与质量</h2>
            <Link to={base + '/planning'} className="production-line">
              大纲评审
              <span>{outlineReview ? (score == null ? '' : score + ' 分 · ') + (outlineReview.expertReviews?.length ?? 0) + ' 位专家' : '尚未评审'}</span>
            </Link>
            <Link to={base + '/reviews'} className="production-line">
              蓝军评审
              <span>{reviews?.total ? [
                reviews.total + ' 条', reviews.critical && '严重 ' + reviews.critical,
                reviews.warning && '警告 ' + reviews.warning, reviews.praise && '亮点 ' + reviews.praise,
              ].filter(Boolean).join(' · ') : '尚未评审'}</span>
            </Link>
            <Link to={base + '/quality'} className="production-line">
              质量评估
              <span>{evaluation?.score != null ? [
                evaluation.score + ' 分', risk && ({ low: '低风险', medium: '中风险', high: '高风险' })[risk],
                evaluation.stronglyRecommended && '强烈推荐',
              ].filter(Boolean).join(' · ') : '尚未评估'}</span>
            </Link>
          </section>
          <section>
            <div className="production-line">
              <h2>重新执行</h2><Link to={base + '/research'}>查看研究资料</Link>
            </div>
            <div className="production-redo">
              {redoActions.map(([stage, label]) => (
                <button key={stage} disabled={!!actionLoading} onClick={() => onRedoStage(stage)}>
                  {actionLoading === 'redo-' + stage ? '处理中…' : label}
                </button>
              ))}
            </div>
          </section>
          {rules.length > 0 && (
            <section>
              <h2>生效规则 · {rules.length}</h2>
              {rules.slice(0, 4).map(rule => (
                <p key={rule.id}><strong>{rule.name} · {ruleLabels[rule.actionType]}</strong>{rule.description && '\n' + rule.description}</p>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function PurposeDocEditor({ taskId }: { taskId: string }) {
  const [expanded, setExpanded] = useState(false);
  const [purposeText, setPurposeText] = useState('');
  const [goalEntities, setGoalEntities] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [lastSaved, setLastSaved] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/v1/content-library/tasks/${taskId}/purpose`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data) {
          setPurposeText(data.purposeText || '');
          setGoalEntities((data.goalEntities || []).join(', '));
          setLastSaved(data.updatedAt);
        }
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [taskId]);

  const handleSave = async () => {
    setSaveError(false);
    setSaving(true);
    try {
      const res = await fetch(`/api/v1/content-library/tasks/${taskId}/purpose`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purposeText,
          goalEntities: goalEntities.split(',').map(s => s.trim()).filter(Boolean),
        }),
      });
      if (res.ok) setLastSaved(new Date().toISOString());
      else setSaveError(true);
    } catch { setSaveError(true); }
    setSaving(false);
  };

  if (!loaded) return null;

  return (
    <section>
      <button className="production-purpose" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
        任务意图书
        <span>{purposeText && '已填写'}<ChevronDown size={16} aria-hidden /></span>
      </button>
      {expanded && (
        <div className="production-editor">
          <label>研究目标与关注角度
            <textarea value={purposeText} onChange={e => setPurposeText(e.target.value)}
              placeholder="填写研究目标，用于议题推荐和内容生成" rows={4} />
          </label>
          <label>关注实体（逗号分隔）
            <input value={goalEntities} onChange={e => setGoalEntities(e.target.value)} />
          </label>
          <div className="production-line">
            <button onClick={handleSave} disabled={saving || !purposeText.trim()}>{saving ? '保存中…' : '保存'}</button>
            {saveError ? <span role="alert">未能保存，请重试</span> :
              lastSaved && <span>上次保存于 {new Date(lastSaved).toLocaleString('zh-CN')}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
