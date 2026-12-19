import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BASE_URL } from '../../api/client';
import { meetingTranscriptTurnLink, nodeLink } from '../../shared/appLinks';
import type { AskCitationTarget } from '../meeting/ask/askCitations';
import { MeetingAskDrawer } from '../meeting/ask/MeetingAskDrawer';
import { useAskStream } from '../meeting/ask/useAskStream';
import { isSourceKind } from './sourceKinds';
import { knowledgeHeaders, knowledgeRequest } from './knowledgeApi';
import type { StoryContext } from './storiesApi';
import './knowledge-ask.css';

interface AskContextFact {
  id: number;
  date?: string;
  kind: string;
  text: string;
  state?: string;
  owner?: string;
  citation?: { meetingId: string; turn?: number };
  source: { kind: string; id: string };
}

interface AskContextData {
  enabled: boolean;
  revision: string;
  title: string;
  goal: string;
  totalMembers: number;
  truncated: boolean;
  facts: AskContextFact[];
  prompts: string[];
}

const RESPONDENTS = [{ kind: 'meeting' as const, name: '故事线助手' }];

function contextParams(ctx: StoryContext) {
  const params = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) params.set('scopeId', ctx.scopeId);
  if (ctx.source) params.set('source', ctx.source);
  return params;
}

function factHref(fact: AskContextFact, scopeId?: string): string | null {
  if (fact.citation) return meetingTranscriptTurnLink(fact.citation.meetingId, fact.citation.turn);
  if (isSourceKind(fact.source.kind)) return nodeLink(fact.source.id, fact.source.kind, scopeId);
  return null;
}

export function StorylineAsk({
  ctx,
  lineKey,
  lineLabel,
}: {
  ctx: StoryContext;
  lineKey: string;
  lineLabel: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [data, setData] = useState<AskContextData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  const query = contextParams(ctx).toString();
  const basePath = `/knowledge/storylines/${encodeURIComponent(lineKey)}`;
  const streamUrl = `${BASE_URL.replace(/\/$/, '')}${basePath}/ask?${query}`;
  const stream = useAskStream(lineKey, {
    url: streamUrl,
    revision: data?.revision ?? '',
    headers: () => knowledgeHeaders(),
    interruptedMessage: '提问中断，请重试',
  });

  useEffect(() => () => stream.stop(), [stream.stop]);

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setConfirmed(false);
    knowledgeRequest<{ data: AskContextData }>(
      `${basePath}/ask-context?${query}`,
      'GET',
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res.data);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setData(null);
        setError((e as Error).message || '加载材料失败');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [expanded, basePath, query, reload]);

  const citations = useMemo(() => {
    const out: Record<number, AskCitationTarget> = {};
    for (const fact of data?.facts ?? []) {
      const to = factHref(fact, ctx.scopeId);
      if (to) out[fact.id] = { to };
    }
    return out;
  }, [data?.facts, ctx.scopeId]);

  const limit = stream.messages.filter((m) => !m.pending && !m.error).length > 22;
  const askQuestion = (q: string) => {
    if (!confirmed || !data?.enabled || limit || stream.loading) return;
    setDrawerOpen(true);
    void stream.send(q, RESPONDENTS, null);
  };

  const materialList = data ? (
    <details className="kb-feedback-packet">
      <summary>
        将发送的材料 · {data.facts.length} 条
        {data.truncated ? `（共 ${data.totalMembers} 条，已取最近 60 条）` : ''}
      </summary>
      <ol>
        {data.facts.map((fact) => {
          const href = factHref(fact, ctx.scopeId);
          const label = `${fact.date ? `${fact.date} · ` : ''}[${fact.kind}] ${fact.text}`;
          return (
            <li key={fact.id}>
              {href ? <Link to={href}>#{fact.id} {label}</Link> : <>#{fact.id} {label}</>}
            </li>
          );
        })}
      </ol>
    </details>
  ) : null;

  return (
    <div className="kb-story-ask">
      <button
        type="button"
        className="kb-story-ask-trigger"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? '收起提问' : '问这条线'}
      </button>

      {expanded && (
        <div className="kb-story-ask-panel">
          {loading && <p role="status">正在核对可发送的故事线材料…</p>}
          {!loading && error && (
            <p role="alert">
              {error}{' '}
              <button type="button" onClick={() => setReload((n) => n + 1)}>
                重试
              </button>
            </p>
          )}
          {!loading && !error && data && !data.enabled && (
            <p role="status">
              {data.facts.length === 0 ? '当前故事线暂无可供提问的可见材料。' : '当前环境暂不支持提问。'}
            </p>
          )}
          {!loading && !error && data?.enabled && (
            <>
              <div>
                将发送 <strong>{data.facts.length}</strong> 条已预览证据节选
                {data.truncated && `（共 ${data.totalMembers} 条，已取最近 60 条）`}
              </div>
              {materialList}
              <label className="kb-story-ask-confirm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>已核对以上材料，同意经外发检查发送到「问」（仅临时问答，不改写知识库）</span>
              </label>
              {data.prompts.length > 0 && (
                <div className="kb-story-ask-chips">
                  {data.prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={!confirmed || stream.loading || limit}
                      onClick={() => askQuestion(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
              <div className="kb-story-ask-actions">
                <button
                  type="button"
                  className="kb-story-ask-primary"
                  disabled={!confirmed}
                  onClick={() => setDrawerOpen(true)}
                >
                  开始提问
                </button>
                <button type="button" onClick={() => setReload((n) => n + 1)}>
                  刷新材料
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {drawerOpen && data && (
        <div className="kb-ask-host">
          <MeetingAskDrawer
            open
            meetingId=""
            meetingTitle={lineLabel}
            focus={null}
            onClearFocus={() => {}}
            respondents={RESPONDENTS}
            onToggleRespondent={() => {}}
            data={null}
            dataLoading={false}
            dataError={null}
            citations={citations}
            messages={stream.messages}
            loading={stream.loading}
            onSend={askQuestion}
            onStop={stream.stop}
            onClear={stream.clear}
            onClose={() => {
              stream.stop();
              setDrawerOpen(false);
            }}
            onSave={async () => ''}
            interview={{
              title: '问 · 故事线',
              placeholder: '就这条故事线的现状、演变或卡点提问…',
              tools: (
                <>
                  {materialList}
                  {!stream.loading && !limit && data.prompts.length > 0 && (
                    <div className="kb-story-ask-chips" style={{ padding: '0 14px 8px' }}>
                      {data.prompts.map((prompt) => (
                        <button key={prompt} type="button" onClick={() => askQuestion(prompt)}>
                          {prompt}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ),
              hint: limit
                ? '本次对话已达上限，请清空后继续。'
                : '回答仅基于本次已核对的材料，点击「材料 #序号」可跳转原处。对话不会写入知识库。',
              limit,
            }}
          />
        </div>
      )}
    </div>
  );
}
