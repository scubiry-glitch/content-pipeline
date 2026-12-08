// webapp/src/apps/knowledge/KbStorylineEnhancements.tsx
// P0-1 故事线详情增强组件（严格遵循 /kb 主题 CSS token，兼容宣纸/夜墨与移动端）：
// 1. 故事线综述（GET/POST /knowledge/storylines/:key/summary，带原文引用与配额状态）
// 2. 成员增删管理器（搜索可见来源并纳入/移出本线，走 PATCH /members）
// 3. 信息图按证据勾选面板（最多 20 条成员 + 商密 auditId 二次确认 + 确定性 SVG 兜底）
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  sourceLabels,
  storiesApi,
  type InfographicResponse,
  type StoryContext,
  type StoryNode,
  type StorySummary,
  type SummaryEvidence,
} from './storiesApi';
import { knowledgeApi, type PivotSource } from './knowledgeApi';

const SUMMARY_SECTION_TITLES: Record<'judgments' | 'conclusions' | 'facts' | 'fiveW2H' | 'checks', string> = {
  judgments: '判断',
  conclusions: '共识与结论',
  facts: '关键事实与原文摘录',
  fiveW2H: '5W2H',
  checks: '事实核查',
};

const FIELD_LABELS: Record<string, string> = {
  who: '谁',
  what: '做什么',
  when: '何时',
  where: '何地',
  why: '为什么',
  how: '如何做',
  howMuch: '多少',
  verified: '已核实',
  unverified: '待核查',
  questionable: '存疑',
  disputed: '有争议',
};

const SUMMARY_STATUS_TEXT: Record<StorySummary['status'], string> = {
  evidence: '已聚合预计算证据',
  generated: '已生成综合判断',
  cached: '已读取缓存综述',
  disabled: '工作区未开启综述模型（当前展示预计算证据）',
  limited: '今日综述调用额度已用完',
  empty: '暂无可用于综合的证据',
  in_flight: '同一份综述正在生成中',
  failed: '综述生成失败，可查看现有来源或重试',
  changed: '目标或证据已变更，已刷新资料',
};

const INFOGRAPHIC_STATUS_TEXT: Record<string, string> = {
  disabled: '当前工作区尚未启用模型出图任务（可在工作区 settings.contentLibraryModelJobs.infographic 开启）',
  unconfigured: '服务端尚未配置 Bella 网关出图凭证或远程出图队列',
  limited: '今日出图额度已用完',
  in_flight: '已派发给远程 Worker 通过 Bella 网关（doubao-seedream-5.0-pro-gen）出图中，将自动刷新结果…',
  failed: 'Bella 出图失败，可重试或使用下方本地 SVG 概览卡兜底',
  changed: '证据或密级已变化，请重新核对所选材料',
  generated: '已通过 Bella 网关（doubao-seedream-5.0-pro-gen）生成模型信息图',
  cached: '已读取该组证据的 Bella 缓存信息图',
};

const panelBox: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 16,
  background: 'var(--kb-surface, #ffffff)',
};

const subCard: React.CSSProperties = {
  border: '1px solid var(--kb-line-soft, #f3f4f6)',
  borderRadius: 8,
  padding: '10px 12px',
  background: 'var(--kb-surface-2, #f9fafb)',
};

