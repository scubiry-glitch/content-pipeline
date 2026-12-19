import { useRef, useState, useEffect } from 'react';
import { knowledgeHeaders } from './knowledgeApi';
import { BASE_URL } from '../../api/client';
import { MeetingAskDrawer } from '../meeting/ask/MeetingAskDrawer';
import { historyFor, useAskStream } from '../meeting/ask/useAskStream';
import { Link, useNavigate } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import type { AskCitationTarget } from '../meeting/ask/askCitations';
import { sourceStoryHref, storyAction, type Angle, type AngleControls, type AngleProposal } from './angleApi';
import type { StoryContext } from './storiesApi';
import './angle-actions.css';

const statuses: Record<string, string> = {
  disabled: '工作区尚未开启模型复核。',
  limited: '今日额度已用完。',
  in_flight: '正在生成，请稍后再试。',
  failed: '建议未通过核验，当前视角未变。',
};
const kinds: Record<string, string> = { decision: '决定', commitment: '承诺', question: '问题' };
type Props = { ctx: StoryContext; angle: Angle; view: AngleControls; refresh: () => void };
export function AngleActions({ ctx, angle, view, refresh }: Props) {
  const [open, setOpen] = useState(false);
  const params = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) params.set('scopeId', ctx.scopeId);
  const url =
    BASE_URL.replace(/\/$/, '') + '/knowledge/storylines/angles/' + angle.id + '/interview?' + params;
  const stream = useAskStream(angle.id, { url, revision: view.revision, headers: () => knowledgeHeaders() });
  const history = historyFor(stream.messages, 'meeting');
  const respondents = [{ kind: 'meeting' as const, name: '访谈助手' }];
  const start = '请根据材料开始访谈，先问我最需要澄清的一个问题。';
  const begin = () => {
    if (!confirmed || busy) return;
    setOpen(true);
    suggest(undefined);
    report('');
    if (!stream.messages.length) void stream.send(start, respondents, null);
  };
  useEffect(() => () => stream.stop(), [stream.stop]);
  const [confirmed, confirm] = useState(false);
  const [proposal, suggest] = useState<AngleProposal>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  const [mode, choose] = useState<'create' | 'merge'>(view.created ? 'merge' : 'create');
  const [target, select] = useState('');
  const [title, rename] = useState(angle.title.slice(0, 80));
  const [resetting, reset] = useState(false);
  const navigate = useNavigate();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { revision, facts } = view;
  const citations: Record<number, AskCitationTarget> = {};
  for (const f of facts) {
    if (f.citation) citations[f.id] = { to: meetingTranscriptTurnLink(f.citation.meetingId, f.citation.turn) };
  }
  const chosen = view.targets.find((t) => t.key === target);
  const limit = history.length > 22;
  const ready =
    !busy && !stream.loading && confirmed && history.some((m) => m.role === 'user' && m.content !== start);
  async function send(action: 'feedback' | 'apply' | 'reset' | 'index') {
    if (busy || (action === 'feedback' && !ready) || (action === 'apply' && !proposal)) return;
    setBusy(true);
    report('');
    try {
      if (action === 'feedback') {
        setOpen(false);
        const { data } = await storyAction<{ proposal?: AngleProposal; status: string }>(
          ctx,
          angle.id,
          action,
          { revision, history, confirmed: true },
        );
        if (!active.current) return;
        if (data.proposal) suggest(data.proposal);
        else report(statuses[data.status] ?? '没能生成建议。');
      } else if (action === 'index') {
        const command = mode === 'create' ? { mode, title: title.trim() } : { mode, target };
        const { data } = await storyAction<{ key: string }>(ctx, angle.id, action, { revision, ...command });
        if (active.current) navigate(sourceStoryHref(data.key, ctx.scopeId));
      } else {
        await storyAction(
          ctx,
          angle.id,
          action,
          action === 'reset' ? { revision } : { revision, proposal: proposal!.digest },
        );
        if (!active.current) return;
        suggest(undefined);
        stream.clear();
        reset(false);
        refresh();
        if (typeof window !== 'undefined' && window.dispatchEvent)
          window.dispatchEvent(new Event('kb-angle-edited'));
      }
    } catch (e) {
      if (active.current)
        report(
          e instanceof Error && e.message.includes('409')
            ? '依据或索引已变化，请刷新后再试。'
            : '操作未完成，请检查权限或刷新重试。',
        );
    } finally {
      if (active.current) {
        setBusy(false);
        if (action !== 'feedback') confirm(false);
      }
    }
  }
  const changes = (ids: number[], label: string) =>
    ids.length > 0 && (
      <section>
        <strong>
          {label} {ids.length} 条
        </strong>
        <ul>
          {facts
            .filter((f) => ids.includes(f.id))
            .map((f) => (
              <li key={f.id}>
                {f.date} {f.text}
              </li>
            ))}
        </ul>
      </section>
    );
  return (
    <div className="kb-angle-actions">
      <details>
        <summary>AI 访谈</summary>
        <div className="kb-angle-editor">
          {!view.enabled ? (
            <p>
              {facts.length > 60
                ? '超过 60 条事实，暂不支持整组发送。'
                : '当前环境未开放访谈，仍可阅读和固定。'}
            </p>
          ) : (
            <>
              {!proposal ? (
                <>
                  <p>让 AI 一次问一个问题，帮你澄清关注点和取舍。回答后可生成预览，确认前不会修改视角。</p>
                  <details className="kb-feedback-packet">
                    <summary>核对访谈材料 · {facts.length} 条</summary>
                    <strong>{angle.title}</strong> {angle.question}
                    <ol>
                      {facts.map((f) => (
                        <li key={f.id}>
                          {!f.selected && '未选 · '}
                          {f.date} {kinds[f.kind ?? '']} {f.text}
                        </li>
                      ))}
                    </ol>
                  </details>
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={busy}
                      onChange={(e) => confirm(e.target.checked)}
                    />{' '}
                    同意本次访谈每轮通过「问」的 Claude CLI 发送以上材料和本轮对话记录，包括生成预览。
                  </label>
                  <button type="button" disabled={!confirmed || busy} onClick={begin}>
                    {busy ? '正在生成…' : stream.messages.length ? '继续访谈' : '开始访谈'}
                  </button>
                </>
              ) : (
                <>
                  <h4>修改预览</h4>
                  <p>
                    标题　{angle.title} → {proposal.title}
                  </p>
                  <p>
                    跟踪问题　{angle.question || '未设置'} → {proposal.question}
                  </p>
                  {changes(proposal.added, '恢复')}
                  {changes(proposal.removed, '移出')}
                  {!proposal.added.length && !proposal.removed.length && <p>事实范围不变</p>}
                  <p>{proposal.reason}</p>
                  <p>预览 15 分钟内有效，只影响你的视角。新会议仍按原主题加入，可再次调整。</p>
                  <button type="button" disabled={busy} onClick={() => send('apply')}>
                    应用到我的视角
                  </button>
                  <button type="button" disabled={busy} onClick={() => suggest(undefined)}>
                    放弃建议
                  </button>
                  <button type="button" disabled={busy} onClick={begin}>
                    继续访谈
                  </button>
                </>
              )}
            </>
          )}
          {view.edited && !proposal && (
            <button type="button" disabled={busy} onClick={() => (resetting ? send('reset') : reset(true))}>
              {resetting ? '确认恢复原始视角' : '恢复原始视角'}
            </button>
          )}
        </div>
      </details>
      {open && (
        <MeetingAskDrawer
          open
          citations={citations}
          meetingId=""
          meetingTitle={angle.title}
          focus={null}
          onClearFocus={() => {}}
          respondents={respondents}
          onToggleRespondent={() => {}}
          data={null}
          dataLoading={false}
          dataError={null}
          onSave={async () => ''}
          onClear={() => {
            stream.clear();
            setOpen(false);
          }}
          onClose={() => {
            stream.stop();
            setOpen(false);
          }}
          messages={stream.messages}
          loading={stream.loading}
          onStop={stream.stop}
          onSend={(q) => {
            if (!limit && confirmed) void stream.send(q, respondents, null);
          }}
          interview={{
            limit,
            tools: (
              <details className="kb-feedback-packet">
                <summary>访谈材料 · {facts.length} 条</summary>
                <ol>
                  {facts.map((f) => (
                    <li key={f.id}>
                      {f.citation ? (
                        <Link to={meetingTranscriptTurnLink(f.citation.meetingId, f.citation.turn)}>
                          {f.date} {f.text}
                        </Link>
                      ) : (
                        <>{f.date} {f.text}</>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            ),
            hint: limit
              ? '本次访谈已达上限，请生成预览或清空重来。'
              : '发送回答继续访谈，或根据已发言内容生成预览。记录仅在当前页面保留。',
            canPreview: ready,
            onPreview: () => send('feedback'),
          }}
        />
      )}
      {view.canIndex && (
        <details>
          <summary>纳入索引</summary>
          <div className="kb-angle-editor">
            {view.created && <Link to={sourceStoryHref(view.created, ctx.scopeId)}>查看已创建的索引线</Link>}
            <p>
              将当前视角的 {facts.filter((f) => f.selected).length}{' '}
              条事实和今后匹配的事实加入共享索引，重复证据只计一次。原线及个人页签保留。
            </p>
            {proposal && <p>尚有未应用的建议，请先应用或放弃。</p>}
            <select
              aria-label="纳入方式"
              value={mode}
              onChange={(e) => choose(e.target.value as 'create' | 'merge')}
            >
              {!view.created && <option value="create">创建新故事线</option>}
              <option value="merge">归并到已有索引</option>
            </select>
            {mode === 'create' ? (
              <input
                aria-label="新故事线名称"
                maxLength={80}
                value={title}
                onChange={(e) => rename(e.target.value)}
              />
            ) : (
              <select aria-label="目标故事线" value={target} onChange={(e) => select(e.target.value)}>
                <option value="">{view.targets.length ? '请选择目标故事线' : '没有可归并的索引线'}</option>
                {view.targets.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.related ? '相关 · ' : ''}
                    {t.label} · {t.count} 份证据
                  </option>
                ))}
              </select>
            )}
            {mode === 'merge' && chosen && (
              <p>{`去重并保留已有排除设置后，预计新增 ${chosen.added} 条。今后匹配的事实将继续加入。`}</p>
            )}
            <button
              type="button"
              disabled={busy || !!proposal || (mode === 'create' ? title.trim().length < 2 : !target)}
              onClick={() => send('index')}
            >
              {mode === 'create' ? '确认创建共享索引线' : '确认归并到所选故事线'}
            </button>
          </div>
        </details>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={refresh}>
            刷新
          </button>
        </p>
      )}
    </div>
  );
}
