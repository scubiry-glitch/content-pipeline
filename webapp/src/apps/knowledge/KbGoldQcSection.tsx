// webapp/src/apps/knowledge/KbGoldQcSection.tsx
// /kb 体检卡金标准增强：七维评审参照（正/反例）+ 实测偏差对比 + 维度/正反例编辑与每日校准
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { goldQcApi, type GoldItem, type GoldReport, type StandardKind, type Tier } from './goldQcApi';
import { useKnowledgeShell } from './KnowledgeShell';

const KIND_LABELS: Record<StandardKind, string> = {
  document: '文档',
  storyline: '故事线',
  synthesis: '综合判断',
};

const TIER_LABELS: Record<Tier, string> = {
  high: '高信号',
  mid: '中信号',
  low: '低信号',
};

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 16,
  background: 'var(--kb-surface, #ffffff)',
};

const inputStyle: React.CSSProperties = {
  padding: '6px 9px',
  borderRadius: 6,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink, #111827)',
  fontSize: 12,
};

const btnStyle: React.CSSProperties = {
  fontSize: 12,
  padding: '5px 10px',
  borderRadius: 6,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink-2, #374151)',
  cursor: 'pointer',
};

const primaryBtnStyle: React.CSSProperties = {
  ...btnStyle,
  border: 'none',
  background: 'var(--kb-accent, #2563eb)',
  color: 'var(--kb-on-accent, #ffffff)',
  fontWeight: 600,
};