function CitationList({
  items,
  basePath,
  scopeId,
}: {
  items: SummaryEvidence[];
  basePath: string;
  scopeId?: string;
}) {
  const [limit, setLimit] = useState(4);
  if (!items.length) {
    return <div style={{ fontSize: 12.5, color: 'var(--kb-ink-3, #6b7280)' }}>暂无可引用的记录。</div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {items.slice(0, limit).map((item, i) => {
        const q = new URLSearchParams({ kind: item.source.kind });
        if (scopeId) q.set('scopeId', scopeId);
        const to = `${basePath}/nodes/${encodeURIComponent(item.source.id)}?${q}`;
        return (
          <div key={i} style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--kb-ink, #111827)' }}>
            <span
              style={{
                display: 'inline-block',
                fontSize: 11,
                padding: '1px 6px',
                borderRadius: 4,
                background: 'var(--kb-accent-soft, #eff6ff)',
                color: 'var(--kb-accent, #1d4ed8)',
                marginRight: 6,
                fontWeight: 600,
              }}
            >
              {FIELD_LABELS[item.label] ?? item.label}
            </span>
            <span>{item.text}</span>
            {item.detail && (
              <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)', marginTop: 2 }}>{item.detail}</div>
            )}
            <Link
              to={to}
              style={{ marginLeft: 6, fontSize: 12, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}
            >
              {item.source.title || item.source.id} ↗
            </Link>
          </div>
        );
      })}
      {items.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((n) => n + 16)}
          style={{
            alignSelf: 'flex-start',
            fontSize: 12,
            padding: '3px 9px',
            border: '1px solid var(--kb-line, #d1d5db)',
            background: 'var(--kb-surface, #ffffff)',
            color: 'var(--kb-ink-2, #374151)',
            cursor: 'pointer',
          }}
        >
          查看更多引用（剩余 {items.length - limit} 条）
        </button>
      )}
    </div>
  );
}

