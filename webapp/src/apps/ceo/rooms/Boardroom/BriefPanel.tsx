// Boardroom · 预读包（G-B6：②预读包草稿 / ⑥一页纸套版 / ⑦历史档案 合并为一个面板三 tab）
// 数据源：一次 /briefs 供养「目录」与「场次」；「一页纸」切到该 tab 才拉 /one-pager。
// 之前三个面板各发一条 /briefs，同一张 ceo_briefs 被查三遍。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelectedScopes } from '../../shared/ScopePicker';
import { buildScopeQuery } from '../../_apiAdapters';
import { EmptyHint } from '../_shared/DataState';
import { RunProgressPanel } from '../../shared/RunProgressPanel';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { stripBriefRefCodes } from './boardroomText';

const BRIEFS = '/api/v1/ceo/boardroom/briefs';

interface TocSection {
  num?: string;
  section?: string;
  title?: string;
  pages?: string;
  future_tagged?: boolean;
}

interface BriefItem {
  id: string;
  scope_id: string;
  board_session: string | null;
  version: number | null;
  page_count: number | null;
  status: string | null;
  toc: TocSection[] | string | null;
  generated_at: string | null;
  updated_at: string;
}

interface OnePager {
  title: string;
  subtitle: string;
  body_md: string | null;
  sources_footer: string;
  version: number;
}

interface BriefsPayload {
  items?: BriefItem[];
  total?: number;
  truncated?: boolean;
}

type Tab = 'toc' | 'onepager' | 'sessions';

