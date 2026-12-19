import { useState } from 'react';
import { StorylineReader } from './StorylineReader';
import type { GraphContext } from './graphApi';
import { describe, type Operation, type Proposal, type PlanItem } from './indexPlanApi';
import { MeetingAskDrawer } from '../meeting/ask/MeetingAskDrawer';
import type { AskMessage } from '../meeting/ask/useAskStream';
import './storyline-workspace.css';
import './angle-actions.css';

export function IndexPlanReview({
  ctx,
  items,
  plan,
  busy,
  consent,
  previous,
  revise,
  preview,
  apply,
  stop,
  error,
}: {
  ctx: GraphContext;
  items: PlanItem[];
  plan: Proposal;
  busy: boolean;
  consent: boolean;
  previous: Operation[];
  revise: (q: string) => Promise<void>;
  preview: (ops: Operation[]) => Promise<void>;
  apply: () => Promise<void>;
  stop: () => void;
  error: string;
}) {
  const [row, focus] = useState(0);
  const [open, show] = useState(false);
  const [chosen, choose] = useState(plan.operations.map((_, i) => i));
  const names = (ids: number[]) => ids.map((id) => items[id - 1]?.title).join('、');
  const message = plan.operations
    .map((op, i) => `${i + 1}. ${describe(op, items)}\n${op.reason ?? names(op.sources)}`)
    .join('\n\n');
  const messages: AskMessage[] = [
    { id: 'q', role: 'assistant', content: message + '\n\n' + (plan.question || '希望怎么调整这些安排？') },
  ];
  if (error) messages.push({ id: 'err', role: 'assistant', content: error, error: true });
  const selected = plan.operations.filter((_, i) => chosen.includes(i));
  const changes = selected.filter((o) => o.mode !== 'keep');
  const shared = changes.some((o) => o.mode !== 'pin');
  return (
    <section aria-label="索引方案预览" className="kb-plan-review">
      <div className="kb-plan-head">
        <h3>变更预览 · {plan.operations.length} 项</h3>
        {previous.length > 0 && (
          <details>
            <summary>对照上一版</summary>
            <ol>
              {previous.map((op, i) => (
                <li key={i}>
                  {describe(op, items)} · {names(op.sources)}
                </li>
              ))}
            </ol>
          </details>
        )}
        {plan.question && <span>{plan.question}</span>}
        {consent && (
          <button disabled={busy} onClick={() => show(true)}>
            AI 访谈
          </button>
        )}
      </div>
      {plan.operations.map((op, i) => {
        const r = plan.rows[i];
        return (
          <div className="kb-plan-proposal" data-active={i === row} key={i}>
            <label>
              <input
                type="checkbox"
                aria-label={'采纳第' + (i + 1) + '项'}
                checked={chosen.includes(i)}
                disabled={busy}
                onChange={(e) => choose(e.target.checked ? [...chosen, i] : chosen.filter((x) => x !== i))}
              />
              <strong>{describe(op, items)}</strong>
            </label>
            <button disabled={busy} onClick={() => focus(i)} aria-pressed={i === row}>
              {i === row ? '正在试读' : '试读'}
            </button>
            <p>
              {names(op.sources)}
              {op.terms && ' · 命中任一词组「' + op.terms.join('」「') + '」'}
            </p>
            {op.reason && <p>{op.reason}</p>}
            <small>
              {op.mode === 'archive'
                ? '只移出目录，原线继续生长'
                : op.mode === 'keep'
                  ? '保持原状'
                  : op.mode === 'merge'
                    ? `原有 ${r.before} 条，新增 ${r.added} 条，共 ${r.total} 条`
                    : `共 ${r.total} 条证据`}
              {!!r.duplicates && ` · 去重 ${r.duplicates} 条`}
              {!!r.blocked && ` · 保留人工排除 ${r.blocked} 条`}
              {!!r.filtered && ` · 分支外 ${r.filtered} 条`}
            </small>
          </div>
        );
      })}
      <div className="kb-plan-head">
        <span>
          {!changes.length
            ? '没有待应用的调整'
            : shared
              ? '包含共享目录变更，保留原线。后续匹配证据会自动加入。'
              : '仅固定到我的页签，按最新来源动态更新。'}
        </span>
        {selected.length === plan.operations.length ? (
          <button className="kb-plan-primary" disabled={busy || !changes.length} onClick={apply}>
            确认应用所选方案
          </button>
        ) : (
          <button disabled={busy || !selected.length} onClick={() => preview(selected)}>
            重新预览所选 {selected.length} 项
          </button>
        )}
      </div>
      {open && (
        <div className="kb-angle-actions">
          <MeetingAskDrawer
            open
            interview={{
              tools: null,
              hint: '发送后按这次回答和上一版方案重新规划，确认前不会生效。',
              onPreview: () => show(false),
              canPreview: true,
              limit: false,
              previewLabel: '查看方案',
            }}
            meetingId=""
            meetingTitle="AI 索引规划"
            focus={null}
            onClearFocus={() => {}}
            respondents={[{ kind: 'meeting', name: '规划助手' }]}
            onToggleRespondent={() => {}}
            data={null}
            dataLoading={false}
            dataError={null}
            messages={messages}
            loading={busy}
            onStop={stop}
            onClear={() => {
              stop();
              show(false);
            }}
            onClose={() => {
              stop();
              show(false);
            }}
            onSend={revise}
            onSave={async () => ''}
          />
        </div>
      )}
      <div className="kb-plan-reader">
        <StorylineReader
          key={plan.rows[row].card.key}
          context={ctx}
          card={plan.rows[row].card}
          onSelect={() => {}}
        />
      </div>
    </section>
  );
}