/** 1. 故事线综述卡片（读取预计算 + 按需触发模型综述 + 原文引用展开） */
export function KbStorylineSummaryCard({
  ctx,
  lineKey,
  basePath,
}: {
  ctx: StoryContext;
  lineKey: string;
  basePath: string;
}) {
  const [data, setData] = useState<StorySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    storiesApi
      .summary(ctx, lineKey, 'GET', controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res.data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e instanceof Error ? e.message : e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ctx.workspaceId, ctx.scopeId, ctx.source, lineKey]);

  const handleGenerate = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await storiesApi.summary(ctx, lineKey, 'POST');
      setData(res.data);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={panelBox} aria-label="故事线综述">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h2 style={{ fontSize: 16, margin: '0 0 2px' }}>故事线综述（预计算 + 模型综合）</h2>
          {data && (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
              覆盖 {data.coverage.available}/{data.coverage.members} 份成员证据 · 状态：{SUMMARY_STATUS_TEXT[data.status]}
            </div>
          )}
        </div>
        <button
          type="button"
          disabled={busy || loading}
          onClick={() => void handleGenerate()}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 600,
            border: '1px solid var(--kb-accent, #2563eb)',
            background: 'var(--kb-accent-soft, #eff6ff)',
            color: 'var(--kb-accent, #1d4ed8)',
            cursor: busy ? 'default' : 'pointer',
          }}
        >
          {busy ? '生成综述中…' : '生成 / 刷新综合判断'}
        </button>
      </div>

      {error && (
        <div role="alert" style={{ fontSize: 12.5, color: 'var(--kb-rose, #b91c1c)', marginBottom: 10 }}>
          综述读取失败：{error}
        </div>
      )}
      {loading && !data && <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>加载综述证据中…</div>}

      {data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {data.synthesis?.goal && !data.goal.confirmed && (
            <div style={subCard}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--kb-amber, #b45309)', marginBottom: 4 }}>
                模型目标建议（待人工确认）
              </div>
              <div style={{ fontSize: 13, color: 'var(--kb-ink, #111827)' }}>{data.synthesis.goal.text}</div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 10 }}>
            {(Object.keys(SUMMARY_SECTION_TITLES) as Array<keyof typeof SUMMARY_SECTION_TITLES>).map((key) => {
              const items = data.sections[key] ?? [];
              const synth =
                key === 'judgments'
                  ? data.synthesis?.judgment
                  : key === 'conclusions'
                    ? data.synthesis?.conclusion
                    : null;
              return (
                <div key={key} style={subCard}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ fontSize: 13, color: 'var(--kb-ink, #111827)' }}>
                      {SUMMARY_SECTION_TITLES[key]}
                    </strong>
                    <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{items.length} 条依据</span>
                  </div>
                  {synth && (
                    <div style={{ fontSize: 13, color: 'var(--kb-ink, #111827)', marginBottom: 8, lineHeight: 1.55 }}>
                      {synth.text}
                    </div>
                  )}
                  <CitationList items={items} basePath={basePath} scopeId={ctx.scopeId} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

/** 2. 故事线成员纳入表单（按类型搜索可见来源并一键纳入本线） */
export function KbStorylineMemberAdder({
  ctx,
  lineKey,
  onChanged,
}: {
  ctx: StoryContext;
  lineKey: string;
  onChanged: () => void;
}) {
  const [kind, setKind] = useState<PivotSource>('document');
  const [search, setSearch] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [candidates, setCandidates] = useState<Array<{ kind: PivotSource; id: string; title: string }>>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setCandidates([]);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    storiesApi
      .candidates(ctx, kind, q, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setCandidates(res.data.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCandidates([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    return () => controller.abort();
  }, [ctx.workspaceId, ctx.scopeId, kind, search]);

  const handleInclude = async () => {
    const trimmed = sourceId.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await storiesApi.save(ctx, lineKey, 'members', { kind, id: trimmed, included: true });
      setSourceId('');
      setSearch('');
      setCandidates([]);
      setMsg('已将该来源纳入本故事线（已持久化人工决定）。');
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ ...subCard, marginBottom: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, color: 'var(--kb-ink, #111827)' }}>
        纳入新成员到本故事线
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          aria-label="来源类型"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PivotSource);
            setSourceId('');
          }}
          style={{ fontSize: 12.5, padding: '6px 8px' }}
        >
          {(Object.entries(sourceLabels) as Array<[PivotSource, string]>).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="查找可见来源"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="输入关键词搜索可见来源…"
          style={{ flex: '1 1 200px', fontSize: 12.5, padding: '6px 10px' }}
        />
        <input
          aria-label="来源 ID"
          value={sourceId}
          onChange={(e) => setSourceId(e.target.value)}
          placeholder="或直接填入来源 ID"
          style={{ flex: '1 1 180px', fontSize: 12.5, padding: '6px 10px' }}
        />
        <button
          type="button"
          disabled={busy || !sourceId.trim()}
          onClick={() => void handleInclude()}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 600,
            border: '1px solid var(--kb-accent, #2563eb)',
            background: 'var(--kb-accent, #2563eb)',
            color: 'var(--kb-on-accent, #ffffff)',
            cursor: busy || !sourceId.trim() ? 'not-allowed' : 'pointer',
          }}
        >
          {busy ? '纳入中…' : '+ 纳入本线'}
        </button>
      </div>

      {searching && <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 6 }}>搜索可见来源中…</div>}
      {!searching && candidates.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          {candidates.slice(0, 10).map((c) => (
            <button
              key={`${c.kind}:${c.id}`}
              type="button"
              onClick={() => {
                setSourceId(c.id);
                setSearch('');
                setCandidates([]);
              }}
              style={{
                fontSize: 12,
                padding: '3px 8px',
                border: '1px solid var(--kb-line, #d1d5db)',
                background: 'var(--kb-surface, #ffffff)',
                color: 'var(--kb-ink, #111827)',
                cursor: 'pointer',
              }}
            >
              {c.title || c.id}
            </button>
          ))}
        </div>
      )}
      {msg && <div role="status" style={{ fontSize: 12, color: 'var(--kb-sage, #047857)', marginTop: 6 }}>{msg}</div>}
      {err && <div role="alert" style={{ fontSize: 12, color: 'var(--kb-rose, #b91c1c)', marginTop: 6 }}>{err}</div>}
    </div>
  );
}