function parseToc(raw: BriefItem['toc']): TocSection[] {
  if (Array.isArray(raw)) return raw as TocSection[];
  if (typeof raw === 'string') {
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? (v as TocSection[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

const PAPER = {
  background: 'linear-gradient(180deg, #F3ECDD 0%, #E8DDC2 100%)',
  color: '#1A1410',
  padding: '20px 24px',
  borderRadius: 4,
  fontFamily: 'var(--serif)',
  position: 'relative' as const,
  overflow: 'hidden' as const,
};
const PAPER_RULE = {
  position: 'absolute' as const,
  top: 0,
  left: 0,
  right: 0,
  height: 3,
  background: '#D4A84B',
};
const PAPER_META = {
  fontFamily: 'var(--mono)',
  fontSize: 9.5,
  letterSpacing: '0.25em',
  color: 'rgba(26,20,16,0.55)',
  textTransform: 'uppercase' as const,
};

function TabButton({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: '7px 14px',
        border: `1px solid ${active ? '#D4A84B' : 'rgba(212,168,75,0.22)'}`,
        background: active ? 'rgba(212,168,75,0.15)' : 'transparent',
        color: active ? '#F0E8D6' : 'rgba(240,232,214,0.62)',
        fontFamily: 'var(--serif)',
        fontStyle: active ? 'normal' : 'italic',
        fontSize: 12.5,
        fontWeight: active ? 600 : 500,
        borderRadius: 4,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

export function BriefPanel() {
  const scopeIds = useSelectedScopes();
  const scopeKey = scopeIds.join(',');
  const multiScope = scopeIds.length > 1;

  const [tab, setTab] = useState<Tab>('toc');
  const [briefs, setBriefs] = useState<BriefItem[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [state, setState] = useState<'loading' | 'ok' | 'empty' | 'failed'>('loading');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [activeSession, setActiveSession] = useState<string>('');

  const [onePager, setOnePager] = useState<OnePager | null>(null);
  const [onePagerState, setOnePagerState] = useState<'idle' | 'loading' | 'ok' | 'empty' | 'failed'>('idle');

  const [regenerating, setRegenerating] = useState(false);
  const [regenMsg, setRegenMsg] = useState<string | null>(null);
  const [regenErr, setRegenErr] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);

  // 唯一的一条 /briefs：目录与场次共用
  const loadBriefs = useCallback(async (): Promise<void> => {
    try {
      const r = await fetch(`${BRIEFS}${buildScopeQuery(scopeIds)}`);
      if (!r.ok) {
        setState('failed');
        setErrorMsg(`读取失败（HTTP ${r.status}）`);
        return;
      }
      const d = (await r.json()) as BriefsPayload;
      const items = d.items ?? [];
      setBriefs(items);
      setTotal(typeof d.total === 'number' ? d.total : items.length);
      setTruncated(Boolean(d.truncated));
      setState(items.length === 0 ? 'empty' : 'ok');
      const first = items[0]?.board_session ?? '';
      setActiveSession((prev) => (items.some((b) => (b.board_session ?? '未分类') === prev) ? prev : items[0] ? (items[0].board_session ?? '未分类') : first));
    } catch (e) {
      setState('failed');
      setErrorMsg(`读取失败：${e instanceof Error ? e.message : '网络异常'}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    void loadBriefs().then(() => { if (cancelled) return; });
    return () => { cancelled = true; };
  }, [loadBriefs]);

  // 一页纸惰性：只在这一 tab 上拉，且每次换范围只拉一次
  useEffect(() => {
    if (tab !== 'onepager') return;
    let cancelled = false;
    setOnePagerState('loading');
    fetch(`/api/v1/ceo/boardroom/one-pager${buildScopeQuery(scopeIds)}`)
      .then(async (r) => {
        if (cancelled) return;
        if (r.status === 404) {
          setOnePager(null);
          setOnePagerState('empty');
          return;
        }
        if (!r.ok) {
          setOnePager(null);
          setOnePagerState('failed');
          return;
        }
        setOnePager((await r.json()) as OnePager);
        setOnePagerState('ok');
      })
      .catch(() => {
        if (cancelled) return;
        setOnePager(null);
        setOnePagerState('failed');
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, scopeKey]);

  const handleRegenerate = async () => {
    if (multiScope) return; // 按钮已禁用，这里只是兜底
    setRegenerating(true);
    setRegenMsg(null);
    setRegenErr(false);
    setRunId(null);
    try {
      const res = await fetch(`${BRIEFS}/regenerate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scopeId: scopeIds[0] }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; runId?: string; error?: string; message?: string }
        | null;
      if (!res.ok || !data?.runId) {
        setRegenErr(true);
        setRegenMsg(
          data?.message ??
            (res.status === 409
              ? '当前范围还没有预读包草稿，无法重新汇编'
              : `入队失败（HTTP ${res.status}）${data?.error ? ` · ${data.error}` : ''}`),
        );
        return;
      }
      setRunId(data.runId);
      setRegenMsg('已入队，正在重新汇编…');
    } catch {
      setRegenErr(true);
      setRegenMsg('网络异常，请稍后重试');
    } finally {
      setRegenerating(false);
    }
  };

  const latest = useMemo(() => {
    const withToc = briefs.find((b) => parseToc(b.toc).length > 0);
    return withToc ?? briefs[0] ?? null;
  }, [briefs]);

  const sessions = useMemo(() => {
    const map: Record<string, BriefItem[]> = {};
    for (const b of briefs) {
      const k = b.board_session ?? '未分类';
      (map[k] ??= []).push(b);
    }
    return map;
  }, [briefs]);
  const sessionKeys = Object.keys(sessions);

  if (state === 'loading') {
    return <div style={{ fontSize: 13, color: 'rgba(240,232,214,0.5)', fontStyle: 'italic' }}>加载…</div>;
  }
  if (state === 'failed') {
    return <EmptyHint>{errorMsg || '读取失败'}</EmptyHint>;
  }
  if (state === 'empty') {
    return <EmptyHint>还没有董事会简报 · 董事会前运行一次 boardroom 分析生成</EmptyHint>;
  }

  const toc = latest ? parseToc(latest.toc) : [];
  const totalPages = latest?.page_count ?? toc.length * 2;

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <TabButton active={tab === 'toc'} label="📑 预读包目录" onClick={() => setTab('toc')} />
        <TabButton active={tab === 'onepager'} label="📄 一页纸" onClick={() => setTab('onepager')} />
        <TabButton active={tab === 'sessions'} label="🗂 历史场次" onClick={() => setTab('sessions')} />
      </div>

      {truncated && (
        <div style={{ marginBottom: 10, fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(196,106,80,0.9)' }}>
          仅显示最新 {briefs.length} 份，共 {total} 份（更早的未加载）
        </div>
      )}

      {tab === 'toc' && (
        <div style={PAPER}>
          <div style={PAPER_RULE} />
          <div style={PAPER_META}>
            {latest?.board_session ?? '?'} · {String(latest?.status ?? 'draft').toUpperCase()} v0.{toc.length || 1}
          </div>
          <div style={{ fontStyle: 'italic', fontSize: 16, fontWeight: 600, marginTop: 6, marginBottom: 14, lineHeight: 1.4 }}>
            下次董事会预读包 · 自动汇编自 {toc.length} 章 / {totalPages} 页
          </div>
          {toc.length === 0 ? (
            <div style={{ fontSize: 12.5, fontStyle: 'italic', color: 'rgba(26,20,16,0.65)' }}>
              这份简报还没有目录（toc 为空），无法呈现章节。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {toc.slice(0, 12).map((s, i) => {
                const title = String(s.title ?? s.section ?? '—');
                const highlight = s.future_tagged || /兜底|风险|悬空|拍板|矛盾|裸奔/.test(title);
                return (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: 10,
                      padding: '6px 0',
                      borderBottom: '1px dotted rgba(26,20,16,0.18)',
                      fontWeight: highlight ? 700 : 500,
                      color: highlight ? '#A8451E' : 'inherit',
                    }}
                  >
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#D4A84B', fontWeight: 600, width: 22 }}>
                      {s.num ?? String(i + 1).padStart(2, '0')}
                    </span>
                    <span style={{ flex: 1, fontSize: 13 }}>{title}</span>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(26,20,16,0.45)' }}>
                      {s.pages ?? ''}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid rgba(26,20,16,0.12)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: regenErr ? '#A8451E' : 'rgba(26,20,16,0.5)', letterSpacing: '0.15em' }}>
              {regenErr
                ? `⚠ ${regenMsg}`
                : multiScope
                ? '重新汇编一次只能重新汇编一个范围：请把范围选择器收到单个范围'
                : regenMsg ?? `${totalPages} PAGES · ${toc.length} CHAPTERS`}
            </span>
            <button
              type="button"
              disabled={regenerating || multiScope}
              onClick={() => void handleRegenerate()}
              title={multiScope ? '后端一次只接受一个 scopeId，多选会返回 409' : undefined}
              style={{
                border: '1px solid rgba(168,69,30,0.45)',
                background: 'rgba(168,69,30,0.06)',
                color: multiScope ? 'rgba(168,69,30,0.45)' : '#A8451E',
                borderRadius: 3,
                padding: '3px 10px',
                fontStyle: 'italic',
                fontSize: 12,
                cursor: regenerating || multiScope ? 'default' : 'pointer',
              }}
            >
              {regenerating ? '汇编中…' : '↻ 重新汇编预读包'}
            </button>
          </div>
        </div>
      )}

      {tab === 'onepager' && (
        onePagerState === 'loading' ? (
          <div style={{ fontSize: 13, color: 'rgba(240,232,214,0.5)', fontStyle: 'italic' }}>加载…</div>
        ) : onePagerState === 'failed' ? (
          <EmptyHint>一页纸读取失败，稍后重试</EmptyHint>
        ) : (
          <div style={PAPER}>
            <div style={PAPER_RULE} />
            <div style={PAPER_META}>
              {latest?.board_session ?? 'BOARD'} · v{onePager?.version ?? latest?.version ?? 1} · {latest?.status ?? 'draft'}
            </div>
            <div style={{ fontStyle: 'italic', fontSize: 17, fontWeight: 600, margin: '6px 0', lineHeight: 1.4 }}>
              {onePager?.title ?? `${latest?.board_session ?? '董事会简报'} · 一页纸摘要`}
            </div>
            {onePager?.subtitle && (
              <div style={{ fontSize: 11.5, color: 'rgba(26,20,16,0.6)', marginBottom: 12 }}>{onePager.subtitle}</div>
            )}
            {onePager?.body_md ? (
              <div style={{ fontSize: 13, lineHeight: 1.7, color: 'rgba(26,20,16,0.88)', maxHeight: 340, overflowY: 'auto', overflowWrap: 'anywhere' }}>
                {/* body_md 是模型生成的 markdown：按 GFM 渲染，不开 raw HTML */}
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={ONE_PAGER_MD}>{stripBriefRefCodes(onePager.body_md)}</ReactMarkdown>
              </div>
            ) : toc.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {toc.slice(0, 6).map((s, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: 8,
                      fontSize: 12.5,
                      color: s.future_tagged ? '#A8451E' : 'inherit',
                      fontWeight: s.future_tagged ? 600 : 500,
                    }}
                  >
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: '#9E7423', width: 20 }}>
                      {s.num ?? String(i + 1).padStart(2, '0')}
                    </span>
                    <span style={{ flex: 1 }}>{s.title ?? s.section ?? '—'}</span>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(26,20,16,0.5)' }}>{s.pages ?? ''}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: 'rgba(26,20,16,0.65)', fontStyle: 'italic' }}>当前简报尚无正文内容。</div>
            )}
            {onePager?.sources_footer && (
              <div style={{ marginTop: 12, paddingTop: 8, borderTop: '1px solid rgba(26,20,16,0.14)', fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(26,20,16,0.5)' }}>
                {onePager.sources_footer}
              </div>
            )}
          </div>
        )
      )}

      {tab === 'sessions' && (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            {sessionKeys.map((k) => {
              const isActive = k === activeSession;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setActiveSession(k)}
                  style={{
                    padding: '6px 12px',
                    border: `1px solid ${isActive ? '#D4A84B' : 'rgba(212,168,75,0.25)'}`,
                    background: isActive ? 'rgba(212,168,75,0.16)' : 'transparent',
                    color: isActive ? '#F0E8D6' : 'rgba(240,232,214,0.65)',
                    fontFamily: 'var(--serif)',
                    fontStyle: isActive ? 'normal' : 'italic',
                    fontSize: 12,
                    fontWeight: isActive ? 600 : 500,
                    borderRadius: 4,
                    cursor: 'pointer',
                  }}
                >
                  {k}
                  <span style={{ marginLeft: 6, fontFamily: 'var(--mono)', fontSize: 9.5, fontStyle: 'normal', fontWeight: 400, opacity: 0.65 }}>
                    {sessions[k].length}
                  </span>
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(sessions[activeSession] ?? []).map((b) => (
              <div
                key={b.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '60px 1fr auto auto',
                  gap: 14,
                  alignItems: 'center',
                  padding: '8px 12px',
                  background: 'rgba(212,168,75,0.04)',
                  border: '1px solid rgba(212,168,75,0.18)',
                  borderLeft: `3px solid ${b.status === 'sent' ? '#6A9A5C' : b.status === 'draft' ? '#D4A84B' : 'rgba(212,168,75,0.35)'}`,
                  borderRadius: '0 3px 3px 0',
                  fontSize: 12,
                }}
              >
                <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: '#D4A84B', fontWeight: 600 }}>
                  v{b.version ?? '?'}
                </span>
                <span style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', color: '#F0E8D6' }}>
                  {b.page_count ?? '?'} 页 · {new Date(b.updated_at).toLocaleDateString('zh-CN')}
                </span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(240,232,214,0.55)' }}>
                  {b.generated_at ? '已生成' : '草稿'}
                </span>
                <span
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: 10,
                    padding: '2px 9px',
                    background:
                      b.status === 'sent' ? 'rgba(106,154,92,0.18)' : b.status === 'draft' ? 'rgba(212,168,75,0.18)' : 'rgba(240,232,214,0.1)',
                    color:
                      b.status === 'sent' ? '#A6CC9A' : b.status === 'draft' ? '#D4A84B' : 'rgba(240,232,214,0.55)',
                    borderRadius: 99,
                    letterSpacing: 0.2,
                  }}
                >
                  {b.status ?? '—'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 任务结果跟踪：不再只提示「约 30 秒后刷新」，失败原因直接可见 */}
      {runId && (
        <RunProgressPanel
          key={runId}
          runId={runId}
          tone="#D4A84B"
          onCompleted={(run) => {
            setRunId(null);
            if (run.state === 'succeeded') {
              setRegenErr(false);
              setRegenMsg('预读包已重新汇编');
              void loadBriefs();
            } else {
              setRegenErr(true);
              const why = run.metadata?.ceoResult?.message ?? run.error_message ?? '未知原因';
              setRegenMsg(`重新汇编失败：${why}`);
            }
          }}
        />
      )}
    </div>
  );
}

/** 一页纸正文的 markdown 样式：纸面上紧凑排版（标题、列表、表格、引用） */
const ONE_PAGER_MD: Components = {
  h1: ({ children }) => <div style={{ fontSize: 15, fontWeight: 700, margin: '12px 0 6px' }}>{children}</div>,
  h2: ({ children }) => <div style={{ fontSize: 14, fontWeight: 700, margin: '12px 0 5px', color: '#7A5A1C' }}>{children}</div>,
  h3: ({ children }) => <div style={{ fontSize: 13.5, fontWeight: 600, margin: '10px 0 4px' }}>{children}</div>,
  h4: ({ children }) => <div style={{ fontSize: 13, fontWeight: 600, margin: '8px 0 4px' }}>{children}</div>,
  p: ({ children }) => <p style={{ margin: '0 0 8px' }}>{children}</p>,
  ul: ({ children }) => <ul style={{ margin: '0 0 8px', paddingLeft: 20 }}>{children}</ul>,
  ol: ({ children }) => <ol style={{ margin: '0 0 8px', paddingLeft: 22 }}>{children}</ol>,
  li: ({ children }) => <li style={{ margin: '2px 0' }}>{children}</li>,
  blockquote: ({ children }) => <blockquote style={{ margin: '0 0 8px', padding: '2px 10px', borderLeft: '3px solid rgba(158,116,35,0.5)', color: 'rgba(26,20,16,0.7)' }}>{children}</blockquote>,
  hr: () => <hr style={{ border: 0, borderTop: '1px solid rgba(26,20,16,0.14)', margin: '10px 0' }} />,
  table: ({ children }) => <table style={{ borderCollapse: 'collapse', width: '100%', margin: '0 0 10px', fontSize: 12 }}>{children}</table>,
  th: ({ children }) => <th style={{ textAlign: 'left', padding: '4px 6px', borderBottom: '1px solid rgba(26,20,16,0.25)', fontWeight: 600 }}>{children}</th>,
  td: ({ children }) => <td style={{ padding: '4px 6px', borderBottom: '1px solid rgba(26,20,16,0.1)', verticalAlign: 'top' }}>{children}</td>,
  code: ({ children }) => <code style={{ fontFamily: 'var(--mono)', fontSize: 11.5, background: 'rgba(26,20,16,0.06)', padding: '0 4px', borderRadius: 2 }}>{children}</code>,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer" style={{ color: '#7A5A1C' }}>{children}</a>,
};
