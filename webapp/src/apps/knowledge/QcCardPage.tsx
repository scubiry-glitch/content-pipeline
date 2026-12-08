// webapp/src/apps/knowledge/QcCardPage.tsx
// 7 维 pipelineQC 每日体检卡（ADR-006 P5.4 / A4.7）：今日卡片 + 历史趋势 + 金标准范例。

import { useCallback, useEffect, useState } from 'react';
import { useWorkspaceContext } from '../../shared';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { useKnowledgeShell } from './KnowledgeShell';
import { QcTrendChart, qcPercent } from './KnowledgeCharts';
import {
  knowledgeApi,
  type GoldStandardItem,
  type QcDay,
  type QcDimensionDef,
  type QcDimensionResult,
  type QcHistorySummary,
} from './knowledgeApi';

const STATUS_STYLE: Record<QcDay['status'], { bg: string; fg: string; text: string }> = {
  ok: { bg: 'var(--kb-sage-soft, #dcfce7)', fg: 'var(--kb-sage, #166534)', text: '正常' },
  warn: { bg: 'var(--kb-amber-soft, #fef3c7)', fg: 'var(--kb-amber, #92400e)', text: '注意' },
  fail: { bg: 'var(--kb-rose-soft, #fee2e2)', fg: 'var(--kb-rose, #991b1b)', text: '异常' },
  na: { bg: 'var(--kb-surface-2, #f3f4f6)', fg: 'var(--kb-ink-2, #4b5563)', text: '无数据' },
};

const TREND_LABEL: Record<QcHistorySummary['trend'], { text: string; color: string }> = {
  improving: { text: '上升', color: 'var(--kb-sage, #166534)' },
  stable: { text: '持平', color: 'var(--kb-ink-2, #4b5563)' },
  regressing: { text: '回落', color: 'var(--kb-rose, #991b1b)' },
  na: { text: '无对比', color: 'var(--kb-ink-3, #6b7280)' },
};

function formatValue(def: QcDimensionDef | undefined, d: QcDimensionResult): string {
  if (d.value === null) return '—';
  if (def?.unit === 'hours') return `${d.value} 小时`;
  return `${Math.round(d.value * 1000) / 10}%`;
}

type QcVariant = 'classic' | 'studio';

const TREND_PILL: Record<QcHistorySummary['trend'], string> = {
  improving: 'kb-pill-sage',
  stable: 'kb-pill-muted',
  regressing: 'kb-pill-rose',
  na: 'kb-pill-muted',
};

/** 近 N 天质检历史：studio 画走势图，classic 保留原来的一行文字摘要 */
export function QcHistoryPanel({ history, variant }: { history: QcHistorySummary; variant: QcVariant }) {
  if (variant === 'studio') {
    const delta = history.deltaOverall;
    return (
      <section className="kb-panel" aria-label={`近 ${history.windowDays} 天质检历史`} style={{ marginBottom: 20 }}>
        <div className="kb-panel-head">
          <h2 className="kb-panel-title">近 {history.windowDays} 天走势</h2>
          <span className={`kb-pill ${TREND_PILL[history.trend]}`}>
            趋势{TREND_LABEL[history.trend].text}
            {delta !== null && ` ${delta >= 0 ? '▲' : '▼'} ${qcPercent(Math.abs(delta))}`}
          </span>
        </div>
        {history.series?.length ? (
          <QcTrendChart qc={history} height={120} />
        ) : (
          <div className="kb-empty">这段时间还没有体检记录</div>
        )}
      </section>
    );
  }
  return (
    <section
      aria-label="近 30 天质检历史摘要"
      style={{
        border: '1px solid var(--kb-line, #e5e7eb)',
        borderRadius: 8,
        padding: 12,
        marginBottom: 16,
        display: 'flex',
        gap: 20,
        flexWrap: 'wrap',
        alignItems: 'center',
        fontSize: 13,
      }}
    >
      <span>
        趋势：<strong style={{ color: TREND_LABEL[history.trend].color }}>{TREND_LABEL[history.trend].text}</strong>
        {history.deltaOverall !== null && ` (${history.deltaOverall >= 0 ? '+' : ''}${history.deltaOverall})`}
      </span>
      <span>样本天数：{history.windowDays} 天</span>
      <span style={{ color: 'var(--kb-sage, #166534)' }}>正常 {history.okDays}</span>
      <span style={{ color: 'var(--kb-amber, #92400e)' }}>注意 {history.warnDays}</span>
      <span style={{ color: 'var(--kb-rose, #991b1b)' }}>异常 {history.failDays}</span>
    </section>
  );
}

