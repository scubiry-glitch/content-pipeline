import { ActionEvidence } from './ActionEvidence';
import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { knowledgeRequest } from '../apps/knowledge/knowledgeApi';
import { useRead } from '../apps/knowledge/useKnowledgeRead';
import { axisKnowledgeLink, axisPeopleLink, axisProjectsLink, meetingTranscriptTurnLink } from './appLinks';
import type { FollowData } from '../api/scopeFollow';
import { meetingNotesApi } from '../api/meetingNotes';
import { localDay } from '../apps/meeting/calendarDay';

const axes = {
  commitment: { tab: 'commitments', link: axisPeopleLink, label: '人物轴' },
  decision: { tab: 'provenance', link: axisProjectsLink, label: '项目轴' },
  assumption: { tab: 'assumptions', link: axisKnowledgeLink, label: '知识轴' },
};
type Kind = keyof typeof axes;
type Target = { kind: Kind; id: string; text: string };
type Props = {
  kind: string;
  id: string;
  scopeId?: string | null;
  label?: string;
  expanded?: boolean;
  version?: string;
};
export const changes: Record<string, string> = {
  progresses: '汇报进展',
  completes: '完成',
  cancels: '取消',
  slipped: '延期',
  supersedes: '取代',
  reaffirms: '重申',
  based_on: '基于',
  underpins: '支撑',
  implements: '落实',
  same_as: '关联同一事项',
  confirms: '证实',
  falsifies: '证伪',
  handover: '责任移交',
  restore: '恢复跟进',
};
const states: Record<string, string> = {
  on_track: '进行中',
  done: '已完成',
  cancelled: '已取消',
  slipped: '延期',
  at_risk: '有风险',
  current: '有效',
  superseded: '已替代',
  confirmed: '已证实',
  falsified: '已证伪',
  unverified: '待验证',
};
type RecordView = {
  item: {
    text: string;
    meetingId: string;
    anchors?: number[];
    state: string;
    owner?: string;
    dueAt?: string;
  };
  events: {
    rel: string;
    status: string;
    meetingId?: string;
    turn?: number;
    effectiveAt: string;
    knownAt: string;
    newDue?: string;
    progress?: string;
    related?: Target;
    owner?: string;
  }[];
  writable?: boolean;
  transfers?: {
    id: string;
    effectiveAt: string;
    knownAt: string;
    previous: string;
    owner: string;
    status: string;
    meetingId: string;
    turn: number;
  }[];
  references: FollowData['references'];
  more: boolean;
};
export function axisTarget(kind: Kind, id: string, scope?: string | null) {
  const axis = axes[kind];
  return axis.link(axis.tab, scope) + '&ledger=' + encodeURIComponent(kind + ':' + id);
}
function Content({ kind, id, scopeId, version }: Props & { kind: Kind }) {
  const [withdrawing, select] = useState('');
  const [warning, warn] = useState('');
  const [offset, page] = useState(0);
  const [retry, reload] = useState(0);
  const read = useRead(
    useCallback(
      (signal: AbortSignal) => {
        const q = new URLSearchParams();
        if (scopeId) q.set('scopeId', scopeId);
        q.set('offset', String(offset));
        return knowledgeRequest<{ data: RecordView }>(
          '/ledger/' + kind + 's/' + encodeURIComponent(id) + '/history?' + q,
          'GET',
          signal,
        );
      },
      [kind, id, scopeId, offset, retry],
    ),
  );
  const data = read?.data?.data;
  if (!data)
    return read?.error ? (
      <span role="status">
        当前范围无法读取事项。<button onClick={() => reload(retry + 1)}>重试</button>
      </span>
    ) : (
      <span>正在读取变化…</span>
    );
  const { item, events, references } = data;
  return (
    <span
      style={{
        display: 'grid',
        gap: 7,
        padding: '10px 12px',
        borderLeft: '2px solid var(--teal, currentColor)',
        lineHeight: 1.55,
        fontSize: 13,
        overflowWrap: 'anywhere',
      }}
    >
      <strong>{item.text}</strong>
      <small>以下为当前状态。仅列出当前可见的记录，早期变更可能不完整。</small>
      <span>
        {[states[item.state] ?? item.state, item.owner, item.dueAt ? '截止 ' + localDay(item.dueAt) : null]
          .filter(Boolean)
          .join(' · ')}
      </span>
      <span>
        <Link to={meetingTranscriptTurnLink(item.meetingId, item.anchors?.[0])}>原始依据</Link> ·{' '}
        <Link to={axisTarget(kind, id, scopeId)}>{axes[kind].label}明细</Link>
      </span>
      {kind === 'commitment' && (
        <ActionEvidence key={[id, scopeId, version, retry, item.meetingId].join('/')} id={id} scopeId={scopeId} />
      )}
      {data.transfers?.map((t) => (
        <span key={t.id}>
          {t.status === 'retracted'
            ? '已撤回'
            : t.status === 'scheduled'
              ? '待生效'
              : t.status === 'blocked'
                ? '前次移交已变更，待核验'
                : '已确认'}{' '}
          · {t.previous} → {t.owner}
          {' · '}
          {new Date(t.effectiveAt).toLocaleString()} 生效 · {localDay(t.knownAt)} 记录{' '}
          <Link to={meetingTranscriptTurnLink(t.meetingId, t.turn)}>移交依据</Link>
          {data.writable &&
            t.status !== 'retracted' &&
            (withdrawing === t.id ? (
              <span>
                <button
                  onClick={async () => {
                    select('');
                    warn('');
                    try {
                      await meetingNotesApi.handover(
                        id,
                        { action: 'withdraw', eventId: t.id },
                        crypto.randomUUID(),
                      );
                      window.dispatchEvent(new Event('mn-scope-changed'));
                      reload(retry + 1);
                    } catch {
                      warn('撤回结果待核对，请重新读取。');
                    }
                  }}
                >
                  确认撤回
                </button>
                <button onClick={() => select('')}>保留移交</button>
              </span>
            ) : (
              <button onClick={() => select(t.id)}>撤销移交</button>
            ))}
        </span>
      ))}
      {warning && <span role="alert">{warning}</span>}
      {!data.transfers?.length && !events.length && <small>暂无可见变化</small>}
      {events.map((e, i) => (
        <span key={i} style={{ display: 'block', borderTop: '1px solid var(--line-2)', paddingTop: 5 }}>
          {e.status !== 'active' && <strong>待核验 · </strong>}
          {e.effectiveAt && localDay(e.effectiveAt)} {changes[e.rel] ?? e.rel}
          {e.owner && ' · ' + e.owner}
          {e.newDue && ' · 截止 ' + e.newDue.slice(0, 10)}
          {e.progress != null && ' · ' + Math.round(100 * Number(e.progress)) + '%'}
          {e.meetingId && (
            <>
              {' '}
              · <Link to={meetingTranscriptTurnLink(e.meetingId, e.turn)}>查看依据</Link>
            </>
          )}
          {e.related && (
            <>
              {' '}
              · <Link to={axisTarget(e.related.kind, e.related.id, scopeId)}>{e.related.text}</Link>
            </>
          )}
          {e.knownAt && localDay(e.knownAt) !== localDay(e.effectiveAt) && (
            <small> · {localDay(e.knownAt)} 记录</small>
          )}
        </span>
      ))}
      {(offset > 0 || data.more) && (
        <span>
          {offset > 0 && <button onClick={() => page(offset - 25)}>较新记录</button>}
          {data.more && <button onClick={() => page(offset + 25)}>更早记录</button>}
        </span>
      )}
      {references === null ? (
        <small>故事线暂不可用</small>
      ) : (
        <>
          {version && !references.some((r) => r.version === version) && (
            <strong>规划引用的依据已变化，请复核。</strong>
          )}
          {!references.length && kind !== 'assumption' && <small>当前范围暂无关联故事线</small>}
          {references.map((r) => (
            <Link
              key={r.lineId}
              to={
                '/kb/storylines?' +
                new URLSearchParams({
                  view: 'execution',
                  line: r.lineId,
                  ledger: kind + ':' + id,
                  version: r.version,
                  ...(scopeId ? { scopeId } : {}),
                })
              }
            >
              {r.label}
            </Link>
          ))}
        </>
      )}
    </span>
  );
}
function Toggle(props: Props & { kind: Kind }) {
  const [open, toggle] = useState(!!props.expanded);
  return (
    <span style={{ display: 'block', marginBlock: 4 }}>
      <button
        type="button"
        aria-expanded={open}
        style={{ fontSize: 12, color: 'inherit', cursor: 'pointer' }}
        onClick={() => toggle(!open)}
      >
        {open ? '收起变化' : (props.label ?? '查看历次变化')}
      </button>
      {open && <Content {...props} />}
    </span>
  );
}
export function LedgerHistory(props: Props) {
  const [params] = useSearchParams();
  const scopeId = props.scopeId === undefined ? params.get('scopeId') : props.scopeId;
  if (!Object.hasOwn(axes, props.kind)) return null;
  return (
    <Toggle
      key={[props.kind, props.id, scopeId].join('/')}
      {...props}
      scopeId={scopeId}
      kind={props.kind as Kind}
    />
  );
}
export function LocatedLedger({ scopeId, tab }: { scopeId?: string; tab: string }) {
  const [params] = useSearchParams();
  const [kind, id] = params.get('ledger')?.split(':') ?? [];
  if (!id || !Object.hasOwn(axes, kind) || axes[kind as Kind].tab !== tab) return null;
  return <LedgerHistory kind={kind} id={id} scopeId={scopeId} expanded />;
}