/** 3. 信息图按证据勾选面板（最多 20 项 + 商密 auditId 二次确认 + SVG 兜底） */
export function KbStorylineInfographicPanel({
  ctx,
  lineKey,
  label,
  members,
  onClose,
}: {
  ctx: StoryContext;
  lineKey: string;
  label: string;
  members: Array<{ kind: PivotSource; id: string; title?: string; at?: string | null }>;
  onClose: () => void;
}) {
  const memberKey = (m: { kind: PivotSource; id: string }) => `${m.kind}:${m.id}`;
  const [selected, setSelected] = useState<Set<string>>(() => new Set(members.slice(0, 20).map(memberKey)));
  const [result, setResult] = useState<InfographicResponse | null>(null);
  const [fallbackSvg, setFallbackSvg] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqRef = useRef<AbortController>();

  useEffect(() => () => reqRef.current?.abort(), []);

  // 远程 Worker 异步出图时自动每 3 秒轮询一次直到生成完毕或失败
  useEffect(() => {
    if (result?.status !== 'in_flight' || !result.jobId) return;
    let cancelled = false;
    const jobId = result.jobId;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      storiesApi
        .infographicJob(ctx, lineKey, jobId, controller.signal)
        .then((next) => {
          if (cancelled || controller.signal.aborted) return;
          if (next.status !== 'in_flight') {
            setResult(next);
            window.clearInterval(timer);
          }
        })
        .catch(() => {
          // 瞬时网络抖动不中断轮询，等待下一次 tick
        });
    }, 3000);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [ctx, lineKey, result?.status, result?.jobId]);

  const toggle = useCallback((k: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else if (next.size < 20) next.add(k);
      return next;
    });
    setResult(null);
    setFallbackSvg(null);
    setError(null);
  }, []);

  const generateModelImage = async (confirm = false) => {
    if (busy || !selected.size) return;
    reqRef.current?.abort();
    const controller = new AbortController();
    reqRef.current = controller;
    const approval =
      confirm && result?.gate?.auditId ? { auditId: result.gate.auditId, reason: reason.trim() } : undefined;
    setBusy(true);
    setError(null);
    setFallbackSvg(null);
    try {
      const picked = members
        .filter((m) => selected.has(memberKey(m)))
        .map(({ kind, id }) => ({ kind, id }));
      const value = await storiesApi.infographic(ctx, lineKey, picked, approval, controller.signal);
      if (!controller.signal.aborted) {
        setResult(value);
        if (confirm) setReason('');
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e instanceof Error ? e.message : e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const generateSvgFallback = async (confirm = false) => {
    setBusy(true);
    setError(null);
    try {
      const res = await knowledgeApi.generateStorylineInfographic(lineKey, {
        humanConfirmed: confirm,
        confirmationReason: confirm ? reason.trim() || '故事线信息图人工二次确认' : undefined,
      });
      if (res.blocked === true) {
        setResult({
          status: 'blocked',
          destination: 'local-svg-card',
          gate: { auditId: 'local', secretItemIds: res.secretItemIds, reason: res.message },
        });
      } else {
        setFallbackSvg(res.svg);
      }
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  const modelImageUrl = result?.image
    ? `data:${result.image.mimeType};base64,${result.image.data}`
    : null;

  return (
    <section style={{ ...panelBox, marginBottom: 16 }} aria-label="信息图按证据生成">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <div>
          <strong style={{ fontSize: 15 }}>一键信息图 · Bella 网关（seedream）· 已选 {selected.size} / 最多 20 项</strong>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
            默认经 Bella 网关（seedream）出图并强制经过 kernel/egress 外发门禁，包含商密材料须逐次填写理由二次确认。
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          style={{
            fontSize: 12,
            padding: '4px 10px',
            border: '1px solid var(--kb-line, #d1d5db)',
            background: 'var(--kb-surface-2, #f9fafb)',
            color: 'var(--kb-ink-2, #374151)',
            cursor: 'pointer',
          }}
        >
          收起面板
        </button>
      </div>

      <div
        style={{
          maxHeight: 190,
          overflowY: 'auto',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
          gap: 6,
          padding: 10,
          borderRadius: 8,
          border: '1px solid var(--kb-line-soft, #f3f4f6)',
          background: 'var(--kb-surface-2, #f9fafb)',
          marginBottom: 12,
        }}
      >
        {members.map((m) => {
          const k = memberKey(m);
          const checked = selected.has(k);
          return (
            <label
              key={k}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                cursor: 'pointer',
                color: 'var(--kb-ink, #111827)',
              }}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={busy || (!checked && selected.size >= 20)}
                onChange={() => toggle(k)}
              />
              <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{sourceLabels[m.kind]}</span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {m.title || m.id}
              </span>
            </label>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <button
          type="button"
          disabled={busy || selected.size === 0}
          onClick={() => void generateModelImage(false)}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 600,
            border: '1px solid var(--kb-accent, #2563eb)',
            background: 'var(--kb-accent, #2563eb)',
            color: 'var(--kb-on-accent, #ffffff)',
            cursor: busy ? 'default' : 'pointer',
          }}
        >
          {busy ? '生成中…' : '生成信息图（经商密门禁）'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void generateSvgFallback(false)}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            border: '1px solid var(--kb-line, #d1d5db)',
            background: 'var(--kb-surface, #ffffff)',
            color: 'var(--kb-ink-2, #374151)',
            cursor: busy ? 'default' : 'pointer',
          }}
        >
          快速本地 SVG 概览卡
        </button>
      </div>

      {error && <div role="alert" style={{ fontSize: 12.5, color: 'var(--kb-rose, #b91c1c)', marginBottom: 8 }}>{error}</div>}

      {result && result.status !== 'blocked' && (
        <div style={{ fontSize: 12.5, color: result.status === 'failed' ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-ink-2, #4b5563)', marginBottom: 8 }}>
          {INFOGRAPHIC_STATUS_TEXT[result.status] ?? result.status}
          {result.status === 'in_flight' && result.workerId && `（执行节点：${result.workerId}）`}
          {result.status === 'failed' && result.error && `：${result.error}`}
        </div>
      )}

      {result?.status === 'blocked' && result.gate && (
        <div
          role="alert"
          style={{
            padding: 12,
            borderRadius: 8,
            border: '1px solid var(--kb-rose, #ef4444)',
            background: 'var(--kb-rose-soft, #fef2f2)',
            marginBottom: 10,
            fontSize: 12.5,
          }}
        >
          <strong style={{ color: 'var(--kb-rose, #991b1b)' }}>
            商密外发拦截：所选材料包含 {result.gate.secretItemIds.length} 项商密内容（目的地：{result.destination || '信息图生成'}）
          </strong>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)', marginTop: 4 }}>
            命中节点：{result.gate.secretItemIds.join(', ')}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <input
              aria-label="商密确认理由"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="填写人工二次确认放行理由（记入审计）"
              style={{ flex: '1 1 240px', fontSize: 12, padding: '5px 8px' }}
            />
            <button
              type="button"
              disabled={busy || !reason.trim()}
              onClick={() =>
                void (result.gate?.auditId === 'local' ? generateSvgFallback(true) : generateModelImage(true))
              }
              style={{
                fontSize: 12,
                padding: '5px 12px',
                border: 'none',
                background: 'var(--kb-rose, #dc2626)',
                color: 'var(--kb-on-accent, #ffffff)',
                cursor: busy || !reason.trim() ? 'not-allowed' : 'pointer',
              }}
            >
              确认本次放行并生成
            </button>
          </div>
        </div>
      )}

      {modelImageUrl && (
        <img
          alt={`${label} 模型信息图`}
          src={modelImageUrl}
          style={{ maxWidth: '100%', height: 'auto', borderRadius: 8, border: '1px solid var(--kb-line, #e5e7eb)' }}
        />
      )}

      {fallbackSvg && (
        <img
          alt={`${label} 概览信息图`}
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(fallbackSvg)}`}
          style={{ maxWidth: '100%', height: 'auto', borderRadius: 8 }}
        />
      )}
    </section>
  );
}
