import { Link } from 'react-router-dom';
import { angleHref, sourceStoryHref } from './angleApi';
import { useState } from 'react';
import { StorylineReader } from './StorylineReader';
import type { GraphContext } from './graphApi';
import {
  strategies,
  type Strategy,
  describe,
  type Operation,
  type Proposal,
  type Result,
  type PlanItem,
} from './indexPlanApi';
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
  repeat,
  swap,
  remember,
  study,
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
  repeat?: () => void;
  swap?: () => void;
  remember?: (pref: Strategy) => void;
  study: (ids: number[]) => void;
  revise: (q: string) => Promise<void>;
  preview: (ops: Operation[]) => Promise<void>;
  apply: () => Promise<void>;
  stop: () => void;
  error: string;
}) {
  const [row, focus] = useState(0);
  const [open, show] = useState(false);
  const [chosen, choose] = useState(() =>
    plan.rows.flatMap((r, i) =>
      r.warnings?.length || r.missing?.length || (plan.comparison && plan.comparison[i] !== 'same')
        ? []
        : [i],
    ),
  );
  const status = { same: '两轮一致', different: '存在分歧', single: '仅本轮提出' };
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
        {repeat && (
          <button disabled={busy} onClick={repeat} title="向 Claude 再发送一次相同材料，不附上本次答案">
            独立复核一次
          </button>
        )}
        {swap && (
          <button disabled={busy} onClick={swap}>
            切换到另一轮方案
          </button>
        )}
        {plan.preference && remember && (
          <button disabled={busy} onClick={() => remember(plan.preference!)}>
            在本机记住「{strategies[plan.preference]}」
          </button>
        )}
        {plan.question && <span>{plan.question}</span>}
        {consent && (
          <button disabled={busy} onClick={() => show(true)}>
            AI 访谈
          </button>
        )}
      </div>
      {repeat && <small>独立复核将再次发送同一份材料，不带入刚才的答案。</small>}
      {!!plan.investigate?.length && (
        <p>
          AI 希望补读「{names(plan.investigate)}」。
          <button disabled={busy} onClick={() => study(plan.investigate!)}>
            先核对补读材料
          </button>
        </p>
      )}
      {plan.comparison && (
        <p>
          两轮一致 {plan.comparison.filter((x) => x === 'same').length}{' '}
          项。仅默认勾选两轮操作、来源和归属一致且没有风险提示的建议。切换轮次会重置勾选。
        </p>
      )}
      {plan.operations.map((op, i) => {
        const r = plan.rows[i];
        return (
          <div className="kb-plan-proposal" data-active={i === row} key={i}>
            <label>
              <input
                type="checkbox"
                aria-label={'采纳第' + (i + 1) + '项'}
                checked={chosen.includes(i)}
                disabled={busy || !!r.missing?.length}
                onChange={(e) => choose(e.target.checked ? [...chosen, i] : chosen.filter((x) => x !== i))}
              />
              <strong>{describe(op, items)}</strong>
              {plan.comparison && <small className="kb-plan-status">{status[plan.comparison[i]]}</small>}
            </label>
            <button disabled={busy} onClick={() => focus(i)} aria-pressed={i === row}>
              {i === row ? '正在试读' : '试读'}
            </button>
            <p>
              {names(op.sources)}
              {op.terms && ' · 命中任一词组「' + op.terms.join('」「') + '」'}
            </p>
            {op.reason && <p>{op.reason}</p>}
            {!!r.missing?.length && (
              <p className="kb-plan-caution">
                仅有标题，补读后才能采纳。
                <button disabled={busy} onClick={() => study(r.missing!.slice(0, 12))}>
                  核对补读材料
                </button>
              </p>
            )}
            {r.warnings?.map((w) => (
              <p className="kb-plan-caution" key={w}>
                需确认 · {w}
              </p>
            ))}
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
              hint: swap
                ? '发送本轮回答和两份对照方案，确认前不会生效。'
                : '发送本轮回答和上一版方案，确认前不会生效。',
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
          hideAsk
          onSelect={() => {}}
        />
      </div>
    </section>
  );
}

export function PlanOutcome({
  ctx,
  plan,
  results,
  load,
}: {
  ctx: GraphContext;
  plan: Proposal;
  results: Result[];
  load: () => void;
}) {
  return (
    <div className="kb-plan-head" role="status">
      <strong>方案已应用</strong>
      {results.map((r, i) =>
        r.key || r.id ? (
          <Link key={i} to={r.key ? sourceStoryHref(r.key, ctx.scopeId) : angleHref(r.id!, ctx.scopeId)}>
            {plan.rows[i].card.label} ↗
          </Link>
        ) : r.archived ? (
          <span key={i}>已移出 {r.archived} 条索引</span>
        ) : null,
      )}
      <button onClick={load}>继续整理</button>
    </div>
  );
}
