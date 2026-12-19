import { Link } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { EvidenceAskButton } from './KnowledgeEvidenceAsk';
import type { Evidence } from './StorylineBoard';

type Change = { rel: string; from?: string; to: string; meetingId?: string; turn?: number; at?: string };
type Event = Change & { cross: boolean; status: 'active' | 'proposed' | 'clue' };
export type Brief = {
  current: string[];
  blockers: string[];
  next: string[];
  latest?: Change;
  lastEvent?: string;
  events: Event[];
  context: Evidence[];
};
const labels: Record<string, string> = {
  added: '新增',
  replacement: '替代决议',
  based_on: '基于',
  reaffirms: '重申',
  same_as: '同一事项',
  supersedes: '取代',
  progresses: '汇报进展',
  completes: '完成',
  cancels: '取消',
  confirms: '证实假设',
  falsifies: '证伪假设',
  resolves: '解答',
  re_raises: '再次提出',
  reuses: '复用判断',
  validates: '支持原备选',
  invalidates: '否定原备选',
  implements: '落实',
  underpins: '支撑',
  blocks: '阻塞',
  contested_by: '存在异议',
  rejected_at: '未被采纳于',
  abstracted_from: '提炼自',
  threatens: '威胁',
  affects: '影响',
  branch_of: '分支来自',
  merges_from: '汇合自',
  caused_by: '因果线索，原因是',
  depends_on: '依赖',
  conflicts_with: '与下列事项冲突',
  handover_from: '交接自',
};
function blockerLabel(f: Evidence) {
  if (f.kind === 'question') return '待确认';
  if (f.kind === 'tension') return '分歧';
  if (f.kind !== 'commitment') return '风险';
  if (!f.owner) return '责任人待定';
  if (f.state === 'slipped') return '延期';
  return f.state === 'at_risk' ? '履约风险' : '逾期';
}
function source(f: Evidence) {
  const name = f.text;
  return f.meetingId ? <Link to={meetingTranscriptTurnLink(f.meetingId, f.anchors?.[0])}>{name}</Link> : name;
}
export function BusinessBrief({
  brief,
  facts,
  title = '管理摘要',
}: {
  brief: Brief;
  facts: Evidence[];
  title?: string;
}) {
  const lookup = new Map([...brief.context, ...facts].map((f) => [f.kind + ':' + f.id, f]));
  const visible = (e: Change) => lookup.has(e.to) && (!e.from || lookup.has(e.from));
  const events = brief.events.filter(visible);
  const effective = events.filter((e) => e.status === 'active');
  const basis = effective.filter((e) => e.rel === 'based_on');
  const pending = events.filter((e) => e.status !== 'active');
  function change(e: Change) {
    const a = e.from && lookup.get(e.from),
      b = lookup.get(e.to)!;
    return (
      <>
        {e.meetingId && (
          <Link to={meetingTranscriptTurnLink(e.meetingId, e.turn)}>{e.at?.slice(0, 10) ?? '原会'}</Link>
        )}{' '}
        {a && source(a)} <b>{labels[e.rel] ?? e.rel}</b> {source(b)}
      </>
    );
  }
  function timeline(rows: Event[], heading: string) {
    if (!rows.length) return null;
    return (
      <details>
        <summary>
          {heading}（{rows.length}）
        </summary>
        <ol>
          {rows.map((e, i) => (
            <li key={i}>
              {e.status !== 'active' && <small>{e.status === 'clue' ? '原文线索' : '提议'} · </small>}
              {e.status === 'active' &&
                e.rel === 'based_on' &&
                basis.some((b) => b.to === e.to && b.from !== e.from) && <small>共同前序 · 分支线索 </small>}
              {e.status === 'active' &&
                e.rel === 'based_on' &&
                basis.some((b) => b.from === e.from && b.to !== e.to) && <small>多个依据 · 汇合线索 </small>}
              {change(e)}
            </li>
          ))}
        </ol>
      </details>
    );
  }
  function list(ids: string[], empty: string, work = false) {
    const entries = ids.flatMap((k) => lookup.get(k) ?? []);
    if (!entries.length) return <small>{empty}</small>;
    function item(f: Evidence) {
      return (
        <div key={f.kind + f.id}>
          {source(f)}
          <EvidenceAskButton
            meetingId={f.meetingId}
            meetingTitle={f.at ? `${f.at.slice(0, 10)} 来源会议` : '来源会议'}
            focus={{ kind: f.kind, title: f.text, turns: f.anchors }}
          />
          {!work && f.kind !== 'decision' && <small> · {blockerLabel(f)}</small>}
          {work && (
            <small>
              {' '}
              · {f.owner || '责任人待定'} · {f.due ? '截止 ' + f.due.slice(0, 10) : '期限待定'}
            </small>
          )}
        </div>
      );
    }
    return (
      <>
        {item(entries[0])}
        {entries.length > 1 && (
          <details>
            <summary>另有 {entries.length - 1} 项</summary>
            {entries.slice(1).map(item)}
          </details>
        )}
      </>
    );
  }
  return (
    <section className="sl-brief">
      <strong>{title}</strong>
      <dl>
        <dt>当前结论</dt>
        <dd>{list(brief.current, '暂无有效决议')}</dd>
        <dt>最新变化</dt>
        <dd>
          {brief.latest && visible(brief.latest) ? change(brief.latest) : <small>未见本期实质变化</small>}
        </dd>
        <dt>阻塞与风险</dt>
        <dd>{list(brief.blockers, '暂无已记录阻塞')}</dd>
        <dt>下一步</dt>
        <dd>{list(brief.next, '暂无未结行动或问题', true)}</dd>
      </dl>
      {timeline(
        effective.filter((e) => e.cross),
        '跨会演变',
      )}
      {timeline(
        effective.filter((e) => !e.cross),
        '会内依据与执行',
      )}
      {timeline(pending, '待核验 · 未计入结论')}
      {!!brief.context.length && <small>关联证据仅供回查，归属保持不变。</small>}
    </section>
  );
}
