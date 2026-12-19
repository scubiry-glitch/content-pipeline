import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { knowledgeRequest } from './knowledgeApi';
import { relationLabels } from './StorylinePerspectives';
import type { Card, Reading, StoryContext } from './storiesApi';
import './reading-list.css';

const verdicts = { read: '值得读', unclear: '待核对', repeat: '重复', unrelated: '对象不同' };
export type ReadingReview = {
  id: number;
  verdict: keyof typeof verdicts;
  reason: string;
  before: string;
  after: string;
};
type Row = Card & { reading: Reading };
const kind: Record<string, string> = {
  decision: '决定',
  commitment: '承诺',
  question: '问题',
  assumption: '假设',
  counterfactual: '备选',
  report: '汇报',
};
const reason = (r: Reading) => (r.rel ? relationLabels[r.rel] : '同一事项有新内容');

export function ReadingEvidence({ reading: r, review }: { reading: Reading; review?: ReadingReview }) {
  return (
    <div className="kb-reading-evidence">
      <strong>{reason(r)}</strong>
      {!r.rel && <span> · 持续讨论，尚未确认因果关系</span>}
      {review && (
        <div>
          AI · {verdicts[review.verdict]} · {review.reason}
        </div>
      )}
      {[r.before, r.after].map((p) => (
        <div key={p.meetingId}>
          <Link to={meetingTranscriptTurnLink(p.meetingId, p.turn)}>
            {p.at.slice(0, 10)} · {p.turn ? '原话 #' + p.turn : '会议原文'}
          </Link>
          <span>
            {p.text
              ? (kind[p.kind] ?? '事实') + ' · ' + p.text
              : p.excerpt
                ? '原文节选 · ' + p.excerpt
                : reason(r) + '，查看汇报原话'}
          </span>
        </div>
      ))}
    </div>
  );
}

export function ReadingList({
  cards,
  context,
  selected,
  enabled,
  onSelect,
  answers,
  setAnswers,
}: {
  answers: Map<string, ReadingReview>;
  setAnswers: (next: Map<string, ReadingReview>) => void;
  cards: Card[];
  context: StoryContext;
  selected: string | null;
  enabled: boolean;
  onSelect: (key: string) => void;
}) {
  const rows = cards.filter((c): c is Row => !!c.reading);

  const [preview, setPreview] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController>();
  useEffect(() => () => controller.current?.abort(), []);
  const pending = rows
    .filter(
      ({ reading: r }) => r.before.text.length >= 2 && r.after.text.length >= 2 && !answers.has(r.revision),
    )
    .slice(0, 30);
  const order = (row: Row) => {
    const v = answers.get(row.reading.revision)?.verdict;
    return v === 'read' ? 0 : !v ? 1 : v === 'unclear' ? 2 : 3;
  };
  async function send() {
    if (controller.current || !preview.length) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError('');
    try {
      const query = new URLSearchParams({ workspaceId: context.workspaceId });
      if (context.scopeId) query.set('scopeId', context.scopeId);
      const items = preview.map(({ key, reading }) => ({ key, revision: reading.revision }));
      const { data } = await knowledgeRequest<{ data: { items: ReadingReview[] } }>(
        '/knowledge/storylines/reading-review?' + query,
        'POST',
        request.signal,
        { confirmed: true, items },
      );
      if (request.signal.aborted) return;
      const next = new Map(answers);
      for (const a of data.items) next.set(items[a.id - 1].revision, a);
      setAnswers(next);
      setPreview([]);
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : '对读未完成，请重试');
    } finally {
      controller.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  if (!rows.length)
    return <p className="kb-story-message">暂无可对照的跨会变化或持续事项。新会议有依据时会自动更新。</p>;
  return (
    <div className="kb-reading-list">
      <div className="kb-reading-tools">
        <span>
          {rows.some((r) => answers.has(r.reading.revision))
            ? '本次 AI 意见优先，原目录不变'
            : '先看转折与进展，再看持续讨论'}
        </span>
        {enabled && pending.length > 0 && !preview.length && (
          <button type="button" onClick={() => setPreview(pending)}>
            AI 对读 · {pending.length} 条
          </button>
        )}
        {preview.length > 0 && (
          <section aria-label="核对外发材料">
            <p>
              通过「问」发送以下 {preview.length}{' '}
              组事实节选、日期、类型和关系，可能含人名及商业信息。仅复核本批，结果只用于本次排序。汇报原文不发送。
            </p>
            <ol>
              {preview.map(({ key, reading: r }) => (
                <li key={key}>
                  <strong>{r.rel ? reason(r) : '未确认关系'}</strong>
                  {[r.before, r.after].map((p) => (
                    <div key={p.meetingId}>
                      {p.at.slice(0, 10)} · {kind[p.kind] ?? p.kind} · {p.text}
                    </div>
                  ))}
                </li>
              ))}
            </ol>
            {error && <p role="alert">{error}</p>}
            <button type="button" disabled={busy} onClick={send}>
              {busy ? '对读中…' : '确认发送'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError('');
                setPreview([]);
              }}
            >
              取消
            </button>
          </section>
        )}
      </div>
      {rows
        .sort((a, b) => order(a) - order(b))
        .map(({ key, reading: r, label }) => {
          const result = answers.get(r.revision);
          return (
            <button
              key={key}
              type="button"
              className="kb-tree-row"
              data-story-key={key}
              aria-current={selected === key ? 'true' : undefined}
              onClick={() => onSelect(key)}
            >
              <span>{label}</span>
              <small>
                {r.after.at.slice(0, 10)} · {reason(r)}
              </small>
              {(r.after.text || r.after.excerpt) && (
                <span className="kb-reading-preview">{r.after.text || r.after.excerpt}</span>
              )}
              {result && (
                <small>
                  AI · {verdicts[result.verdict]} · {result.reason}
                </small>
              )}
            </button>
          );
        })}
    </div>
  );
}
