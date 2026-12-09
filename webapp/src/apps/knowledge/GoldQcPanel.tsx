import { useState } from 'react';
import { Link } from 'react-router-dom';
import { goldQcApi, type GoldItem, type GoldReport, type StandardKind, type Tier } from './goldQcApi';
import { storyLink } from './storiesApi';
import { nodeLink } from '../../shared/appLinks';
const kinds = { document: '文档', storyline: '故事线', synthesis: '综述' };
const tiers = { high: '高', mid: '中', low: '低' };
const trends = { improving: '上升', stable: '基本持平', regressing: '回落', na: '可比日期不足' };
type Props = { report: GoldReport; ws: string; reload: () => void };
export function GoldQcPanel({ report, ws, reload }: Props) {
  const { rubric, history, evaluation, goldStandards, editable } = report;
  const [kind, setKind] = useState<StandardKind>('document'),
    [target, setTarget] = useState(''),
    [title, setTitle] = useState('');
  const [dimension, setDimension] = useState(rubric[0]?.id ?? ''),
    [polarity, setPolarity] = useState('positive');
  const [score, setScore] = useState(''),
    [tier, setTier] = useState<Tier | ''>(''),
    [notes, setNotes] = useState(''),
    [extra, setExtra] = useState<string[]>([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const dimensions = new Map(rubric.map((v) => [v.id, v.name]));
  const outcomes = new Map(evaluation.items.map((i) => [i.id, i]));
  function edit(i: GoldItem) {
    setKind(i.kind);
    setTarget(i.target_id);
    setTitle(i.title);
    setScore(i.expected_score?.toString() ?? '');
    setTier(i.expected_tier ?? '');
    setNotes(i.rubric_notes ?? '');
    const dim = i.tags.find((t) => dimensions.has(t));
    setDimension(dim ?? rubric[0]?.id ?? '');
    setPolarity(i.tags.includes('negative') ? 'negative' : 'positive');
    setExtra(i.tags.filter((t) => t !== dim && t !== 'negative' && t !== 'positive'));
  }
  async function mutate(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      reload();
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }
  const recorded = report.calibration.filter((d) => d.dimensions.length);
  return (
    <section aria-label="金标准质检">
      <h2>金标准范例</h2>
      <details>
        <summary>七维评审参照</summary>
        {rubric.map((r) => (
          <section key={r.id}>
            <h3>
              {r.step} · {r.name}
            </h3>
            <dl>
              <dt>正例</dt>
              <dd>{r.positive}</dd>
              <dt>反例</dt>
              <dd>{r.negative}</dd>
            </dl>
          </section>
        ))}
      </details>
      <p>
        本区 {evaluation.total} 份范例，{evaluation.matched} 份符合预期，{evaluation.driftCount} 份有偏差，
        {evaluation.total - evaluation.evaluated} 份待评。
      </p>
      {goldStandards.map((i) => {
        const result = outcomes.get(i.id);
        return (
          <article key={i.id}>
            <h3>
              <Link to={i.kind === 'document' ? nodeLink(i.target_id, 'document') : storyLink(i.target_id, {})}>
                {i.title}
              </Link>
            </h3>
            <p>
              {kinds[i.kind]} ·{' '}
              {i.tags
                .filter((t) => dimensions.has(t))
                .map((t) => dimensions.get(t))
                .join('、') || '待定维度'}{' '}
              · {i.tags.includes('negative') ? '反例' : '正例'}
            </p>
            <p>
              预期 {i.expected_score ?? '—'} 分 / {i.expected_tier ? tiers[i.expected_tier] : '—'}。实测{' '}
              {result?.actualScore ?? '—'} 分 / {result?.actualTier ? tiers[result.actualTier] : '—'} ·{' '}
              {result?.passed == null ? '待评' : result.passed ? '符合' : '有偏差'}
            </p>
            {i.rubric_notes && <p>{i.rubric_notes}</p>}
            {editable && (
              <>
                <button type="button" disabled={busy} onClick={() => edit(i)}>
                  编辑范例
                </button>{' '}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={'移除 ' + i.title}
                  onClick={() => mutate(() => goldQcApi.remove(ws, i.id))}
                >
                  移除范例
                </button>
              </>
            )}
          </article>
        );
      })}
      {editable && (
        <fieldset disabled={busy}>
          <legend>登记或更新范例</legend>
          <label>
            来源{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value as StandardKind)}>
              {Object.entries(kinds).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            目标 ID <input aria-label="目标 ID" value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>{' '}
          <label>
            范例名称 <input aria-label="范例名称" value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>{' '}
          <label>
            评审维度{' '}
            <select value={dimension} onChange={(e) => setDimension(e.target.value)}>
              {rubric.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            类型{' '}
            <select value={polarity} onChange={(e) => setPolarity(e.target.value)}>
              <option value="positive">正例</option>
              <option value="negative">反例</option>
            </select>
          </label>{' '}
          <label>
            预期分数{' '}
            <input
              type="number"
              min="0"
              max="5"
              step="0.01"
              value={score}
              onChange={(e) => setScore(e.target.value)}
            />
          </label>{' '}
          <label>
            预期等级{' '}
            <select value={tier} onChange={(e) => setTier(e.target.value as Tier | '')}>
              <option value="">未指定</option>
              {Object.entries(tiers).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>{' '}
          <label>
            评审依据 <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>{' '}
          <button
            type="button"
            aria-label="保存范例"
            disabled={
              !title.trim() ||
              !target.trim() ||
              !dimension ||
              (score !== '' && (Number(score) < 0 || Number(score) > 5))
            }
            onClick={() =>
              mutate(() =>
                goldQcApi.save(ws, {
                  kind,
                  targetId: target.trim(),
                  title: title.trim(),
                  expectedScore: score === '' ? null : Number(score),
                  expectedTier: tier || null,
                  rubricNotes: notes,
                  tags: [...new Set([dimension, polarity, ...extra])],
                }),
              )
            }
          >
            保存范例
          </button>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      <h2>近 30 天质检趋势</h2>
      <p>
        {history.windowDays} 份日报 · {trends[history.trend]}
        {history.deltaOverall !== null && '（最近两个有效总分相差 ' + history.deltaOverall + ' 分）'}
      </p>
      {history.series.length > 0 && (
        <details>
          <summary>每日总分变化</summary>
          <table>
            <thead>
              <tr>
                <th>日期</th>
                <th>总分</th>
                <th>较上次有效总分</th>
              </tr>
            </thead>
            <tbody>
              {history.series.map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td>{d.overall ?? '—'}</td>
                  <td>{d.delta === null ? '—' : (d.delta > 0 ? '+' : '') + d.delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {recorded.length > 0 && (
        <table>
          <caption>每日范例校准</caption>
          <thead>
            <tr>
              <th>日期</th>
              <th>维度</th>
              <th>符合 / 可评</th>
            </tr>
          </thead>
          <tbody>
            {recorded.flatMap((d) =>
              d.dimensions.map((v) => (
                <tr key={d.day + v.key}>
                  <td>{d.day}</td>
                  <td>{v.label}</td>
                  <td>
                    {v.raw.num} / {v.raw.den}
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