const CELL_ICON: Partial<Record<QcDay['status'], string>> = { warn: '!', fail: '✕' };

/** 历史表格里的单维得分：studio 用状态底色块（预警 / 异常另带符号，不只靠颜色），classic 只给文字色 */
export function QcScoreCell({ score, status, variant }: { score: number | null | undefined; status: QcDay['status']; variant: QcVariant }) {
  const s = STATUS_STYLE[status];
  if (variant === 'studio') {
    return (
      <td style={{ padding: '6px 8px' }}>
        <span className={`kb-qc-cell is-${status}`} title={s.text}>
          {CELL_ICON[status] && <span aria-hidden>{CELL_ICON[status]} </span>}
          {score ?? '—'}
        </span>
      </td>
    );
  }
  return <td style={{ padding: '6px 8px', color: s.fg }}>{score ?? '—'}</td>;
}

function Badge({ status }: { status: QcDay['status'] }) {
  const s = STATUS_STYLE[status];
  return <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: '2px 8px', fontSize: 12 }}>{s.text}</span>;
}

export function QcCardPage() {
  const { workspaceId } = useWorkspaceContext();
  const { insideShell } = useKnowledgeShell();
  const variant: QcVariant = insideShell ? 'studio' : 'classic';
  const [defs, setDefs] = useState<QcDimensionDef[]>([]);
  const [days, setDays] = useState<QcDay[] | null>(null);
  const [history, setHistory] = useState<QcHistorySummary | null>(null);
  const [goldStandards, setGoldStandards] = useState<GoldStandardItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const [kind, setKind] = useState<GoldStandardItem['kind']>('storyline');
  const [targetId, setTargetId] = useState('');
  const [title, setTitle] = useState('');
  const [expectedScore, setExpectedScore] = useState('4.5');
  const [expectedTier, setExpectedTier] = useState<'high' | 'mid' | 'low'>('high');
  const [rubricNotes, setRubricNotes] = useState('');
  const [savingGold, setSavingGold] = useState(false);

  const load = useCallback(() => {
    setError(null);
    Promise.all([knowledgeApi.getQcDaily(14), knowledgeApi.getQcHistory(30)])
      .then(([daily, hist]) => {
        setDefs(daily.dimensions);
        setDays(daily.days);
        setHistory(hist.history);
        setGoldStandards(hist.goldStandards);
      })
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);
  useEffect(() => { setDays(null); load(); }, [workspaceId, load]);

  const runNow = async () => {
    setRunning(true);
    try { await knowledgeApi.runQc(); load(); } catch (e: any) { setError(String(e?.message ?? e)); } finally { setRunning(false); }
  };

  const addGoldStandard = async () => {
    if (!targetId.trim() || !title.trim()) return;
    setSavingGold(true);
    setError(null);
    try {
      const scoreNum = expectedScore.trim() ? Number(expectedScore) : null;
      await knowledgeApi.upsertGoldStandard({
        kind,
        targetId: targetId.trim(),
        title: title.trim(),
        expectedScore: Number.isFinite(scoreNum) ? scoreNum : null,
        expectedTier,
        rubricNotes: rubricNotes.trim() || null,
      });
      setTargetId('');
      setTitle('');
      setRubricNotes('');
      load();
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setSavingGold(false);
    }
  };

  const removeGoldStandard = async (id: string) => {
    setError(null);
    try {
      await knowledgeApi.deleteGoldStandard(id);
      load();
    } catch (e: any) {
      setError(String(e?.message ?? e));
    }
  };

  const today = days?.[0] ?? null;
  const defByKey = new Map(defs.map((d) => [d.key, d]));

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1080, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ fontSize: 22, margin: 0 }}>流水线体检卡</h1>
        <button type="button" onClick={runNow} disabled={running} style={{ fontSize: 13 }}>
          {running ? '体检中…' : '立即体检'}
        </button>
      </div>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '4px 0 16px' }}>
        每天自动运行一次，纯代码打分，覆盖会议（App 1）和知识库（App 2），并支持近 30 天质检历史与金标准范例维护。
      </p>

      {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', marginBottom: 12 }}>加载失败：{error}</div>}
      {!error && !days && <div style={{ color: 'var(--kb-ink-3, #6b7280)' }}>加载中…</div>}
      {days && days.length === 0 && <div style={{ color: 'var(--kb-ink-3, #6b7280)', marginBottom: 16 }}>还没有体检记录，点"立即体检"生成第一份。</div>}

      {history && history.windowDays > 0 && <QcHistoryPanel history={history} variant={variant} />}

      {today && (
        <>
          <section style={{ border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8, padding: 16, marginBottom: 16 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 28 }}>{variant === 'studio' ? qcPercent(today.overall) : (today.overall ?? '—')}</strong>
              <Badge status={today.status} />
              <span style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>{today.day}</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12, marginTop: 12 }}>
              {today.dimensions.map((d) => {
                const def = defByKey.get(d.key);
                return (
                  <div key={d.key} style={{ border: '1px solid var(--kb-line-soft, #f3f4f6)', borderRadius: 6, padding: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontWeight: 600 }}>{d.label}</span>
                      <Badge status={d.status} />
                    </div>
                    <div style={{ fontSize: 20, margin: '6px 0' }}>{d.score ?? '—'}<span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}> 分</span></div>
                    <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #374151)' }}>
                      {formatValue(def, d)}
                      {typeof d.raw.den === 'number' && d.raw.den > 0 && ` （${d.raw.num}/${d.raw.den}）`}
                    </div>
                    {def && <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>{({ app1: '会议', app2: '知识库', app3: 'CEO' } as Record<string, string>)[def.app] ?? def.app} · {def.describe}</div>}
                  </div>
                );
              })}
            </div>
          </section>

          <section aria-label="近 14 天" style={{ marginBottom: 20 }}>
            <h2 style={{ fontSize: 16 }}>近 {days!.length} 天</h2>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 13, minWidth: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>日期</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>总分</th>
                    {defs.map((d) => <th key={d.key} style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)', whiteSpace: 'nowrap' }}>{d.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {days!.map((day) => (
                    <tr key={day.day}>
                      <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{day.day}</td>
                      <td style={{ padding: '6px 8px' }}>{variant === 'studio' ? qcPercent(day.overall) : (day.overall ?? '—')}</td>
                      {defs.map((def) => {
                        const d = day.dimensions.find((x) => x.key === def.key);
                        return <QcScoreCell key={def.key} score={d?.score} status={d?.status ?? 'na'} variant={variant} />;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <section aria-label="金标准范例" style={{ border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
          <h2 style={{ fontSize: 16, margin: 0 }}>金标准范例（{goldStandards.length}）</h2>
          <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>用于校准故事线、文档与综合判断评分漂移</span>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <select value={kind} onChange={(e) => setKind(e.target.value as GoldStandardItem['kind'])} style={{ fontSize: 12, padding: '4px 6px' }}>
            <option value="storyline">故事线</option>
            <option value="document">文档</option>
            <option value="synthesis">综合判断</option>
          </select>
          <input
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            placeholder="目标 ID / Key"
            style={{ fontSize: 12, padding: '4px 8px', width: 160 }}
          />
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="范例标题"
            style={{ fontSize: 12, padding: '4px 8px', flex: '1 1 180px' }}
          />
          <input
            value={expectedScore}
            onChange={(e) => setExpectedScore(e.target.value)}
            placeholder="期望分(0-5)"
            style={{ fontSize: 12, padding: '4px 8px', width: 90 }}
          />
          <select value={expectedTier} onChange={(e) => setExpectedTier(e.target.value as 'high' | 'mid' | 'low')} style={{ fontSize: 12, padding: '4px 6px' }}>
            <option value="high">high</option>
            <option value="mid">mid</option>
            <option value="low">low</option>
          </select>
          <input
            value={rubricNotes}
            onChange={(e) => setRubricNotes(e.target.value)}
            placeholder="评判依据（可选）"
            style={{ fontSize: 12, padding: '4px 8px', flex: '1 1 180px' }}
          />
          <button type="button" onClick={addGoldStandard} disabled={savingGold || !targetId.trim() || !title.trim()} style={{ fontSize: 12 }}>
            {savingGold ? '保存中…' : '添加/更新范例'}
          </button>
        </div>

        {goldStandards.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>暂无金标准范例，可在上方录入基准条目。</div>
        ) : (
          <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>类型</th>
                <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>标题 / Target</th>
                <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>期望分 / 档位</th>
                <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>依据</th>
                <th style={{ textAlign: 'right', padding: '6px 8px', borderBottom: '1px solid var(--kb-line, #e5e7eb)' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {goldStandards.map((item) => (
                <tr key={item.id}>
                  <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>{item.kind}</td>
                  <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                    <div style={{ fontWeight: 500 }}>{item.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{item.target_id}</div>
                  </td>
                  <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                    {item.expected_score ?? '—'} / {item.expected_tier ?? '—'}
                  </td>
                  <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)', color: 'var(--kb-ink-2, #4b5563)' }}>
                    {item.rubric_notes || '—'}
                  </td>
                  <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)', textAlign: 'right' }}>
                    <button type="button" onClick={() => removeGoldStandard(item.id)} style={{ fontSize: 12 }}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