export function KbGoldQcSection({
  report,
  workspaceId,
  onChanged,
}: {
  report: GoldReport;
  workspaceId: string;
  onChanged: () => void;
}) {
  const { basePath } = useKnowledgeShell();
  const { rubric, evaluation, goldStandards, editable, calibration } = report;

  const [kind, setKind] = useState<StandardKind>('storyline');
  const [targetId, setTargetId] = useState('');
  const [title, setTitle] = useState('');
  const [dimension, setDimension] = useState(rubric[0]?.id ?? '');
  const [polarity, setPolarity] = useState<'positive' | 'negative'>('positive');
  const [score, setScore] = useState('');
  const [tier, setTier] = useState<Tier | ''>('');
  const [notes, setNotes] = useState('');
  const [extraTags, setExtraTags] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!dimension && rubric[0]?.id) setDimension(rubric[0].id);
  }, [dimension, rubric]);

  const dimById = useMemo(() => new Map(rubric.map((r) => [r.id, r.name])), [rubric]);
  const outcomeById = useMemo(() => new Map(evaluation.items.map((it) => [it.id, it])), [evaluation.items]);
  const recordedCalibration = useMemo(() => calibration.filter((d) => d.dimensions.length > 0), [calibration]);

  const resetForm = () => {
    setEditingId(null);
    setTargetId('');
    setTitle('');
    setScore('');
    setTier('');
    setNotes('');
    setExtraTags([]);
    setPolarity('positive');
    setDimension(rubric[0]?.id ?? '');
  };

  const startEdit = (item: GoldItem) => {
    setEditingId(item.id);
    setKind(item.kind);
    setTargetId(item.target_id);
    setTitle(item.title);
    setScore(item.expected_score != null ? String(item.expected_score) : '');
    setTier(item.expected_tier ?? '');
    setNotes(item.rubric_notes ?? '');
    const dim = item.tags.find((t) => dimById.has(t));
    setDimension(dim ?? rubric[0]?.id ?? '');
    setPolarity(item.tags.includes('negative') ? 'negative' : 'positive');
    setExtraTags(item.tags.filter((t) => t !== dim && t !== 'positive' && t !== 'negative'));
    setFeedback(`正在编辑范例「${item.title}」`);
  };

  const runMutation = async (job: () => Promise<unknown>, successMsg: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await job();
      setFeedback(successMsg);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const scoreValid = score === '' || (Number.isFinite(Number(score)) && Number(score) >= 0 && Number(score) <= 5);
  const canSave = Boolean(targetId.trim() && title.trim() && scoreValid && (!rubric.length || dimension));
  const pendingCount = Math.max(0, evaluation.total - evaluation.evaluated);

  return (
    <section aria-label="金标准范例" style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h2 style={{ fontSize: 16, margin: 0, color: 'var(--kb-ink, #111827)' }}>
            金标准范例与偏差校准（{goldStandards.length}）
          </h2>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 2 }}>
            用七维正/反例校准故事线、文档与综合判断评分漂移
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
          <span style={{ padding: '2px 8px', borderRadius: 999, background: 'var(--kb-surface-2, #f3f4f6)', color: 'var(--kb-ink-2, #4b5563)' }}>
            共 {evaluation.total} 份
          </span>
          <span style={{ padding: '2px 8px', borderRadius: 999, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)' }}>
            符合 {evaluation.matched}
          </span>
          <span style={{ padding: '2px 8px', borderRadius: 999, background: evaluation.driftCount > 0 ? 'var(--kb-rose-soft, #fef2f2)' : 'var(--kb-surface-2, #f3f4f6)', color: evaluation.driftCount > 0 ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-ink-3, #6b7280)' }}>
            有偏差 {evaluation.driftCount}
          </span>
          <span style={{ padding: '2px 8px', borderRadius: 999, background: 'var(--kb-amber-soft, #fef3c7)', color: 'var(--kb-amber, #b45309)' }}>
            待评 {pendingCount}
          </span>
        </div>
      </div>

      {/* 七维评审参照 */}
      {rubric.length > 0 && (
        <details
          style={{
            marginBottom: 14,
            padding: '10px 12px',
            borderRadius: 8,
            background: 'var(--kb-surface-2, #f9fafb)',
            border: '1px solid var(--kb-line-soft, #f3f4f6)',
          }}
        >
          <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, color: 'var(--kb-ink, #111827)' }}>
            七维评审参照（正例 / 反例标准，共 {rubric.length} 维）
          </summary>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))', gap: 10, marginTop: 10 }}>
            {rubric.map((r) => (
              <div
                key={r.id}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--kb-surface, #ffffff)',
                  border: '1px solid var(--kb-line, #e5e7eb)',
                  fontSize: 12,
                }}
              >
                <div style={{ fontWeight: 600, color: 'var(--kb-ink, #111827)', marginBottom: 6 }}>
                  {r.step} · {r.name}
                </div>
                <div style={{ color: 'var(--kb-sage, #047857)', marginBottom: 4, lineHeight: 1.5 }}>
                  <strong>正例：</strong>{r.positive}
                </div>
                <div style={{ color: 'var(--kb-rose, #b91c1c)', lineHeight: 1.5 }}>
                  <strong>反例：</strong>{r.negative}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* 登记 / 编辑范例表单 */}
      {editable && (
        <div
          style={{
            padding: 12,
            borderRadius: 8,
            background: 'var(--kb-surface-2, #f9fafb)',
            border: '1px solid var(--kb-line-soft, #f3f4f6)',
            marginBottom: 14,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ fontSize: 13, color: 'var(--kb-ink, #111827)' }}>
              {editingId ? '更新金标准范例' : '登记金标准范例'}
            </strong>
            {editingId && (
              <button type="button" onClick={resetForm} style={btnStyle}>
                取消编辑
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select aria-label="范例来源" value={kind} onChange={(e) => setKind(e.target.value as StandardKind)} style={inputStyle}>
              {(Object.entries(KIND_LABELS) as [StandardKind, string][]).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <input
              aria-label="目标 ID"
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              placeholder="目标 ID / Key"
              style={{ ...inputStyle, width: 150 }}
            />
            <input
              aria-label="范例标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="范例标题"
              style={{ ...inputStyle, flex: '1 1 180px' }}
            />
            {rubric.length > 0 && (
              <select aria-label="评审维度" value={dimension} onChange={(e) => setDimension(e.target.value)} style={inputStyle}>
                {rubric.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
            <select aria-label="正反例类型" value={polarity} onChange={(e) => setPolarity(e.target.value as 'positive' | 'negative')} style={inputStyle}>
              <option value="positive">正例</option>
              <option value="negative">反例</option>
            </select>
            <input
              type="number"
              min="0"
              max="5"
              step="0.01"
              aria-label="期望分"
              value={score}
              onChange={(e) => setScore(e.target.value)}
              placeholder="期望分(0-5)"
              style={{ ...inputStyle, width: 96 }}
            />
            <select aria-label="期望信号层级" value={tier} onChange={(e) => setTier(e.target.value as Tier | '')} style={inputStyle}>
              <option value="">不限档位</option>
              {(Object.entries(TIER_LABELS) as [Tier, string][]).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <input
              aria-label="评审依据"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="评审依据（可选）"
              style={{ ...inputStyle, flex: '1 1 200px' }}
            />
            <button
              type="button"
              disabled={busy || !canSave}
              onClick={() =>
                void runMutation(async () => {
                  await goldQcApi.save(workspaceId, {
                    kind,
                    targetId: targetId.trim(),
                    title: title.trim(),
                    expectedScore: score === '' ? null : Number(score),
                    expectedTier: tier || null,
                    rubricNotes: notes.trim(),
                    tags: [...new Set([dimension, polarity, ...extraTags].filter(Boolean))],
                  });
                  resetForm();
                }, editingId ? '已更新金标准范例。' : '已登记金标准范例。')
              }
              style={{ ...primaryBtnStyle, opacity: busy || !canSave ? 0.55 : 1 }}
            >
              {busy ? '保存中…' : editingId ? '更新范例' : '保存范例'}
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div role="status" style={{ marginBottom: 10, padding: '6px 10px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', fontSize: 12 }}>
          {feedback}
        </div>
      )}
      {error && (
        <div role="alert" style={{ marginBottom: 10, padding: '6px 10px', borderRadius: 6, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)', fontSize: 12 }}>
          {error}
        </div>
      )}

      {/* 金标准列表（含实测 vs 预期偏差） */}
      {goldStandards.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>
          暂无金标准范例，可在上方录入基准条目用于校准偏差。
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                <th style={{ padding: '7px 8px' }}>范例与维度</th>
                <th style={{ padding: '7px 8px' }}>预期</th>
                <th style={{ padding: '7px 8px' }}>实测</th>
                <th style={{ padding: '7px 8px' }}>校准结论</th>
                <th style={{ padding: '7px 8px' }}>评审依据</th>
                {editable && <th style={{ padding: '7px 8px', textAlign: 'right' }}>操作</th>}
              </tr>
            </thead>
            <tbody>
              {goldStandards.map((item) => {
                const outcome = outcomeById.get(item.id);
                const dimNames = item.tags.filter((t) => dimById.has(t)).map((t) => dimById.get(t));
                const isNeg = item.tags.includes('negative');
                const targetUrl =
                  item.kind === 'document'
                    ? `${basePath}/nodes/${encodeURIComponent(item.target_id)}?kind=document`
                    : `${basePath}/storylines/${encodeURIComponent(item.target_id)}`;
                const statusBadge =
                  outcome?.passed == null
                    ? { bg: 'var(--kb-amber-soft, #fef3c7)', fg: 'var(--kb-amber, #b45309)', text: '待评' }
                    : outcome.passed
                      ? { bg: 'var(--kb-sage-soft, #ecfdf5)', fg: 'var(--kb-sage, #047857)', text: '符合' }
                      : { bg: 'var(--kb-rose-soft, #fef2f2)', fg: 'var(--kb-rose, #b91c1c)', text: '有偏差' };
                return (
                  <tr key={item.id} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                    <td style={{ padding: '8px 8px' }}>
                      <div>
                        <Link to={targetUrl} style={{ fontWeight: 600, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}>
                          {item.title}
                        </Link>
                      </div>
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
                        <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 999, background: 'var(--kb-surface-2, #f3f4f6)', color: 'var(--kb-ink-2, #4b5563)' }}>
                          {KIND_LABELS[item.kind]}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            padding: '1px 6px',
                            borderRadius: 999,
                            background: isNeg ? 'var(--kb-rose-soft, #fef2f2)' : 'var(--kb-sage-soft, #ecfdf5)',
                            color: isNeg ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-sage, #047857)',
                          }}
                        >
                          {isNeg ? '反例' : '正例'}
                        </span>
                        {dimNames.map((dn) => (
                          <span key={dn} style={{ fontSize: 11, padding: '1px 6px', borderRadius: 999, background: 'var(--kb-accent-soft, #eff6ff)', color: 'var(--kb-accent, #1d4ed8)' }}>
                            {dn}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td style={{ padding: '8px 8px', whiteSpace: 'nowrap', color: 'var(--kb-ink-2, #4b5563)' }}>
                      {item.expected_score ?? '—'} 分 / {item.expected_tier ? TIER_LABELS[item.expected_tier] : '—'}
                    </td>
                    <td style={{ padding: '8px 8px', whiteSpace: 'nowrap', color: 'var(--kb-ink, #111827)' }}>
                      {outcome?.actualScore ?? '—'} 分 / {outcome?.actualTier ? TIER_LABELS[outcome.actualTier] : '—'}
                    </td>
                    <td style={{ padding: '8px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: statusBadge.bg, color: statusBadge.fg, fontWeight: 600 }}>
                        {statusBadge.text}
                      </span>
                    </td>
                    <td style={{ padding: '8px 8px', color: 'var(--kb-ink-2, #4b5563)', maxWidth: 260 }}>
                      {item.rubric_notes || '—'}
                    </td>
                    {editable && (
                      <td style={{ padding: '8px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button type="button" disabled={busy} onClick={() => startEdit(item)} style={btnStyle}>
                            编辑
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void runMutation(() => goldQcApi.remove(workspaceId, item.id), `已移除范例「${item.title}」`)}
                            style={{ ...btnStyle, color: 'var(--kb-rose, #b91c1c)' }}
                          >
                            移除
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* 每日范例校准明细 */}
      {recordedCalibration.length > 0 && (
        <details style={{ marginTop: 14, fontSize: 12 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--kb-ink-2, #4b5563)' }}>
            每日范例校准记录（{recordedCalibration.length} 天）
          </summary>
          <div style={{ overflowX: 'auto', marginTop: 8 }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                  <th style={{ padding: '5px 8px' }}>日期</th>
                  <th style={{ padding: '5px 8px' }}>维度</th>
                  <th style={{ padding: '5px 8px' }}>符合 / 可评</th>
                </tr>
              </thead>
              <tbody>
                {recordedCalibration.flatMap((d) =>
                  d.dimensions.map((v) => (
                    <tr key={`${d.day}:${v.key}`} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                      <td style={{ padding: '5px 8px' }}>{d.day}</td>
                      <td style={{ padding: '5px 8px' }}>{v.label}</td>
                      <td style={{ padding: '5px 8px' }}>
                        {v.raw.num} / {v.raw.den}
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
