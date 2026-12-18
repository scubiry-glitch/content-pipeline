import { useState } from 'react';
import { Link } from 'react-router-dom';
import { knowledgeRequest } from '../apps/knowledge/knowledgeApi';
import { LedgerHistory } from './LedgerHistory';
import { meetingTranscriptTurnLink } from './appLinks';
import './business-memory.css';

const backgroundLabels = {
  same_as: '同一事项再次提及',
  related_report: '关联事项的汇报',
  storyline: '同线其他事项',
  based_on: '后续决策依据',
  reaffirms: '后续重申',
  supersedes: '后续决策已取代原决定',
} as const;
const via = {
  context: '关联背景',
  report: '此前汇报',
  decision: '关联决策',
  origin: '原会发言',
  action: '任务内容',
  storyline: '同线事项',
};
const changes = {
  progresses: '有进展',
  blocked: '受阻',
  changed: '条件或分工变化',
  completes: '已完成',
  cancels: '已取消',
  continues: '继续讨论',
  unrelated: '无关',
  uncertain: '证据不足或两次判断不一致',
};
type Line = { turn: number; text: string };
type Cite = { turn: number; quote: string };
type Prior = Cite & {
  meetingId: string;
  at: number;
  relocated?: boolean;
  kind?: keyof typeof backgroundLabels;
};
type Item = {
  id: string;
  sourceId: string;
  at: number;
  action: string;
  via: keyof typeof via;
  decision?: string;
  history: Prior[];
  context?: Prior[];
  omittedReports?: number;
  decisionReplaced?: boolean;
  origin: (Line & { kind: string })[];
  current: Line[];
  ownerPresent: boolean;
  sharedProject: boolean;
  projectGap: boolean;
  sharedEntity: boolean;
  ambiguous: boolean;
  closed: boolean;
  baseline: { rel: string; status: string }[];
};
type Comparison = {
  ids: string[];
  turns: number[];
  sources: number[];
  packet: { current: string[]; options: { source: string; detail: string }[] };
};
type View = {
  projects?: { name: string; sourceId: string; turn: number }[];
  comparison?: Comparison | null;
  items: Item[];
  sourceVersion: string;
  canRecord: boolean;
  canReview: boolean;
  more: boolean;
};
type Result = {
  commitmentId?: string;
  next?: string | null;
  change: keyof typeof changes;
  origin?: Cite;
  report?: Cite;
};
type Props = { id: string; scopeId?: string | null };
function excerpt(id: string, label: string, turn: number, text: string) {
  return (
    <p key={id + '-' + turn + '-' + label}>
      <Link to={meetingTranscriptTurnLink(id, turn)}>
        {label} · 第{turn}轮
      </Link>
      　{text}
    </p>
  );
}
function Panel({ id, scopeId }: Props) {
  const path = '/meeting-notes/meetings/' + encodeURIComponent(id) + '/business-memory';
  const query = scopeId ? '?scopeId=' + encodeURIComponent(scopeId) : '';
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [warning, warn] = useState('');
  const [result, setResult] = useState<{ id: string; reading: Result }>();
  const [saved, setSaved] = useState('');
  const [advice, setAdvice] = useState<Result>();
  async function run(item?: Item, report?: Cite, compare = false) {
    if (busy) return;
    setBusy(true);
    warn('');
    setResult(undefined);
    setSaved('');
    setAdvice(undefined);
    try {
      if (compare && view?.comparison) {
        const { data } = await knowledgeRequest<{ data: Result }>(path + query, 'POST', undefined, {
          compare: true,
          confirmed: true,
          sourceVersion: view.sourceVersion,
        });
        setAdvice(data);
        return;
      }
      if (!item || !view) {
        setView((await knowledgeRequest<{ data: View }>(path + query)).data);
        return;
      }
      const body = { commitmentId: item.id, sourceVersion: view.sourceVersion, confirmed: true };
      if (report) {
        await knowledgeRequest(path + '/progress' + query, 'POST', undefined, {
          ...body,
          turn: report.turn,
          quote: report.quote,
        });
        setView(undefined);
        setSaved('已记入进展。重新展开可查看最新履历。');
      } else {
        const { data } = await knowledgeRequest<{ data: Result }>(path + query, 'POST', undefined, body);
        setResult({ id: item.id, reading: data });
      }
    } catch {
      setView(undefined);
      warn('资料可能已变化或当前不可用，请重新展开核对。');
    } finally {
      setBusy(false);
    }
  }
  const group = view?.comparison;
  const selected = advice?.commitmentId && view?.items.find((i) => i.id === advice.commitmentId);
  return (
    <section className="mn-memory" aria-label="跨会跟进">
      <button
        type="button"
        aria-expanded={!!view}
        disabled={busy}
        onClick={() => {
          if (view) {
            setView(undefined);
            setResult(undefined);
          } else return run();
        }}
      >
        {view ? '收起跨会跟进' : '查看跨会跟进'}
      </button>
      <span role="status">{busy ? ' 处理中…' : warning || saved}</span>
      {view && (
        <>
          <p>
            {view.items.length
              ? '按原话寻找早前的承诺。以下是候选，请逐项核对。'
              : '未找到有可核对原话的候选。'}
            {view.more && ' 本次仅展示部分结果。'}
          </p>
          {!!view.projects?.length && (
            <p>
              历史项目原话（供核对）　
              {view.projects.map((p, i) => (
                <span key={p.sourceId}>
                  {i > 0 ? ' · ' : ''}
                  <Link to={meetingTranscriptTurnLink(p.sourceId, p.turn)}>{p.name}</Link>
                </span>
              ))}
            </p>
          )}
          {group && view.canReview && (
            <details>
              <summary>同一段汇报涉及多项旧任务，比较 {group.ids.length} 项</summary>
              {group.packet.current.map((text, i) => excerpt(id, '本场', group.turns[i], text))}
              {group.packet.options.map((o, i) => {
                const item = view.items.find((x) => x.id === group.ids[i]);
                return (
                  item && (
                    <div key={item.id}>
                      {excerpt(item.sourceId, '候选 ' + (i + 1), group.sources[i], o.source)}
                      <p>{o.detail}</p>
                    </div>
                  )
                );
              })}
              <p>只发送以上本场发言、候选原话和背景，调用模型一次。比较建议不会改变账本或项目归属。</p>
              <button type="button" disabled={busy} onClick={() => run(undefined, undefined, true)}>
                确认发送并比较
              </button>
              {advice && (
                <div role="status">
                  {selected && advice.origin && advice.report ? (
                    <>
                      <strong>
                        建议关联 · {selected.action} · {changes[advice.change]}
                      </strong>
                      {excerpt(selected.sourceId, '原任务依据', advice.origin.turn, advice.origin.quote)}
                      {excerpt(id, '本场依据', advice.report.turn, advice.report.quote)}
                      {advice.next && <p>原话提到的下一步 · {advice.next}</p>}
                      <LedgerHistory kind="commitment" id={selected.id} scopeId={scopeId} />
                    </>
                  ) : (
                    <p>{advice.change === 'unrelated' ? '本场与这些任务无关。' : '证据不足，暂不关联。'}</p>
                  )}
                </div>
              )}
            </details>
          )}
          {view.items.map((item) => {
            const reading = result?.id === item.id ? result.reading : undefined;
            const flags = [
              via[item.via],
              item.via !== 'report' && !!item.history.length && '有此前汇报',
              item.via !== 'context' && !!item.context?.length && '有关联背景',
              item.ownerPresent && '负责人参会',
              item.sharedProject && '同项目',
              item.sharedEntity && '同主体',
              item.projectGap ? '仅一场已归项目' : item.ambiguous && '归属待辨',
              item.decisionReplaced && '原决定已被取代',
              item.closed && '已结项',
              !!item.baseline.length && '已有关系记录',
            ].filter(Boolean);
            return (
              <details key={item.id}>
                <summary>
                  {item.action}{' '}
                  <small>
                    {new Date(item.at).toLocaleDateString('zh-CN')} · {flags.join(' · ')}
                  </small>
                </summary>
                <LedgerHistory kind="commitment" id={item.id} scopeId={scopeId} />
                {item.decision && <p>原会决策 · {item.decision}</p>}
                {item.origin.map((l) =>
                  excerpt(item.sourceId, l.kind === 'source' ? '原会' : '后续发言', l.turn, l.text),
                )}
                {!!item.context?.length && <p>关联背景只供核对，不代表本任务已取得进展。</p>}
                {[...item.history, ...(item.context ?? [])]
                  .sort((a, b) => a.at - b.at)
                  .map((h) =>
                    excerpt(
                      h.meetingId,
                      [
                        new Date(h.at).toLocaleDateString('zh-CN'),
                        h.kind ? '背景 · ' + backgroundLabels[h.kind] : '此前汇报',
                        h.relocated && '引文已重新定位',
                      ]
                        .filter(Boolean)
                        .join(' · '),
                      h.turn,
                      h.quote,
                    ),
                  )}
                {!!item.omittedReports && (
                  <p>另有 {item.omittedReports} 场汇报未展开，可在承诺履历中核对。</p>
                )}
                {item.current.map((l) => excerpt(id, '本场', l.turn, l.text))}
                {view.canReview && (
                  <>
                    <p>
                      确认后将本项任务、关联决策及以上原话和关联背景节选发送给配置的模型，最多两次。结果仅供复核。
                    </p>
                    <button type="button" disabled={busy} onClick={() => run(item)}>
                      确认发送并核对
                    </button>
                  </>
                )}
                {reading && (
                  <div role="status">
                    <strong>建议 · {changes[reading.change]}</strong>
                    {reading.origin &&
                      excerpt(item.sourceId, '原任务依据', reading.origin.turn, reading.origin.quote)}
                    {reading.report && excerpt(id, '本场依据', reading.report.turn, reading.report.quote)}
                    {reading.change === 'progresses' &&
                      reading.report &&
                      view.canRecord &&
                      !item.closed &&
                      !item.ambiguous &&
                      !item.baseline.length && (
                        <p>
                          核实两段话指向同一事项后，可将本场引文加入承诺履历。任务状态保持不变。{' '}
                          <button type="button" disabled={busy} onClick={() => run(item, reading.report)}>
                            确认记入进展
                          </button>
                        </p>
                      )}
                  </div>
                )}
              </details>
            );
          })}
        </>
      )}
    </section>
  );
}
export function BusinessMemory(props: Props) {
  return <Panel key={props.id + '-' + (props.scopeId ?? '')} {...props} />;
}
