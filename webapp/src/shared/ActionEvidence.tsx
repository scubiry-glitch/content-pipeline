import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { EvidencePreview, EvidenceReview } from '../api/actionEvidence';
import { actionEvidenceApi } from '../api/actionEvidence';
import { meetingTranscriptTurnLink } from './appLinks';

const labels = {
  accepted: '已承接',
  assigned: '明确指派，未确认接单',
  pending: '待确认',
  none: '未见新增任务',
};
const issues = {
  unlocated: '没有可定位的逐字引文',
  ambiguous: '同一句话出现在多处',
  conflict: '纪要与原话存在矛盾',
  incomplete: '引用位置不完整',
  limit: '引用超出本次复核范围',
};
function Reading({ name, reading, mid }: { name: string; reading: EvidenceReview['basis']; mid: string }) {
  if (!reading) return null;
  return (
    <span>
      {name} · {labels[reading.state]}
      {[reading.source, reading.response].map(
        (cite, i) =>
          cite && (
            <span key={i}>
              {' '}
              · <Link to={meetingTranscriptTurnLink(mid, cite.turn)}>第{cite.turn}轮</Link>「{cite.quote}」
            </span>
          ),
      )}
    </span>
  );
}

export function ActionEvidence({ id, scopeId }: { id: string; scopeId?: string | null }) {
  const [preview, setPreview] = useState<EvidencePreview>();
  const [result, setResult] = useState<EvidenceReview>();
  const [busy, setBusy] = useState(false);
  const [warning, warn] = useState('');
  async function load() {
    setBusy(true);
    warn('');
    try {
      setPreview((await actionEvidenceApi.preview(id, scopeId)).data);
    } catch {
      warn('当前范围暂时无法读取原话。');
    } finally {
      setBusy(false);
    }
  }
  async function review() {
    if (!preview || busy || preview.issue) return;
    setBusy(true);
    warn('');
    try {
      setResult((await actionEvidenceApi.review(id, preview.sourceVersion, scopeId)).data);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 409 || status === 404 || status === 403) {
        setPreview(undefined);
        warn('原文或访问权限可能已变化，请重新核对。');
      } else warn('复核未完成，原账本未变。可再次确认发送。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <span style={{ display: 'grid', gap: 6, justifyItems: 'start' }}>
      <button
        type="button"
        disabled={busy}
        aria-expanded={!!preview}
        onClick={
          preview
            ? () => {
                setPreview(undefined);
                setResult(undefined);
                warn('');
              }
            : load
        }
      >
        {busy ? (preview ? '正在复核…' : '正在读取…') : preview ? '收起原话' : '核对原话与承接'}
      </button>
      {warning && <span role="alert">{warning}</span>}
      {preview &&
        (preview.issue ? (
          <small>需人工核对 · {issues[preview.issue]}</small>
        ) : (
          <>
            <strong>焦点原话「{preview.focus?.quote}」</strong>
            {preview.relocated && <small>引文已在原会唯一定位，账本原标注未改动。</small>}
            <span style={{ display: 'grid', gap: 6, maxHeight: 280, overflowY: 'auto', width: '100%' }}>
              {preview.lines.map((l) => (
                <span key={l.turn}>
                  <Link to={meetingTranscriptTurnLink(preview.meetingId, l.turn)}>第{l.turn}轮</Link> ·{' '}
                  {l.kind === 'source' ? '原引用' : '后续发言'}
                  {l.speaker && ' · ' + l.speaker}　{l.text}
                </span>
              ))}
            </span>
            {result ? (
              <span role="status" style={{ display: 'grid', gap: 5 }}>
                <strong>复核建议 · {labels[result.state]}</strong>
                <Reading mid={preview.meetingId} name="原引用" reading={result.basis} />
                <Reading mid={preview.meetingId} name="含后续发言" reading={result.context} />
                {result.reason === 'invalid' && <span>模型依据无法核实，请人工核对。</span>}
                {result.reason === 'conflict' && <span>两次判断不一致或接单依据不足，请人工核对。</span>}
                <small>仅对原会发言作判断，未改动账本。</small>
              </span>
            ) : (
              <>
                <small>
                  确认后将焦点、以上原文节选、轮次和发言人编号发送给会议分析模型，最多调用两次。原文可能包含姓名和业务信息。仅供核对，不改动账本。
                </small>
                <button type="button" disabled={busy} onClick={review}>
                  确认发送并复核
                </button>
              </>
            )}
          </>
        ))}
    </span>
  );
}
