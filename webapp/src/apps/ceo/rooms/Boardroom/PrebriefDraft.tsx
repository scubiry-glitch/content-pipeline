// Boardroom · ② 预读包草稿 (paper TOC)
// 数据源: /api/v1/ceo/boardroom/briefs → items[0].toc (boardroom-brief-toc 写入)
// fallback: forceMock=true 或 API 空时, 用 _boardroomFixtures.PREBRIEF

import { useCallback, useEffect, useMemo, useState } from 'react';
import { PREBRIEF } from './_boardroomFixtures';
import { useGlobalScope } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { EmptyHint } from '../_shared/DataState';
import { RunProgressPanel } from '../../shared/RunProgressPanel';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';

interface BriefItem {
  id: string;
  scope_id: string;
  board_session: string | null;
  page_count: number | null;
  status: string | null;
  toc: any;
  body_md: string | null;
  generated_at: string | null;
}

interface PrebriefSection {
  num: string;
  title: string;
  pages: string;
  highlight?: boolean;
}

interface PrebriefView {
  meta: string;
  title: string;
  sections: PrebriefSection[];
  footer: string;
}

function adapt(brief: BriefItem): PrebriefView {
  // toc 形态可能为 string 或数组; 数组中元素含 section/title/pages/summary
  let toc: any[] = [];
  if (Array.isArray(brief.toc)) toc = brief.toc;
  else if (typeof brief.toc === 'string') {
    try { toc = JSON.parse(brief.toc); } catch { /* ignore */ }
  }
  const sections: PrebriefSection[] = toc.slice(0, 8).map((t, i) => {
    const num = String(i + 1).padStart(2, '0');
    const title = String(t.section ?? t.title ?? '?');
    const pages = String(t.pages ?? `p.${i * 2 + 2}-${i * 2 + 3}`);
    // 命中关键词标 highlight
    const highlight = /兜底|风险|悬空|拍板|矛盾|裸奔/.test(title);
    return { num, title, pages, highlight };
  });
  const meta = `${brief.board_session ?? '?'} · ${(brief.status ?? 'DRAFT').toUpperCase()} v0.${(toc.length || 1)}`;
  const totalPages = brief.page_count ?? toc.length * 2;
  return {
    meta,
    title: `下次董事会预读包 · 自动汇编自 ${toc.length} 章 / ${totalPages} 页`,
    sections,
    footer: `${totalPages} PAGES · ${toc.length} CHAPTERS`,
  };
}

export function PrebriefDraft() {
  const forceMock = useForceMock();
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [brief, setBrief] = useState<BriefItem | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenMsg, setRegenMsg] = useState<string | null>(null);
  const [regenErr, setRegenErr] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);

  const fetchBrief = useCallback(async (): Promise<BriefItem | null> => {
    try {
      const r = await fetch(`/api/v1/ceo/boardroom/briefs${buildScopeQuery(scopeIds)}`);
      const d = await r.json();
      const items = (d?.items as BriefItem[]) ?? [];
      // 取第一个有 toc 且非空的 brief
      return items.find((b) => b.toc && (Array.isArray(b.toc) ? b.toc.length > 0 : true)) ?? items[0] ?? null;
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  const handleRegenerate = async () => {
    setRegenerating(true);
    setRegenMsg(null);
    setRegenErr(false);
    setRunId(null);
    try {
      const res = await fetch('/api/v1/ceo/boardroom/briefs/regenerate', {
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

  useEffect(() => {
    if (forceMock) return;
    let cancelled = false;
    fetchBrief().then((b) => {
      if (cancelled) return;
      setBrief(b);
      setLoaded(true);
    });
    return () => { cancelled = true; };
  }, [fetchBrief, forceMock]);

  const view = useMemo<PrebriefView | null>(() => {
    if (forceMock) return PREBRIEF;
    if (!brief) return null;
    const adapted = adapt(brief);
    return adapted.sections.length === 0 ? null : adapted;
  }, [forceMock, brief]);

  if (!view) {
    return <EmptyHint>{loaded ? '还没有预读包 · 董事会前运行一次 boardroom 分析生成' : '加载中…'}</EmptyHint>;
  }

  return (
    <>
    <div
      style={{
        background: 'linear-gradient(180deg, #F3ECDD 0%, #E8DDC2 100%)',
        color: '#1A1410',
        padding: '20px 24px',
        borderRadius: 4,
        fontFamily: 'var(--serif)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: '#D4A84B' }} />
      <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: '0.25em', color: 'rgba(26,20,16,0.55)', textTransform: 'uppercase' }}>
        {view.meta}
      </div>
      <div style={{ fontStyle: 'italic', fontSize: 16, fontWeight: 600, marginTop: 6, marginBottom: 14, lineHeight: 1.4 }}>
        {view.title}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {view.sections.map((s, idx) => (
          <div
            key={`${s.num}-${idx}`}
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 10,
              padding: '6px 0',
              borderBottom: '1px dotted rgba(26,20,16,0.18)',
              fontWeight: s.highlight ? 700 : 500,
              color: s.highlight ? '#A8451E' : 'inherit',
            }}
          >
            <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#D4A84B', fontWeight: 600, width: 22 }}>
              {s.num}
            </span>
            <span style={{ flex: 1, fontSize: 13 }}>{s.title}</span>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(26,20,16,0.45)' }}>
              {s.pages}
            </span>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid rgba(26,20,16,0.12)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: regenErr ? '#A8451E' : 'rgba(26,20,16,0.5)', letterSpacing: '0.15em' }}>
          {regenErr ? `⚠ ${regenMsg}` : regenMsg ?? view.footer}
        </span>
        <button
          type="button"
          disabled={regenerating}
          onClick={() => void handleRegenerate()}
          style={{
            border: '1px solid rgba(168,69,30,0.45)',
            background: 'rgba(168,69,30,0.06)',
            color: '#A8451E',
            borderRadius: 3,
            padding: '3px 10px',
            fontStyle: 'italic',
            fontSize: 12,
            cursor: regenerating ? 'default' : 'pointer',
          }}
        >
          {regenerating ? '汇编中…' : '↻ 重新汇编预读包'}
        </button>
      </div>
    </div>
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
            void fetchBrief().then((b) => { setBrief(b); setLoaded(true); });
          } else {
            setRegenErr(true);
            const why = run.metadata?.ceoResult?.message ?? run.error_message ?? '未知原因';
            setRegenMsg(`重新汇编失败：${why}`);
          }
        }}
      />
    )}
    </>
  );
}
